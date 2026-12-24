# Koliseum roadmap

What gets built, in what order, and when a phase counts as done. Read this at the
start of every Koliseum session. The full plan, with the reasons, is the
[Koliseum plan](https://claude.ai/artifact/BWU4GAeAB6hxHUqwncxVPq).

Update the status line of a phase in the same PR that changes it.

## Phase 1: Read-only hub

**Status: live.**

Core tables, the projects list, GitHub, Vercel and Supabase status, and the Home
screen with health cards and an activity feed.

- Exit test: Golden checks Home instead of the three consoles for a full week.

## Phase 2: Logging and approvals

**Status: live.**

Agent runs and approvals recorded in Koliseum, and approving from the web or Discord.

- Exit test: every agent run shows up with its diff and logs; one approval made from a phone.

## Phase 3: First automations

**Status: live, in probation until January 6, 2027.**

Events and schedules, and the first four automations: failed deploy triage, work
reports, the morning brief and the nightly database check.

- Exit test: two weeks of clean runs, with the output spot-checked against live systems.

## Phase 4: Native chat

**Status: live, not finished.** Left to do: importing the ChatGPT export once
Golden has it.

Chat with a model picker, projects, tags, search, project context, sending a reply
to the agent as a spec, and a one-time import of old Claude and ChatGPT chats.

- Exit test: new AI conversations start in Koliseum by default.

## Phase 4.5: Koliseum tools in chat (after Phase 4's basic chat works)

**Status: live.** Read tools, action tools with confirm cards, files and screenshots,
and starting an agent on an approved spec. The exit test passed on December 23, 2026.

The chat model gets tools that act on Koliseum itself, through the model-provider adapter's tool calling.

- Read tools, on by default: project health and resources, recent events and build logs, runs with summaries and PRs, approvals waiting, tasks, automation history, connection status.
- Action tools, always gated: draft a spec or task, approve or reject an approval, run an automation now, start an agent task. Each shows a confirm card in chat; anything touching production still goes through the normal gates (spec, production merge, production SQL).
- Attach context: a project's current state, files and screenshots (on models that support them).
- Safety: tools read through Golden's signed-in access (row-level security), never the service key; every tool call is logged on the run; local models get read tools only.
- Exit test: Golden asks "why is X failing?" and "what's waiting on me?" from his phone, gets correct answers from live data, and approves one real item from chat.

## Phase 5: Full agent tasks

**Status: live.** A page per task with Merge, Stop and Ask for changes; all client
repos visible; and agent lessons approved on Home. Agents can work on client projects,
but none uses it yet; it needs the one-time setup in the README first. The exit test
passed on December 24, 2026, with one repair: the pull request had to be attached to
its task by hand. The cause is fixed.

Start Claude Code tasks from the dashboard, from spec to merge with gates.
Self-learning notes change the system only after Golden confirms.

- Exit test: a real Zenyra or client task goes from spec to merged without opening a terminal.

## Phase 6: Agents

**Status: not started.** Needs the engine on a VPS.

An Agents screen to create and manage agents: name, role, projects, the tools and
accounts each may use, model, schedule and approval rules, with templates for
common ones.

## Phase 7: Communication and prospecting inbox

**Status: not started.**

One inbox for email, Discord and prospect threads, linked to Zenyra Pipeline leads.
Agents draft replies. Email can send itself only for categories Golden turns on.
LinkedIn is drafts only; Golden sends them.
