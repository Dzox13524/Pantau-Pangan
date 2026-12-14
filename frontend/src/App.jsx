import React, { useEffect, useMemo, useRef, useState } from 'react';
import TopNavControlBar from './components/TopNavControlBar';
import KpiStrip from './components/KpiStrip';
import IndonesiaMapPanel from './components/IndonesiaMapPanel';
import SideInspectionPanel from './components/SideInspectionPanel';
import ComparativeTable from './components/ComparativeTable';
import PricePredictionPanel from './components/PricePredictionPanel';
import {
  buildSingleCommodityIndex,
  computeProvinceDetail,
  computeSnapshot,
} from './utils/dataEngine';
import { formatTanggalId } from './utils/format';
import Logo from './components/Logo';
import { apiUrl } from './utils/api';

export default function App() {
  const [meta, setMeta] = useState(null);
  const [geoJson, setGeoJson] = useState(null);
  const [dataIndex, setDataIndex] = useState(null);
  const [provinceCommodities, setProvinceCommodities] = useState(null);
  const [ewsData, setEwsData] = useState(null);
  const [error, setError] = useState(null);
  const [loadingSeries, setLoadingSeries] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const [syncVersion, setSyncVersion] = useState(0);

  const [selectedLevel, setSelectedLevel] = useState('Konsumen');
  const [selectedCommodity, setSelectedCommodity] = useState('Cabai Rawit Merah');
  const [selectedDate, setSelectedDate] = useState('');
  const [rangeId, setRangeId] = useState('ALL');
  const [selectedProvince, setSelectedProvince] = useState(null);

  const seriesCacheRef = useRef(new Map());
  const ewsCacheRef = useRef(new Map());

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch(apiUrl('/api/meta')).then((r) => {
        if (!r.ok) throw new Error('Server API belum aktif (/api/meta).');
        return r.json();
      }),
      fetch('/geo/indonesia-38-provinces.geojson').then((r) => {
        if (!r.ok) throw new Error('Gagal memuat GeoJSON peta Indonesia.');
        return r.json();
      }),
    ])
      .then(([metaRes, geo]) => {
        if (!active) return;
        setMeta(metaRes);
        setGeoJson(geo);
        if (metaRes.dates?.length > 0) {
          setSelectedDate(metaRes.dates[metaRes.dates.length - 1]);
        }
        const defaultLevel = metaRes.levels?.includes('Konsumen')
          ? 'Konsumen'
          : metaRes.levels?.[0] || 'Konsumen';
        setSelectedLevel(defaultLevel);
        const lvlComs = metaRes.commoditiesByLevel?.[defaultLevel] || [];
        if (lvlComs.length > 0) {
          const preferred = lvlComs.find((c) => c.name === 'Cabai Rawit Merah') || lvlComs[0];
          setSelectedCommodity(preferred.name);
        }
      })
      .catch((err) => {
        if (active) setError(err.message);
      });

    return () => {
      active = false;
    };
  }, []);

  const levelCommodities = useMemo(() => {
    if (!meta) return [];
    return meta.commoditiesByLevel?.[selectedLevel] || [];
  }, [meta, selectedLevel]);

  useEffect(() => {
    if (!levelCommodities.length) return;
    if (!levelCommodities.some((c) => c.name === selectedCommodity)) {
      setSelectedCommodity(levelCommodities[0].name);
    }
  }, [levelCommodities, selectedCommodity]);

  useEffect(() => {
    if (!meta || !selectedLevel || !selectedCommodity) return;
    const validForLevel = (meta.commoditiesByLevel?.[selectedLevel] || []).some(
      (c) => c.name === selectedCommodity
    );
    if (!validForLevel) return;

    const cacheKey = `${selectedLevel}|${selectedCommodity}`;
    const cached = seriesCacheRef.current.get(cacheKey);
    if (cached) {
      setDataIndex(cached);
      return;
    }

    let active = true;
    setLoadingSeries(true);
    const params = new URLSearchParams({
      level: selectedLevel,
      commodity: selectedCommodity,
    });
    fetch(apiUrl(`/api/commodity-data?${params.toString()}`))
      .then((r) => {
        if (!r.ok) throw new Error('Gagal memuat data historis komoditas.');
        return r.json();
      })
      .then((payload) => {
        if (!active) return;
        const idx = buildSingleCommodityIndex(
          meta,
          selectedLevel,
          selectedCommodity,
          payload.satuan,
          payload.rows || []
        );
        seriesCacheRef.current.set(cacheKey, idx);
        setDataIndex(idx);
      })
      .catch((err) => {
        if (active) setError(err.message);
      })
      .finally(() => {
        if (active) setLoadingSeries(false);
      });

    return () => {
      active = false;
    };
  }, [meta, selectedLevel, selectedCommodity]);

  // Fetch 7-day EWS & forecast across all valid provinces for (selectedLevel, selectedCommodity)
  useEffect(() => {
    if (!meta || !selectedLevel || !selectedCommodity) return;
    const cacheKey = `${selectedLevel}|${selectedCommodity}`;
    const cached = ewsCacheRef.current.get(cacheKey);
    if (cached) {
      setEwsData(cached);
      return;
    }

    let active = true;
    const params = new URLSearchParams({
      level: selectedLevel,
      commodity: selectedCommodity,
      horizon_days: '7',
    });
    fetch(apiUrl(`/api/ews-map?${params.toString()}`))
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (!active || !payload) return;
        const byProvince = new Map(
          (payload.provinces || []).map((item) => [item.provinsi, item])
        );
        const normalized = {
          summary: payload.summary || null,
          referenceToday: payload.reference_today || '',
          horizonDays: payload.horizon_days || 7,
          byProvince,
        };
        ewsCacheRef.current.set(cacheKey, normalized);
        setEwsData(normalized);
      })
      .catch(() => {
        if (active) setEwsData(null);
      });

    return () => {
      active = false;
    };
  }, [meta, selectedLevel, selectedCommodity]);

  useEffect(() => {
    if (!selectedProvince || !selectedLevel || !selectedDate) {
      setProvinceCommodities(null);
      return;
    }
    let active = true;
    const params = new URLSearchParams({
      level: selectedLevel,
      province: selectedProvince,
      date: selectedDate,
    });
    fetch(apiUrl(`/api/province-commodities?${params.toString()}`))
      .then((r) => (r.ok ? r.json() : { items: [] }))
      .then((res) => {
        if (active) setProvinceCommodities(res.items || []);
      })
      .catch(() => {
        if (active) setProvinceCommodities([]);
      });
    return () => {
      active = false;
    };
  }, [selectedProvince, selectedLevel, selectedDate]);

  const satuan = useMemo(() => {
    return levelCommodities.find((c) => c.name === selectedCommodity)?.satuan || 'Rp/Kg';
  }, [levelCommodities, selectedCommodity]);

  const snapshot = useMemo(() => {
    if (!dataIndex || !selectedDate) return null;
    return computeSnapshot(dataIndex, selectedLevel, selectedCommodity, selectedDate, rangeId);
  }, [dataIndex, selectedLevel, selectedCommodity, selectedDate, rangeId]);

  const provinceDetail = useMemo(() => {
    if (!dataIndex || !snapshot || !selectedProvince) return null;
    const baseDetail = computeProvinceDetail(
      dataIndex,
      selectedLevel,
      selectedCommodity,
      selectedProvince,
      selectedDate,
      snapshot.trendDates
    );
    return {
      trend: baseDetail.trend,
      allCommodities: provinceCommodities || baseDetail.allCommodities,
    };
  }, [
    dataIndex,
    snapshot,
    selectedLevel,
    selectedCommodity,
    selectedProvince,
    selectedDate,
    provinceCommodities,
  ]);

  const handleLiveSync = async () => {
    if (syncing) return;
    setSyncing(true);
    setSyncMessage('Menarik data terbaru dari API Bapanas...');
    try {
      const res = await fetch(apiUrl('/api/sync-latest'), { method: 'POST' });
      const payload = await res.json();
      setSyncMessage(payload.message || 'Sinkronisasi selesai.');

      // Refresh meta and clear client caches so charts, map, EWS & forecast reload fresh data
      const metaRes = await fetch(apiUrl('/api/meta')).then((r) => r.json());
      seriesCacheRef.current.clear();
      ewsCacheRef.current.clear();
      setMeta(metaRes);
      if (metaRes.dates?.length > 0) {
        setSelectedDate(metaRes.dates[metaRes.dates.length - 1]);
      }
      setSyncVersion((v) => v + 1);
    } catch (err) {
      setSyncMessage(`Gagal sinkronisasi: ${err.message}`);
    } finally {
      setSyncing(false);
    }
  };

  if (error) {
    return (
      <div className="band-nila min-h-screen flex items-center justify-center px-6">
        <div className="max-w-md w-full">
          <Logo size={40} />
          <h1 className="mt-8 font-display text-2xl font-bold text-white">Data belum bisa dimuat</h1>
          <p className="mt-2 text-sm text-white/75">{error}</p>
          <p className="mt-1 text-sm text-white/60">
            Pastikan server backend berjalan di port 8000, lalu muat ulang halaman.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-6 px-4 py-2 text-sm font-semibold rounded-lg bg-[#F2C46B] text-[#232C6B] hover:bg-[#F6D38A] cursor-pointer"
          >
            Muat ulang
          </button>
        </div>
      </div>
    );
  }

  if (!meta || !dataIndex || !snapshot) {
    const step = !meta ? 'Menghubungkan ke server' : 'Menyusun harga per provinsi';
    return (
      <div className="band-nila min-h-screen flex items-center justify-center px-6" role="status" aria-live="polite">
        <div className="flex flex-col items-center text-center">
          <svg className="loader-chart" width="220" height="80" viewBox="0 0 220 80" aria-hidden="true">
            <line x1="0" y1="79" x2="220" y2="79" stroke="rgba(255,255,255,0.15)" />
            <polyline
              className="loader-line"
              points="4,62 34,54 58,60 86,38 112,46 140,24 166,32 194,14 216,18"
              fill="none"
              stroke="#F2C46B"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <div className="mt-8">
            <Logo size={40} />
          </div>
          <p className="mt-4 text-sm text-white/70">{step}…</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-[#F1F3F7] text-[#141A33]">
      <div className="band-nila">
      <TopNavControlBar
        levels={meta.levels}
        selectedLevel={selectedLevel}
        onSelectLevel={setSelectedLevel}
        commodities={levelCommodities}
        selectedCommodity={selectedCommodity}
        onSelectCommodity={setSelectedCommodity}
        rangeId={rangeId}
        onSelectRange={setRangeId}
        latestDate={meta.dates[meta.dates.length - 1]}
        syncing={syncing}
        syncMessage={syncMessage}
        onSyncLatest={handleLiveSync}
      />
      <KpiStrip
        snapshot={snapshot}
        satuan={satuan}
        ewsData={ewsData}
        onSelectProvince={setSelectedProvince}
        selectedCommodity={selectedCommodity}
        selectedLevel={selectedLevel}
        selectedDate={selectedDate}
      />
      </div>

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pb-8 -mt-16 space-y-6 relative z-10">
        {(syncMessage || loadingSeries) && (
          <div
            role="status"
            className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm bg-white ring-1 ring-[#DDE1EA] rounded-xl text-[#374151]"
          >
            <span>{loadingSeries ? `Memuat data ${selectedCommodity}…` : syncMessage}</span>
            {syncMessage && !loadingSeries && (
              <button
                type="button"
                onClick={() => setSyncMessage('')}
                className="text-xs font-medium text-[#232C6B] hover:underline cursor-pointer"
              >
                Tutup
              </button>
            )}
          </div>
        )}

        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-8 flex flex-col">
            <IndonesiaMapPanel
              geoJson={geoJson}
              snapshot={snapshot}
              satuan={satuan}
              ewsData={ewsData}
              selectedCommodity={selectedCommodity}
              selectedLevel={selectedLevel}
              selectedProvince={selectedProvince}
              onSelectProvince={setSelectedProvince}
              dates={meta.dates}
              selectedDate={selectedDate}
              onSelectDate={setSelectedDate}
            />
          </div>

          <div className="lg:col-span-4 flex flex-col">
            <SideInspectionPanel
              snapshot={snapshot}
              satuan={satuan}
              ewsData={ewsData}
              selectedCommodity={selectedCommodity}
              selectedLevel={selectedLevel}
              selectedProvince={selectedProvince}
              provinceDetail={provinceDetail}
              onSelectProvince={setSelectedProvince}
              onSelectCommodity={setSelectedCommodity}
            />
          </div>
        </section>

        <PricePredictionPanel
          key={`pred-${syncVersion}`}
          selectedLevel={selectedLevel}
          selectedCommodity={selectedCommodity}
          selectedProvince={selectedProvince}
          onSelectProvince={setSelectedProvince}
        />

        <ComparativeTable
          rows={snapshot.provinceRows}
          satuan={satuan}
          ewsData={ewsData}
          selectedLevel={selectedLevel}
          selectedCommodity={selectedCommodity}
          selectedDate={selectedDate}
          selectedProvince={selectedProvince}
          onSelectProvince={setSelectedProvince}
        />
      </main>

      <footer className="border-t border-[#DDE1EA]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#5B6280]">
          <span>Pantau Pangan Indonesia, bersumber dari Panel Harga Bapanas</span>
          <span className="tabular-nums">
            {formatTanggalId(meta.dates[0])} sampai {formatTanggalId(meta.dates[meta.dates.length - 1])}, {meta.totalRows?.toLocaleString('id-ID')} catatan harga
          </span>
        </div>
      </footer>
    </div>
  );
}
