import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { formatPct, formatRupiah, formatTanggalId, normalizeProvinceName } from '../utils/format';

function createNoDataPattern() {
  const canvas = document.createElement('canvas');
  canvas.width = 10;
  canvas.height = 10;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#E5E7EB';
  ctx.fillRect(0, 0, 10, 10);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(0, 10);
  ctx.lineTo(10, 0);
  ctx.moveTo(-2, 2);
  ctx.lineTo(2, -2);
  ctx.moveTo(8, 12);
  ctx.lineTo(12, 8);
  ctx.stroke();
  return canvas;
}

function getFeatureCenter(feature) {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;

  const scan = (coords) => {
    if (typeof coords[0] === 'number') {
      const [lon, lat] = coords;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      return;
    }
    for (let i = 0; i < coords.length; i++) scan(coords[i]);
  };

  if (feature?.geometry?.coordinates) {
    scan(feature.geometry.coordinates);
  }
  if (!Number.isFinite(minLon)) return [118.1, -2.5];
  return [(minLon + maxLon) / 2, (minLat + maxLat) / 2];
}

// Early-warning levels, from calm to alarming. Siaga/Normal follow the backend status;
// Waspada is split by how close the forecast peak is to the 10% Siaga threshold.
const EWS_LEVELS = [
  { id: 'normal', label: 'Normal (di bawah 5%)', color: '#B7E0C4' },
  { id: 'waspada', label: 'Waspada (5–7,5%)', color: '#F2CC47' },
  { id: 'waspada-tinggi', label: 'Waspada tinggi (7,5–10%)', color: '#E8743B' },
  { id: 'siaga', label: 'Siaga (di atas 10%)', color: '#C8321E' },
];

function ewsLevelOf(ews) {
  if (ews.status === 'SIAGA LONJAKAN') return EWS_LEVELS[3];
  if (ews.status === 'WASPADA') {
    return ews.diff_pct >= 7.5 ? EWS_LEVELS[2] : EWS_LEVELS[1];
  }
  return EWS_LEVELS[0];
}

const CHOROPLETH_COLORS =['#F5EFDF', '#F0D08A', '#E0973A', '#C8321E', '#7A1B12'];

export default function IndonesiaMapPanel({
  geoJson,
  snapshot,
  satuan,
  ewsData,
  selectedCommodity,
  selectedLevel,
  selectedProvince,
  onSelectProvince,
  dates,
  selectedDate,
  onSelectDate,
}) {
  const containerRef = useRef(null);
  const chartRef = useRef(null);
  const patternRef = useRef(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [mapMode, setMapMode] = useState('actual'); // 'actual' | 'ews'

  const normalizedGeo = useMemo(() => {
    if (!geoJson) return null;
    const centers = new Map();
    const features = geoJson.features.map((f) => {
      const stdName = normalizeProvinceName(f.properties?.PROVINSI || f.properties?.name);
      centers.set(stdName, getFeatureCenter(f));
      return {
        ...f,
        properties: {
          ...f.properties,
          name: stdName,
        },
      };
    });
    return {
      geo: { ...geoJson, features },
      centers,
    };
  }, [geoJson]);

  useEffect(() => {
    if (!normalizedGeo || !containerRef.current) return;

    if (!echarts.getMap('indonesia38')) {
      echarts.registerMap('indonesia38', normalizedGeo.geo);
    }

    if (!patternRef.current) {
      patternRef.current = createNoDataPattern();
    }

    const chart = echarts.init(containerRef.current, null, { renderer: 'canvas' });
    chartRef.current = chart;

    const handleClick = (params) => {
      if (params?.name) {
        onSelectProvince((prev) => (prev === params.name ? null : params.name));
      }
    };
    chart.on('click', handleClick);

    const observer = new ResizeObserver(() => {
      chart.resize();
    });
    observer.observe(containerRef.current);

    return () => {
      chart.off('click', handleClick);
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
    };
  }, [normalizedGeo, onSelectProvince]);

  const { minPrice, maxPrice, midPrice } = useMemo(() => {
    const vals = snapshot.provinceRows.map((r) => r.harga).filter((v) => v !== null);
    if (vals.length === 0) return { minPrice: 0, maxPrice: 1, midPrice: 0.5 };
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    return {
      minPrice: min,
      maxPrice: max === min ? min + 100 : max,
      midPrice: (min + max) / 2,
    };
  }, [snapshot.provinceRows]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !normalizedGeo) return;

    const unitShort = satuan.replace(/^Rp\s*\/?\s*/i, '');
    const rowByProv = new Map(snapshot.provinceRows.map((r) => [r.provinsi, r]));
    const ewsMap = ewsData?.byProvince || new Map();

    const seriesData = snapshot.provinceRows.map((r) => {
      const isSelected = selectedProvince === r.provinsi;

      if (mapMode === 'ews') {
        const ews = ewsMap.get(r.provinsi);
        if (!ews) {
          return {
            name: r.provinsi,
            value: NaN,
            itemStyle: {
              areaColor: { image: patternRef.current, repeat: 'repeat' },
              borderColor: isSelected ? '#141A33' : '#FFFFFF',
              borderWidth: isSelected ? 2 : 0.8,
            },
          };
        }
        const ewsColor = ewsLevelOf(ews).color;
        return {
          name: r.provinsi,
          value: ews.max_pred_price,
          itemStyle: {
            areaColor: ewsColor,
            borderColor: isSelected ? '#141A33' : '#FFFFFF',
            borderWidth: isSelected ? 2.2 : 0.85,
          },
        };
      }

      const item = {
        name: r.provinsi,
        value: r.harga !== null ? r.harga : NaN,
      };
      if (r.harga === null) {
        item.itemStyle = {
          areaColor: {
            image: patternRef.current,
            repeat: 'repeat',
          },
          borderColor: isSelected ? '#141A33' : '#FFFFFF',
          borderWidth: isSelected ? 2 : 0.8,
        };
      } else if (isSelected) {
        item.itemStyle = {
          borderColor: '#141A33',
          borderWidth: 2.2,
        };
      }
      return item;
    });

    const option = {
      animationDurationUpdate: 280,
      tooltip: {
        trigger: 'item',
        confine: true,
        backgroundColor: '#FFFFFF',
        borderColor: '#E2E8F0',
        borderWidth: 1,
        padding: [11, 13],
        extraCssText:
          'border-radius: 10px; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.10); min-width: 230px;',
        textStyle: {
          color: '#141A33',
          fontFamily: "'IBM Plex Sans', sans-serif",
          fontSize: 12,
        },
        formatter: (params) => {
          if (mapMode === 'ews') {
            const ews = ewsMap.get(params.name);
            if (!ews) {
              return `
                <div style="font-weight:700;font-size:13px;color:#141A33;margin-bottom:4px;">${params.name}</div>
                <div style="font-size:11.5px;color:#6B7280;">Tidak termasuk seri valid prediksi 7 hari</div>
              `;
            }
            const stBg =
              ews.status === 'SIAGA LONJAKAN'
                ? '#FBEDEA'
                : ews.status === 'WASPADA'
                ? '#FBF3E2'
                : '#EAF4EE';
            const stColor =
              ews.status === 'SIAGA LONJAKAN'
                ? '#C8321E'
                : ews.status === 'WASPADA'
                ? '#B9770E'
                : '#2F7D55';
            return `
              <div style="font-weight:700;font-size:13px;color:#141A33;margin-bottom:4px;">${ews.provinsi}</div>
              <div style="display:inline-block;font-size:10.5px;font-weight:700;color:${stColor};background:${stBg};padding:2px 7px;border-radius:4px;margin-bottom:6px;">
                <span style="display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px;background:${ewsLevelOf(ews).color};"></span>${ewsLevelOf(ews).label.split(' (')[0]}
              </div>
              <div style="font-size:16px;font-weight:700;color:#141A33;font-variant-numeric:tabular-nums;margin-bottom:4px;">
                ${formatRupiah(ews.max_pred_price)} <span style="font-size:11px;font-weight:500;color:#6B7280;">puncak 7H</span>
              </div>
              <div style="font-size:11px;color:#4B5563;font-variant-numeric:tabular-nums;">
                ${formatPct(ews.diff_pct)} dari rerata 30 hari, puncak ${formatTanggalId(ews.peak_date, true)}
              </div>
            `;
          }

          const row = rowByProv.get(params.name);
          if (!row || row.harga === null) {
            return `
              <div style="font-weight:700;font-size:13px;color:#141A33;margin-bottom:4px;">${params.name}</div>
              <div style="font-size:11.5px;color:#6B7280;">Data belum tersedia pada tanggal ini</div>
            `;
          }

          const vsText =
            row.vsNationalPct !== null
              ? `${formatPct(row.vsNationalPct)} ${row.vsNationalPct >= 0 ? 'di atas' : 'di bawah'} nasional`
              : '—';
          const vsBg =
            row.vsNationalPct !== null && row.vsNationalPct > 0.05
              ? '#FBEDEA'
              : row.vsNationalPct !== null && row.vsNationalPct < -0.05
              ? '#EAF4EE'
              : '#F3F4F6';
          const vsColor =
            row.vsNationalPct !== null && row.vsNationalPct > 0.05
              ? '#C8321E'
              : row.vsNationalPct !== null && row.vsNationalPct < -0.05
              ? '#2F7D55'
              : '#4B5563';

          let dailyHtml = '<span style="color:#9CA3AF;">Stabil vs kemarin</span>';
          if (row.dailyDiff !== null && row.dailyPct !== null) {
            const arrow = row.dailyDiff > 0 ? '▲' : row.dailyDiff < 0 ? '▼' : '•';
            const dColor = row.dailyDiff > 0 ? '#C8321E' : row.dailyDiff < 0 ? '#2F7D55' : '#6B7280';
            dailyHtml = `<span style="color:${dColor};font-weight:600;font-variant-numeric:tabular-nums;">${arrow} Rp ${formatRupiah(
              Math.abs(row.dailyDiff),
              false
            )} (${formatPct(row.dailyPct)})</span>`;
          }

          return `
            <div style="font-weight:700;font-size:13px;color:#141A33;margin-bottom:6px;">
              ${row.provinsi}
            </div>
            <div style="font-size:17px;font-weight:700;color:#141A33;font-variant-numeric:tabular-nums;margin-bottom:7px;">
              ${formatRupiah(row.harga)} <span style="font-size:11px;font-weight:500;color:#6B7280;">/ ${unitShort}</span>
            </div>
            <div style="display:inline-block;font-size:11px;font-weight:600;color:${vsColor};background:${vsBg};padding:2px 7px;border-radius:5px;font-variant-numeric:tabular-nums;margin-bottom:6px;">
              ${vsText}
            </div>
            <div style="font-size:11.5px;border-top:1px solid #F1F5F9;padding-top:6px;margin-top:4px;display:flex;justify-content:space-between;gap:10px;">
              <span style="color:#6B7280;">Perubahan harian</span>
              ${dailyHtml}
            </div>
          `;
        },
      },
      visualMap:
        mapMode === 'actual'
          ? {
              show: false,
              min: minPrice,
              max: maxPrice,
              inRange: {
                color: CHOROPLETH_COLORS,
              },
            }
          : undefined, // no visualMap in EWS mode, otherwise it overrides each province's status color
      series: [
        {
          id: 'indonesia-choropleth',
          name: selectedCommodity,
          type: 'map',
          map: 'indonesia38',
          roam: true,
          aspectScale: 1.0,
          layoutCenter: ['50%', '46%'],
          layoutSize: '96%',
          scaleLimit: { min: 0.85, max: 8 },
          selectedMode: false,
          itemStyle: {
            borderColor: '#FFFFFF',
            borderWidth: 0.85,
            areaColor: '#E5E7EB',
          },
          emphasis: {
            label: { show: false },
            itemStyle: {
              borderColor: '#141A33',
              borderWidth: 1.8,
              areaColor: null,
            },
          },
          data: seriesData,
        },
      ],
    };

    chart.setOption(option, { notMerge: true });
  }, [normalizedGeo, snapshot.provinceRows, minPrice, maxPrice, satuan, selectedCommodity, selectedProvince, mapMode, ewsData]);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !normalizedGeo) return;
    if (selectedProvince && normalizedGeo.centers.has(selectedProvince)) {
      const center = normalizedGeo.centers.get(selectedProvince);
      chart.setOption({
        series: [
          {
            id: 'indonesia-choropleth',
            center,
            zoom: 3.1,
          },
        ],
      });
    } else if (!selectedProvince) {
      chart.setOption({
        series: [
          {
            id: 'indonesia-choropleth',
            center: null,
            zoom: 1,
          },
        ],
      });
    }
  }, [selectedProvince, normalizedGeo]);

  useEffect(() => {
    if (!isPlaying || dates.length <= 1) return;
    const timer = setInterval(() => {
      onSelectDate((curr) => {
        const idx = dates.indexOf(curr);
        if (idx === -1 || idx >= dates.length - 1) {
          setIsPlaying(false);
          return dates[dates.length - 1];
        }
        return dates[idx + 1];
      });
    }, 650);
    return () => clearInterval(timer);
  }, [isPlaying, dates, onSelectDate]);

  const handleResetView = () => {
    onSelectProvince(null);
    const chart = chartRef.current;
    if (!chart) return;
    chart.setOption({
      series: [{ id: 'indonesia-choropleth', center: null, zoom: 1 }],
    });
  };

  const dateIndex = Math.max(0, dates.indexOf(selectedDate));
  const availableYears = useMemo(() => {
    const yrs = new Set();
    for (let i = 0; i < dates.length; i++) {
      yrs.add(dates[i].slice(0, 4));
    }
    return Array.from(yrs).sort();
  }, [dates]);

  const activeYear = selectedDate ? selectedDate.slice(0, 4) : '';
  const handleJumpYear = (yr) => {
    setIsPlaying(false);
    // Jump to the latest available date in that year (or first date for earliest year if preferred)
    let target = dates.find((d) => d.startsWith(`${yr}-`));
    for (let i = dates.length - 1; i >= 0; i--) {
      if (dates[i].startsWith(`${yr}-`)) {
        target = dates[i];
        break;
      }
    }
    if (target) onSelectDate(target);
  };

  return (
    <div className="card-surface flex flex-col overflow-hidden h-full">
      <div className="px-4 py-3 border-b border-[#DDE1EA] flex flex-wrap items-center justify-between gap-2 bg-white">
        <div className="min-w-0">
          <h2 className="font-display text-lg font-bold text-[#141A33] tracking-[-0.015em]">
            {mapMode === 'ews' ? 'Perkiraan lonjakan per provinsi' : 'Harga per provinsi'}
          </h2>
          <p className="text-xs text-[#5B6280] mt-0.5">
            {selectedProvince
              ? `Diperbesar ke ${selectedProvince}. Klik lagi untuk kembali.`
              : 'Klik provinsi untuk melihat rinciannya.'}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center bg-[#E9ECF2] p-0.5 rounded-md border border-[#DDE1EA]">
            <button
              type="button"
              onClick={() => setMapMode('actual')}
              className={`px-2 py-1 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
                mapMode === 'actual'
                  ? 'bg-[#141A33] text-white'
                  : 'text-[#4B5563] hover:text-[#141A33]'
              }`}
            >
              Aktual
            </button>
            <button
              type="button"
              onClick={() => {
                setIsPlaying(false);
                setMapMode('ews');
              }}
              className={`px-2 py-1 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
                mapMode === 'ews'
                  ? 'bg-[#232C6B] text-white'
                  : 'text-[#4B5563] hover:text-[#141A33]'
              }`}
            >
              Perkiraan 7 hari
            </button>
          </div>

          <button
            type="button"
            onClick={handleResetView}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium bg-white border border-[#C9CFDC] hover:bg-[#F1F3F7] rounded-md text-[#374151] transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </button>
        </div>
      </div>

      <div
        className="relative flex-1 min-h-[380px] sm:min-h-[450px]"
        style={{ backgroundColor: '#E9ECF2' }}
      >
        {!geoJson && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-[#6B7280]">
            Memuat peta 38 provinsi...
          </div>
        )}
        <div ref={containerRef} className="w-full h-full min-h-[380px] sm:min-h-[450px]" />

        <div className="absolute left-3.5 bottom-3.5 bg-white/95 border border-[#DDE1EA] rounded-md px-3 py-2 pointer-events-none">
          {mapMode === 'ews' ? (
            <div className="space-y-1 text-[10.5px] text-[#374151]">
              <div className="text-[10px] font-semibold text-[#6B7280] mb-1">
                Status 7 hari ke depan
              </div>
              {EWS_LEVELS.map((lvl) => (
                <div key={lvl.id} className="flex items-center gap-1.5">
                  <span
                    className="w-3 h-2.5 rounded-xs border border-black/10"
                    style={{ backgroundColor: lvl.color }}
                  />
                  <span>{lvl.label}</span>
                </div>
              ))}
              <div className="pt-1 mt-1 border-t border-[#E6E9F0] text-[10px] text-[#6B7280]">
                Persen = perkiraan puncak dibanding rerata 30 hari
              </div>
            </div>
          ) : (
            <>
              <div className="text-[10px] font-medium text-[#6B7280] mb-1">
                Skala ({satuan})
              </div>
              <div
                className="h-2 w-40 rounded-xs border border-black/5"
                style={{
                  background: `linear-gradient(90deg, ${CHOROPLETH_COLORS.join(', ')})`,
                }}
              />
              <div className="flex items-center justify-between text-[10px] font-mono-num text-[#374151] mt-1 w-40">
                <span>{formatRupiah(minPrice, false)}</span>
                <span>{formatRupiah(midPrice, false)}</span>
                <span>{formatRupiah(maxPrice, false)}</span>
              </div>
              <div className="mt-1.5 pt-1.5 border-t border-[#E6E9F0] flex items-center gap-1.5 text-[10px] text-[#6B7280]">
                <span
                  className="inline-block w-3 h-2 rounded-xs border border-[#CBD5E1]"
                  style={{
                    background:
                      'repeating-linear-gradient(-45deg, #E5E7EB, #E5E7EB 2px, #CBD5E1 2px, #CBD5E1 3px)',
                  }}
                />
                <span>Belum melapor</span>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="px-4 py-3 border-t border-[#DDE1EA] bg-[#F1F3F7] flex items-center gap-3">
        <button
          type="button"
          onClick={() => {
            if (!isPlaying && dateIndex >= dates.length - 1) {
              onSelectDate(dates[0]);
            }
            setIsPlaying((p) => !p);
          }}
          title={isPlaying ? 'Jeda' : 'Putar linimasa'}
          className={`inline-flex items-center justify-center w-8 h-8 rounded-full border transition-colors shrink-0 cursor-pointer ${
            isPlaying
              ? 'bg-[#232C6B] border-[#232C6B] text-white'
              : 'bg-white border-[#C9CFDC] text-[#141A33] hover:bg-[#232C6B] hover:border-[#232C6B] hover:text-white'
          }`}
        >
          {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ml-0.5" />}
        </button>

        <div className="flex-1 flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1">
              {availableYears.map((yr) => (
                <button
                  key={yr}
                  type="button"
                  onClick={() => handleJumpYear(yr)}
                  className={`px-2 py-0.5 rounded font-mono-num text-[10.5px] font-semibold transition cursor-pointer ${
                    activeYear === yr
                      ? 'bg-[#232C6B] text-white'
                      : 'bg-white border border-[#C9CFDC] text-[#4B5563] hover:text-[#141A33]'
                  }`}
                >
                  {yr}
                </button>
              ))}
            </div>
            <span className="font-mono-num font-semibold text-[#141A33] tabular-nums">
              {formatTanggalId(selectedDate)}
            </span>
            <span className="text-[#6B7280] font-mono-num hidden sm:inline">
              {formatTanggalId(dates[0], true)} — {formatTanggalId(dates[dates.length - 1], true)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(0, dates.length - 1)}
            value={dateIndex}
            onChange={(e) => {
              setIsPlaying(false);
              onSelectDate(dates[Number(e.target.value)]);
            }}
            aria-label="Timeline tanggal"
            className="w-full timeline-slider"
          />
        </div>
      </div>
    </div>
  );
}
