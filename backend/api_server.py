"""FastAPI backend for Pantau Pangan Indonesia powered by Prediksi_Harga_Bapanas models."""

from __future__ import annotations

from datetime import date, timedelta
from functools import lru_cache
import sys
import threading
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

import numpy as np
import pandas as pd
import uvicorn
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import os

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
from live_sync import (
    LIVE_CACHE_PARQUET,
    get_live_sync_status,
    load_live_cache_df,
    sync_latest_bapanas,
)

_BASE_LOAD_HISTORY_TABLE = _bapanas_forecaster._load_history_table


@lru_cache(maxsize=1)
def _load_history_table() -> pd.DataFrame:
    """Load base 60-day history merged with live-synced Bapanas API prices."""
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


def _run_background_startup_sync() -> None:
    try:
        base_max = _get_base_max_date()
        sync_latest_bapanas(base_max_date=base_max)
        _refresh_if_bapanas_updated()
    except Exception:
        pass


@app.on_event("startup")
def _startup_live_sync() -> None:
    threading.Thread(target=_run_background_startup_sync, daemon=True).start()


@app.get("/api/sync-status")
def api_sync_status() -> Dict[str, Any]:
    """Return latest Bapanas live sync status and effective data cutoff date."""
    _refresh_if_bapanas_updated()
    st = get_live_sync_status()
    df = _load_full_cleaned_df()
    st["effective_max_date"] = str(df["tanggal_str"].max()) if not df.empty else st.get("effective_max_date")
    return st


@app.post("/api/sync-latest")
def api_sync_latest() -> Dict[str, Any]:
    """Trigger on-demand live sync from Bapanas Panel Harga API up to today."""
    base_max = _get_base_max_date()
    result = sync_latest_bapanas(base_max_date=base_max)
    _clear_all_caches()
    _refresh_if_bapanas_updated()
    return result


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
    """Run recursive forecast anchored to max `horizon_days` (1-7) after today."""
    today = date.today()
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


@lru_cache(maxsize=64)
def _compute_ews_map_cached(
    level: str, commodity: str, horizon_days: int, model_choice: str, today_iso: str
) -> Dict[str, Any]:
    """Compute 7-day forecast & EWS status for all valid provinces of (level, commodity)."""
    catalog = _load_catalog()
    provinces = sorted(
        {
            item["provinsi"]
            for item in catalog.get("valid_series", [])
            if item["level_harga"] == level and item["komoditas"] == commodity
        }
    )

    items: List[Dict[str, Any]] = []
    siaga_count = 0
    waspada_count = 0
    normal_count = 0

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

        st = out["status"]
        if st == "SIAGA LONJAKAN":
            siaga_count += 1
        elif st == "WASPADA":
            waspada_count += 1
        else:
            normal_count += 1

        items.append(
            {
                "provinsi": prov,
                "last_actual_date": out["raw"]["last_actual_date"],
                "last_actual_price": out["raw"]["last_actual_price"],
                "baseline_30d": out["baseline_30d"],
                "avg_pred_price": out["avg_pred_price"],
                "max_pred_price": out["max_pred_price"],
                "peak_date": out["peak_date"],
                "diff_rp": out["diff_rp"],
                "diff_pct": out["diff_pct"],
                "status": st,
                "model_used": out["raw"]["model_used"],
            }
        )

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


@app.get("/api/ews-map")
def get_ews_map(
    level: str = Query(..., min_length=1),
    commodity: str = Query(..., min_length=1),
    horizon_days: int = Query(default=7, ge=1, le=7),
    model_choice: Literal["best", "LightGBM", "XGBoost"] = "best",
) -> Dict[str, Any]:
    """Return 7-day forecast & EWS status across all valid provinces for Map, KPI, and Table."""
    _refresh_if_bapanas_updated()
    return _compute_ews_map_cached(
        level, commodity, horizon_days, model_choice, date.today().isoformat()
    )


@app.post("/api/predict")
def run_prediction(req: PredictRequest) -> Dict[str, Any]:
    """Run recursive multi-step price forecast (max 7 days after today) + Early Warning System."""
    _refresh_if_bapanas_updated()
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

    forecast_records = fcast_df.to_dict(orient="records")
    reg = _load_registry()
    lvl_meta = reg.get("levels", {}).get(res["level_harga"], {})

    return {
        "provinsi": res["provinsi"],
        "level_harga": res["level_harga"],
        "komoditas_id": res["komoditas_id"],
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


if __name__ == "__main__":
    # Railway injects PORT; locally this falls back to 8000
    uvicorn.run(
        app,
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8000")),
        log_level="info",
    )
