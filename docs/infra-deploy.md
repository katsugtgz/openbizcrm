# Infra Deploy: Neon Singapore, Split Pages-vs-Vercel, Escape Hatch Ably

Stories 85–87, issue #16. Keputusan infra Gap 4 (#11) yang tidak boleh
hilang: region database prod, tempat prod boleh di-deploy, dan jalur
keluar bila Ably free tier kekecilan. Tidak ada perubahan kode realtime
di issue ini — no-op + never-fail yang sudah ada dipertahankan
(`src/lib/chat/realtime.ts`: `ABLY_API_KEY` kosong → no-op dengan
sekali `console.warn`; publish gagal/timeout 10 dtk → warn, pesan
tetap tersimpan).

## 1. Neon prod = region Singapore (story 85)

Database prod dipin ke **Neon region AWS `ap-southeast-1` (Singapore)** —
latensi terendah ke Indonesia. "Neon" saja tidak cukup sebagai keputusan.

**Mekanisme pin: docs-only** (tanpa validasi host region di kode).
Alasan: region adalah keputusan provisioning-time, bukan invarian runtime
— DB di region salah tetap berfungsi benar, hanya lebih lambat, sehingga
fail-fast saat startup menghukum latensi dengan total outage. Pemetaan
hostname → region (`ep-*.ap-southeast-1.aws.neon.tech`) adalah konvensi
penamaan yang tidak dikontrakkan Neon; match substring bisa salah positif
(custom domain, sufiks `-pooler`, format masa depan). Validasi
warn-only menambah noise tanpa enforcement. Keputusan diabadikan di sini

- checklist setup di bawah.

Checklist setup Neon prod:

1. Buat proyek Neon di region **AWS Asia Pacific (Singapore)** /
   `ap-southeast-1`.
2. Pastikan connection string endpoint mengandung `ap-southeast-1`
   (termasuk varian `-pooler`).
3. Set di environment prod: `DATABASE_URL=<neon-singapore-url>`,
   `DB_DRIVER=neon` (lihat `src/db/index.ts`: auto-Neon mengikuti host
   URL; override eksplisit menghilangkan ambiguitas).

## 2. Split deploy: Pages prod, Vercel demo saja (story 86)

| Aspek              | Cloudflare Pages                               | Vercel Hobby                                                                                                                |
| ------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Peran              | **Prod** — satu-satunya target deploy produksi | **Demo saja** — link coba/pratinjau non-komersial                                                                           |
| Boleh revenue use? | Ya                                             | **Tidak — ToS paket Hobby hanya untuk penggunaan personal non-komersial; pemakaian komersial/revenue wajib paket berbayar** |
| Database           | Neon Singapore (`DB_DRIVER=neon`)              | Bebas (jangan colok DB prod)                                                                                                |
| `AUTH_FAKE`        | **Jangan pernah `1` di prod**                  | Boleh `1` untuk demo tanpa WorkOS                                                                                           |

Larangan: tidak ada deploy "sementara" prod ke Vercel Hobby — selain
melanggar ToS, ia mengikat dependensi deploy ke platform yang salah.
Bila butuh URL prod kedua, tambah target prod yang ToS-nya mengizinkan
(revenue use), bukan Vercel Hobby.

## 3. Escape hatch Ably → realtime self-host (story 87)

Transport realtime chat saat ini: **Ably** (`ably` di `package.json`,
publish REST one-shot per pesan via `publishChatMessage`).

- Kuota acuan free tier: **6 jt msg/bln, 200 koneksi konkuren**.
- Pemicu migrasi: mendekati/outgrow **200 koneksi konkuren** (bukan
  volume pesan — chat internal capai batas koneksi duluan).
- Jalur migrasi (tanpa aksi kini): **realtime self-host — server
  WebSocket Bun di VPS Jitsi (#11 3b)**, menggantikan publish/subscribe
  Ably dengan channel per-percakapan yang sama (`chat:conv:<id>`).
- Sampai pemicu tercapai: tetap Ably, tetap no-op + fallback bila
  kredensial/outage bermasalah. Keputusan ini dicatat agar tidak
  diperdebatkan ulang.
