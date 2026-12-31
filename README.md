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
├─ apps/engine/              the engine runner's source
│  ├─ src/main.ts            resolves tokens, builds adapters, calls the jobs
│  └─ build.mjs              bundles it into the deployable function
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

## Adapters

Each adapter reads one provider. **Read endpoints only** — there is exactly one
HTTP method in the whole adapter layer (`method: "GET"` in `impl/http.ts`), so
no adapter can write to a provider by accident.

`fetch` and `sleep` are injected, so every path is driven from fixtures in the
tests without touching the network or really waiting out a rate limit.

### Every endpoint called

| Adapter | Method | Path |
| --- | --- | --- |
| GitHub | GET | `/user` |
| GitHub | GET | `/user/repos?per_page=100&page=N&affiliation=owner,collaborator,organization_member&sort=pushed` |
| GitHub | GET | `/repos/{repo}/pulls?state=open&per_page=100` |
| GitHub | GET | `/repos/{repo}/pulls?state=closed&sort=updated&direction=desc&per_page=30` (client connections only) |
| GitHub | GET | `/repos/{repo}/commits/HEAD` |
| GitHub | GET | `/repos/{repo}/actions/runs?head_sha={sha}&per_page=10` |
| GitHub | GET | `/repos/{repo}/commits/{sha}/status` |
| GitHub | GET | `/repos/{repo}/pulls/{number}` |
| GitHub | GET | `/repos/skylaryoshimitsu-blip/agent-kit/pulls/{number}/files?per_page=100` (`lessons` only) |
| GitHub | **PUT** | `/repos/{repo}/pulls/{number}/merge` (`pull-request` and `lessons` only, on Golden's confirm) |
| GitHub | **POST** | `/user/repos` (`new-project` only, on Golden's confirm) |
| GitHub | **PATCH** | `/repos/skylaryoshimitsu-blip/agent-kit/pulls/{number}` (`lessons` only, to close a lesson Golden rejects) |
| GitHub | GET | `/repos/{repo}` (`new-project` only, to see whether a name is free) |
| GitHub | GET | `/repos/{repo}/contents/supabase/migrations` and `/repos/{repo}/git/blobs/{sha}` (`database-changes` only) |
| Vercel | GET | `/v2/user` |
| Vercel | GET | `/v10/projects?limit=100[&from=N][&teamId=…]` |
| Vercel | GET | `/v7/deployments?projectId={id}&limit=N[&target=…][&teamId=…]` |
| Vercel | GET | `/v13/deployments/{id}` |
| Vercel | GET | `/v9/projects/{id}/env` (variable **names** only) |
| Vercel | GET | `/v9/projects/{name}` (`new-project` only, to see whether a name is free) |
| Vercel | GET | `/v7/deployments?projectId={id}&limit=1` (`new-project` only) |
| Vercel | GET | `/v1/storage/stores` (`new-project` only; not in Vercel's published list, but its own command-line tool uses it) |
| Vercel | GET | `/v1/integrations/configurations` and `/v1/integrations/integration/supabase/products/supabase/plans` (`new-project` only) |
| Vercel | **POST** | `/v1/storage/stores/integration/direct` (`new-project` only: a free Supabase database) |
| Vercel | **POST** | `/v1/integrations/installations/{id}/resources/{id}/connections` (`new-project` only: connects it) |
| Vercel | **POST** | `/v13/deployments` (`new-project` only: a new project's empty first deploy) |
| Vercel | **POST** | `/v11/projects` (`new-project` only, on Golden's confirm) |
| Supabase | GET | `/v1/projects` |
| Supabase | GET | `/v1/projects/{ref}/advisors/security` |
| Supabase | GET | `/v1/projects/{ref}/advisors/performance` |
| Supabase | GET | `/v1/projects/{ref}/database/migrations` (`database-changes` only) |
| Supabase | **POST** | `/v1/projects/{ref}/database/migrations` (`database-changes` only, on Golden's confirm) |

**A connection covers named GitHub accounts** (`connections.owners`), so two
tokens that can see the same repository don't list it twice. A client's repos
live on a connection of their own, whose `project_id` files each new one under
the client's project. That token is a classic one, because fine-grained tokens
cannot reach repos shared by someone else; it could write, but nothing here does.
They have no webhook, so the sync also reads their latest closed pull requests.

Hosts: `api.github.com`, `api.vercel.com`, `api.supabase.com`.

**The GitHub Checks API is never called.** Fine-grained tokens cannot use it, so
CI status comes from Actions workflow runs plus commit statuses. A test asserts
no request reaches `/check-runs` or `/check-suites`.

### Two things the providers' specs corrected

Supabase advisors are **path segments** (`/advisors/security`,
`/advisors/performance`), not a `lint_type` query parameter. Vercel's deployment
**list** already carries `errorCode` and `errorMessage`, so a failed build needs
no second request for its reason.

### Interface change: `pullEvents` → `collectEvents`

The Task 1 interfaces declared `pullEvents(cursor)`, an account-level call
returning every new event at once. The three provider interfaces now declare
`collectEvents(resource)` instead, which returns the events for **one** resource.

An account-level call cannot express the rule in the sync loop: a resource with
no activity for `settings.quiet_after_days` is detailed once a day, while the
rest are detailed every run. Deciding that per resource is the job's business,
and the job can only act on it if it chooses which resources to spend requests
on. Nothing had implemented `pullEvents`, so nothing broke.

## The engine

`apps/engine/src/main.ts` is the runner: it resolves a token per connection,
builds the right adapter and calls the jobs in `packages/core`. It holds no
sync logic, which is what keeps a later move to a VPS a deploy rather than a
rewrite.

**`supabase/functions/engine-tick/index.ts` is generated — do not edit it.**
Supabase deploys only the `supabase/functions` directory, and the runner
imports `packages/core` by relative path, so those imports have to be inlined
before the function leaves the repo:

```bash
pnpm build:engine
```

The bundle is committed rather than built during deploy, so what Supabase runs
is exactly what was reviewed on the branch. The build is reproducible: running
it twice gives a byte-identical file, so a stale bundle shows up as a dirty
working tree rather than passing unnoticed.

It is deployed with **`--no-verify-jwt`**. The function authenticates itself,
comparing an `x-engine-secret` header against a Vault secret inside the
database. With JWT verification on, the scheduled call would be rejected at the
edge before the function ran, which looks like a bad secret rather than a
deploy setting.

### Automations

Each row of `automations` names a job in `packages/core/src/jobs/automations/actions.ts`
and what sets it off: an event type, a schedule (cron, Asia/Manila time) or only
Run now. The engine runs whatever is due after each sync, and `webhook-in` does
the same after storing an event. Every execution is a row in `runs`, unique per
trigger, so the same event or scheduled time never runs twice.

The type `run.finished` is the exception: it is read from `runs`, ten minutes
after the last run of an agent session closes. The session work report uses it.
Each session gets one report, plus one per client project it worked on, and a
client's report only holds what happened in that client's repos.

The morning brief reads open pull requests live from GitHub, read-only, because a
stored event only says a pull request was open when last seen. Home shows the
latest brief from its run's `output`.

The nightly database check reads Supabase's advisors, read-only, and keeps what is
open in `database_warnings`: one row per table, function or setting, deleted once
cleared. Project health reads those rows, and Home shows the ones found as new in
the last seven days. The first check of a database only records what is there.

The owner can mark a warning safe on Home (`set_warnings_safe`, second factor needed). It
leaves Home and stops counting towards the project's status at the next sync. The check never
writes the mark, so it stays until the warning is cleared.

Failed-deploy triage reads a failed deployment and its build log from Vercel,
read-only, hides anything that looks like a credential, and files one row in
`tasks` per deployment. It posts to #approvals as the Koliseum bot, since only a
bot's message can carry a working button. **Start fix** calls `start_fix`, which
raises a `spec` approval for that task; nothing starts by itself once approved.
For a client's project it keeps to Vercel's own reason and never reads the log.

To add one: write the job, then add its row in a migration, switched off. The
owner switches it on from the Automations screen, which starts its two weeks of
probation. Channel webhook addresses live in Vault as `discord_logs_webhook` and
`discord_reports_webhook`, with the bot's `discord_bot_token` and
`discord_approvals_channel_id`.

### Alerts

Koliseum's own alerts are rows of `alerts`, raised by database triggers on `approvals`,
`runs`, `notices` and `database_warnings`, so the code that writes those knows nothing about
them. `settings.alerts_off` holds the kinds that raise none; `settings.discord_off` does the
same for Discord. The box under the bell and the Alerts page read the table. Opening an alert goes
through `/alerts/open`, which works out where its item is now (`lib/alert-target.ts`). When a phone or browser is
signed up (`push_devices`), each new row also calls the `alerts` function, which sends it as
web push. That function makes its signing key on first use and the database keeps it in Vault
as `push_key`; replacing the key means every device has to be turned on again.

A watcher (agent-kit's, on the owner's computer) checks in through `agent-ingest` every 10 minutes.
`quiet-watchers` looks every 5 minutes for one that is on shift and has been silent for 25, and
raises one alert for each silence, here and in Discord.

### Chat

`chat` writes the replies on the Chat screen. It is the only place the model
providers' keys exist. The caller's sign-in goes straight to `begin_chat_turn`,
where the database checks the owner, the second factor, the monthly cap
(`chat_monthly_cap_usd` in `settings`) and the model.

Providers and models are rows, not code. To add one:

1. Add a row to `model_providers` with the `protocol` it speaks:
   `openai-responses` (OpenAI, Grok), `openai-chat` (most other providers,
   gateways and local servers) or `anthropic`.
2. Add a row to `chat_models` for each model, with its prices.
3. Save the provider's key as the function secret named in `secret_name`.

Nothing is redeployed. A provider with a protocol of its own needs one more
adapter in `packages/core/src/adapters/impl/models`, and its name added to the
`protocol` check. Prices are typed in, so update the row when a provider changes
them; the spending total is only as right as these.

A chat can be filed under a project and given its context: a copy of what the
dashboard knows, kept on the conversation and sent with every message, so what
the screen shows is what the model gets. `private.project_context` builds it.
For a client's project it holds status, activity titles and links, nothing else.
"Send to agent as spec" makes a task and a spec approval; nothing starts from it.

Models can look things up while they reply: projects, activity, build logs, agents,
agent sessions, approvals, tasks and automations. `chat/tools.ts` lists the tools. Each
one calls a `chat_read_...` function with the owner's own sign-in, never the service
key, so row level security applies, and those functions decide how little of a
client's project is shown: status, titles and links. None of these lookups
changes anything. What was looked up is kept in `messages.lookups`, and the monthly
limit is checked again between lookups. `chat_models.tools` turns this off for a
model that cannot use tools: set it to `none`.

They can also remember: `past_chats` searches the other saved chats, imported ones too,
and `read_past_chat` reads part of one, so the answer comes in the chat you are in, with
a link to its source. A client's chats (in a chat project, or with a title, named after
the client, or linked to its project) are only used from a chat in that client's chat
project. Files attached to old chats are not read. `chat_read_past_chats` is the one
lookup that runs as security definer, so it can use the search index; it checks for
the owner first. A reply may look back 4 times, in short pieces, to keep the cost down.

A chat can use the web once the globe next to its message box is on (`conversations.web`,
off in every new chat, never on in a client's chat). `ask_web` hands one question to a
second model (`chat/web.ts`, the model named in `chat_lookup_start`) that sees nothing else
and can only search and read pages. Before a question leaves, keys, client names and
addresses the owner did not type are taken out, and what was sent is listed under the reply.
Once a page has answered, every other tool is closed for that reply, so text on a page cannot
reach old chats or raise a card. A reply gets 3 questions; their cost is part of the reply's.

A question that needs real digging can be offered as deep research, with the web switch on or
off but never in a client's chat. `suggest_research` leaves a card with the brief, a model and
a spending limit. Start research calls `start_research`, which checks the limit against what is
left of the month's, and the `research` function hands the brief, and nothing else, to a
researcher on Anthropic's servers ([Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview),
in beta) whose only tools are web search and reading a page (`chat/research.ts`). Nobody waits
for it: pg_cron calls the function each minute, which takes one look and saves how it stands in
`research_jobs`. Anthropic enforces the limit: the session starts with 80% of it, and the rest
is released for writing up when the money or the time is up, or when it is stopped. Anthropic
only checks between steps, and one step can open many pages, so it is a target, not a hard stop:
the first $1 run cost $1.45. If the money runs out during the report it gets more, up to about
$2.50 past the limit, because without a report everything already spent is lost. The report becomes a message in the chat, an alert is raised, and
Anthropic's copy is deleted. The researcher itself is made on first use, and again when its
instructions change; its ids are the `research_setup` setting. Needs the `ANTHROPIC_API_KEY`
that chat uses. What it cost counts in the month's chat limit, as Research in the AI spend box.

Models set to `act` can also suggest: make a task, decide an approval, run an
automation. A suggestion only writes a row in `chat_actions`; the card under the
reply reads the real approval or automation from `chat_cards`. The page's Confirm
calls `confirm_chat_action`, which uses the same functions as Home and Automations.
No tool reaches it, so a model cannot confirm its own suggestion.

Images, PDFs and text files can be attached. The browser shrinks pictures, which
also drops a photo's location, and uploads to the private `chat-files` bucket;
`begin_chat_turn` then records them in `message_files`, taking type and size from
storage. The function reads them with the owner's sign-in. Text files go to the
model as text, so any model can read those; `chat_models.files` says whether it
also reads `image` and `pdf`, and a new model starts with neither. Every message
sends the chat's files again, which is why a chat holds at most 20 files and 10 MB
and a PDF at most 50 pages.

Old chats come in through `/chat/import`. The export is opened in the browser and
only its text goes to `import_chats`; `read-export.ts` knows both formats. A chat
is kept once, by the provider's own id. Search has no index: it took about half a
second over 48,000 messages, and an index would be larger than the text itself.

### Starting an agent

`agent-start` starts one Claude Code session in Anthropic's cloud, through the API
trigger of a scheduled task: "Koliseum builder: own projects", or for a client's project
"Koliseum builder: client projects". It needs the same `x-engine-secret` as `engine-tick`
and each task's address and token, as the function secrets `AGENT_BUILDER_FIRE_URL` and
`AGENT_BUILDER_TOKEN`, and `AGENT_CLIENT_FIRE_URL` and `AGENT_CLIENT_TOKEN`. It never repeats a request, because a repeat would start a
second session. The body goes as a stream for that reason: Deno's `fetch` resends
text by itself when a connection it was reusing drops.

Once a spec is approved, Home and the task's card in chat show a "Start an agent"
button (`start_agent`, listed by the `task_agents` view). In chat, `suggest_start` also
puts a card under the reply. The button, or Confirm on the card, records a row in `agent_starts` and sends `agent-start` its id,
nothing else; the session is told what the approval says. `private.check_agent_start`
decides what may start: only the repos in the `agent_repos` setting, or for a client's
project `client_agent_repos`, one session a repo at a time. **Each scheduled task's saved
instructions list the same repos**, so change both together.

agent-kit posts the session's cloud id with each run, which is how `agent_work` finds
the run of a start. The task is in progress once the session starts, and done when
one of its pull requests is merged.

The scheduled tasks have only agent-kit attached: a session that starts with several
repos loads no hooks, so it would not be logged. It adds the task's repo itself. What it
reports from agent-kit without having worked there, `agent-ingest` files under the task's
repo, so one session is one run. GitHub accepts a repo name in any letter case, so
`agent-ingest` records the name GitHub uses.

### A client's projects

**Not set up yet:** no client's repo is on the lists, and the environment and scheduled
task below don't exist. Set them up before adding the first one.

Their agents run in an environment of their own, "Koliseum clients". It holds none of the
owner's keys or connectors, and its network is limited. The one secret it needs, for
`agent-ingest`, is a network secret there: the proxy adds it to the request, and the
session cannot read it. `KOLISEUM_INGEST_SECRET` is set to a placeholder, because the hooks
do nothing without it. **GitHub access is not separated**: a session has the owner's, and
only its instructions keep it to the client's repo.

**This repository is public**, so which client repos are on the lists is recorded in the
database and nowhere here. The client's `agent-profile.yaml` belongs in the client's repo.

### Stopping an agent, and asking for changes

Claude Code has no documented way to stop a session from outside. So `stop_agent` sets
a flag on the start, and agent-kit's hook asks `agent-ingest` for it (`stop_status`)
after each action, then ends the turn. **An action already running finishes first**, and
an agent that takes no more actions simply finishes. A stop is never taken back:
background work wakes a session by itself, so a message does not mean Golden wrote it.

"Ask for changes" on a pull request (`request_changes`) starts a new session, the only
thing the API trigger can do, and tells it which pull request to carry on with. What
"Continue pull request" means is in the scheduled task's saved instructions, so change
those and `taskText` together. While an agent works on a task, nothing on it can be merged.

### Merging a pull request

Each task has a page, `/tasks/{approval id}`: the spec, the agent, and its pull
requests. One of Golden's own goes live from there (below), code and SQL together. What
follows is the merge itself, which a client's pull request has a button of its own for. Merging, and deciding on a lesson (below), are
**the only things Koliseum writes to GitHub**. `pull-request` merges, with
`GITHUB_TOKEN_MERGE`, a token used for that one request; everything it reads, it reads
with `GITHUB_TOKEN_OWN`.

Only Golden can merge, because the function hands the caller's own sign-in to
`begin_merge`, which wants the owner with the second factor. The service key does not
pass, so no automation, chat reply or agent session can. `task_pull` decides what may be merged: a
pull request reported by an agent started on that task, in a repo agents may work in. A
client's repo also has to be in `client_merge_repos`; without that, the client's team
merges on GitHub. The request names the commit that was on the page, and GitHub refuses
if the branch has moved. A failed or running check, a draft or a conflict stops it;
GitHub itself is the way around that. Each attempt is a row in `merges`.

Vercel's check on a commit links to its deployment, which is where the preview address
and, on the merged commit, "live" come from. Merging deploys what Vercel deploys: an Edge
Function in the same pull request still has to be deployed.

### Agents

An agent is a standing job for one of Golden's own projects, made on the Agents screen
(`agents`, changed only through `save_agent` and `set_agent_paused`). Run now
(`run_agent`) makes a task from the job and starts a session on it through `start_agent`.
Golden's tap is the approval, so the task's spec starts approved; if the session cannot
be started, no task is kept. From there it is an ordinary task, with the same page, Stop,
Ask for changes and Merge.

The session gets the job, the rule to do one thing in one pull request, and what
Koliseum shows about the project (`private.project_context`). A job that ended with
nothing to change is marked done when the agent next runs.

An agent can also be due every day or every week, at an hour in Manila time. The
`agent-jobs` pg_cron job calls `private.add_due_agent_jobs` every five minutes, which puts
a due agent's next job on Home as a pending spec and starts nothing. "Approve and start"
(`approve_agent_job`) does both at once, or neither. While an agent's last job is
unanswered, not started or still being worked on, that turn is skipped, and so are the
turns it misses while paused.

**Runs with** gives an agent its own model and accounts. Those belong to the scheduled task a
session starts from, so each combination is a scheduled task of its own, called a setup
(`agent_setups`). The Agents screen shows how to make one. Its address and token are the
function secrets `AGENT_SETUP_<KEY>_FIRE_URL` and `AGENT_SETUP_<KEY>_TOKEN`. `claim_agent_start`
says which setup a start is for, also when changes are asked for on an agent's pull request.
**One setup never stands in for another**: without its secrets, nothing starts. A setup in use
cannot be removed. Every setup has the same saved instructions (`agent/instructions.ts`), so a
change to them has to be pasted into each scheduled task.

### Agents that run in Claude

Some agents stay scheduled tasks in Claude, because Koliseum can't start or answer them.
`claude_agents` has a row for each, with a copy of its schedule; which ones there are is
recorded in the database and nowhere here. `job` says in a few lines what it does, for chat to
read; change it when its instructions in Claude change. Each one's instructions in Claude tell it to call
`report_claude_agent` when it starts and when it ends or needs the owner, through the owner's
Supabase connection. No sign-in may call it, the owner's included.

The `claude-agents` pg_cron job looks every five minutes. One that was due half an hour ago and
said nothing **didn't run**; one that started and said nothing for three hours **went quiet**.
Both raise an alert, and so does one that waits for the owner. A time changed or paused in
Claude has to be changed in the table too.

### New projects

**New project** on Home takes a name and what it should do, and shows what will be made.
Approve and create then has the `new-project` function make a private GitHub repo with
`GITHUB_TOKEN_CREATE` and a Vercel project connected to it with `VERCEL_TOKEN_OWN`.
`begin_new_project` wants the owner with the second factor, so no agent can make one.

Each attempt is a row in `new_projects`. **Everything is looked for before it is made**, so
Try again carries on after a failure and makes nothing twice. A repo or site that is not
this attempt's own is left alone. When all of it exists, `settle_new_project` adds the project,
puts its repo on `agent_repos`, and leaves its first version on Home as a spec to approve.

Vercel makes a project's **first deploy the live one**, even from a pull request's branch. So
the empty repo is deployed right away, and an agent's work stays a preview until it is merged.

**Add a database** also makes a Supabase database, through Vercel and with `VERCEL_TOKEN_OWN`,
because Supabase only lets Vercel make one in the account that has free room. The request names
the free plan, so it cannot start a paid one, and with no room nothing is made. Vercel sets
the project's variables itself, for previews and the live site: Koliseum never sees them.

`GITHUB_TOKEN_CREATE` has one permission, Repository creation, so it cannot change code.

### Go live

On the task page of one of Golden's own projects, one card shows everything a pull request
does to the live site, in order, with its SQL. **Go live** runs the SQL that goes first,
merges, waits for the production deploy, then runs the rest. It can be set for a time, up to
60 days ahead, and taken back until then. The page can be closed.

- **An agent says when each SQL file runs**, in its first line: `-- Go live: before the merge`,
  `after the merge`, `check` or `not run`. `taskText` tells it to and `turnOf` reads it. A file that
  doesn't say is never guessed at: one tap sends it back. Only files the pull request adds run.
- **Only what was shown runs.** The tap is a row in `go_lives` with the commit and each SQL
  file's git fingerprint. `begin_go_live` wants the owner with the second factor. If the code
  changes before it runs, it stops.
- **It runs without Golden there**, so it uses the service key, but `claim_go_live` and
  `begin_go_live_change` only hand out what is in that row. `private.tick_go_lives` hands over
  what is due every minute, and picks up again after a call that died. SQL that may have run is
  never sent again without a tap: the database's own history says whether it did.
- **The first failure stops it** and raises an alert. *Send to an agent to fix* continues the
  same pull request, or after the merge starts a new task. *Try again* carries on from that step.
- Not for clients' projects, a project with more than one database, or Koliseum's own database.

A database that Koliseum made is changed with `SB_TOKEN_APPLY`. Any other goes by the
connection it was found through: `SB_TOKEN_MAIN` is read with that and changed with
`SB_TOKEN_MAIN_APPLY`. Each needs one permission, Migrations, Read and write. A new account
needs its key added and nothing else. `GITHUB_TOKEN_MERGE` needs access to the repo, which is
checked before anything runs.

### Checking what went live

Going live ends with a check and one report (`go_live_checks`, `live-check.ts`):

1. **Koliseum** opens the front page and each page a `Live check: /menu shows …` line in the pull
   request names, and runs the `check` SQL. Anything wrong ends it here.
2. **An agent** looks at the site in a real browser at phone and computer size, because most sites
   are an empty page until a browser fills them in. It is told to look and change nothing, and has
   no passwords. `lookText` says what to save, and `take_live_look` reads it.
3. **The report** is on the task page, on Reports, in an alert and in Discord. *Something is wrong*
   offers a new agent task, another check, or *It's fine*. Nothing is undone or fixed by itself.

- **Check SQL cannot change anything.** The key only applies migrations, so a check is sent as one,
  read only, and always ends in an error. The database takes it back and records nothing, and which
  error came back says how it went.
- **Not checked is never called right**: no agent, no answer in half an hour, a check that did not
  run, or an answer without a verdict all end as *Live, but not fully checked*.
- With no site and no check SQL there is nothing to check, and it only says that it is live.

### Applying database changes by hand

For a pull request that was merged on GitHub, so its SQL did not run with it. On the task page
of a project whose database Koliseum made, **Database changes** shows each merged migration the database does not have
yet, with its SQL. Apply runs them in order through the `database-changes` function, with
`SB_TOKEN_APPLY`, and stops at the first that fails.

- **What was shown is what runs.** The page sends each file's git fingerprint, and nothing
  is applied if main holds anything else by then.
- **Only databases in `new_projects`** can be named (`task_database`), and never Koliseum's
  own, which the token could also reach. `begin_database_change` wants the owner with the
  second factor, so no agent can apply one.
- Supabase gives an applied change its own version number, so changes are matched by name.
- Each one is a row in `database_changes`, with the exact SQL and how it ended.

`SB_TOKEN_APPLY` has one permission, Migrations, for the organization the databases are in.

### Lessons from agents

Agents suggest lessons from their work, and follow one only once Golden approves it. Each
is a pull request on agent-kit that adds one file (`hooks/lessons.sh propose` there). The
scheduled task's saved instructions tell an agent when to suggest one.

Home lists them through the `lessons` function, straight from GitHub. Approve merges the
pull request and Reject closes it, with `GITHUB_TOKEN_MERGE`, which for closing also needs
the Pull requests permission. `begin_lesson` wants the owner with the second factor, so an
agent cannot approve its own. Each decision is a row in `lesson_decisions`.

**Only a pull request that adds one lesson file, and nothing else, can be approved here**,
and only as it was shown: agent-kit's rules and hooks run in every session. agent-kit is
public, so pull requests from copies of it are ignored, and a lesson names its session only
by a fingerprint, which `lesson_sources` turns back into the task and project.

### Inbox

Prospects to answer on LinkedIn (`/inbox`). Golden pastes what someone wrote, picks one
of two answers, sends it by hand, and taps Sent, which logs it on the lead in Zenyra
Pipeline. Koliseum sends nothing and stores none of it.

The page calls Pipeline directly (`apps/web/lib/pipeline.ts`) with Golden's own sign-in.
Pipeline checks that token with Koliseum's auth server, and that it is Golden's account
with the second factor, so there is no shared secret. Pipeline accepts calls from the
production address only, so previews of this page cannot load prospects.
`NEXT_PUBLIC_PIPELINE_URL` points it elsewhere for local work.

## Working rules

- **Never force-push.** Not `--force`, not `--force-with-lease`, in any spelling.
- **Never clone with `--depth`.** A shallow clone hides ancestry, so an ordinary
  fast-forward can look like a conflict. If a clone is already shallow, run
  `git fetch --unshallow origin main` before pushing.
- **If a push looks like a conflict, stop and report it.** Do not resolve it by
  force-pushing or rewriting history.
- **No commits on `main`.** Enforced by `.githooks/pre-commit`, which the root
  `prepare` script installs via `core.hooksPath` on `pnpm install`.
- **No client names.** This repo is public. `.githooks/pre-push` blocks a push that holds one, and
  `pnpm test` looks for them too. Both read `CLIENT_NAMES`, from the environment or
  `~/.agent-kit/secrets.env`, and refuse without it.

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
