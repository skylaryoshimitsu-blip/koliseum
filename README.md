# Koliseum

A single view over the projects, deployments and databases spread across
GitHub, Vercel and Supabase.

> **Status: scaffold.** The folder structure, adapter interfaces and job
> signatures are in place. Nothing is implemented and nothing is deployed yet.

## Folder layout

```
koliseum/
├─ apps/
│  └─ web/                   Next.js 16 (App Router) + Tailwind 4
│     ├─ app/                routes, layout and global styles
│     ├─ public/             static assets
│     └─ vercel.json         serverless region pinned to sin1 (Singapore)
│
├─ packages/
│  └─ core/                  shared, framework-free TypeScript
│     └─ src/
│        ├─ types.ts         domain primitives mirroring the database
│        ├─ adapters/        integration interfaces — one file per layer
│        │  ├─ models.ts            text/LLM provider
│        │  ├─ coding-agent.ts      autonomous coding agent runs
│        │  ├─ code-hosting.ts      repositories, PRs, CI checks (GitHub)
│        │  ├─ deploy-hosting.ts    deployments, env var names (Vercel)
│        │  ├─ database-host.ts     Postgres projects, migrations (Supabase)
│        │  └─ notifications.ts     outbound messages
│        └─ jobs/            background work
│           ├─ sync-project.ts      syncProject  — stub
│           └─ compute-health.ts    computeHealth — stub
│
├─ supabase/
│  ├─ config.jsonc           local CLI config (from `supabase init`)
│  └─ migrations/            schema history
│
├─ pnpm-workspace.yaml       workspace definition
└─ tsconfig.base.json        shared compiler options
```

## Conventions

**Adapters are interfaces only.** Each file in `packages/core/src/adapters/`
declares types and no runtime code, so a layer can be swapped without touching
the jobs that depend on it.

**Jobs use web-standard APIs only** — `fetch`, `AbortSignal`, `URL`,
`crypto.subtle`. No Node-only modules, so they run unchanged on edge and
serverless runtimes.

**Secrets are referred to by name.** `connections.secret_name` holds the name of
a secret, never its value, and `listEnvVarNames` returns names only.

## Database

The schema lives in `supabase/migrations/` and is applied to the hosted project
`zhdkftiljrajirtqcshi` (region `ap-southeast-1`, matching the app's `sin1`).

The CLI stores the link to that remote project in `supabase/.temp/`, which is
git-ignored — so the project ref is recorded here rather than in `config.jsonc`,
whose own `project_id` field is just a local name.

| Version | Name |
| --- | --- |
| `20261222030558` | `phase1_core` |
| `20261222030833` | `hide_is_owner` |

Both are **already applied** to the hosted database and already recorded in its
migration history. Do not re-apply them and do not run `supabase db push`
against this project to get them in.

The filenames carry the versions the hosted database recorded, so local and
remote agree and `supabase db push` is a no-op. `supabase migration repair` is
not needed — the history already lists both.

Tables: `projects`, `connections`, `resources`, `events`, `sync_state`,
`settings` — all with row level security enabled.

## Getting started

```bash
pnpm install
pnpm dev          # Next.js dev server on http://localhost:3000
pnpm typecheck    # every workspace package
pnpm build        # every workspace package
```

Requires Node 20+ and pnpm 10.
