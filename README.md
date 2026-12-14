# Pantau Pangan

Dashboard pemantauan dan prediksi 7 hari harga pangan Indonesia, bersumber dari Panel Harga Bapanas.

```
Pantau Pangan/
├── frontend/          React + Vite (tampilan)
│   ├── src/           komponen, utilitas, src/utils/api.js (alamat backend)
│   ├── public/        favicon, peta GeoJSON 38 provinsi
│   └── railway.json
└── backend/           FastAPI (data, prediksi, peringatan dini)
    ├── api_server.py  semua endpoint /api/*
    ├── live_sync.py   tarik harga terbaru dari API Bapanas
    ├── data/          cache hasil sinkronisasi
    ├── bapanas/       model LightGBM/XGBoost, metadata, dataset bersih
    └── railway.json
```

## Menjalankan di komputer sendiri

Backend (port 8000):

```powershell
cd backend
pip install -r requirements.txt
python api_server.py
```

Frontend (port 5173), di terminal lain:

```powershell
cd frontend
npm install
npm run dev
```

Buka http://localhost:5173. Selama development, permintaan `/api` diteruskan otomatis ke backend.

## Deploy ke Railway

Buat satu project Railway berisi dua service dari repo yang sama.

1. **Backend**
   - Root Directory: `backend`
   - Railway membaca `backend/railway.json`: start `python api_server.py`, health check `/api/health`.
   - Di Settings → Networking, buat domain publik.
   - Variabel (opsional): `CORS_ORIGINS` = domain frontend, misalnya `https://pantau-pangan.up.railway.app`.

2. **Frontend**
   - Root Directory: `frontend`
   - Variabel: `VITE_API_URL` = domain publik backend, misalnya `https://pantau-pangan-api.up.railway.app` (tanpa garis miring di akhir).
     Variabel ini dibaca saat build, jadi redeploy frontend setiap kali nilainya diubah.
   - Railway membaca `frontend/railway.json`: build `npm ci && npm run build`, start `npm run start`.
   - Buat domain publik.

Catatan: hasil tombol "Perbarui data" disimpan di `backend/data/`. Penyimpanan Railway tidak permanen, jadi data itu hilang setiap redeploy kecuali service backend diberi Volume yang di-mount ke `/app/data`. Backend juga menyinkronkan ulang otomatis setiap kali menyala.
