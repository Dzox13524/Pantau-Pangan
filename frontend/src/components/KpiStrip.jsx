import React, { useMemo, useState } from 'react';
import { ChevronDown, TrendingDown, TrendingUp, Minus, X } from 'lucide-react';

const STATUS_GROUPS = [
  {
    key: 'SIAGA LONJAKAN',
    label: 'siaga',
    title: 'Siaga',
    countKey: 'siaga_count',
    chip: 'bg-[#C8321E] text-white font-semibold',
    dot: 'bg-[#C8321E]',
    note: 'Perkiraan puncak lebih dari 10% di atas rerata 30 hari.',
  },
  {
    key: 'WASPADA',
    label: 'waspada',
    title: 'Waspada',
    countKey: 'waspada_count',
    chip: 'bg-[#D9961A] text-[#232C6B] font-semibold',
    dot: 'bg-[#D9961A]',
    note: 'Perkiraan puncak 5–10% di atas rerata 30 hari.',
  },
  {
    key: 'NORMAL',
    label: 'normal',
    title: 'Normal',
    countKey: 'normal_count',
    chip: 'bg-white/12 text-white/85 font-medium',
    dot: 'bg-[#8FD6AE]',
    note: 'Perkiraan puncak kurang dari 5% di atas rerata 30 hari.',
  },
];
import { formatPct, formatRupiah, formatTanggalId } from '../utils/format';

function Delta({ pct, suffix }) {
  if (pct === null || pct === undefined) return null;
  const up = pct > 0.05;
  const down = pct < -0.05;
  const Icon = up ? TrendingUp : down ? TrendingDown : Minus;
  const tone = up ? 'text-[#FF9C86]' : down ? 'text-[#8FD6AE]' : 'text-white/70';
  return (
    <span className={`inline-flex items-center gap-1 tabular-nums ${tone}`}>
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      {formatPct(pct)} {suffix}
    </span>
  );
}

function ProvinceFact({ label, item, tone, onSelectProvince }) {
  return (
    <div className="py-4 sm:py-0 sm:px-6 first:pl-0">
      <div className="text-xs text-white/60">{label}</div>
      {item ? (
        <>
          <button
            type="button"
            onClick={() => onSelectProvince(item.provinsi)}
            className="mt-1 font-display text-lg font-semibold text-white hover:underline underline-offset-4 decoration-white/40 cursor-pointer text-left"
          >
            {item.provinsi}
          </button>
          <div className="mt-0.5 flex items-baseline gap-2 text-sm tabular-nums">
            <span className="text-white/90">Rp {formatRupiah(item.harga, false)}</span>
            {item.vsNationalPct !== null && item.vsNationalPct !== undefined && (
              <span className={tone}>{formatPct(item.vsNationalPct)} dari rata-rata</span>
            )}
          </div>
        </>
      ) : (
        <div className="mt-1 text-sm text-white/50">Belum ada laporan</div>
      )}
    </div>
  );
}

export default function KpiStrip({
  snapshot,
  satuan,
  ewsData,
  onSelectProvince,
  selectedCommodity,
  selectedLevel,
  selectedDate,
}) {
  const {
    nationalAvg,
    nationalDailyPct,
    nationalWeeklyPct,
    highest,
    lowest,
    validCount,
    totalProvinces,
  } = snapshot;

  const unitShort = satuan.replace(/^Rp\s*\/?\s*/i, '');
  const summary = ewsData?.summary;
  const hasEws = summary && summary.total_valid > 0;
  const [openStatus, setOpenStatus] = useState(null);

  const openGroup = STATUS_GROUPS.find((g) => g.key === openStatus) || null;
  const openList = useMemo(() => {
    if (!openGroup || !ewsData?.byProvince) return [];
    return Array.from(ewsData.byProvince.values())
      .filter((p) =>
        openGroup.key === 'NORMAL'
          ? p.status !== 'SIAGA LONJAKAN' && p.status !== 'WASPADA'
          : p.status === openGroup.key
      )
      .sort((a, b) => (b.diff_pct ?? -Infinity) - (a.diff_pct ?? -Infinity));
  }, [openGroup, ewsData]);

  return (
    <section aria-label="Ringkasan harga" className="band-reveal max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-8 pb-24">
      <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-5">
        <div className="min-w-0">
          <p className="text-sm text-white/65">
            Harga {selectedLevel.toLowerCase()} pada {formatTanggalId(selectedDate)}
          </p>
          <h1 className="mt-1 font-display font-extrabold tracking-[-0.035em] leading-[0.95] text-white text-[clamp(2.4rem,6vw,4.75rem)]">
            {selectedCommodity}
          </h1>
        </div>

        <div className="text-left sm:text-right">
          <div className="text-sm text-white/65">Rata-rata nasional</div>
          <div className="mt-1 flex items-baseline gap-2 sm:justify-end">
            <span className="font-display text-[clamp(2rem,4vw,3.25rem)] font-bold tracking-[-0.03em] tabular-nums leading-none text-[#F2C46B]">
              Rp {formatRupiah(nationalAvg, false)}
            </span>
            <span className="text-sm text-white/60">/{unitShort}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm sm:justify-end">
            <Delta pct={nationalDailyPct} suffix="dari kemarin" />
            <Delta pct={nationalWeeklyPct} suffix="dalam 7 hari" />
          </div>
        </div>
      </div>

      <div className="mt-8 pt-5 border-t border-white/15 grid grid-cols-1 sm:grid-cols-3 sm:divide-x divide-y sm:divide-y-0 divide-white/15">
        <ProvinceFact
          label="Termahal"
          item={highest}
          tone="text-[#FF9C86]"
          onSelectProvince={onSelectProvince}
        />
        <ProvinceFact
          label="Termurah"
          item={lowest}
          tone="text-[#8FD6AE]"
          onSelectProvince={onSelectProvince}
        />

        <div className="py-4 sm:py-0 sm:px-6">
          <div className="text-xs text-white/60">
            {hasEws ? 'Peringatan dini 7 hari ke depan' : 'Provinsi yang melapor'}
          </div>
          {hasEws ? (
            <>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                {STATUS_GROUPS.map((g) => {
                  const active = openStatus === g.key;
                  return (
                    <button
                      key={g.key}
                      type="button"
                      onClick={() => setOpenStatus(active ? null : g.key)}
                      aria-expanded={active}
                      aria-controls="ews-province-list"
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-sm tabular-nums cursor-pointer transition-shadow ${g.chip} ${
                        active ? 'ring-2 ring-white ring-offset-2 ring-offset-[#232C6B]' : 'hover:ring-1 hover:ring-white/60'
                      }`}
                    >
                      {summary[g.countKey]} {g.label}
                      <ChevronDown
                        className={`w-3.5 h-3.5 transition-transform ${active ? 'rotate-180' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                  );
                })}
              </div>
              {summary.top_alert_province && (
                <div className="mt-1.5 text-sm text-white/75">
                  Lonjakan terbesar di{' '}
                  <button
                    type="button"
                    onClick={() => onSelectProvince(summary.top_alert_province)}
                    className="font-semibold text-white hover:underline underline-offset-4 cursor-pointer"
                  >
                    {summary.top_alert_province}
                  </button>{' '}
                  <span className="tabular-nums text-[#FF9C86]">
                    ({formatPct(summary.top_alert_diff_pct)})
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="mt-1 font-display text-lg font-semibold text-white tabular-nums">
              {validCount} dari {totalProvinces} provinsi
            </div>
          )}
        </div>
      </div>

      {hasEws && openGroup && (
        <div
          id="ews-province-list"
          className="mt-5 rounded-xl bg-white/6 ring-1 ring-white/15 p-4 sm:p-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full ${openGroup.dot}`} aria-hidden="true" />
                {openGroup.title}: {openList.length} provinsi
              </h2>
              <p className="text-xs text-white/60 mt-0.5">
                {openGroup.note} Klik provinsi untuk melihat rinciannya.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpenStatus(null)}
              aria-label="Tutup daftar"
              className="inline-flex items-center gap-1 text-xs text-white/70 hover:text-white cursor-pointer"
            >
              <X className="w-3.5 h-3.5" /> Tutup
            </button>
          </div>

          {openList.length === 0 ? (
            <p className="mt-3 text-sm text-white/70">Tidak ada provinsi dengan status ini.</p>
          ) : (
            <ul className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-x-6">
              {openList.map((p) => (
                <li key={p.provinsi} className="border-t border-white/10">
                  <button
                    type="button"
                    onClick={() => onSelectProvince(p.provinsi)}
                    className="w-full flex items-baseline justify-between gap-3 py-2 text-left text-sm hover:bg-white/5 rounded cursor-pointer"
                  >
                    <span className="text-white truncate">{p.provinsi}</span>
                    <span className="shrink-0 tabular-nums">
                      <span className="text-white/70 text-xs mr-2">
                        Rp {formatRupiah(p.max_pred_price, false)}
                      </span>
                      <span
                        className={
                          p.diff_pct > 0.05
                            ? 'text-[#FF9C86]'
                            : p.diff_pct < -0.05
                            ? 'text-[#8FD6AE]'
                            : 'text-white/70'
                        }
                      >
                        {formatPct(p.diff_pct)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
