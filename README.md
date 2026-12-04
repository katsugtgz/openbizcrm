# OpenBizCRM

Open-source all-in-one business platform — HRM, CRM, Accounting, Projects, Chat (Kolabo feature-parity clone, original code).

[![CI](https://img.shields.io/github/actions/workflow/status/openbizcrm/openbizcrm/ci.yml?branch=main&label=CI&logo=github)](https://github.com/openbizcrm/openbizcrm/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Bun](https://img.shields.io/badge/bun-1.4-f472b6?logo=bun)](https://bun.sh)
[![Next.js](https://img.shields.io/badge/Next.js-16-black?logo=nextdotjs)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)

OpenBizCRM is a full-stack Indonesian business platform aiming at feature parity with
Kolabo: a single self-hostable app that covers HR, sales, accounting, projects, and
internal collaboration. All code is original — nothing is copied from the proprietary
product.

## Disclaimer

OpenBizCRM is **not affiliated with, endorsed by, or connected to Kolabo or Langit
Solutions**. It is an independent, feature-inspired rebuild written from scratch with
original code. Product names and trademarks belong to their respective owners.

## Features

### HRM

- Attendance with GPS and WiFi verification
- Payroll with PPh21 tax and BPJS contributions
- Leave management and request approval flows
- 360-degree performance feedback
- LMS (learning management system)
- Recruitment / applicant tracking

### CRM + Projects

- Sales pipeline with deal stages
- Kanban boards
- Gantt chart project planning
- Timesheet tracking

### Finance

- Double-entry accounting ledger
- Invoicing
- Point of sale (POS)

### Collaboration

- Team chat
- Cloud drive (file storage)
- Online meetings

### Platform

- Multi-company / multi-tenant support
- PWA (installable, offline-friendly)
- REST API

## Tech Stack

| Layer     | Technology                                      |
| --------- | ----------------------------------------------- |
| Framework | Next.js 16.4.2 (App Router) + React 19.3        |
| Language  | TypeScript (strict), `src/` layout, `@/*` alias |
| UI        | Tailwind CSS v4 + shadcn/ui (radix-nova style)  |
| Database  | PostgreSQL (Neon in prod, Docker in dev)        |
| ORM       | Drizzle ORM                                     |
| Runtime   | Node 22 (Bun as package manager only)           |
| Testing   | Vitest                                          |

## Getting Started

Requires Node 22 and [Bun](https://bun.sh) 1.4+.

```sh
bun install
cp .env.example .env
bun run dev
```

Then open http://localhost:3000. For a local database:

```sh
docker compose up -d   # Postgres on localhost:5432
bun run db:push
bun run db:seed
```

Seed notes: `bun run db:seed` is idempotent (safe to rerun; concurrent runs
are serialized by an advisory lock) and refuses production unless
`ALLOW_SEED=1` (see `.env.example`). It fills the demo company
("PT Contoh Sejahtera") used by the review gates
(`docs/review-gates.md`) and the Playwright smoke spec; CI's `test` job
seeds before running tests.

### Scripts

| Command                       | Description                                    |
| ----------------------------- | ---------------------------------------------- |
| `bun run lint`                | Lint the codebase                              |
| `bun run format`              | Format source files                            |
| `bun run format:check`        | Check formatting without writing               |
| `bun run typecheck`           | Run the TypeScript compiler in check mode      |
| `bun run test`                | Run unit tests                                 |
| `bun run test:coverage`       | Run tests with coverage report                 |
| `bun run test:e2e:dry`        | Dry-run end-to-end tests                       |
| `bun run test:coverage:money` | Money-module coverage gate (≥90%)              |
| `bun run test:e2e`            | Playwright shell smoke (needs Postgres + seed) |
| `bun run test:e2e:install`    | Install Playwright chromium                    |
| `bun run db:generate`         | Generate Drizzle migrations                    |
| `bun run db:push`             | Push schema to the database                    |
| `bun run db:studio`           | Open Drizzle Studio                            |
| `bun run db:seed`             | Seed the database with sample data             |

## Project Structure

```
src/
├── app/              # Next.js App Router: routes, layouts, API handlers
│   ├── (auth)/       #   Sign-in and onboarding routes
│   ├── (dashboard)/  #   Authenticated app shell and module pages
│   └── api/          #   REST endpoints
├── components/
│   ├── ui/           # shadcn/ui primitives (radix-nova style)
│   └── ...           # Feature components
├── db/               # Drizzle schema, migrations, seed scripts
├── lib/              # Shared utilities (auth, env, formatters)
├── hooks/            # React hooks
├── config/           # App and module configuration
└── types/            # Shared TypeScript types
```

> Note: the repository documentation, README, and code comments are in English.
> The application UI itself is in Indonesian.

## Docs & phasing

Locked phasing (see [docs/phasing.md](./docs/phasing.md), issues
[#11](https://github.com/katsugtgz/openbizcrm/issues/11) and
[#17](https://github.com/katsugtgz/openbizcrm/issues/17)):

| Phase                 | Scope                                                                                                                           | Status                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| P0 — Shell            | auth, org switcher, nav, PWA manifest, core schema, seed                                                                        | Done, gated by [#14](https://github.com/katsugtgz/openbizcrm/issues/14) |
| P1 — Tracks           | HRM, CRM+Projects, Finance, Collaboration (one review gate each)                                                                | Done                                                                    |
| P2 — Landing + polish | Marketing landing ([#12](https://github.com/katsugtgz/openbizcrm/issues/12)) + PWA hardening                                    | Done                                                                    |
| P3 — Heavy/infra      | Jitsi Meet embed, WA scale-up ([#15](https://github.com/katsugtgz/openbizcrm/issues/15)), AI GA (assistant + meeting recap PDF) | Done (gracefully degrades when external env vars unset)                 |

Deploy split (detail: [docs/infra-deploy.md](./docs/infra-deploy.md)):

| Aspect       | Cloudflare Pages                  | Vercel Hobby                         |
| ------------ | --------------------------------- | ------------------------------------ |
| Role         | **Prod**                          | **Demo only**                        |
| Revenue use? | Yes                               | **No — Hobby ToS is non-commercial** |
| Database     | Neon Singapore (`DB_DRIVER=neon`) | Anything but the prod DB             |
| `AUTH_FAKE`  | **Never `1`**                     | `1` allowed for demos                |

More: [review gates](./docs/review-gates.md), [WhatsApp
rollout](./docs/whatsapp-rollout.md), [module
spec](./docs/SPEC-shell-and-tracks.md).

## Roadmap

- [x] Project skeleton (Next.js 16 + TypeScript + Tailwind v4 + shadcn/ui + Drizzle)
- [x] App shell (auth, navigation, multi-company switcher)
- [x] HRM track (attendance, payroll with PPh 21 TER + BPJS, leave, 360 feedback, LMS, recruitment)
- [x] CRM + Projects track (pipeline, kanban, gantt, timesheet, quotations)
- [x] Finance track (double-entry ledger, invoicing with PPN, AR/AP, budgeting, fixed assets, POS)
- [x] Collaboration track (chat, cloud drive, forms, WhatsApp seam, AI assistant seam, 360 reports)
- [x] Landing page (Indonesian marketing page, text-morph hero, disclaimer)
- [x] Demo seed script (idempotent, env-guarded, all tracks)
- [x] Review gates per track + seed coverage matrix
- [x] WhatsApp notify/auto-reply/blast libraries + worker pacing
- [x] Infra decisions (Neon Singapore pin, Pages-vs-Vercel split, Ably escape hatch)
- [x] Locked phasing P0–P3
- [x] Penalty points, Ctrl+K palette, chat voice notes
- [x] Money coverage gate (≥90%) + Playwright shell smoke
- [x] WhatsApp Baileys socket wiring, QR/disconnect UI (`/whatsapp`, `/api/whatsapp/session`), announcement notify, outbox `dedupe_key`, and live-socket tests
- [x] Jitsi Meet embed in Obrolan (`JITSI_DOMAIN` / graceful unconfigured fallback)
- [x] AI Assistant + AI Meeting Recap (recording/transcript → summary → PDF) + `AI_GATEWAY_URL` gateway support

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup,
commit conventions, and the pull request checklist.

## License

Released under the [MIT License](./LICENSE).
