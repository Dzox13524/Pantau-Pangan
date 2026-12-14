"""Live Sync module for fetching latest daily prices from Bapanas Panel Harga API.

Fetches only missing dates after the local dataset's latest date up to today,
stores them in `website/data/live_bapanas_cache.parquet`, and merges them cleanly
with the base parquet history so both UI charts/map and ML forecasting use the
most recent published Bapanas prices.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
import json
from pathlib import Path
import threading
import time
from typing import Any, Dict, List, Optional

import pandas as pd
import requests
from requests.adapters import HTTPAdapter

API_URL = "https://api-panelhargav2.badanpangan.go.id/api/front/harga-peta-provinsi"

WEBSITE_ROOT = Path(__file__).resolve().parent
LIVE_DATA_DIR = WEBSITE_ROOT / "data"
LIVE_CACHE_PARQUET = LIVE_DATA_DIR / "live_bapanas_cache.parquet"
LIVE_STATUS_JSON = LIVE_DATA_DIR / "live_sync_status.json"

# Active commodities for the 2 trained levels (Produsen: 14, Konsumen: 27 -> 41 total)
LIVE_COMMODITY_CATALOG: List[Dict[str, Any]] = [
    # Level 1: Produsen (14)
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 2, "komoditas": "GKP Tingkat Petani", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 4, "komoditas": "GKG Tingkat Penggilingan", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 5, "komoditas": "Beras Medium Penggilingan", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 6, "komoditas": "Beras Premium Penggilingan", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 7, "komoditas": "Jagung Pipilan Kering", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 8, "komoditas": "Kedelai Biji Kering (Lokal)", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 9, "komoditas": "Bawang Merah", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 10, "komoditas": "Cabai Merah Keriting", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 11, "komoditas": "Cabai Rawit Merah", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 12, "komoditas": "Sapi (Hidup)", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 13, "komoditas": "Ayam Ras Pedaging (Hidup)", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 14, "komoditas": "Telur Ayam Ras", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 125, "komoditas": "Cabai Merah Besar", "satuan": "Rp/Kg"},
    {"level_harga_id": 1, "level_harga": "Produsen", "komoditas_id": 148, "komoditas": "Gula Konsumsi di Petani/Pabrik Gula", "satuan": "Rp/Kg"},
    # Level 3: Konsumen (27)
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 27, "komoditas": "Beras Premium", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 28, "komoditas": "Beras Medium", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 29, "komoditas": "Kedelai Biji Kering (Impor)", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 30, "komoditas": "Bawang Merah", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 31, "komoditas": "Bawang Putih Bonggol", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 32, "komoditas": "Cabai Merah Keriting", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 33, "komoditas": "Cabai Rawit Merah", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 34, "komoditas": "Daging Sapi Murni", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 35, "komoditas": "Daging Ayam Ras", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 36, "komoditas": "Telur Ayam Ras", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 37, "komoditas": "Gula Konsumsi", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 38, "komoditas": "Minyak Goreng Kemasan", "satuan": "Rp/Liter"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 40, "komoditas": "Tepung Terigu (Curah)", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 101, "komoditas": "Minyak Goreng Curah", "satuan": "Rp/Liter"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 102, "komoditas": "Jagung Tk Peternak", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 104, "komoditas": "Ikan Kembung", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 105, "komoditas": "Ikan Tongkol", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 106, "komoditas": "Ikan Bandeng", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 107, "komoditas": "Garam Konsumsi", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 108, "komoditas": "Tepung Terigu Kemasan", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 109, "komoditas": "Beras SPHP", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 126, "komoditas": "Cabai Merah Besar", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 127, "komoditas": "Minyakita", "satuan": "Rp/Liter"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 149, "komoditas": "Daging Kerbau Beku (Impor Luar Negeri)", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 152, "komoditas": "Daging Kerbau Segar (Lokal)", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 165, "komoditas": "Beras Medium Non SPHP", "satuan": "Rp/Kg"},
    {"level_harga_id": 3, "level_harga": "Konsumen", "komoditas_id": 166, "komoditas": "Beras Khusus (Lokal)", "satuan": "Rp/Kg"},
]

_thread_local = threading.local()
_sync_lock = threading.Lock()


def _get_session() -> requests.Session:
    sess = getattr(_thread_local, "session", None)
    if sess is None:
        sess = requests.Session()
        adapter = HTTPAdapter(pool_connections=8, pool_maxsize=8)
        sess.mount("https://", adapter)
        sess.mount("http://", adapter)
        sess.headers.update(
            {
                "Accept": "application/json",
                "User-Agent": "Mozilla/5.0 (compatible; PantauPanganLiveSync/1.0)",
            }
        )
        _thread_local.session = sess
    return sess


def _parse_price(raw_val: Any) -> Optional[float]:
    if raw_val in (None, "", "-"):
        return None
    try:
        val = float(raw_val)
        return val if val > 0 else None
    except (TypeError, ValueError):
        return None


def _fetch_commodity_day(
    target_date: date,
    meta: Dict[str, Any],
    timeout_sec: float = 12.0,
    max_retries: int = 2,
) -> List[Dict[str, Any]]:
    iso_date = target_date.strftime("%Y-%m-%d")
    dmy = target_date.strftime("%d/%m/%Y")
    params = {
        "level_harga_id": meta["level_harga_id"],
        "komoditas_id": meta["komoditas_id"],
        "period_date": f"{dmy} - {dmy}",
        "multi_status_map[0]": "",
        "multi_province_id[0]": "",
    }

    last_err: Optional[Exception] = None
    for attempt in range(max_retries + 1):
        try:
            sess = _get_session()
            resp = sess.get(API_URL, params=params, timeout=(6.0, timeout_sec))
            if resp.status_code in (429, 500, 502, 503, 504):
                raise requests.HTTPError(f"HTTP {resp.status_code}", response=resp)
            resp.raise_for_status()

            payload = resp.json()
            if payload.get("status") != "success":
                return []

            items = payload.get("data")
            if not isinstance(items, list):
                return []

            rows: List[Dict[str, Any]] = []
            for item in items:
                p_name = str(item.get("province_name", "")).strip()
                val = _parse_price(item.get("rata_rata_geometrik"))
                if p_name and val is not None:
                    rows.append(
                        {
                            "tanggal": iso_date,
                            "level_harga_id": int(meta["level_harga_id"]),
                            "level_harga": str(meta["level_harga"]),
                            "komoditas_id": int(meta["komoditas_id"]),
                            "komoditas": str(meta["komoditas"]),
                            "satuan": str(meta["satuan"]),
                            "provinsi": p_name,
                            "harga": float(val),
                        }
                    )
            return rows
        except Exception as exc:
            last_err = exc
            if attempt < max_retries:
                time.sleep(0.8 * (attempt + 1))

    raise RuntimeError(f"Gagal fetch {iso_date} komoditas_id={meta['komoditas_id']}: {last_err}")


def load_live_cache_df() -> pd.DataFrame:
    """Load locally cached live-fetched Bapanas rows (empty DataFrame if none)."""
    if not LIVE_CACHE_PARQUET.exists():
        return pd.DataFrame()
    try:
        df = pd.read_parquet(LIVE_CACHE_PARQUET)
        if df.empty:
            return pd.DataFrame()
        df["tanggal"] = pd.to_datetime(df["tanggal"])
        df["harga"] = pd.to_numeric(df["harga"], errors="coerce")
        df = df.dropna(subset=["tanggal", "harga"])
        return df[df["harga"] > 0].copy()
    except Exception:
        return pd.DataFrame()


def get_live_sync_status() -> Dict[str, Any]:
    """Return last saved live sync status metadata."""
    if LIVE_STATUS_JSON.exists():
        try:
            with open(LIVE_STATUS_JSON, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {
        "status": "idle",
        "synced_at": None,
        "base_max_date": None,
        "live_max_date": None,
        "effective_max_date": None,
        "new_rows_added": 0,
        "total_live_rows": 0,
        "days_checked": [],
        "failed_requests": 0,
        "message": "Belum pernah disinkronkan.",
    }


def _save_status(status_obj: Dict[str, Any]) -> None:
    LIVE_DATA_DIR.mkdir(parents=True, exist_ok=True)
    with open(LIVE_STATUS_JSON, "w", encoding="utf-8") as f:
        json.dump(status_obj, f, ensure_ascii=False, indent=2)


def sync_latest_bapanas(
    base_max_date: date,
    target_end_date: Optional[date] = None,
    max_days: int = 14,
    force_recheck_days: int = 2,
) -> Dict[str, Any]:
    """Fetch missing daily prices from Bapanas API from base_max_date+1 up to today.

    Re-checks the latest `force_recheck_days` days so partial intraday publications
    are updated when more provinces report prices.
    """
    if not _sync_lock.acquire(blocking=False):
        st = get_live_sync_status()
        st["message"] = "Sinkronisasi sedang berjalan di latar belakang."
        return st

    try:
        today = target_end_date or date.today()
        existing_df = load_live_cache_df()
        live_max_dt: Optional[date] = (
            existing_df["tanggal"].max().date() if not existing_df.empty else None
        )

        # Determine start date to fetch
        if live_max_dt is not None and live_max_dt >= base_max_date:
            # Re-check the last N days (e.g. yesterday & today) for newly published provinces
            start_dt = max(
                base_max_date + timedelta(days=1),
                live_max_dt - timedelta(days=max(force_recheck_days - 1, 0)),
            )
        else:
            start_dt = base_max_date + timedelta(days=1)

        # Cap range to avoid excessive API calls
        if (today - start_dt).days + 1 > max_days:
            start_dt = today - timedelta(days=max_days - 1)

        days_to_fetch: List[date] = []
        cur = start_dt
        while cur <= today:
            days_to_fetch.append(cur)
            cur += timedelta(days=1)

        if not days_to_fetch:
            eff_max = max(d for d in [base_max_date, live_max_dt] if d is not None)
            status_obj = {
                "status": "up_to_date",
                "synced_at": datetime.now().isoformat(timespec="seconds"),
                "base_max_date": base_max_date.isoformat(),
                "live_max_date": live_max_dt.isoformat() if live_max_dt else None,
                "effective_max_date": eff_max.isoformat(),
                "new_rows_added": 0,
                "total_live_rows": int(len(existing_df)),
                "days_checked": [],
                "failed_requests": 0,
                "message": f"Data sudah terbaru hingga {eff_max.isoformat()}.",
            }
            _save_status(status_obj)
            return status_obj

        tasks = [(d, meta) for d in days_to_fetch for meta in LIVE_COMMODITY_CATALOG]
        fetched_rows: List[Dict[str, Any]] = []
        failed_requests = 0

        with ThreadPoolExecutor(max_workers=8) as pool:
            futures = {
                pool.submit(_fetch_commodity_day, d, meta): (d, meta)
                for d, meta in tasks
            }
            for fut in as_completed(futures):
                try:
                    rows = fut.result()
                    if rows:
                        fetched_rows.extend(rows)
                except Exception:
                    failed_requests += 1

        prev_count = int(len(existing_df))
        if fetched_rows:
            new_df = pd.DataFrame(fetched_rows)
            new_df["tanggal"] = pd.to_datetime(new_df["tanggal"])
            new_df["level_harga_id"] = new_df["level_harga_id"].astype("int64")
            new_df["komoditas_id"] = new_df["komoditas_id"].astype("int64")
            new_df["harga"] = new_df["harga"].astype("float64")

            if not existing_df.empty:
                combined = pd.concat([existing_df, new_df], ignore_index=True)
            else:
                combined = new_df

            combined = (
                combined.drop_duplicates(
                    subset=["tanggal", "level_harga", "komoditas_id", "provinsi"],
                    keep="last",
                )
                .sort_values(["tanggal", "level_harga", "komoditas_id", "provinsi"])
                .reset_index(drop=True)
            )
            LIVE_DATA_DIR.mkdir(parents=True, exist_ok=True)
            combined.to_parquet(LIVE_CACHE_PARQUET, index=False)
            existing_df = combined

        new_live_max: Optional[date] = (
            existing_df["tanggal"].max().date() if not existing_df.empty else None
        )
        eff_max = max(d for d in [base_max_date, new_live_max] if d is not None)
        added_rows = max(0, int(len(existing_df)) - prev_count)

        if fetched_rows:
            msg = (
                f"Sinkronisasi selesai: {len(fetched_rows)} baris harga diambil dari API Bapanas "
                f"(data aktual terbaru: {eff_max.isoformat()})."
            )
            st_code = "synced"
        elif failed_requests == len(tasks):
            msg = "Gagal terhubung ke API Bapanas (jaringan/timeout). Menggunakan data lokal terakhir."
            st_code = "error"
        else:
            msg = (
                f"API Bapanas belum mempublikasikan data baru untuk "
                f"{', '.join(d.isoformat() for d in days_to_fetch)}. "
                f"Data aktual terbaru: {eff_max.isoformat()}."
            )
            st_code = "no_new_data"

        status_obj = {
            "status": st_code,
            "synced_at": datetime.now().isoformat(timespec="seconds"),
            "base_max_date": base_max_date.isoformat(),
            "live_max_date": new_live_max.isoformat() if new_live_max else None,
            "effective_max_date": eff_max.isoformat(),
            "new_rows_added": added_rows,
            "fetched_rows": len(fetched_rows),
            "total_live_rows": int(len(existing_df)),
            "days_checked": [d.isoformat() for d in days_to_fetch],
            "failed_requests": failed_requests,
            "message": msg,
        }
        _save_status(status_obj)
        return status_obj
    finally:
        _sync_lock.release()
