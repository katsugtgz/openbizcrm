# Phasing P0–P3 + Jitsi Phase 3 (VPS-gated)

Sumber: [#17](https://github.com/katsugtgz/openbizcrm/issues/17),
keputusan terkunci [#11 Gap 3](https://github.com/katsugtgz/openbizcrm/issues/11).
Gate per track: [docs/review-gates.md](./review-gates.md) (#14).
Rollout WA: [docs/whatsapp-rollout.md](./whatsapp-rollout.md) (#15).

> Metode verifikasi: baca langsung tree (`.codegraph/` absen saat
> diverifikasi — tidak dipakai). Setiap klaim status di bawah menunjuk
> `file:line` yang dibaca, bukan ringkasan tak berdasar. Klaim yang
> berubah sejak issue #17 difile ditandai **(stale → kini)**.

## Phase 0 — Shell: ADA ✓

Auth, org switcher, nav, layout, manifest PWA, skema DB inti, repo
org-scoped, seed script. Diverifikasi sebelum track mulai.

| Item | Bukti tree |
| --- | --- |
| Auth WorkOS | `src/app/login/page.tsx:29` (`getSignInUrl`), `:45` (session gate); `src/app/api/auth/callback/route.ts:4` (`handleAuth`); `src/proxy.ts:18` (`authkitProxy`) |
| OrgSwitcher | `src/components/app-shell.tsx:164` (definisi), `:237` (dipakai di header). **Nuansa:** kini tampilan statis single-org (`:165` "real switcher when multi-org lands") — switch multi-org sungguhan masih pending |
| Gate `(app)` | `src/app/(app)/layout.tsx:17-18` (`session.getSession()` + `redirect("/")`) |
| Manifest PWA | `public/manifest.webmanifest:9` (`"lang": "id"`); registrasi SW `src/components/pwa-register.tsx:9`, diimpor `src/app/layout.tsx:3` |
| Skema + repo org-scoped | `src/db/schema.ts`; `src/lib/repos/{org,member,branch,user,audit,crm,hrm,project}-repo.ts` via `requireOrgRole` dari `@/lib/org-scope` (contoh `org-repo.ts:4`) |
| Seed | `src/db/seed.ts` (guard env + idempotent), `package.json:37` (`bun src/db/seed.ts`) |

## Phase 1 — Parallel tracks: ADA ✓

Satu review gate tiap track (#14): HRM · CRM+Proyek · Finance ·
Collaboration (chat, drive, forms, announcements).

- Rute `(app)` terverifikasi ada: `akuntansi`, `cloud`, `crm`,
  `dashboard`, `faktur`, `karyawan`, `obrolan`, `proyek/harian`,
  `proyek/timesheet`, `penggajian`, `presensi`, dst. (19 direktori di
  `src/app/(app)/`; gate tertulis per track di `docs/review-gates.md`).
- Aturan batas: tidak ada gate Phase 1 bergantung pada item Phase 3 —
  diverifikasi di `docs/review-gates.md:130-138` (37 `page.tsx`
  diinventarisasi, nol rute/nav Jitsi/WA/AI).

## Phase 2 — Landing + PWA: IMPLEMENTED ✓ (stale → kini)

Issue #17 memfile P2 sebagai "belum" — keduanya sudah mendarat sejak itu
(scope #12):

- **Landing:** `src/app/page.tsx:22` merender `<LandingPage />`;
  `src/components/landing/landing-page.tsx` punya hero + `TextMorph`
  (`:16`, kata Indonesia), 6 modul (`:18-61`), perbandingan harga
  Rp0 vs Rp500rb (`:63-84`), FAQ + disclaimer non-afiliasi Kolabo
  (`:92-93`), seluruh copy Indonesia. Struktur
  hero → modul → harga → FAQ → footer sesuai Gap 1 (#11).
- **PWA hardening:** service worker nyata `public/sw.js`
  (precache `:9`, navigasi network-first + fallback offline `:52-58`,
  cache-first `_next/static` `:63-81`), `public/offline.html`,
  ikon 192/512 + manifest, pengecualian shell PWA di matcher proxy
  (`src/proxy.ts:29`).

## Phase 3 — Heavy/infra saja: FONDASI PARSIAL ◐

Jitsi Meet, scale-up WA blast/auto-reply (#15), AI features GA.
**Tidak ada item Phase 3 boleh memblokir selesainya Phase 1.**

- **Jitsi: NOL kode.** `rg jitsi` di `src/`, `public/`, `.env.example`
  = nol hit. Satu-satunya hit repo-wide adalah dokumen: story kanonis
  `docs/SPEC-shell-and-tracks.md:90`, roadmap `README.md:134`
  (belum centang), batas gate `docs/review-gates.md:133-138`
  ("NOL by design"), co-host VPS escape-hatch Ably
  (`docs/infra-deploy.md:59-61`). Implementasi mulai dari nol
  setelah VPS diputuskan (lihat gating di bawah).
- **WA: sesi + outbox + modul kirim.** `src/lib/whatsapp/`:
  `session-state.ts` (sesi), `service.ts` (outbox FIFO + claim atomik;
  header `:1` memuat peringatan ban-risk accepted-risk #11 R3),
  `notify.ts`, `auto-reply.ts`, `blast.ts`, `worker.ts:3`
  (penguras outbox + pacing) + tests. Socket Baileys asli jalan di
  proses terpisah (`service.ts:4`); `README.md:133` socket wiring
  belum centang ("outbox contract + worker seam ready"). Urutan
  rollout notify → auto-reply → blast terkunci (#11 Gap 3c);
  vonis GA milik #15 / `docs/whatsapp-rollout.md`.
- **AI: dependensi + gateway guard.** `@ai-sdk/openai-compatible`
  (`package.json:40`), `ai` (`package.json:48`);
  `src/lib/ai/provider.ts:31-45` melempar `ConfigError` Indonesia
  ("AI belum dikonfigurasi…") bila `AI_GATEWAY_URL` kosong;
  env `AI_GATEWAY_URL` (`.env.example:49`) +
  `AI_GATEWAY_MODEL=gpt-4o-mini` (`:53`).
  (Catatan: nomor `.env.example:43-47` di teks #17 sudah basi —
  43-44 kini Ably.)

## Gating Jitsi (story 64, BUKAN issue #64)

"Story #64" adalah nomor story di SPEC/#1
(`docs/SPEC-shell-and-tracks.md:90`: "start a video meeting (Jitsi
embed) from chat") — bukan nomor GitHub issue
(`gh issue view 64` → 404, terverifikasi). Story ini eksplisit Phase 3.

- **Prasyarat VPS.** Jitsi self-host tidak bisa jalan di Cloudflare
  Pages — butuh keputusan VPS dulu (#11 R3, #11 Gap 3b). Tanpa VPS
  yang diputuskan, tidak ada kode Jitsi yang ditulis.
- **Spek graceful-degrade (wajib sampai VPS ada):**
  1. Entry point meeting hidup di chat (`obrolan`) tetapi merender
     state non-fungsional: "video call butuh server Jitsi yang
     dikonfigurasi". Chat teks/file/voice tetap jalan penuh.
  2. Env-gated seperti preseden AI: bila `JITSI_*` (nama final saat
     implementasi, mis. `JITSI_DOMAIN`) kosong → UI degraded, tidak
     pernah throw ke jalur chat. Preseden tree:
     `src/lib/ai/provider.ts:31-45` (guard gateway),
     `src/proxy.ts:11,21` (no-op anggun tanpa WorkOS),
     `src/components/pwa-register.tsx:9-12` (kegagalan
     progresif tak boleh merusak app).
  3. Tidak ada fetch/embed ke server Jitsi yang belum dikonfigurasi
     (tidak ada request gagal misterius di console/jaringan).

## Checklist verifikasi P0

Centang saat gate Shell #14 lolos (`docs/review-gates.md` G1):

- [ ] Login WorkOS end-to-end (atau `AUTH_FAKE=1` di dev):
      `/login` → callback → `/dashboard`.
- [ ] `(app)` tanpa sesi redirect ke `/` (`layout.tsx:17-18`).
- [ ] Header menampilkan OrgSwitcher + menu user
      (`app-shell.tsx:237-240`).
- [ ] Manifest ter-serve (`/manifest.webmanifest`, `lang: id`);
      SW teregistrasi; offline → `offline.html`.
- [ ] `bun run db:seed` sukses + rerun idempotent; guard menolak
      prod tanpa `ALLOW_SEED=1`.
- [ ] Repo menolak akses lintas-org (`requireOrgRole` —
      bukti uji di `src/lib/repos/*.integration.test.ts`).
