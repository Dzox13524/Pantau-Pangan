export function formatRupiah(value, showPrefix = true) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const rounded = Math.round(value);
  const formatted = new Intl.NumberFormat('id-ID').format(rounded);
  return showPrefix ? `Rp ${formatted}` : formatted;
}

export function formatPct(value, showSign = true) {
  if (value === null || value === undefined || Number.isNaN(value)) return '—';
  const sign = showSign && value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1).replace('.', ',')}%`;
}

export function formatTanggalId(isoDate, short = false) {
  if (!isoDate) return '—';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: short ? 'short' : 'long',
    year: short ? undefined : 'numeric',
    timeZone: 'UTC',
  }).format(dt);
}

export function normalizeProvinceName(raw) {
  if (!raw) return '';
  const cleaned = String(raw).trim().replace(/\s+/g, ' ');
  const key = cleaned.toLowerCase();

  const aliasMap = {
    'di yogyakarta': 'D.I Yogyakarta',
    'd.i. yogyakarta': 'D.I Yogyakarta',
    'daerah istimewa yogyakarta': 'D.I Yogyakarta',
    'yogyakarta': 'D.I Yogyakarta',
    'dki jakarta': 'DKI Jakarta',
    'jakarta raya': 'DKI Jakarta',
    'bangka belitung': 'Kepulauan Bangka Belitung',
    'kep. bangka belitung': 'Kepulauan Bangka Belitung',
    'kepulauan bangka belitung': 'Kepulauan Bangka Belitung',
    'kep. riau': 'Kepulauan Riau',
    'kepulauan riau': 'Kepulauan Riau',
    'nanggroe aceh darussalam': 'Aceh',
    'aceh': 'Aceh',
    'sumatera utara': 'Sumatera Utara',
    'sumatra utara': 'Sumatera Utara',
    'sumatera barat': 'Sumatera Barat',
    'sumatra barat': 'Sumatera Barat',
    'sumatera selatan': 'Sumatera Selatan',
    'sumatra selatan': 'Sumatera Selatan',
    'papua barat daya': 'Papua Barat Daya',
    'papua barat': 'Papua Barat',
    'papua pegunungan': 'Papua Pegunungan',
    'papua selatan': 'Papua Selatan',
    'papua tengah': 'Papua Tengah',
    'papua': 'Papua',
  };

  if (aliasMap[key]) return aliasMap[key];
  return cleaned
    .split(' ')
    .map((w) => (w.length > 0 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w))
    .join(' ');
}
