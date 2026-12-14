import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react(), tailwindcss()],
    server: {
      // Local dev: /api is proxied to the backend, so VITE_API_URL can stay empty
      proxy: {
        '/api': {
          target: env.DEV_API_TARGET || 'http://127.0.0.1:8000',
          changeOrigin: true,
        },
      },
    },
    preview: {
      // Railway serves the app on its own *.up.railway.app domain
      allowedHosts: true,
    },
  };
});
