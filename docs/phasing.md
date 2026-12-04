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

| Item                    | Bukti tree                                                                                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth WorkOS             | `src/app/login/page.tsx:63` (`getSignInUrl`), `:98` (session gate); `src/app/api/auth/callback/route.ts:4` (`handleAuth`); `src/proxy.ts:18` (`authkitProxy`)                                           |
| OrgSwitcher             | `src/components/app-shell.tsx:315-420` (interaktif multi-org dropdown via `switchOrgAction` + fallback single-org) · `src/lib/repos/org-repo.ts` (`listUserOrgs`) · `src/app/(app)/pengaturan/page.tsx` |
| Gate `(app)`            | `src/app/(app)/layout.tsx:30-31` (`session.getSession()` + `redirect("/")`)                                                                                                                             |
| Manifest PWA            | `public/manifest.webmanifest:9` (`"lang": "id"`); registrasi SW `src/components/pwa-register.tsx:9`, diimpor `src/app/layout.tsx:3`                                                                     |
| Skema + repo org-scoped | `src/db/schema.ts`; `src/lib/repos/{org,member,branch,user,audit,crm,hrm,project}-repo.ts` via `requireOrgRole` dari `@/lib/org-scope` (contoh `org-repo.ts:4`)                                         |
| Seed                    | `src/db/seed.ts` (guard env + idempotent), `package.json:37` (`bun src/db/seed.ts`)                                                                                                                     |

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

## Phase 3 — Heavy/infra + Graceful Degradation: IMPLEMENTED ✓ (stale → kini)

Jitsi Meet, scale-up WA blast/auto-reply (#15), AI features GA.
**Tidak ada item Phase 3 boleh memblokir selesainya Phase 1.**

- **Jitsi: Env-gated embed + graceful degrade.** `src/lib/chat/jitsi.ts`
  (`resolveJitsiConfig`, `buildJitsiMeetingUrl`) + `src/components/chat/jitsi-meeting-panel.tsx`
  terpasang di `src/app/(app)/obrolan/chat-room.tsx`. Bila `JITSI_DOMAIN` /
  `NEXT_PUBLIC_JITSI_DOMAIN` kosong, tombol Video Meeting menampilkan pesan
  konfigurasi Indonesia tanpa iframe atau network request gagal.
- **WA: sesi + QR/disconnect UI & API + outbox `dedupe_key` + pengumuman + live-socket test.**
  `src/app/api/whatsapp/session/route.ts`, `src/components/whatsapp/wa-session-panel.tsx`,
  `src/lib/whatsapp/qr-svg.ts`, halaman `src/app/(app)/whatsapp/page.tsx`,
  dan embed di `/pengaturan` (`src/app/(app)/pengaturan/page.tsx`). `createAnnouncement`
  terhubung best-effort ke `notifyAnnouncement` (batch 500 penerima + `dedupe_key`),
  dan `src/lib/whatsapp/baileys.live.test.ts` menguji transport WebSocket live.
- **AI GA (stories 69–70): Asisten + Meeting Recap + Transkripsi + PDF.**
  `src/app/(app)/asisten/page.tsx`, `src/components/ai/ai-assistant-panel.tsx`,
  `src/lib/ai/recap.ts`, `src/lib/ai/transcribe.ts`, `src/lib/ai/pdf.ts`,
  `src/app/api/ai/{chat,recap,transcribe}/route.ts`, dan `src/app/api/ai/recap/[id]/pdf/route.ts`.
  Mengembalikan `503` dan panduan konfigurasi bila `AI_GATEWAY_URL` kosong.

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

Terverifikasi lengkap pada `2026-12-04` (gate Shell + multi-org + integrasi DB + E2E live):

- [x] Login WorkOS end-to-end (atau `AUTH_FAKE=1` di dev / `SHOWCASE_MODE=1` di demo tanpa WorkOS):
      `/login` → `/dashboard` — terverifikasi Playwright E2E `bun run test:e2e` (`e2e/smoke.spec.ts` 1/1 pass vs `next start` `SHOWCASE_MODE=1`), serta `src/app/actions/fake-sign-in.test.ts` & `src/lib/auth/config.test.ts`.
- [x] `(app)` tanpa sesi redirect ke `/` (`src/app/(app)/layout.tsx:31`) — terverifikasi di build produksi & alur auth layout.
- [x] Header menampilkan `OrgSwitcher` interaktif multi-org + menu user (`src/components/app-shell.tsx:315-420`, terverifikasi `src/__tests__/ui-smoke.test.tsx`).
- [x] Manifest ter-serve (`/manifest.webmanifest`, `"lang": "id"` → HTTP `200`);
      SW teregistrasi (`/sw.js` → HTTP `200`, `src/components/pwa-register.tsx`);
      offline fallback (`/offline.html` → HTTP `200`).
- [x] `bun run db:seed` sukses + rerun idempotent (`Seed selesai (idempotent)` 2x berturut-turut); guard menolak `NODE_ENV=production` tanpa `ALLOW_SEED=1` (`Refusing to seed in production. Set ALLOW_SEED=1 to override.`).
- [x] Repo menolak akses lintas-org (`requireOrgRole` — bukti uji di `RUN_DB_TESTS=1 bun run test:coverage` mencakup `src/lib/repos/*.integration.test.ts`, `src/lib/hrm/hrm-extended.integration.test.ts`, `src/lib/review/service.integration.test.ts`, `src/lib/payroll/service.integration.test.ts`, `src/lib/deals/crm.integration.test.ts`).
