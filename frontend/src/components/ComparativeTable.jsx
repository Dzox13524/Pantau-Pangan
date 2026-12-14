import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Download, Search } from 'lucide-react';
import { formatPct, formatRupiah } from '../utils/format';

function MiniSparkline({ values }) {
  const validPoints = values
    .map((v, i) => (v !== null && v !== undefined ? { i, v } : null))
    .filter(Boolean);

  if (validPoints.length < 2) {
    return <span className="text-[11px] text-[#9CA3AF]">—</span>;
  }

  const width = 86;
  const height = 22;
  const pad = 2;
  const min = Math.min(...validPoints.map((p) => p.v));
  const max = Math.max(...validPoints.map((p) => p.v));
  const span = max - min || 1;
  const maxIdx = Math.max(values.length - 1, 1);

  const coords = validPoints.map((p) => {
    const x = pad + (p.i / maxIdx) * (width - pad * 2);
    const y = height - pad - ((p.v - min) / span) * (height - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const firstVal = validPoints[0].v;
  const lastVal = validPoints[validPoints.length - 1].v;
  const stroke =
    lastVal > firstVal ? '#C8321E' : lastVal < firstVal ? '#2F7D55' : '#64748B';

  const lastCoord = coords[coords.length - 1].split(',');

  return (
    <svg width={width} height={height} className="inline-block overflow-visible">
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
      <circle cx={lastCoord[0]} cy={lastCoord[1]} r="2.2" fill={stroke} />
    </svg>
  );
}

export default function ComparativeTable({
  rows,
  satuan,
  ewsData,
  selectedLevel,
  selectedCommodity,
  selectedDate,
  selectedProvince,
  onSelectProvince,
}) {
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState('harga');
  const [sortDir, setSortDir] = useState('desc');

  const toggleSort = (key) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'provinsi' ? 'asc' : 'desc');
    }
  };

  const enrichedRows = useMemo(() => {
    const ewsMap = ewsData?.byProvince || new Map();
    return rows.map((r) => {
      const ews = ewsMap.get(r.provinsi);
      return {
        ...r,
        pred7d: ews ? ews.max_pred_price : null,
        predDiffPct: ews ? ews.diff_pct : null,
        ewsStatus: ews ? ews.status : null,
      };
    });
  }, [rows, ewsData]);

  const filteredSorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? enrichedRows.filter((r) => r.provinsi.toLowerCase().includes(q))
      : enrichedRows;

    return [...list].sort((a, b) => {
      if (sortKey === 'provinsi') {
        return sortDir === 'asc'
          ? a.provinsi.localeCompare(b.provinsi, 'id')
          : b.provinsi.localeCompare(a.provinsi, 'id');
      }
      const va = a[sortKey];
      const vb = b[sortKey];
      if (va === null && vb === null) return a.provinsi.localeCompare(b.provinsi, 'id');
      if (va === null) return 1;
      if (vb === null) return -1;
      return sortDir === 'asc' ? va - vb : vb - va;
    });
  }, [enrichedRows, query, sortKey, sortDir]);

  const handleExportCsv = () => {
    const header = [
      'Tanggal',
      'Level Harga',
      'Komoditas',
      'Satuan',
      'Provinsi',
      'Harga',
      'Perubahan Harian (%)',
      'Selisih Nasional (%)',
      'Prediksi Puncak 7H',
      'Prediksi vs Baseline 30H (%)',
      'Status EWS 7H',
    ];
    const csvRows = [
      header.join(','),
      ...filteredSorted.map((r) =>
        [
          selectedDate,
          `"${selectedLevel}"`,
          `"${selectedCommodity}"`,
          `"${satuan}"`,
          `"${r.provinsi}"`,
          r.harga !== null ? r.harga : '',
          r.dailyPct !== null ? r.dailyPct.toFixed(2) : '',
          r.vsNationalPct !== null ? r.vsNationalPct.toFixed(2) : '',
          r.pred7d !== null ? r.pred7d : '',
          r.predDiffPct !== null ? r.predDiffPct.toFixed(2) : '',
          r.ewsStatus ? `"${r.ewsStatus}"` : '',
        ].join(',')
      ),
    ];
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `harga_${selectedCommodity.toLowerCase().replace(/\s+/g, '_')}_${selectedLevel.toLowerCase().replace(/\s+/g, '_')}_${selectedDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const renderSortIcon = (key) => {
    if (sortKey !== key) return <ArrowUpDown className="w-3 h-3 text-[#9CA3AF]" />;
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3 h-3 text-[#232C6B]" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#232C6B]" />
    );
  };

  return (
    <section className="card-surface overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[#DDE1EA] flex flex-wrap items-center justify-between gap-3 bg-white">
        <div>
          <h2 className="font-display text-lg font-bold text-[#141A33] tracking-[-0.015em]">
            Tabel perbandingan provinsi
          </h2>
          <p className="text-xs text-[#5B6280] mt-0.5">
            {selectedCommodity}, harga {selectedLevel.toLowerCase()} dalam {satuan}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex items-center">
            <Search className="w-3.5 h-3.5 text-[#9CA3AF] absolute left-2.5 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari provinsi"
              className="pl-8 pr-3 py-1.5 text-xs bg-[#F1F3F7] border border-[#C9CFDC] focus:bg-white focus:border-[#232C6B] rounded-md text-[#141A33] placeholder-[#9CA3AF] focus:outline-none w-48"
            />
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#232C6B] hover:bg-[#171E4D] rounded-md transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-[#DDE1EA] bg-[#F1F3F7] text-[11px] font-semibold text-[#6B7280]">
              <th className="py-3 pl-5 pr-3">
                <button
                  type="button"
                  onClick={() => toggleSort('provinsi')}
                  className="inline-flex items-center gap-1.5 hover:text-[#141A33] cursor-pointer"
                >
                  Provinsi {renderSortIcon('provinsi')}
                </button>
              </th>
              <th className="py-3 px-3 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('harga')}
                  className="inline-flex items-center gap-1.5 hover:text-[#141A33] cursor-pointer"
                >
                  Harga ({satuan}) {renderSortIcon('harga')}
                </button>
              </th>
              <th className="py-3 px-3 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('dailyPct')}
                  className="inline-flex items-center gap-1.5 hover:text-[#141A33] cursor-pointer"
                >
                  Harian {renderSortIcon('dailyPct')}
                </button>
              </th>
              <th className="py-3 px-3 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('vsNationalPct')}
                  className="inline-flex items-center gap-1.5 hover:text-[#141A33] cursor-pointer"
                >
                  Vs nasional {renderSortIcon('vsNationalPct')}
                </button>
              </th>
              <th className="py-3 px-3 text-right">
                <button
                  type="button"
                  onClick={() => toggleSort('pred7d')}
                  className="inline-flex items-center gap-1.5 hover:text-[#141A33] cursor-pointer"
                >
                  Perkiraan 7 hari {renderSortIcon('pred7d')}
                </button>
              </th>
              <th className="py-3 px-3 text-center">Status</th>
              <th className="py-3 pl-3 pr-5 text-right">7 hari terakhir</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E6E9F0] text-xs">
            {filteredSorted.map((row) => {
              const isSelected = row.provinsi === selectedProvince;
              const dailyBadge =
                row.dailyPct === null
                  ? 'text-[#9CA3AF]'
                  : row.dailyPct > 0.05
                  ? 'bg-[#FBEDEA] text-[#C8321E]'
                  : row.dailyPct < -0.05
                  ? 'bg-[#EAF4EE] text-[#2F7D55]'
                  : 'bg-[#F3F4F6] text-[#4B5563]';

              const vsBadge =
                row.vsNationalPct === null
                  ? 'text-[#9CA3AF]'
                  : row.vsNationalPct > 0.05
                  ? 'text-[#C8321E] bg-[#FBEDEA]'
                  : row.vsNationalPct < -0.05
                  ? 'text-[#2F7D55] bg-[#EAF4EE]'
                  : 'text-[#4B5563] bg-[#F3F4F6]';

              return (
                <tr
                  key={row.provinsi}
                  onClick={() => onSelectProvince(row.provinsi)}
                  className={`transition-colors cursor-pointer ${
                    isSelected ? 'bg-[#EAF4EE]/80' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <td className="py-2.5 pl-5 pr-3 font-medium text-[#141A33]">
                    <span className="inline-flex items-center gap-2">
                      {isSelected && <span className="h-2 w-2 rounded-full bg-[#232C6B]" />}
                      {row.provinsi}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right font-bold tabular-nums text-[#141A33]">
                    {row.harga !== null ? (
                      formatRupiah(row.harga)
                    ) : (
                      <span className="font-normal text-[#9CA3AF]">Belum melapor</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums">
                    {row.dailyPct !== null ? (
                      <span className="inline-flex items-center justify-end gap-1.5">
                        <span className={`px-2 py-0.5 rounded-md font-semibold text-[11px] ${dailyBadge}`}>
                          {formatPct(row.dailyPct)}
                        </span>
                        <span className="text-[11px] text-[#9CA3AF]">
                          ({row.dailyDiff >= 0 ? '+' : ''}
                          {formatRupiah(row.dailyDiff, false)})
                        </span>
                      </span>
                    ) : (
                      <span className="text-[#9CA3AF]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums">
                    {row.vsNationalPct !== null ? (
                      <span className={`inline-block px-2 py-0.5 rounded-md font-semibold text-[11px] ${vsBadge}`}>
                        {formatPct(row.vsNationalPct)}
                      </span>
                    ) : (
                      <span className="text-[#9CA3AF]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono-num">
                    {row.pred7d !== null ? (
                      <div>
                        <span className="font-semibold text-[#141A33]">
                          {formatRupiah(row.pred7d)}
                        </span>
                        <span className="ml-1.5 text-[10.5px] text-[#6B7280]">
                          ({formatPct(row.predDiffPct)})
                        </span>
                      </div>
                    ) : (
                      <span className="text-[#9CA3AF]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-center">
                    {row.ewsStatus ? (
                      <span
                        className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded border ${
                          row.ewsStatus === 'SIAGA LONJAKAN'
                            ? 'text-[#C8321E] bg-[#FBEDEA] border-[#F2C4BB]'
                            : row.ewsStatus === 'WASPADA'
                            ? 'text-[#B9770E] bg-[#FBF3E2] border-[#F0D9A6]'
                            : 'text-[#2F7D55] bg-[#EAF4EE] border-[#BFDCCB]'
                        }`}
                      >
                        {row.ewsStatus === 'SIAGA LONJAKAN' ? 'Siaga' : row.ewsStatus === 'WASPADA' ? 'Waspada' : 'Normal'}
                      </span>
                    ) : (
                      <span className="text-[#9CA3AF]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 pl-3 pr-5 text-right">
                    <MiniSparkline values={row.sparkline} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
