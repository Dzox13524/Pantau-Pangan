"""FastAPI backend for Pantau Pangan Indonesia powered by Prediksi_Harga_Bapanas models."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from functools import lru_cache
import json
import logging
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import uvicorn
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select

log = logging.getLogger("pantau_pangan")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

# Bapanas publishes in WIB; "today" and the daily job follow Jakarta time, not the server's UTC clock
APP_TZ = ZoneInfo(os.getenv("APP_TIMEZONE", "Asia/Jakarta"))
# Same variable names and defaults as Prediksi_Harga_Bapanas/app.py
DAILY_CRON_HOUR = int(os.getenv("DAILY_CRON_HOUR", "21"))
DAILY_CRON_MINUTE = int(os.getenv("DAILY_CRON_MINUTE", "0"))
ENABLE_SCHEDULER = os.getenv("ENABLE_SCHEDULER", "true").lower() == "true"
ADMIN_API_KEY = os.getenv("ADMIN_API_KEY", "")
RETENTION_DAYS = int(os.getenv("ACTUAL_RETENTION_DAYS", "65"))
# The dashboard shows at most 7 days ahead
PRECOMPUTE_HORIZON = max(1, min(7, int(os.getenv("DAILY_FORECAST_HORIZON", "7"))))


def _today() -> date:
    return datetime.now(APP_TZ).date()


WEBSITE_ROOT = Path(__file__).resolve().parent
# Model code, artifacts and cleaned dataset are bundled in ./bapanas (override with BAPANAS_ROOT)
BAPANAS_ROOT = Path(os.getenv("BAPANAS_ROOT", WEBSITE_ROOT / "bapanas")).resolve()

if str(BAPANAS_ROOT) not in sys.path:
    sys.path.insert(0, str(BAPANAS_ROOT))

from src.config import (
    CLEANED_PARQUET,
    COL_DATE,
    COL_HARGA,
    COL_KOMODITAS,
    COL_KOMODITAS_ID,
    COL_LEVEL,
    COL_PROVINSI,
    COL_SATUAN,
    MAX_HORIZON_DAYS,
    METADATA_DIR,
    MODEL_REGISTRY_PATH,
)
import src.forecaster as _bapanas_forecaster
from src.forecaster import (
    _classify_ews,
    _load_catalog,
    _load_model_bundle,
    _load_registry,
    predict_price,
)
from db import ActualPrice, EwsSummary, ForecastDaily, SessionLocal, database_kind, init_db
from live_sync import (
    LIVE_CACHE_PARQUET,
    get_live_sync_status,
    load_live_cache_df,
    sync_latest_bapanas,
)

_BASE_LOAD_HISTORY_TABLE = _bapanas_forecaster._load_history_table


def _load_history_from_db() -> Optional[pd.DataFrame]:
    """Recent real prices from `actual_prices` (seeded from recent_history_60d + daily fetches)."""
    try:
        with SessionLocal() as db:
            rows = db.execute(
                select(
                    ActualPrice.tanggal,
                    ActualPrice.level_harga,
                    ActualPrice.komoditas_id,
                    ActualPrice.komoditas,
                    ActualPrice.satuan,
                    ActualPrice.provinsi,
                    ActualPrice.harga,
                )
            ).all()
    except Exception:  # table not created yet during the very first startup
        return None
    if not rows:
        return None
    df = pd.DataFrame(
        rows,
        columns=[COL_DATE, COL_LEVEL, COL_KOMODITAS_ID, COL_KOMODITAS, COL_SATUAN, COL_PROVINSI, COL_HARGA],
    )
    df[COL_DATE] = pd.to_datetime(df[COL_DATE])
    df[COL_KOMODITAS_ID] = df[COL_KOMODITAS_ID].astype("int64")
    df[COL_HARGA] = df[COL_HARGA].astype("float64")
    return df.sort_values([COL_DATE, COL_KOMODITAS_ID, COL_PROVINSI]).reset_index(drop=True)


@lru_cache(maxsize=1)
def _load_history_table() -> pd.DataFrame:
    """History used for model features: `actual_prices` in the database, like app.py.

    Falls back to recent_history_60d.parquet merged with the live cache only while
    the database is still empty.
    """
    db_df = _load_history_from_db()
    if db_df is not None:
        return db_df
    base_df = _BASE_LOAD_HISTORY_TABLE().copy()
    live_df = load_live_cache_df()
    if live_df.empty:
        return base_df

    common_cols = [c for c in base_df.columns if c in live_df.columns]
    merged = pd.concat([base_df[common_cols], live_df[common_cols]], ignore_index=True)
    merged[COL_DATE] = pd.to_datetime(merged[COL_DATE])
    merged = (
        merged.drop_duplicates(
            subset=[COL_DATE, COL_KOMODITAS_ID, COL_PROVINSI],
            keep="last",
        )
        .sort_values([COL_DATE, COL_KOMODITAS_ID, COL_PROVINSI])
        .reset_index(drop=True)
    )
    return merged


# Inject merged live+base history loader into Prediksi_Harga_Bapanas forecaster
_bapanas_forecaster._load_history_table = _load_history_table

app = FastAPI(
    title="Pantau Pangan Indonesia — Bapanas Forecast API",
    version="1.0.0",
    description="API prediksi harga komoditas pangan berbasis model LightGBM & XGBoost dari Prediksi_Harga_Bapanas.",
)

app.add_middleware(
    CORSMiddleware,
    # Comma-separated list, e.g. "https://pantau-pangan.up.railway.app". Default: allow all.
    allow_origins=[o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class PredictRequest(BaseModel):
    provinsi: str = Field(..., min_length=1)
    level_harga: str = Field(..., min_length=1)
    komoditas: str = Field(..., min_length=1)
    horizon_days: int = Field(default=7, ge=1, le=7)
    model_choice: Literal["best", "LightGBM", "XGBoost"] = "best"


_LAST_MTIME_SIG: tuple[float, float, float] = (0.0, 0.0, 0.0)


def _clear_all_caches() -> None:
    _load_full_cleaned_df.cache_clear()
    _load_catalog.cache_clear()
    _load_registry.cache_clear()
    _load_model_bundle.cache_clear()
    _BASE_LOAD_HISTORY_TABLE.cache_clear()
    _load_history_table.cache_clear()
    _compute_ews_map_cached.cache_clear()


def _refresh_if_bapanas_updated() -> None:
    """Automatically clear in-memory caches whenever base artifacts or live cache change."""
    global _LAST_MTIME_SIG
    reg_mtime = MODEL_REGISTRY_PATH.stat().st_mtime if MODEL_REGISTRY_PATH.exists() else 0.0
    data_mtime = CLEANED_PARQUET.stat().st_mtime if CLEANED_PARQUET.exists() else 0.0
    live_mtime = LIVE_CACHE_PARQUET.stat().st_mtime if LIVE_CACHE_PARQUET.exists() else 0.0
    sig = (reg_mtime, data_mtime, live_mtime)
    if sig != _LAST_MTIME_SIG:
        _clear_all_caches()
        _LAST_MTIME_SIG = sig


@lru_cache(maxsize=1)
def _load_full_cleaned_df() -> pd.DataFrame:
    """Load full cleaned Bapanas dataset (2023-2026) merged with live-synced Bapanas prices."""
    df = pd.read_parquet(
        CLEANED_PARQUET,
        columns=[COL_DATE, COL_LEVEL, COL_KOMODITAS, COL_SATUAN, COL_PROVINSI, COL_HARGA],
    )
    live_df = load_live_cache_df()
    if not live_df.empty:
        live_sub = live_df[
            [COL_DATE, COL_LEVEL, COL_KOMODITAS, COL_SATUAN, COL_PROVINSI, COL_HARGA]
        ].copy()
        df = pd.concat([df, live_sub], ignore_index=True)

    df["tanggal_str"] = pd.to_datetime(df[COL_DATE]).dt.strftime("%Y-%m-%d")
    df[COL_LEVEL] = df[COL_LEVEL].astype(str)
    df[COL_KOMODITAS] = df[COL_KOMODITAS].astype(str)
    df[COL_SATUAN] = df[COL_SATUAN].astype(str)
    df[COL_PROVINSI] = df[COL_PROVINSI].astype(str)
    df[COL_HARGA] = pd.to_numeric(df[COL_HARGA], errors="coerce")
    df = df.dropna(subset=[COL_HARGA])
    df = df.drop_duplicates(
        subset=["tanggal_str", COL_LEVEL, COL_KOMODITAS, COL_PROVINSI],
        keep="last",
    )
    return df


def _get_base_max_date() -> date:
    """Return latest date in base CLEANED_PARQUET without live overlay."""
    base_dates = pd.read_parquet(CLEANED_PARQUET, columns=[COL_DATE])[COL_DATE]
    return pd.to_datetime(base_dates).max().date()


# ---------------------------------------------------------------------------
# Daily job (same flow as Prediksi_Harga_Bapanas/app.py):
#   APScheduler at DAILY_CRON_HOUR:DAILY_CRON_MINUTE WIB
#   -> pull newest Bapanas prices -> save to `actual_prices`
#   -> forecast H+1..H+7 for every valid series -> save to `forecast_daily` & `ews_summary`.
# The dashboard endpoints answer from that precomputed snapshot (kept in memory,
# rebuilt from the database) and only compute live while today's run is not ready.
# ---------------------------------------------------------------------------

_LEVEL_IDS = {"Produsen": 1, "Pedagang Grosir": 2, "Konsumen": 3}

_precompute_lock = threading.Lock()
_PRECOMPUTED: Dict[str, Any] = {}
_PRECOMPUTE_STATE: Dict[str, Any] = {
    "status": "idle",
    "started_at": None,
    "finished_at": None,
    "duration_s": None,
    "series_ok": 0,
    "series_failed": 0,
    "message": "Belum dijalankan.",
}
_scheduler: Optional[BackgroundScheduler] = None


def _data_signature() -> List[float]:
    paths = (MODEL_REGISTRY_PATH, CLEANED_PARQUET, LIVE_CACHE_PARQUET)
    return [p.stat().st_mtime if p.exists() else 0.0 for p in paths]


def _ews_key(level: str, commodity: str) -> str:
    return f"{level}||{commodity}"


def _predict_key(provinsi: str, level: str, commodity: str) -> str:
    return f"{provinsi}||{level}||{commodity}"


def _snapshot_date_ok(snapshot_date: Optional[str]) -> bool:
    # The job runs once a day (21:00 WIB by default), so yesterday's run stays valid
    # until tonight's run replaces it, exactly like ews_summary in app.py.
    if not snapshot_date:
        return False
    return date.fromisoformat(snapshot_date) >= _today() - timedelta(days=1)


def _precomputed_is_fresh() -> bool:
    return (
        bool(_PRECOMPUTED)
        and _snapshot_date_ok(_PRECOMPUTED.get("date"))
        and _PRECOMPUTED.get("data_sig") == _data_signature()
    )


# --- actual_prices ---------------------------------------------------------

def _persist_actual_prices() -> int:
    """Copy the live-synced Bapanas rows into `actual_prices` and trim rows past the retention window."""
    live_df = load_live_cache_df()
    cutoff = _today() - timedelta(days=RETENTION_DAYS)
    with SessionLocal() as db:
        if live_df.empty:
            db.execute(delete(ActualPrice).where(ActualPrice.tanggal < cutoff))
            db.commit()
            return 0
        live_df = live_df.copy()
        live_df["tanggal"] = pd.to_datetime(live_df["tanggal"]).dt.date
        live_df = live_df[live_df["tanggal"] >= cutoff]
        now_dt = datetime.now(APP_TZ).replace(tzinfo=None)
        records = [
            {
                "tanggal": r.tanggal,
                "provinsi": str(r.provinsi),
                "level_harga": str(r.level_harga),
                "komoditas_id": int(r.komoditas_id),
                "komoditas": str(r.komoditas),
                "satuan": str(r.satuan),
                "harga": float(r.harga),
                "updated_at": now_dt,
            }
            for r in live_df.itertuples(index=False)
        ]
        dates = sorted({r["tanggal"] for r in records})
        if dates:
            db.execute(delete(ActualPrice).where(ActualPrice.tanggal.in_(dates)))
        for i in range(0, len(records), 5000):
            db.bulk_insert_mappings(ActualPrice, records[i : i + 5000])
        db.execute(delete(ActualPrice).where(ActualPrice.tanggal < cutoff))
        db.commit()
        return len(records)


def _seed_actual_prices_if_empty() -> int:
    """Fill `actual_prices` from recent_history_60d.parquet when the database is still empty (as app.py)."""
    with SessionLocal() as db:
        if (db.scalar(select(func.count(ActualPrice.id))) or 0) > 0:
            return 0
        seed_path = METADATA_DIR / "recent_history_60d.parquet"
        if not seed_path.exists():
            log.warning("File seed %s tidak ditemukan; actual_prices dimulai kosong.", seed_path)
            return 0
        df = pd.read_parquet(seed_path)
        df = df.dropna(subset=["harga"])
        df = df[df["harga"] > 0].copy()
        df["tanggal"] = pd.to_datetime(df["tanggal"]).dt.date
        now_dt = datetime.now(APP_TZ).replace(tzinfo=None)
        records = [
            {
                "tanggal": r.tanggal,
                "provinsi": str(r.provinsi),
                "level_harga": str(r.level_harga),
                "komoditas_id": int(r.komoditas_id),
                "komoditas": str(r.komoditas),
                "satuan": str(r.satuan),
                "harga": float(r.harga),
                "updated_at": now_dt,
            }
            for r in df.itertuples(index=False)
        ]
        for i in range(0, len(records), 5000):
            db.bulk_insert_mappings(ActualPrice, records[i : i + 5000])
        db.commit()
    log.info("Seed awal selesai: %d baris dimasukkan ke actual_prices.", len(records))
    return len(records)


def _restore_live_cache_from_db() -> int:
    """After a redeploy the live parquet is gone; rebuild it from `actual_prices` (PostgreSQL survives)."""
    if LIVE_CACHE_PARQUET.exists():
        return 0
    with SessionLocal() as db:
        rows = db.execute(
            select(
                ActualPrice.tanggal,
                ActualPrice.level_harga,
                ActualPrice.komoditas_id,
                ActualPrice.komoditas,
                ActualPrice.satuan,
                ActualPrice.provinsi,
                ActualPrice.harga,
            )
        ).all()
    if not rows:
        return 0
    df = pd.DataFrame(
        rows, columns=["tanggal", "level_harga", "komoditas_id", "komoditas", "satuan", "provinsi", "harga"]
    )
    df["tanggal"] = pd.to_datetime(df["tanggal"])
    df.insert(1, "level_harga_id", df["level_harga"].map(_LEVEL_IDS).fillna(0).astype("int64"))
    df["komoditas_id"] = df["komoditas_id"].astype("int64")
    df["harga"] = df["harga"].astype("float64")
    LIVE_CACHE_PARQUET.parent.mkdir(parents=True, exist_ok=True)
    df.sort_values(["tanggal", "level_harga", "komoditas_id", "provinsi"]).to_parquet(
        LIVE_CACHE_PARQUET, index=False
    )
    log.info("Cache harga live dipulihkan dari database: %d baris", len(df))
    return len(df)


# --- forecast_daily & ews_summary -------------------------------------------

def _save_forecasts_to_db(run_dt: date, outs: List[Dict[str, Any]]) -> None:
    now_dt = datetime.now(APP_TZ).replace(tzinfo=None)
    forecast_rows: List[Dict[str, Any]] = []
    ews_rows: List[Dict[str, Any]] = []
    for out in outs:
        res = out["raw"]
        base = {
            "provinsi": res["provinsi"],
            "level_harga": res["level_harga"],
            "komoditas_id": int(res["komoditas_id"]),
            "komoditas": res["komoditas"],
            "satuan": res["satuan"],
            "model_used": res["model_used"],
        }
        for rec in out["fcast_df"].to_dict(orient="records"):
            forecast_rows.append(
                {
                    **base,
                    "run_date": run_dt,
                    "target_date": date.fromisoformat(str(rec["tanggal"])[:10]),
                    "horizon_hari": int(rec["horizon_hari"]),
                    "prediksi_harga": float(rec["prediksi_harga"]),
                    "perubahan_vs_baseline_rp": float(rec["perubahan_vs_baseline_rp"]),
                    "perubahan_vs_baseline_pct": float(rec["perubahan_vs_baseline_pct"]),
                    "created_at": now_dt,
                }
            )
        ews_rows.append(
            {
                **base,
                "run_date": run_dt,
                "last_actual_date": date.fromisoformat(str(res["last_actual_date"])[:10]),
                "last_actual_price": float(res["last_actual_price"]),
                "baseline_30d": out["baseline_30d"],
                "avg_pred_price": out["avg_pred_price"],
                "max_pred_price": out["max_pred_price"],
                "peak_date": date.fromisoformat(out["peak_date"][:10]),
                "diff_rp": out["diff_rp"],
                "diff_pct": out["diff_pct"],
                "status": out["status"],
                "rekomendasi_json": json.dumps(out["rekomendasi"], ensure_ascii=False, default=str),
                "updated_at": now_dt,
            }
        )

    with SessionLocal() as db:
        # Idempotent re-run for the same day; ews_summary only ever holds the latest run
        db.execute(delete(ForecastDaily).where(ForecastDaily.run_date == run_dt))
        db.execute(delete(EwsSummary))
        for i in range(0, len(forecast_rows), 5000):
            db.bulk_insert_mappings(ForecastDaily, forecast_rows[i : i + 5000])
        db.bulk_insert_mappings(EwsSummary, ews_rows)
        db.commit()


def _load_snapshot_from_db() -> bool:
    """Rebuild the in-memory dashboard snapshot from `ews_summary` + `forecast_daily`."""
    global _PRECOMPUTED
    with SessionLocal() as db:
        ews_rows = db.scalars(select(EwsSummary)).all()
        if not ews_rows:
            return False
        run_dt = max(r.run_date for r in ews_rows)
        fc_rows = db.scalars(
            select(ForecastDaily)
            .where(ForecastDaily.run_date == run_dt)
            .order_by(ForecastDaily.horizon_hari.asc())
        ).all()
        generated_at = max(r.updated_at for r in ews_rows if r.updated_at is not None)

    forecasts: Dict[tuple, List[Dict[str, Any]]] = {}
    for r in fc_rows:
        forecasts.setdefault((r.provinsi, r.komoditas_id), []).append(
            {
                "tanggal": r.target_date.isoformat(),
                "horizon_hari": r.horizon_hari,
                "prediksi_harga": r.prediksi_harga,
                "perubahan_vs_baseline_rp": r.perubahan_vs_baseline_rp,
                "perubahan_vs_baseline_pct": r.perubahan_vs_baseline_pct,
            }
        )

    df_hist = _load_history_table().dropna(subset=[COL_HARGA]).sort_values(COL_DATE)
    histories = {
        (str(prov), int(kid)): [
            {"tanggal": pd.Timestamp(t).strftime("%Y-%m-%d"), "harga": round(float(h), 2)}
            for t, h in zip(grp[COL_DATE].tail(30), grp[COL_HARGA].tail(30))
        ]
        for (prov, kid), grp in df_hist.groupby([COL_PROVINSI, COL_KOMODITAS_ID], sort=False)
    }
    levels_meta = _load_registry().get("levels", {})
    run_iso = run_dt.isoformat()

    grouped_items: Dict[tuple, List[Dict[str, Any]]] = {}
    predict: Dict[str, Any] = {}
    for r in sorted(ews_rows, key=lambda x: x.provinsi):
        item = {
            "provinsi": r.provinsi,
            "last_actual_date": r.last_actual_date.isoformat(),
            "last_actual_price": r.last_actual_price,
            "baseline_30d": r.baseline_30d,
            "avg_pred_price": r.avg_pred_price,
            "max_pred_price": r.max_pred_price,
            "peak_date": r.peak_date.isoformat(),
            "diff_rp": r.diff_rp,
            "diff_pct": r.diff_pct,
            "status": r.status,
            "model_used": r.model_used,
        }
        grouped_items.setdefault((r.level_harga, r.komoditas), []).append(item)

        lvl_meta = levels_meta.get(r.level_harga, {})
        forecast = forecasts.get((r.provinsi, r.komoditas_id), [])
        predict[_predict_key(r.provinsi, r.level_harga, r.komoditas)] = {
            "provinsi": r.provinsi,
            "level_harga": r.level_harga,
            "komoditas_id": r.komoditas_id,
            "komoditas": r.komoditas,
            "satuan": r.satuan,
            "model_used": r.model_used,
            "model_test_mape_pct": (
                lvl_meta.get("lgbm_test_mape_pct")
                if r.model_used == "LightGBM"
                else lvl_meta.get("xgb_test_mape_pct")
            ),
            "reference_today": run_iso,
            "last_actual_date": r.last_actual_date.isoformat(),
            "last_actual_price": r.last_actual_price,
            "horizon_days": len(forecast),
            "baseline_30d": r.baseline_30d,
            "avg_pred_price": r.avg_pred_price,
            "max_pred_price": r.max_pred_price,
            "peak_date": r.peak_date.isoformat(),
            "diff_rp": r.diff_rp,
            "diff_pct": r.diff_pct,
            "status": r.status,
            "rekomendasi": json.loads(r.rekomendasi_json),
            "history": histories.get((r.provinsi, int(r.komoditas_id)), []),
            "forecast": forecast,
        }

    ews = {
        _ews_key(level, commodity): _summarize_ews(level, commodity, PRECOMPUTE_HORIZON, run_iso, items)
        for (level, commodity), items in grouped_items.items()
    }
    _PRECOMPUTED = {
        "date": run_iso,
        "generated_at": generated_at.isoformat(timespec="seconds") if generated_at else None,
        "data_sig": _data_signature(),
        "ews": ews,
        "predict": predict,
    }
    return True


def _run_precompute() -> Dict[str, Any]:
    """Forecast every valid (provinsi, level, komoditas) once, store it, and refresh the snapshot."""
    if not _precompute_lock.acquire(blocking=False):
        return {"status": "busy", "message": "Pipeline harian sedang berjalan."}

    started = time.time()
    run_dt = _today()
    _PRECOMPUTE_STATE.update(
        status="running",
        started_at=datetime.now(APP_TZ).isoformat(timespec="seconds"),
        finished_at=None,
        duration_s=None,
        message=f"Menghitung prediksi harian untuk {run_dt.isoformat()}.",
    )
    try:
        _refresh_if_bapanas_updated()
        outs: List[Dict[str, Any]] = []
        failed = 0
        series = sorted(
            {
                (item["provinsi"], item["level_harga"], item["komoditas"])
                for item in _load_catalog().get("valid_series", [])
            }
        )
        for prov, level, commodity in series:
            try:
                outs.append(
                    _run_today_anchored_forecast(
                        provinsi=prov,
                        level_harga=level,
                        komoditas=commodity,
                        horizon_days=PRECOMPUTE_HORIZON,
                        model_choice="best",
                    )
                )
            except Exception as exc:  # one broken series must not stop the daily run
                failed += 1
                log.warning("Prediksi dilewati untuk %s / %s / %s: %s", prov, level, commodity, exc)

        _save_forecasts_to_db(run_dt, outs)
        _load_snapshot_from_db()

        duration = round(time.time() - started, 1)
        _PRECOMPUTE_STATE.update(
            status="ready",
            finished_at=datetime.now(APP_TZ).isoformat(timespec="seconds"),
            duration_s=duration,
            series_ok=len(outs),
            series_failed=failed,
            message=f"Prediksi {run_dt.isoformat()} siap: {len(outs)} seri dalam {duration} detik.",
        )
        log.info(_PRECOMPUTE_STATE["message"])
    except Exception as exc:
        _PRECOMPUTE_STATE.update(status="error", message=f"Pipeline harian gagal: {exc}")
        log.exception("Pipeline harian gagal")
    finally:
        _precompute_lock.release()
    return {
        "status": _PRECOMPUTE_STATE["status"],
        "run_date": run_dt.isoformat(),
        "modeled_series": _PRECOMPUTE_STATE["series_ok"],
        "skipped_series": _PRECOMPUTE_STATE["series_failed"],
        "horizon_days": PRECOMPUTE_HORIZON,
        "elapsed_seconds": _PRECOMPUTE_STATE["duration_s"],
        "message": _PRECOMPUTE_STATE["message"],
    }


def _sync_bapanas() -> Dict[str, Any]:
    result = sync_latest_bapanas(base_max_date=_get_base_max_date(), target_end_date=_today())
    _refresh_if_bapanas_updated()
    try:
        result["actual_rows_saved"] = _persist_actual_prices()
    except Exception:
        log.exception("Gagal menyimpan harga aktual ke database")
    _clear_all_caches()
    return result


def run_daily_pipeline(skip_fetch: bool = False) -> Dict[str, Any]:
    """Full daily run: fetch Bapanas -> update actual_prices -> forecast H+1..H+7 -> save to DB."""
    sync_result: Dict[str, Any] = {}
    if not skip_fetch:
        try:
            sync_result = _sync_bapanas()
        except Exception as exc:
            log.exception("Sinkronisasi Bapanas gagal; prediksi dihitung dari data terakhir")
            sync_result = {"status": "error", "message": str(exc)}
    summary = _run_precompute()
    summary["fetch"] = {
        "status": sync_result.get("status", "skipped"),
        "fetched_rows": sync_result.get("fetched_rows", 0),
        "actual_rows_saved": sync_result.get("actual_rows_saved", 0),
        "effective_max_date": sync_result.get("effective_max_date"),
    }
    return summary


def _startup_job() -> None:
    """On startup only prepare what is stored; new Bapanas prices come from the 21:00 job."""
    try:
        _seed_actual_prices_if_empty()
    except Exception:
        log.exception("Seed awal actual_prices gagal")
    try:
        _restore_live_cache_from_db()
        # Keep both stores in step (no-op when the cache was just rebuilt from the database)
        _persist_actual_prices()
    except Exception:
        log.exception("Gagal menyelaraskan cache harga dengan database")
    _clear_all_caches()
    # Serve the last stored run; compute from stored prices only if there is none
    if _load_snapshot_from_db() and _snapshot_date_ok(_PRECOMPUTED.get("date")):
        _PRECOMPUTE_STATE.update(
            status="ready",
            finished_at=_PRECOMPUTED.get("generated_at"),
            series_ok=len(_PRECOMPUTED.get("predict", {})),
            message=f"Prediksi {_PRECOMPUTED['date']} dimuat dari database.",
        )
        log.info(_PRECOMPUTE_STATE["message"])
        return
    _run_precompute()


@app.on_event("startup")
def _start_scheduler() -> None:
    global _scheduler
    init_db()
    if ENABLE_SCHEDULER:
        _scheduler = BackgroundScheduler(timezone=APP_TZ)
        _scheduler.add_job(
            run_daily_pipeline,
            CronTrigger(hour=DAILY_CRON_HOUR, minute=DAILY_CRON_MINUTE, timezone=APP_TZ),
            id="daily_bapanas_job",
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            misfire_grace_time=3600,
        )
        _scheduler.start()
        log.info(
            "Scheduler harian aktif pada pukul %02d:%02d %s (database: %s)",
            DAILY_CRON_HOUR, DAILY_CRON_MINUTE, APP_TZ.key, database_kind(),
        )
    threading.Thread(target=_startup_job, daemon=True).start()


@app.on_event("shutdown")
def _stop_scheduler() -> None:
    if _scheduler is not None and _scheduler.running:
        _scheduler.shutdown(wait=False)


def _next_run_iso() -> Optional[str]:
    job = _scheduler.get_job("daily_bapanas_job") if _scheduler else None
    return job.next_run_time.isoformat() if job and job.next_run_time else None


def _verify_admin_key(x_api_key: Optional[str] = Header(default=None)) -> None:
    if ADMIN_API_KEY and x_api_key != ADMIN_API_KEY:
        raise HTTPException(status_code=401, detail="API Key tidak valid.")


@app.get("/")
def service_info() -> Dict[str, Any]:
    with SessionLocal() as db:
        actual_rows = db.scalar(select(func.count(ActualPrice.id))) or 0
        latest_actual = db.scalar(select(func.max(ActualPrice.tanggal)))
        latest_run = db.scalar(select(func.max(EwsSummary.run_date)))
        status_counts = dict(
            db.execute(
                select(EwsSummary.status, func.count(EwsSummary.id)).group_by(EwsSummary.status)
            ).all()
        )
    return {
        "service": "Pantau Pangan API",
        "database": database_kind(),
        "actual_prices_rows": actual_rows,
        "latest_actual_date": latest_actual.isoformat() if latest_actual else None,
        "latest_ews_run_date": latest_run.isoformat() if latest_run else None,
        "ews_counts": status_counts,
        "scheduler_enabled": ENABLE_SCHEDULER,
        "next_run": _next_run_iso(),
    }


@app.get("/api/precompute-status")
def api_precompute_status() -> Dict[str, Any]:
    """Status of the daily forecast run and when the next scheduled run is due."""
    return {
        **_PRECOMPUTE_STATE,
        "snapshot_date": _PRECOMPUTED.get("date"),
        "fresh": _precomputed_is_fresh(),
        "next_run": _next_run_iso(),
        "schedule": f"{DAILY_CRON_HOUR:02d}:{DAILY_CRON_MINUTE:02d} {APP_TZ.key}",
        "database": database_kind(),
    }


class RunDailyRequest(BaseModel):
    skip_fetch: bool = Field(default=False, description="True: hanya hitung ulang prediksi dari data yang ada")


@app.post("/api/jobs/run-daily", dependencies=[Depends(_verify_admin_key)])
def trigger_daily_job(body: RunDailyRequest = RunDailyRequest()) -> Dict[str, Any]:
    """Run the daily job by hand (or from Railway Cron / GitHub Actions)."""
    return run_daily_pipeline(skip_fetch=body.skip_fetch)


@app.get("/api/series")
def get_valid_series(
    provinsi: Optional[str] = Query(default=None),
    level_harga: Optional[str] = Query(default=None),
) -> Dict[str, Any]:
    """Active series that passed the audit (valid_series_catalog.json)."""
    items = _load_catalog().get("valid_series", [])
    if provinsi:
        p_low = provinsi.strip().lower()
        items = [x for x in items if x["provinsi"].lower() == p_low]
    if level_harga:
        l_low = level_harga.strip().lower()
        items = [x for x in items if x["level_harga"].lower() == l_low]
    return {"count": len(items), "items": items}


class CustomPredictRequest(BaseModel):
    provinsi: str = Field(..., examples=["Jawa Timur"])
    level_harga: str = Field(..., examples=["Konsumen"])
    komoditas: str = Field(..., examples=["Cabai Rawit Merah"])
    horizon_days: int = Field(default=7, ge=1, le=MAX_HORIZON_DAYS)
    model_choice: Literal["best", "LightGBM", "XGBoost"] = "LightGBM"


@app.post("/api/predict/custom")
def predict_custom(req: CustomPredictRequest) -> Dict[str, Any]:
    """On-demand forecast for 1-30 days from the latest actual prices, without saving it."""
    _refresh_if_bapanas_updated()
    matches = [
        x
        for x in _load_catalog().get("valid_series", [])
        if x["provinsi"].lower() == req.provinsi.strip().lower()
        and x["level_harga"].lower() == req.level_harga.strip().lower()
        and x["komoditas"].lower() == req.komoditas.strip().lower()
    ]
    if not matches:
        raise HTTPException(status_code=404, detail="Kombinasi seri tidak tersedia pada katalog aktif.")
    try:
        res = predict_price(
            provinsi=req.provinsi,
            level_harga=req.level_harga,
            komoditas=req.komoditas,
            horizon_days=req.horizon_days,
            model_choice=req.model_choice,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    daily_preds = [
        {
            "target_date": str(r["tanggal"]),
            "horizon_hari": int(r["horizon_hari"]),
            "prediksi_harga": float(r["prediksi_harga"]),
            "perubahan_vs_baseline_rp": float(r["perubahan_vs_baseline_rp"]),
            "perubahan_vs_baseline_pct": float(r["perubahan_vs_baseline_pct"]),
        }
        for r in res["forecast_df"].to_dict(orient="records")
    ]
    return {
        "provinsi": res["provinsi"],
        "level_harga": res["level_harga"],
        "komoditas_id": int(res["komoditas_id"]),
        "komoditas": res["komoditas"],
        "satuan": res["satuan"],
        "model_used": res["model_used"],
        "last_actual_date": res["last_actual_date"],
        "last_actual_price": res["last_actual_price"],
        "baseline_30d": res["baseline_30d"],
        "avg_pred_price": res["avg_pred_price"],
        "max_pred_price": res["max_pred_price"],
        "peak_date": res["peak_date"],
        "diff_rp": res["diff_rp"],
        "diff_pct": res["diff_pct"],
        "status": res["status"],
        "rekomendasi": res["rekomendasi"],
        "daily_preds": daily_preds,
    }


@app.get("/api/ews")
def list_ews_summary(
    status: Optional[str] = Query(default=None, description="NORMAL, WASPADA, atau SIAGA LONJAKAN"),
    provinsi: Optional[str] = Query(default=None),
    level_harga: Optional[str] = Query(default=None),
    komoditas: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=1200),
) -> Dict[str, Any]:
    """Latest early-warning status per series, highest predicted rise first."""
    stmt = select(EwsSummary)
    if status:
        stmt = stmt.where(func.upper(EwsSummary.status) == status.strip().upper())
    if provinsi:
        stmt = stmt.where(func.lower(EwsSummary.provinsi) == provinsi.strip().lower())
    if level_harga:
        stmt = stmt.where(func.lower(EwsSummary.level_harga) == level_harga.strip().lower())
    if komoditas:
        stmt = stmt.where(func.lower(EwsSummary.komoditas).contains(komoditas.strip().lower()))
    with SessionLocal() as db:
        rows = db.scalars(stmt.order_by(EwsSummary.diff_pct.desc()).limit(limit)).all()
    return {
        "count": len(rows),
        "items": [
            {
                "provinsi": r.provinsi,
                "level_harga": r.level_harga,
                "komoditas_id": r.komoditas_id,
                "komoditas": r.komoditas,
                "satuan": r.satuan,
                "model_used": r.model_used,
                "run_date": r.run_date.isoformat(),
                "last_actual_date": r.last_actual_date.isoformat(),
                "last_actual_price": r.last_actual_price,
                "baseline_30d": r.baseline_30d,
                "max_pred_price": r.max_pred_price,
                "peak_date": r.peak_date.isoformat(),
                "diff_rp": r.diff_rp,
                "diff_pct": r.diff_pct,
                "status": r.status,
                "rekomendasi": json.loads(r.rekomendasi_json),
            }
            for r in rows
        ],
    }


@app.get("/api/forecast")
def get_series_forecast(
    provinsi: str = Query(...),
    level_harga: str = Query(...),
    komoditas: str = Query(...),
    history_days: int = Query(default=30, ge=7, le=65),
) -> Dict[str, Any]:
    """Actual history + stored daily forecast + EWS status for one series (for charts)."""
    matches = [
        x
        for x in _load_catalog().get("valid_series", [])
        if x["provinsi"].lower() == provinsi.strip().lower()
        and x["level_harga"].lower() == level_harga.strip().lower()
        and x["komoditas"].lower() == komoditas.strip().lower()
    ]
    if not matches:
        raise HTTPException(status_code=404, detail="Kombinasi seri tidak ditemukan pada katalog aktif.")
    meta = matches[0]
    prov_std, kid = meta["provinsi"], int(meta["komoditas_id"])

    df_hist = _load_history_table()
    hist = (
        df_hist[
            (df_hist[COL_PROVINSI].astype(str) == prov_std)
            & (df_hist[COL_KOMODITAS_ID].astype(int) == kid)
        ]
        .dropna(subset=[COL_HARGA])
        .sort_values(COL_DATE)
        .tail(history_days)
    )

    with SessionLocal() as db:
        ews = db.scalar(
            select(EwsSummary).where(EwsSummary.provinsi == prov_std, EwsSummary.komoditas_id == kid)
        )
        fc_rows = (
            db.scalars(
                select(ForecastDaily)
                .where(
                    ForecastDaily.provinsi == prov_std,
                    ForecastDaily.komoditas_id == kid,
                    ForecastDaily.run_date == ews.run_date,
                )
                .order_by(ForecastDaily.horizon_hari.asc())
            ).all()
            if ews
            else []
        )

    return {
        "series": meta,
        "ews": (
            {
                "run_date": ews.run_date.isoformat(),
                "last_actual_date": ews.last_actual_date.isoformat(),
                "last_actual_price": ews.last_actual_price,
                "baseline_30d": ews.baseline_30d,
                "max_pred_price": ews.max_pred_price,
                "peak_date": ews.peak_date.isoformat(),
                "diff_rp": ews.diff_rp,
                "diff_pct": ews.diff_pct,
                "status": ews.status,
                "model_used": ews.model_used,
                "rekomendasi": json.loads(ews.rekomendasi_json),
            }
            if ews
            else None
        ),
        "actual_history": [
            {"tanggal": pd.Timestamp(t).strftime("%Y-%m-%d"), "harga": round(float(h), 2)}
            for t, h in zip(hist[COL_DATE], hist[COL_HARGA])
        ],
        "forecast_daily": [
            {
                "tanggal": r.target_date.isoformat(),
                "horizon_hari": r.horizon_hari,
                "prediksi_harga": r.prediksi_harga,
                "perubahan_vs_baseline_rp": r.perubahan_vs_baseline_rp,
                "perubahan_vs_baseline_pct": r.perubahan_vs_baseline_pct,
            }
            for r in fc_rows
        ],
    }


@app.get("/api/sync-status")
def api_sync_status() -> Dict[str, Any]:
    """Return latest Bapanas live sync status and effective data cutoff date."""
    _refresh_if_bapanas_updated()
    st = get_live_sync_status()
    df = _load_full_cleaned_df()
    st["effective_max_date"] = str(df["tanggal_str"].max()) if not df.empty else st.get("effective_max_date")
    st["precompute"] = api_precompute_status()
    return st


@app.get("/api/meta")
def get_dataset_meta() -> Dict[str, Any]:
    """Return full date range (2023-2026), levels, and commodities per level."""
    _refresh_if_bapanas_updated()
    df = _load_full_cleaned_df()
    dates = sorted(df["tanggal_str"].unique().tolist())

    preferred_levels = ["Konsumen", "Pedagang Grosir", "Produsen"]
    found_levels = df[COL_LEVEL].unique().tolist()
    levels = [l for l in preferred_levels if l in found_levels] + [
        l for l in found_levels if l not in preferred_levels
    ]

    commodities_by_level: Dict[str, List[Dict[str, str]]] = {}
    for lvl in levels:
        sub = (
            df[df[COL_LEVEL] == lvl][[COL_KOMODITAS, COL_SATUAN]]
            .drop_duplicates(subset=[COL_KOMODITAS])
            .sort_values(COL_KOMODITAS)
        )
        commodities_by_level[lvl] = [
            {"name": str(r[COL_KOMODITAS]), "satuan": str(r[COL_SATUAN])}
            for _, r in sub.iterrows()
        ]

    return {
        "dates": dates,
        "levels": levels,
        "commoditiesByLevel": commodities_by_level,
        "totalRows": int(len(df)),
    }


@app.get("/api/commodity-data")
def get_commodity_data(
    level: str = Query(..., min_length=1),
    commodity: str = Query(..., min_length=1),
) -> Dict[str, Any]:
    """Return full 2023-2026 daily province prices for a single (level, commodity)."""
    _refresh_if_bapanas_updated()
    df = _load_full_cleaned_df()
    sub = df[(df[COL_LEVEL] == level) & (df[COL_KOMODITAS] == commodity)]
    if sub.empty:
        return {"level": level, "commodity": commodity, "satuan": "Rp/Kg", "rows": []}

    satuan = str(sub[COL_SATUAN].iloc[0])
    # Compact tuple array: [tanggal_str, provinsi, harga] for fast transfer & parsing
    rows = [
        [t, p, round(float(h), 2)]
        for t, p, h in zip(
            sub["tanggal_str"].tolist(),
            sub[COL_PROVINSI].tolist(),
            sub[COL_HARGA].tolist(),
        )
    ]
    return {
        "level": level,
        "commodity": commodity,
        "satuan": satuan,
        "rows": rows,
    }


@app.get("/api/province-commodities")
def get_province_commodities(
    level: str = Query(..., min_length=1),
    province: str = Query(..., min_length=1),
    date: str = Query(..., min_length=8),
) -> Dict[str, Any]:
    """Return all commodities in one province on a given date with daily change & vs national %."""
    _refresh_if_bapanas_updated()
    df = _load_full_cleaned_df()
    lvl_df = df[df[COL_LEVEL] == level]
    if lvl_df.empty:
        return {"items": []}

    all_dates = sorted(lvl_df["tanggal_str"].unique().tolist())
    prev_date: Optional[str] = None
    if date in all_dates:
        idx = all_dates.index(date)
        if idx > 0:
            prev_date = all_dates[idx - 1]

    curr_day = lvl_df[lvl_df["tanggal_str"] == date]
    prev_day = lvl_df[lvl_df["tanggal_str"] == prev_date] if prev_date else lvl_df.iloc[0:0]

    nat_avg_map = curr_day.groupby(COL_KOMODITAS)[COL_HARGA].mean().to_dict()
    prov_curr_map = (
        curr_day[curr_day[COL_PROVINSI] == province]
        .set_index(COL_KOMODITAS)[COL_HARGA]
        .to_dict()
    )
    prov_prev_map = (
        prev_day[prev_day[COL_PROVINSI] == province]
        .set_index(COL_KOMODITAS)[COL_HARGA]
        .to_dict()
    )

    com_list = (
        lvl_df[[COL_KOMODITAS, COL_SATUAN]]
        .drop_duplicates(subset=[COL_KOMODITAS])
        .sort_values(COL_KOMODITAS)
    )

    items: List[Dict[str, Any]] = []
    for _, r in com_list.iterrows():
        cname = str(r[COL_KOMODITAS])
        satuan = str(r[COL_SATUAN])
        harga = prov_curr_map.get(cname)
        prev_h = prov_prev_map.get(cname)
        nat = nat_avg_map.get(cname)

        harga_val = round(float(harga), 2) if harga is not None and not np.isnan(harga) else None
        prev_val = round(float(prev_h), 2) if prev_h is not None and not np.isnan(prev_h) else None
        nat_val = float(nat) if nat is not None and not np.isnan(nat) else None

        diff = (harga_val - prev_val) if (harga_val is not None and prev_val is not None) else None
        pct = ((diff / prev_val) * 100.0) if (diff is not None and prev_val and prev_val > 0) else None
        vs_nat_pct = (
            ((harga_val - nat_val) / nat_val) * 100.0
            if (harga_val is not None and nat_val and nat_val > 0)
            else None
        )

        items.append(
            {
                "komoditas": cname,
                "satuan": satuan,
                "harga": harga_val,
                "diff": round(diff, 2) if diff is not None else None,
                "pct": round(pct, 2) if pct is not None else None,
                "vsNatPct": round(vs_nat_pct, 2) if vs_nat_pct is not None else None,
            }
        )

    return {"items": items}


@app.get("/api/health")
def health_check() -> Dict[str, Any]:
    _refresh_if_bapanas_updated()
    reg = _load_registry()
    return {
        "status": "ok",
        "train_period": f"{reg.get('train_start')} s/d {reg.get('train_end')}",
        "test_period": f"{reg.get('test_start')} s/d {reg.get('test_end')}",
        "levels": list(reg.get("levels", {}).keys()),
        "precompute": {
            "status": _PRECOMPUTE_STATE["status"],
            "snapshot_date": _PRECOMPUTED.get("date"),
            "next_run": _next_run_iso(),
        },
    }


@app.get("/api/catalog")
def get_catalog() -> Dict[str, Any]:
    """Return valid (provinsi, level_harga, komoditas, satuan) combinations and model registry metrics."""
    _refresh_if_bapanas_updated()
    catalog = _load_catalog()
    reg = _load_registry()

    valid_series: List[Dict[str, Any]] = [
        {
            "provinsi": item["provinsi"],
            "level_harga": item["level_harga"],
            "komoditas": item["komoditas"],
            "komoditas_id": int(item["komoditas_id"]),
            "satuan": item.get("satuan", "Rp/Kg"),
        }
        for item in catalog.get("valid_series", [])
    ]

    return {
        "valid_series": valid_series,
        "registry": {
            "dataset": reg.get("dataset"),
            "train_start": reg.get("train_start"),
            "train_end": reg.get("train_end"),
            "test_start": reg.get("test_start"),
            "test_end": reg.get("test_end"),
            "levels": reg.get("levels", {}),
        },
    }


def _run_today_anchored_forecast(
    provinsi: str,
    level_harga: str,
    komoditas: str,
    horizon_days: int,
    model_choice: str,
) -> Dict[str, Any]:
    """Run recursive forecast anchored to max `horizon_days` (1-7) after today (WIB)."""
    today = _today()
    probe_res = predict_price(
        provinsi=provinsi,
        level_harga=level_harga,
        komoditas=komoditas,
        horizon_days=1,
        model_choice=model_choice,
    )
    last_obs = date.fromisoformat(probe_res["last_actual_date"])
    target_end = today + timedelta(days=horizon_days)
    steps_needed = (target_end - last_obs).days

    use_today_anchor = 1 <= steps_needed <= 30 and today >= last_obs
    effective_steps = steps_needed if use_today_anchor else horizon_days

    res = predict_price(
        provinsi=provinsi,
        level_harga=level_harga,
        komoditas=komoditas,
        horizon_days=effective_steps,
        model_choice=model_choice,
    )

    fcast_df = res["forecast_df"].copy()
    if use_today_anchor:
        today_iso = today.isoformat()
        filtered = fcast_df[fcast_df["tanggal"] > today_iso].copy()
        if not filtered.empty:
            fcast_df = filtered.reset_index(drop=True)
            fcast_df["horizon_hari"] = range(1, len(fcast_df) + 1)

    baseline_30d = float(res["baseline_30d"])
    peak_idx = int(fcast_df["prediksi_harga"].idxmax())
    max_pred_price = float(fcast_df.loc[peak_idx, "prediksi_harga"])
    peak_date = str(fcast_df.loc[peak_idx, "tanggal"])
    avg_pred_price = float(fcast_df["prediksi_harga"].mean())
    diff_rp = max_pred_price - baseline_30d
    diff_pct = (diff_rp / baseline_30d) * 100.0 if baseline_30d > 0 else 0.0
    status, rekomendasi = _classify_ews(diff_pct)

    return {
        "raw": res,
        "today": today.isoformat(),
        "fcast_df": fcast_df,
        "baseline_30d": round(baseline_30d, 2),
        "avg_pred_price": round(avg_pred_price, 2),
        "max_pred_price": round(max_pred_price, 2),
        "peak_date": peak_date,
        "diff_rp": round(diff_rp, 2),
        "diff_pct": round(diff_pct, 2),
        "status": status,
        "rekomendasi": rekomendasi,
    }


def _ews_item(provinsi: str, out: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "provinsi": provinsi,
        "last_actual_date": out["raw"]["last_actual_date"],
        "last_actual_price": out["raw"]["last_actual_price"],
        "baseline_30d": out["baseline_30d"],
        "avg_pred_price": out["avg_pred_price"],
        "max_pred_price": out["max_pred_price"],
        "peak_date": out["peak_date"],
        "diff_rp": out["diff_rp"],
        "diff_pct": out["diff_pct"],
        "status": out["status"],
        "model_used": out["raw"]["model_used"],
    }


def _summarize_ews(
    level: str, commodity: str, horizon_days: int, today_iso: str, items: List[Dict[str, Any]]
) -> Dict[str, Any]:
    statuses = [it["status"] for it in items]
    siaga_count = statuses.count("SIAGA LONJAKAN")
    waspada_count = statuses.count("WASPADA")
    normal_count = len(items) - siaga_count - waspada_count

    avg_pred_nat = (
        round(float(np.mean([it["max_pred_price"] for it in items])), 2) if items else None
    )
    avg_diff_pct = (
        round(float(np.mean([it["diff_pct"] for it in items])), 2) if items else None
    )
    top_alert = max(items, key=lambda x: x["diff_pct"]) if items else None

    return {
        "level": level,
        "commodity": commodity,
        "horizon_days": horizon_days,
        "reference_today": today_iso,
        "summary": {
            "total_valid": len(items),
            "siaga_count": siaga_count,
            "waspada_count": waspada_count,
            "normal_count": normal_count,
            "avg_pred_national": avg_pred_nat,
            "avg_diff_pct": avg_diff_pct,
            "top_alert_province": top_alert["provinsi"] if top_alert else None,
            "top_alert_diff_pct": top_alert["diff_pct"] if top_alert else None,
        },
        "provinces": items,
    }


def _build_predict_payload(out: Dict[str, Any]) -> Dict[str, Any]:
    res = out["raw"]
    fcast_df = out["fcast_df"]

    # Include last 30 days of real actual history for continuous Actual + Forecast chart
    df_hist = _load_history_table()
    sub = (
        df_hist[
            (df_hist[COL_PROVINSI].astype(str) == res["provinsi"])
            & (df_hist[COL_KOMODITAS_ID].astype(int) == int(res["komoditas_id"]))
        ]
        .dropna(subset=[COL_HARGA])
        .sort_values(COL_DATE)
        .tail(30)
    )

    history = [
        {
            "tanggal": pd.Timestamp(row[COL_DATE]).strftime("%Y-%m-%d"),
            "harga": round(float(row[COL_HARGA]), 2),
        }
        for _, row in sub.iterrows()
    ]

    forecast_records = json.loads(fcast_df.to_json(orient="records", date_format="iso"))
    reg = _load_registry()
    lvl_meta = reg.get("levels", {}).get(res["level_harga"], {})

    return {
        "provinsi": res["provinsi"],
        "level_harga": res["level_harga"],
        "komoditas_id": int(res["komoditas_id"]),
        "komoditas": res["komoditas"],
        "satuan": res["satuan"],
        "model_used": res["model_used"],
        "model_test_mape_pct": (
            lvl_meta.get("lgbm_test_mape_pct")
            if res["model_used"] == "LightGBM"
            else lvl_meta.get("xgb_test_mape_pct")
        ),
        "reference_today": out["today"],
        "last_actual_date": res["last_actual_date"],
        "last_actual_price": res["last_actual_price"],
        "horizon_days": len(forecast_records),
        "baseline_30d": out["baseline_30d"],
        "avg_pred_price": out["avg_pred_price"],
        "max_pred_price": out["max_pred_price"],
        "peak_date": out["peak_date"],
        "diff_rp": out["diff_rp"],
        "diff_pct": out["diff_pct"],
        "status": out["status"],
        "rekomendasi": out["rekomendasi"],
        "history": history,
        "forecast": forecast_records,
    }


def _trim_predict_payload(payload: Dict[str, Any], horizon_days: int) -> Dict[str, Any]:
    """Cut a 7-day snapshot down to a shorter horizon without re-running the model."""
    if horizon_days >= payload["horizon_days"]:
        return payload
    forecast = payload["forecast"][:horizon_days]
    prices = [float(r["prediksi_harga"]) for r in forecast]
    peak_i = int(np.argmax(prices))
    baseline = float(payload["baseline_30d"])
    diff_rp = prices[peak_i] - baseline
    diff_pct = (diff_rp / baseline) * 100.0 if baseline > 0 else 0.0
    status, rekomendasi = _classify_ews(diff_pct)
    return {
        **payload,
        "horizon_days": len(forecast),
        "forecast": forecast,
        "avg_pred_price": round(float(np.mean(prices)), 2),
        "max_pred_price": round(prices[peak_i], 2),
        "peak_date": str(forecast[peak_i]["tanggal"]),
        "diff_rp": round(diff_rp, 2),
        "diff_pct": round(diff_pct, 2),
        "status": status,
        "rekomendasi": rekomendasi,
    }


@lru_cache(maxsize=64)
def _compute_ews_map_cached(
    level: str, commodity: str, horizon_days: int, model_choice: str, today_iso: str
) -> Dict[str, Any]:
    """Live fallback: forecast & EWS status for all valid provinces of (level, commodity)."""
    catalog = _load_catalog()
    provinces = sorted(
        {
            item["provinsi"]
            for item in catalog.get("valid_series", [])
            if item["level_harga"] == level and item["komoditas"] == commodity
        }
    )

    items: List[Dict[str, Any]] = []
    for prov in provinces:
        try:
            out = _run_today_anchored_forecast(
                provinsi=prov,
                level_harga=level,
                komoditas=commodity,
                horizon_days=horizon_days,
                model_choice=model_choice,
            )
        except Exception:
            continue
        items.append(_ews_item(prov, out))

    return _summarize_ews(level, commodity, horizon_days, today_iso, items)


@app.get("/api/ews-map")
def get_ews_map(
    level: str = Query(..., min_length=1),
    commodity: str = Query(..., min_length=1),
    horizon_days: int = Query(default=7, ge=1, le=7),
    model_choice: Literal["best", "LightGBM", "XGBoost"] = "best",
) -> Dict[str, Any]:
    """Return 7-day forecast & EWS status across all valid provinces for Map, KPI, and Table."""
    _refresh_if_bapanas_updated()
    if horizon_days == PRECOMPUTE_HORIZON and model_choice == "best" and _precomputed_is_fresh():
        cached = _PRECOMPUTED["ews"].get(_ews_key(level, commodity))
        if cached is not None:
            return {**cached, "source": "precomputed", "generated_at": _PRECOMPUTED["generated_at"]}
    result = _compute_ews_map_cached(
        level, commodity, horizon_days, model_choice, _today().isoformat()
    )
    return {**result, "source": "live"}


@app.post("/api/predict")
def run_prediction(req: PredictRequest) -> Dict[str, Any]:
    """Recursive multi-step price forecast (max 7 days after today) + Early Warning System."""
    _refresh_if_bapanas_updated()
    if req.model_choice == "best" and _precomputed_is_fresh():
        cached = _PRECOMPUTED["predict"].get(
            _predict_key(req.provinsi, req.level_harga, req.komoditas)
        )
        if cached is not None:
            payload = _trim_predict_payload(cached, req.horizon_days)
            return {**payload, "source": "precomputed", "generated_at": _PRECOMPUTED["generated_at"]}

    try:
        out = _run_today_anchored_forecast(
            provinsi=req.provinsi,
            level_harga=req.level_harga,
            komoditas=req.komoditas,
            horizon_days=req.horizon_days,
            model_choice=req.model_choice,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Gagal menjalankan model: {exc}") from exc

    return {**_build_predict_payload(out), "source": "live"}


if __name__ == "__main__":
    # Railway injects PORT; locally this falls back to 8000
    uvicorn.run(
        app,
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8000")),
        log_level="info",
    )
