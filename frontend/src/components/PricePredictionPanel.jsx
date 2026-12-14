import React, { useEffect, useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatPct, formatRupiah, formatTanggalId } from '../utils/format';
import { apiUrl } from '../utils/api';

function ForecastTooltip({ active, payload, label, satuan }) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-white border border-[#C9CFDC] rounded-md px-3 py-2 text-xs shadow-sm">
      <div className="font-semibold text-[#6B7280] mb-1 font-mono-num">
        {formatTanggalId(label)}
      </div>
      {payload.map((entry) =>
        entry.value !== null && entry.value !== undefined ? (
          <div key={entry.dataKey} className="flex items-center justify-between gap-4 py-0.5">
            <span className="inline-flex items-center gap-1.5 text-[#374151]">
              <span
                className="w-2 h-2 rounded-full"
                style={{ backgroundColor: entry.color }}
              />
              {entry.name}
            </span>
            <span className="font-bold font-mono-num text-[#141A33]">
              {formatRupiah(entry.value)}
            </span>
          </div>
        ) : null
      )}
      <div className="text-[10px] text-[#9CA3AF] mt-1 font-mono-num">{satuan}</div>
    </div>
  );
}

export default function PricePredictionPanel({
  selectedLevel,
  selectedCommodity,
  selectedProvince,
  onSelectProvince,
}) {
  const [catalog, setCatalog] = useState([]);
  const [catalogError, setCatalogError] = useState(null);

  const [prediction, setPrediction] = useState(null);
  const [loading, setLoading] = useState(false);
  const [predError, setPredError] = useState(null);

  useEffect(() => {
    let active = true;
    fetch(apiUrl('/api/catalog'))
      .then((res) => {
        if (!res.ok) throw new Error('Server API prediksi belum aktif.');
        return res.json();
      })
      .then((data) => {
        if (!active) return;
        setCatalog(data.valid_series || []);
        setCatalogError(null);
      })
      .catch((err) => {
        if (active) setCatalogError(err.message);
      });
    return () => {
      active = false;
    };
  }, []);

  const availableProvinces = useMemo(() => {
    return Array.from(
      new Set(
        catalog
          .filter(
            (c) => c.level_harga === selectedLevel && c.komoditas === selectedCommodity
          )
          .map((c) => c.provinsi)
      )
    ).sort();
  }, [catalog, selectedLevel, selectedCommodity]);

  // Follow the selected province exactly. Only fall back to a default when nothing is selected.
  const selectedUnsupported =
    !!selectedProvince && catalog.length > 0 && !availableProvinces.includes(selectedProvince);
  const usingDefault = !selectedProvince;
  const activeProvince = useMemo(() => {
    if (!availableProvinces.length) return null;
    if (selectedProvince) {
      return availableProvinces.includes(selectedProvince) ? selectedProvince : null;
    }
    return availableProvinces.includes('DKI Jakarta')
      ? 'DKI Jakarta'
      : availableProvinces[0];
  }, [selectedProvince, availableProvinces]);

  useEffect(() => {
    if (!catalog.length || !selectedLevel || !selectedCommodity || !activeProvince) {
      setPrediction(null);
      setPredError(null);
      setLoading(false);
      return;
    }
    setPrediction(null);

    let active = true;
    setLoading(true);
    setPredError(null);

    fetch(apiUrl('/api/predict'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provinsi: activeProvince,
        level_harga: selectedLevel,
        komoditas: selectedCommodity,
        horizon_days: 7,
        model_choice: 'best',
      }),
    })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || 'Gagal menjalankan prediksi.');
        return data;
      })
      .then((data) => {
        if (active) setPrediction(data);
      })
      .catch((err) => {
        if (active) setPredError(err.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [catalog.length, activeProvince, selectedLevel, selectedCommodity]);

  const chartData = useMemo(() => {
    if (!prediction) return [];
    const hist = prediction.history || [];
    const fcast = prediction.forecast || [];

    const rows = hist.map((pt, idx) => ({
      tanggal: pt.tanggal,
      aktual: pt.harga,
      prediksi: idx === hist.length - 1 ? pt.harga : null,
    }));

    fcast.forEach((pt) => {
      rows.push({
        tanggal: pt.tanggal,
        aktual: null,
        prediksi: pt.prediksi_harga,
      });
    });
    return rows;
  }, [prediction]);

  const statusTone = useMemo(() => {
    const st = prediction?.status || 'NORMAL';
    if (st === 'SIAGA LONJAKAN') return 'text-[#C8321E] bg-[#FBEDEA] border-[#F2C4BB]';
    if (st === 'WASPADA') return 'text-[#B9770E] bg-[#FBF3E2] border-[#F0D9A6]';
    return 'text-[#2F7D55] bg-[#EAF4EE] border-[#BFDCCB]';
  }, [prediction]);

  return (
    <section className="card-surface overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[#DDE1EA] bg-white flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-2.5 flex-wrap">
          <h2 className="font-display text-lg font-bold text-[#141A33] tracking-[-0.015em]">
            Prediksi 7 hari ke depan di {selectedProvince || activeProvince || 'provinsi'}
          </h2>
          {usingDefault && activeProvince && (
            <span className="text-xs text-[#5B6280]">
              Contoh provinsi. Pilih provinsi di peta untuk mengganti.
            </span>
          )}
          {prediction && (
            <span className={`text-[10.5px] font-bold px-2 py-0.5 rounded border ${statusTone}`}>
              {prediction.status}
            </span>
          )}
          {loading && <span className="text-[11px] font-mono-num text-[#6B7280]">Memuat...</span>}
        </div>

        <div className={`items-center gap-3 text-[11px] text-[#6B7280] ${prediction ? 'flex' : 'hidden'}`}>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-[#232C6B] inline-block" /> Aktual
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0.5 border-t-2 border-dashed border-[#B9770E] inline-block" />{' '}
            Prediksi 7H
          </span>
        </div>
      </div>

      {catalogError && (
        <div className="p-5 text-xs text-[#C8321E]">{catalogError}</div>
      )}

      {!catalogError && availableProvinces.length === 0 && catalog.length > 0 && (
        <div className="p-5 text-xs text-[#6B7280]">
          Komoditas {selectedCommodity} ({selectedLevel}) tidak termasuk seri valid model prediksi.
        </div>
      )}

      {!catalogError && selectedUnsupported && availableProvinces.length > 0 && (
        <div className="p-5">
          <p className="text-sm text-[#141A33]">
            Model prediksi untuk {selectedCommodity} (harga {selectedLevel.toLowerCase()}) belum
            tersedia di {selectedProvince}, karena data historisnya belum cukup.
          </p>
          <p className="text-xs text-[#5B6280] mt-1">
            Pilih salah satu provinsi yang sudah punya model:
          </p>
          <div className="mt-3 flex flex-wrap gap-1.5">
            {availableProvinces.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onSelectProvince?.(p)}
                className="px-2.5 py-1 text-xs rounded-md bg-[#F1F3F7] ring-1 ring-[#DDE1EA] text-[#232C6B] hover:bg-[#EEF0FA] hover:ring-[#232C6B]/40 cursor-pointer"
              >
                {p}
              </button>
            ))}
          </div>
        </div>
      )}

      {predError && <div className="p-5 text-xs text-[#C8321E]">{predError}</div>}

      {prediction && !predError && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-[#E6E9F0] border-b border-[#DDE1EA] bg-[#F6F7FA]">
            <div className="px-5 py-3">
              <div className="text-[10.5px] font-medium text-[#6B7280]">
                Harga terakhir
              </div>
              <div className="mt-0.5 text-base font-bold font-mono-num text-[#141A33]">
                {formatRupiah(prediction.last_actual_price)}
              </div>
              <div className="text-[10.5px] font-mono-num text-[#6B7280]">
                {formatTanggalId(prediction.last_actual_date)}
              </div>
            </div>

            <div className="px-5 py-3">
              <div className="text-[10.5px] font-medium text-[#6B7280]">
                Rerata 30 hari
              </div>
              <div className="mt-0.5 text-base font-bold font-mono-num text-[#141A33]">
                {formatRupiah(prediction.baseline_30d)}
              </div>
              <div className="text-[10.5px] font-mono-num text-[#6B7280]">
                Rerata prediksi {formatRupiah(prediction.avg_pred_price)}
              </div>
            </div>

            <div className="px-5 py-3">
              <div className="text-[10.5px] font-medium text-[#6B7280]">
                Puncak 7 hari ke depan
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className="text-base font-bold font-mono-num text-[#141A33]">
                  {formatRupiah(prediction.max_pred_price)}
                </span>
                <span
                  className={`text-[11px] font-semibold font-mono-num ${
                    prediction.diff_pct > 5
                      ? 'text-[#C8321E]'
                      : prediction.diff_pct < -2
                      ? 'text-[#2F7D55]'
                      : 'text-[#6B7280]'
                  }`}
                >
                  {formatPct(prediction.diff_pct)}
                </span>
              </div>
              <div className="text-[10.5px] font-mono-num text-[#6B7280]">
                {formatTanggalId(prediction.peak_date)}
              </div>
            </div>
          </div>

          <div className="p-5">
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 8, right: 16, left: -4, bottom: 0 }}>
                  <CartesianGrid stroke="#E6E9F0" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="tanggal"
                    tickFormatter={(v) => formatTanggalId(v, true)}
                    tick={{ fontSize: 10, fill: '#6B7280' }}
                    axisLine={{ stroke: '#DDE1EA' }}
                    tickLine={false}
                    minTickGap={24}
                  />
                  <YAxis
                    domain={['auto', 'auto']}
                    tickFormatter={(v) => `${Math.round(v / 1000)}rb`}
                    tick={{ fontSize: 10, fill: '#6B7280' }}
                    axisLine={false}
                    tickLine={false}
                    width={48}
                  />
                  <Tooltip
                    content={<ForecastTooltip satuan={prediction.satuan} />}
                    cursor={{ stroke: '#9CA3AF', strokeWidth: 1, strokeDasharray: '3 3' }}
                  />
                  <ReferenceLine
                    y={prediction.baseline_30d}
                    stroke="#9CA3AF"
                    strokeDasharray="2 4"
                  />
                  <ReferenceLine
                    x={prediction.last_actual_date}
                    stroke="#9CA3AF"
                    strokeDasharray="3 3"
                  />
                  <Line
                    type="monotone"
                    dataKey="aktual"
                    name="Aktual"
                    stroke="#232C6B"
                    strokeWidth={2.2}
                    dot={false}
                    activeDot={{ r: 4, fill: '#232C6B', stroke: '#FFFFFF', strokeWidth: 2 }}
                    connectNulls
                  />
                  <Line
                    type="monotone"
                    dataKey="prediksi"
                    name="Prediksi 7H"
                    stroke="#B9770E"
                    strokeWidth={2.2}
                    strokeDasharray="5 4"
                    dot={{ r: 2.5, fill: '#B9770E' }}
                    activeDot={{ r: 4, fill: '#B9770E', stroke: '#FFFFFF', strokeWidth: 2 }}
                    connectNulls
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
