import { normalizeProvinceName } from './format';

export const ALL_PROVINCES_38 = [
  'Aceh',
  'Bali',
  'Banten',
  'Bengkulu',
  'D.I Yogyakarta',
  'DKI Jakarta',
  'Gorontalo',
  'Jambi',
  'Jawa Barat',
  'Jawa Tengah',
  'Jawa Timur',
  'Kalimantan Barat',
  'Kalimantan Selatan',
  'Kalimantan Tengah',
  'Kalimantan Timur',
  'Kalimantan Utara',
  'Kepulauan Bangka Belitung',
  'Kepulauan Riau',
  'Lampung',
  'Maluku',
  'Maluku Utara',
  'Nusa Tenggara Barat',
  'Nusa Tenggara Timur',
  'Papua',
  'Papua Barat',
  'Papua Barat Daya',
  'Papua Pegunungan',
  'Papua Selatan',
  'Papua Tengah',
  'Riau',
  'Sulawesi Barat',
  'Sulawesi Selatan',
  'Sulawesi Tengah',
  'Sulawesi Tenggara',
  'Sulawesi Utara',
  'Sumatera Barat',
  'Sumatera Selatan',
  'Sumatera Utara',
];

export const RANGE_OPTIONS = [
  { id: '30D', label: '30 Hari', days: 30 },
  { id: '90D', label: '90 Hari', days: 90 },
  { id: '1Y', label: '1 Tahun', days: 365 },
  { id: 'ALL', label: 'Semua', days: 9999 },
];

export function buildSingleCommodityIndex(meta, level, commodity, satuan, compactRows) {
  const lookup = new Map();
  for (let i = 0; i < compactRows.length; i++) {
    const [tanggal, rawProv, harga] = compactRows[i];
    const prov = normalizeProvinceName(rawProv);
    const key = `${level}|${commodity}|${tanggal}`;
    let provMap = lookup.get(key);
    if (!provMap) {
      provMap = new Map();
      lookup.set(key, provMap);
    }
    provMap.set(
      prov,
      harga === null || harga === undefined || Number.isNaN(Number(harga)) ? null : Number(harga)
    );
  }

  return {
    dates: meta.dates || [],
    levels: meta.levels || [],
    commodities: meta.commoditiesByLevel?.[level] || [{ name: commodity, satuan: satuan || 'Rp/Kg' }],
    commoditiesByLevel: meta.commoditiesByLevel || {},
    lookup,
  };
}

export function buildDataIndex(rawRows) {
  const datesSet = new Set();
  const levelsSet = new Set();
  const commoditiesMap = new Map();
  const commoditiesByLevelMap = new Map();
  const lookup = new Map();

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    const prov = normalizeProvinceName(r.provinsi);
    datesSet.add(r.tanggal);
    levelsSet.add(r.level_harga);
    if (!commoditiesMap.has(r.komoditas)) {
      commoditiesMap.set(r.komoditas, r.satuan || 'Rp/Kg');
    }
    let lvlComMap = commoditiesByLevelMap.get(r.level_harga);
    if (!lvlComMap) {
      lvlComMap = new Map();
      commoditiesByLevelMap.set(r.level_harga, lvlComMap);
    }
    if (!lvlComMap.has(r.komoditas)) {
      lvlComMap.set(r.komoditas, r.satuan || 'Rp/Kg');
    }
    const key = `${r.level_harga}|${r.komoditas}|${r.tanggal}`;
    let provMap = lookup.get(key);
    if (!provMap) {
      provMap = new Map();
      lookup.set(key, provMap);
    }
    provMap.set(prov, r.harga === null || r.harga === undefined || Number.isNaN(Number(r.harga)) ? null : Number(r.harga));
  }

  const dates = Array.from(datesSet).sort();
  const preferredOrder = ['Konsumen', 'Pedagang Grosir', 'Produsen'];
  const levels = preferredOrder.filter((l) => levelsSet.has(l));
  for (const l of levelsSet) {
    if (!levels.includes(l)) levels.push(l);
  }
  const commodities = Array.from(commoditiesMap.entries())
    .map(([name, satuan]) => ({ name, satuan }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const commoditiesByLevel = {};
  for (const [lvl, map] of commoditiesByLevelMap.entries()) {
    commoditiesByLevel[lvl] = Array.from(map.entries())
      .map(([name, satuan]) => ({ name, satuan }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  return { dates, levels, commodities, commoditiesByLevel, lookup };
}

export function getNationalAverage(index, level, commodity, date) {
  const provMap = index.lookup.get(`${level}|${commodity}|${date}`);
  if (!provMap) return null;
  let sum = 0;
  let count = 0;
  for (const val of provMap.values()) {
    if (val !== null) {
      sum += val;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

export function computeSnapshot(index, level, commodity, selectedDate, rangeId) {
  const dateIdx = index.dates.indexOf(selectedDate);
  const prevDate = dateIdx > 0 ? index.dates[dateIdx - 1] : null;
  const weekAgoDate = dateIdx >= 7 ? index.dates[dateIdx - 7] : prevDate;

  const currMap = index.lookup.get(`${level}|${commodity}|${selectedDate}`) || new Map();
  const prevMap = prevDate ? index.lookup.get(`${level}|${commodity}|${prevDate}`) || new Map() : new Map();

  let sum = 0;
  let validCount = 0;
  for (const p of ALL_PROVINCES_38) {
    const val = currMap.has(p) ? currMap.get(p) : null;
    if (val !== null) {
      sum += val;
      validCount += 1;
    }
  }
  const nationalAvg = validCount > 0 ? sum / validCount : null;
  const prevNationalAvg = prevDate ? getNationalAverage(index, level, commodity, prevDate) : null;
  const weekNationalAvg = weekAgoDate ? getNationalAverage(index, level, commodity, weekAgoDate) : null;

  const nationalDailyDiff =
    nationalAvg !== null && prevNationalAvg !== null ? nationalAvg - prevNationalAvg : null;
  const nationalDailyPct =
    nationalDailyDiff !== null && prevNationalAvg > 0 ? (nationalDailyDiff / prevNationalAvg) * 100 : null;
  const nationalWeeklyPct =
    nationalAvg !== null && weekNationalAvg !== null && weekNationalAvg > 0
      ? ((nationalAvg - weekNationalAvg) / weekNationalAvg) * 100
      : null;

  const sparkStartIdx = Math.max(0, dateIdx - 6);
  const sparkDates = index.dates.slice(sparkStartIdx, dateIdx + 1);

  const provinceRows = ALL_PROVINCES_38.map((prov) => {
    const harga = currMap.has(prov) ? currMap.get(prov) : null;
    const prevHarga = prevMap.has(prov) ? prevMap.get(prov) : null;
    const dailyDiff = harga !== null && prevHarga !== null ? harga - prevHarga : null;
    const dailyPct = dailyDiff !== null && prevHarga > 0 ? (dailyDiff / prevHarga) * 100 : null;
    const vsNationalDiff = harga !== null && nationalAvg !== null ? harga - nationalAvg : null;
    const vsNationalPct =
      vsNationalDiff !== null && nationalAvg > 0 ? (vsNationalDiff / nationalAvg) * 100 : null;

    const sparkline = sparkDates.map((d) => {
      const m = index.lookup.get(`${level}|${commodity}|${d}`);
      return m && m.has(prov) ? m.get(prov) : null;
    });

    return {
      provinsi: prov,
      harga,
      prevHarga,
      dailyDiff,
      dailyPct,
      vsNationalDiff,
      vsNationalPct,
      sparkline,
    };
  });

  const validRows = provinceRows.filter((r) => r.harga !== null).sort((a, b) => a.harga - b.harga);
  const lowest = validRows.length > 0 ? validRows[0] : null;
  const highest = validRows.length > 0 ? validRows[validRows.length - 1] : null;
  const top5Cheapest = validRows.slice(0, 5);
  const top5Expensive = validRows.slice(-5).reverse();

  const rangeConf = RANGE_OPTIONS.find((r) => r.id === rangeId) || RANGE_OPTIONS[2];
  const trendStartIdx = Math.max(0, dateIdx - rangeConf.days + 1);
  const trendDates = index.dates.slice(trendStartIdx, dateIdx + 1);

  const nationalTrend = trendDates.map((d) => ({
    tanggal: d,
    nasional: getNationalAverage(index, level, commodity, d),
  }));

  return {
    selectedDate,
    prevDate,
    nationalAvg,
    nationalDailyDiff,
    nationalDailyPct,
    nationalWeeklyPct,
    validCount,
    totalProvinces: ALL_PROVINCES_38.length,
    highest,
    lowest,
    top5Expensive,
    top5Cheapest,
    provinceRows,
    nationalTrend,
    trendDates,
  };
}

export function computeProvinceDetail(index, level, selectedCommodity, provinceName, selectedDate, trendDates) {
  const dateIdx = index.dates.indexOf(selectedDate);
  const prevDate = dateIdx > 0 ? index.dates[dateIdx - 1] : null;

  const trend = trendDates.map((d) => {
    const m = index.lookup.get(`${level}|${selectedCommodity}|${d}`);
    const val = m && m.has(provinceName) ? m.get(provinceName) : null;
    const nat = getNationalAverage(index, level, selectedCommodity, d);
    return {
      tanggal: d,
      provinsi: val,
      nasional: nat,
    };
  });

  const levelCommodities =
    (index.commoditiesByLevel && index.commoditiesByLevel[level]) || index.commodities;

  const allCommodities = levelCommodities.map((c) => {
    const currMap = index.lookup.get(`${level}|${c.name}|${selectedDate}`);
    const prevMap = prevDate ? index.lookup.get(`${level}|${c.name}|${prevDate}`) : null;
    const harga = currMap && currMap.has(provinceName) ? currMap.get(provinceName) : null;
    const prevHarga = prevMap && prevMap.has(provinceName) ? prevMap.get(provinceName) : null;
    const diff = harga !== null && prevHarga !== null ? harga - prevHarga : null;
    const pct = diff !== null && prevHarga > 0 ? (diff / prevHarga) * 100 : null;
    const nat = getNationalAverage(index, level, c.name, selectedDate);
    const vsNatPct = harga !== null && nat !== null && nat > 0 ? ((harga - nat) / nat) * 100 : null;
    return {
      komoditas: c.name,
      satuan: c.satuan,
      harga,
      diff,
      pct,
      vsNatPct,
    };
  });

  return { trend, allCommodities };
}
