// Backend base URL. Empty in local dev (Vite proxies /api to the backend);
// on Railway set VITE_API_URL to the backend's public URL before building.
const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

export function apiUrl(path) {
  return `${API_BASE}${path}`;
}
