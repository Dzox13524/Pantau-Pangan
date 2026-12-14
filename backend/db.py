"""Database layer, same 3-table layout as Prediksi_Harga_Bapanas/app.py.

- actual_prices  : real daily prices synced from the Bapanas API (kept ACTUAL_RETENTION_DAYS days)
- forecast_daily : H+1..H+7 forecast rows written by the daily job (kept for accuracy monitoring)
- ews_summary    : latest early-warning status per series (what the dashboard reads)

DATABASE_URL points to PostgreSQL on Railway; without it a local SQLite file is used.
"""

from __future__ import annotations

from datetime import datetime
import os
from pathlib import Path
from zoneinfo import ZoneInfo

from sqlalchemy import (
    Column,
    Date,
    DateTime,
    Float,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    create_engine,
)
from sqlalchemy.orm import declarative_base, sessionmaker

WIB = ZoneInfo(os.getenv("APP_TIMEZONE", "Asia/Jakarta"))
BACKEND_ROOT = Path(__file__).resolve().parent


def _now_wib_naive() -> datetime:
    return datetime.now(WIB).replace(tzinfo=None)


def _resolve_database_url() -> str:
    raw = os.getenv("DATABASE_URL", "").strip()
    if not raw:
        return f"sqlite:///{(BACKEND_ROOT / 'data' / 'pantau_pangan.db').as_posix()}"
    # Railway / Heroku sometimes hand out the postgres:// prefix
    if raw.startswith("postgres://"):
        return raw.replace("postgres://", "postgresql+psycopg2://", 1)
    if raw.startswith("postgresql://") and "+psycopg2" not in raw:
        return raw.replace("postgresql://", "postgresql+psycopg2://", 1)
    return raw


DATABASE_URL = _resolve_database_url()
if DATABASE_URL.startswith("sqlite"):
    (BACKEND_ROOT / "data").mkdir(parents=True, exist_ok=True)
_connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, pool_pre_ping=True, connect_args=_connect_args)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
Base = declarative_base()


class ActualPrice(Base):
    """Table 1: real daily Bapanas prices (never mixed with predictions)."""

    __tablename__ = "actual_prices"

    id = Column(Integer, primary_key=True, autoincrement=True)
    tanggal = Column(Date, nullable=False, index=True)
    provinsi = Column(String(80), nullable=False)
    level_harga = Column(String(32), nullable=False)
    komoditas_id = Column(Integer, nullable=False)
    komoditas = Column(String(120), nullable=False)
    satuan = Column(String(24), nullable=False)
    harga = Column(Float, nullable=False)
    updated_at = Column(DateTime, default=_now_wib_naive)

    __table_args__ = (
        UniqueConstraint("tanggal", "provinsi", "komoditas_id", name="uq_actual_date_prov_kid"),
        Index("ix_actual_prov_kid_date", "provinsi", "komoditas_id", "tanggal"),
    )


class ForecastDaily(Base):
    """Table 2: daily H+1..H+7 model output (for charts and later accuracy checks)."""

    __tablename__ = "forecast_daily"

    id = Column(Integer, primary_key=True, autoincrement=True)
    run_date = Column(Date, nullable=False, index=True)
    target_date = Column(Date, nullable=False, index=True)
    horizon_hari = Column(Integer, nullable=False)
    provinsi = Column(String(80), nullable=False)
    level_harga = Column(String(32), nullable=False)
    komoditas_id = Column(Integer, nullable=False)
    komoditas = Column(String(120), nullable=False)
    satuan = Column(String(24), nullable=False)
    model_used = Column(String(32), nullable=False)
    prediksi_harga = Column(Float, nullable=False)
    perubahan_vs_baseline_rp = Column(Float, nullable=False)
    perubahan_vs_baseline_pct = Column(Float, nullable=False)
    created_at = Column(DateTime, default=_now_wib_naive)

    __table_args__ = (
        UniqueConstraint(
            "run_date", "target_date", "provinsi", "komoditas_id", name="uq_forecast_run_tgt_prov_kid"
        ),
        Index("ix_forecast_prov_kid_run", "provinsi", "komoditas_id", "run_date"),
    )


class EwsSummary(Base):
    """Table 3: latest early-warning status per series (keeps the dashboard fast)."""

    __tablename__ = "ews_summary"

    id = Column(Integer, primary_key=True, autoincrement=True)
    provinsi = Column(String(80), nullable=False)
    level_harga = Column(String(32), nullable=False)
    komoditas_id = Column(Integer, nullable=False)
    komoditas = Column(String(120), nullable=False)
    satuan = Column(String(24), nullable=False)
    model_used = Column(String(32), nullable=False)
    run_date = Column(Date, nullable=False, index=True)
    last_actual_date = Column(Date, nullable=False)
    last_actual_price = Column(Float, nullable=False)
    baseline_30d = Column(Float, nullable=False)
    avg_pred_price = Column(Float, nullable=False)
    max_pred_price = Column(Float, nullable=False)
    peak_date = Column(Date, nullable=False)
    diff_rp = Column(Float, nullable=False)
    diff_pct = Column(Float, nullable=False, index=True)
    status = Column(String(32), nullable=False, index=True)
    rekomendasi_json = Column(Text, nullable=False)
    updated_at = Column(DateTime, default=_now_wib_naive)

    __table_args__ = (UniqueConstraint("provinsi", "komoditas_id", name="uq_ews_prov_kid"),)


def init_db() -> None:
    Base.metadata.create_all(bind=engine)


def database_kind() -> str:
    return "postgresql" if DATABASE_URL.startswith("postgresql") else "sqlite"
