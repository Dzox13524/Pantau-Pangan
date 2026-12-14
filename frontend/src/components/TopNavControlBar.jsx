import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, RefreshCw, Search, X } from 'lucide-react';
import Logo from './Logo';
import { RANGE_OPTIONS } from '../utils/dataEngine';

function Segmented({ label, options, value, onChange }) {
  return (
    <div
      className="inline-flex items-center rounded-lg bg-white/8 p-0.5 ring-1 ring-white/15"
      role="tablist"
      aria-label={label}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(opt.id)}
            className={`px-2.5 py-1 text-xs font-medium tabular-nums rounded-md transition-colors cursor-pointer ${
              active ? 'bg-white text-[#232C6B]' : 'text-white/75 hover:text-white'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export default function TopNavControlBar({
  levels,
  selectedLevel,
  onSelectLevel,
  commodities,
  selectedCommodity,
  onSelectCommodity,
  rangeId,
  onSelectRange,
  latestDate,
  syncing,
  syncMessage,
  onSyncLatest,
}) {
  const [commOpen, setCommOpen] = useState(false);
  const [commQuery, setCommQuery] = useState('');
  const commRef = useRef(null);

  useEffect(() => {
    function handleClickOutside(e) {
      if (commRef.current && !commRef.current.contains(e.target)) setCommOpen(false);
    }
    function handleEsc(e) {
      if (e.key === 'Escape') setCommOpen(false);
    }
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, []);

  const activeCommObj = commodities.find((c) => c.name === selectedCommodity) || commodities[0];
  const filteredCommodities = commodities.filter((c) =>
    c.name.toLowerCase().includes(commQuery.trim().toLowerCase())
  );

  return (
    <header className="relative z-30 border-b border-white/10">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <a href="/" className="rounded-lg" aria-label="Pantau Pangan, ke halaman utama">
          <Logo size={34} />
        </a>

        <div className="flex flex-wrap items-center gap-2">
          <Segmented
            label="Level harga"
            options={levels.map((l) => ({ id: l, label: l }))}
            value={selectedLevel}
            onChange={onSelectLevel}
          />

          <div className="relative" ref={commRef}>
            <button
              type="button"
              onClick={() => setCommOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={commOpen}
              className="flex items-center justify-between gap-2 min-w-[220px] px-3 py-1.5 text-xs bg-white/8 hover:bg-white/14 ring-1 ring-white/15 rounded-lg text-left transition-colors cursor-pointer"
            >
              <span className="truncate font-semibold text-white">{activeCommObj?.name}</span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span className="tabular-nums text-[11px] text-white/60">{activeCommObj?.satuan}</span>
                <ChevronDown className={`w-3.5 h-3.5 text-white/70 transition-transform ${commOpen ? 'rotate-180' : ''}`} />
              </span>
            </button>

            {commOpen && (
              <div className="absolute right-0 sm:left-0 mt-2 w-72 bg-white rounded-xl ring-1 ring-[#DDE1EA] shadow-[0_18px_40px_-12px_rgba(20,26,51,0.35)] z-40 overflow-hidden">
                <div className="p-2.5 border-b border-[#E6E9F0] flex items-center gap-2">
                  <Search className="w-3.5 h-3.5 text-[#8A91A8]" />
                  <input
                    type="text"
                    value={commQuery}
                    onChange={(e) => setCommQuery(e.target.value)}
                    placeholder="Cari komoditas"
                    aria-label="Cari komoditas"
                    className="w-full text-sm text-[#141A33] placeholder-[#8A91A8] focus:outline-none bg-transparent"
                    autoFocus
                  />
                  {commQuery && (
                    <button
                      type="button"
                      onClick={() => setCommQuery('')}
                      aria-label="Hapus pencarian"
                      className="text-[#8A91A8] hover:text-[#141A33] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <ul className="max-h-72 overflow-y-auto py-1" role="listbox">
                  {filteredCommodities.length === 0 && (
                    <li className="px-3 py-2.5 text-xs text-[#6B7280]">
                      Tidak ada komoditas dengan nama itu.
                    </li>
                  )}
                  {filteredCommodities.map((c) => {
                    const active = c.name === selectedCommodity;
                    return (
                      <li key={c.name}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={active}
                          onClick={() => {
                            onSelectCommodity(c.name);
                            setCommOpen(false);
                            setCommQuery('');
                          }}
                          className={`w-full flex items-center justify-between px-3 py-2 text-[13px] text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#EEF0FA] text-[#232C6B] font-semibold'
                              : 'text-[#374151] hover:bg-[#F1F3F7]'
                          }`}
                        >
                          <span>{c.name}</span>
                          <span className="tabular-nums text-[11px] text-[#8A91A8]">{c.satuan}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>

          <Segmented
            label="Rentang waktu"
            options={RANGE_OPTIONS}
            value={rangeId}
            onChange={onSelectRange}
          />

          {onSyncLatest && (
            <button
              type="button"
              onClick={onSyncLatest}
              disabled={syncing}
              title={syncMessage || 'Tarik data harga terbaru dari Panel Harga Bapanas'}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#232C6B] bg-[#D9961A] hover:bg-[#E6A93A] rounded-lg transition-colors cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? 'Memperbarui' : 'Perbarui data'}</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
