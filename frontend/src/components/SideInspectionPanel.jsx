import React, { useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ArrowLeft } from 'lucide-react';
import { formatPct, formatRupiah, formatTanggalId } from '../utils/format';

function TrendTooltip({ active, payload, label, satuan }) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-xs shadow-md">
      <div className="font-semibold text-[#6B7280] mb-1 tabular-nums">{formatTanggalId(label)}</div>
      {payload.map((entry) => (
        <div key={entry.dataKey} className="flex items-center justify-between gap-4 py-0.5">
          <span className="inline-flex items-center gap-1.5 text-[#374151]">
            <span
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: entry.color }}
            />
            {entry.name}
          </span>
          <span className="font-bold tabular-nums text-[#141A33]">
            {entry.value !== null && entry.value !== undefined
              ? `${formatRupiah(entry.value)}`
              : '—'}
          </span>
        </div>
      ))}
      <div className="text-[10px] text-[#9CA3AF] mt-1 font-mono-num">{satuan}</div>
    </div>
  );
}

export default function SideInspectionPanel({
  snapshot,
  satuan,
  ewsData,
  selectedCommodity,
  selectedLevel,
  selectedProvince,
  provinceDetail,
  onSelectProvince,
  onSelectCommodity,
}) {
  const [rankTab, setRankTab] = useState('expensive');

  if (selectedProvince && provinceDetail) {
    const currRow = snapshot.provinceRows.find((r) => r.provinsi === selectedProvince);
    const ewsInfo = ewsData?.byProvince?.get(selectedProvince);
    const { trend, allCommodities } = provinceDetail;

    const vsColor =
      currRow?.vsNationalPct > 0.05
        ? 'text-[#C8321E]'
        : currRow?.vsNationalPct < -0.05
        ? 'text-[#2F7D55]'
        : 'text-[#6B7280]';

    return (
      <aside className="card-surface flex flex-col overflow-hidden h-full">
        <div className="px-4 py-3.5 border-b border-[#DDE1EA] bg-white">
          <button
            type="button"
            onClick={() => onSelectProvince(null)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#6B7280] hover:text-[#141A33] mb-2 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Kembali ke ringkasan nasional
          </button>

          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-xl font-bold text-[#141A33] tracking-[-0.015em]">
                {selectedProvince}
              </h2>
              <p className="text-[11.5px] text-[#6B7280] mt-0.5">
                {selectedCommodity}, harga {selectedLevel.toLowerCase()}
              </p>
            </div>
            <div className="text-right">
              <div className="text-base font-bold font-mono-num text-[#141A33]">
                {currRow?.harga !== null ? formatRupiah(currRow.harga) : '—'}
              </div>
              {currRow?.vsNationalPct !== null && (
                <div className={`text-[11px] font-semibold font-mono-num mt-0.5 ${vsColor}`}>
                  {formatPct(currRow.vsNationalPct)} vs nasional
                </div>
              )}
            </div>
          </div>

          {ewsInfo && (
            <div className="mt-2.5 pt-2.5 border-t border-[#E6E9F0] flex items-center justify-between text-[11px]">
              <span className="text-[#6B7280]">
                Prediksi 7H:{' '}
                <strong className="font-mono-num text-[#141A33]">
                  {formatRupiah(ewsInfo.max_pred_price)}
                </strong>{' '}
                <span className="font-mono-num text-[#6B7280]">
                  ({formatPct(ewsInfo.diff_pct)})
                </span>
              </span>
              <span
                className={`font-bold px-1.5 py-0.5 rounded border text-[10px] ${
                  ewsInfo.status === 'SIAGA LONJAKAN'
                    ? 'text-[#C8321E] bg-[#FBEDEA] border-[#F2C4BB]'
                    : ewsInfo.status === 'WASPADA'
                    ? 'text-[#B9770E] bg-[#FBF3E2] border-[#F0D9A6]'
                    : 'text-[#2F7D55] bg-[#EAF4EE] border-[#BFDCCB]'
                }`}
              >
                {ewsInfo.status}
              </span>
            </div>
          )}
        </div>

        <div className="p-4 border-b border-[#DDE1EA]">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-display text-sm font-bold text-[#141A33]">
              Tren provinsi dibanding nasional
            </h3>
            <div className="flex items-center gap-3 text-[10.5px] text-[#6B7280]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 bg-[#232C6B] inline-block rounded" /> Provinsi
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-0.5 border-t-2 border-dashed border-[#94A3B8] inline-block" /> Nasional
              </span>
            </div>
          </div>

          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={trend} margin={{ top: 6, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid stroke="#F1F5F9" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="tanggal"
                  tickFormatter={(v) => formatTanggalId(v, true)}
                  tick={{ fontSize: 10, fill: '#64748B' }}
                  axisLine={{ stroke: '#E2E8F0' }}
                  tickLine={false}
                  minTickGap={22}
                />
                <YAxis
                  domain={['auto', 'auto']}
                  tickFormatter={(v) => `${Math.round(v / 1000)}rb`}
                  tick={{ fontSize: 10, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                  width={48}
                />
                <Tooltip
                  content={<TrendTooltip satuan={satuan} />}
                  cursor={{ stroke: '#94A3B8', strokeWidth: 1, strokeDasharray: '3 3' }}
                />
                <Line
                  type="monotone"
                  dataKey="nasional"
                  name="Rata-rata Nasional"
                  stroke="#94A3B8"
                  strokeWidth={1.6}
                  strokeDasharray="4 4"
                  dot={false}
                  connectNulls
                />
                <Line
                  type="monotone"
                  dataKey="provinsi"
                  name={selectedProvince}
                  stroke="#232C6B"
                  strokeWidth={2.2}
                  dot={false}
                  activeDot={{ r: 4, fill: '#232C6B', stroke: '#FFFFFF', strokeWidth: 2 }}
                  connectNulls
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="p-4 flex-1 flex flex-col min-h-0">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-display text-sm font-bold text-[#141A33]">
              Komoditas lain di {selectedProvince}
            </h3>
            <span className="text-[10px] text-[#6B7280]">Klik untuk ganti</span>
          </div>
          <div className="divide-y divide-[#F1F5F9] overflow-y-auto max-h-[225px] pr-1">
            {allCommodities.map((c) => {
              const isCurrent = c.komoditas === selectedCommodity;
              const dColor =
                c.pct === null
                  ? 'text-[#9CA3AF]'
                  : c.pct > 0.05
                  ? 'text-[#C8321E]'
                  : c.pct < -0.05
                  ? 'text-[#2F7D55]'
                  : 'text-[#6B7280]';

              return (
                <button
                  key={c.komoditas}
                  type="button"
                  onClick={() => onSelectCommodity(c.komoditas)}
                  className={`w-full py-2 px-2.5 rounded-lg flex items-center justify-between text-left transition-colors cursor-pointer ${
                    isCurrent ? 'bg-[#EAF4EE]' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="min-w-0 pr-2">
                    <div
                      className={`text-xs truncate ${
                        isCurrent ? 'font-bold text-[#232C6B]' : 'font-medium text-[#141A33]'
                      }`}
                    >
                      {c.komoditas}
                    </div>
                    <div className="text-[10px] text-[#9CA3AF] font-mono-num">{c.satuan}</div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-bold tabular-nums text-[#141A33]">
                      {c.harga !== null ? formatRupiah(c.harga) : '—'}
                    </div>
                    <div className={`text-[10.5px] font-semibold font-mono-num ${dColor}`}>
                      {c.pct !== null ? formatPct(c.pct) : '—'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </aside>
    );
  }

  const list = rankTab === 'expensive' ? snapshot.top5Expensive : snapshot.top5Cheapest;
  const maxBarVal = snapshot.highest?.harga || 1;

  return (
    <aside className="card-surface flex flex-col overflow-hidden h-full">
      <div className="px-4 py-3 border-b border-[#DDE1EA] flex items-center justify-between gap-2 bg-white">
        <h2 className="font-display text-lg font-bold text-[#141A33] tracking-[-0.015em]">
          Peringkat provinsi
        </h2>
        <div className="inline-flex bg-[#E9ECF2] p-0.5 rounded-md border border-[#DDE1EA]">
          <button
            type="button"
            onClick={() => setRankTab('expensive')}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
              rankTab === 'expensive'
                ? 'bg-[#141A33] text-white'
                : 'text-[#6B7280] hover:text-[#141A33]'
            }`}
          >
            Termahal
          </button>
          <button
            type="button"
            onClick={() => setRankTab('cheapest')}
            className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
              rankTab === 'cheapest'
                ? 'bg-[#141A33] text-white'
                : 'text-[#6B7280] hover:text-[#141A33]'
            }`}
          >
            Termurah
          </button>
        </div>
      </div>

      <div className="p-4 border-b border-[#DDE1EA] space-y-2.5">
        {list.map((item, idx) => {
          const widthPct = Math.max(14, Math.round((item.harga / maxBarVal) * 100));
          const barColor = rankTab === 'expensive' ? '#C8321E' : '#232C6B';

          return (
            <button
              key={item.provinsi}
              type="button"
              onClick={() => onSelectProvince(item.provinsi)}
              className="w-full text-left group p-1.5 -mx-1.5 rounded-md hover:bg-[#F1F3F7] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs mb-1 gap-2">
                <span className="font-medium text-[#141A33] group-hover:text-[#232C6B] truncate flex items-center gap-2">
                  <span className="font-mono-num text-[11px] text-[#9CA3AF] w-4 shrink-0">
                    {idx + 1}.
                  </span>
                  <span className="truncate">{item.provinsi}</span>
                </span>
                <span className="font-bold font-mono-num text-[#141A33] shrink-0">
                  {formatRupiah(item.harga)}
                </span>
              </div>
              <div className="h-1 w-full bg-[#E6E9F0] rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{ width: `${widthPct}%`, backgroundColor: barColor }}
                />
              </div>
            </button>
          );
        })}
      </div>

      <div className="p-4 flex-1 flex flex-col">
        <div className="flex items-center justify-between mb-2">
          <div>
            <h3 className="font-display text-sm font-bold text-[#141A33]">Tren nasional</h3>
            <p className="text-[11px] text-[#6B7280] mt-0.5">
              {selectedCommodity} ({satuan})
            </p>
          </div>
          <span className="font-mono-num text-[11px] text-[#6B7280]">
            {snapshot.nationalTrend.length} hari
          </span>
        </div>

        <div className="h-48 w-full mt-auto">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={snapshot.nationalTrend}
              margin={{ top: 8, right: 8, left: -12, bottom: 0 }}
            >
              <defs>
                <linearGradient id="nationalTrendFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#232C6B" stopOpacity={0.18} />
                  <stop offset="100%" stopColor="#232C6B" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#F1F5F9" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="tanggal"
                tickFormatter={(v) => formatTanggalId(v, true)}
                tick={{ fontSize: 10, fill: '#64748B' }}
                axisLine={{ stroke: '#E2E8F0' }}
                tickLine={false}
                minTickGap={22}
              />
              <YAxis
                domain={['auto', 'auto']}
                tickFormatter={(v) => `${Math.round(v / 1000)}rb`}
                tick={{ fontSize: 10, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
                width={48}
              />
              <Tooltip
                content={<TrendTooltip satuan={satuan} />}
                cursor={{ stroke: '#94A3B8', strokeWidth: 1, strokeDasharray: '3 3' }}
              />
              <Area
                type="monotone"
                dataKey="nasional"
                name="Rata-rata Nasional"
                stroke="#232C6B"
                strokeWidth={2.2}
                fill="url(#nationalTrendFill)"
                dot={false}
                activeDot={{ r: 4, fill: '#232C6B', stroke: '#FFFFFF', strokeWidth: 2 }}
                connectNulls
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </aside>
  );
}
