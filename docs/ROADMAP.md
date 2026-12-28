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

**Status: live.** The old Claude and ChatGPT chats are imported.

Chat with a model picker, projects, tags, search, project context, sending a reply
to the agent as a spec, a one-time import of old Claude and ChatGPT chats, memory (a chat can
search and read the other saved chats), and the web: a switch in each chat, off until it
is turned on, and never on in a client's chats.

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

**Status: live.** It needs no VPS: agents run in the Claude cloud sessions Koliseum
already starts. The exit test passed on December 25, 2026.

1. An Agents screen to create, edit, pause and run agents, each with a name, a job and
   one of Golden's own projects.
2. Schedules. When an agent is due, its next job waits on Home for Golden to approve.
   If the last one is still waiting, no other is added. Letting trusted agents run
   alone may be looked at after January 6, 2027.

Merging stays with Golden, and agents cannot change databases or settings.

Agents that run in Claude on their own schedule stay there. The Agents page shows what each
one last did, and an alert says when one needs Golden or didn't run.

- Exit test: a weekly maintenance agent on Zenyra Pipeline proposes a fix on schedule,
  and it goes live, all from Koliseum.

## Phase 6.5: New projects, and agents with their own model or accounts

**Status: live.** New projects, their databases, applying database changes from Koliseum,
and agents with their own model or accounts. The exit test passed on December 25, 2026,
with one repair: Vercel refused the first try at making the database. The cause is fixed.

- Building a whole new project: its GitHub repo, Vercel project and Supabase project.
  Golden approves each new project before anything is created.
- A different AI model or different accounts for one agent. Each combination is its own
  scheduled task, which Golden sets up once in Claude Code when an agent needs it.

- Exit test: a new app goes from an idea to a live address with its own database,
  without Golden opening GitHub, Vercel or Supabase.

## Finish: Settings, design and alerts

**Status: live.** The Settings page, the redesign, reports and the log inside Koliseum,
and alerts in Koliseum and on the phone, with a switch for each kind there and in Discord.
Left to do: the end of the automations' trial (Phase 3), and checking a pop-up on Golden's
phone.

## Hand-offs: from a zip to live in two taps

**Status: in progress.** Golden drops in a hand-off, taps Approve, and later taps Go live.
Agents do everything in between.

1. Take the whole hand-off. Chat accepts a zip and turns it into one plan. Approving the
   plan starts the agent, and the files go with it. Agents work in all of Golden's own
   projects. **Built.**
2. One Go live button. It shows the code changes and the SQL together, and one tap runs
   them in the right order, at a set time if needed, on older databases too. **Built.**
3. Check and report. Koliseum checks the live site and data, sends the result, and stops
   and says what happened when something fails. **Built.**

- Exit test: a real hand-off goes live with Golden only tapping twice.

## Deep research in chat

**Status: built, not live yet.** Chat offers a research card when a question needs real
digging, on any subject and without a switch. A researcher works in the background and its
report comes back into the chat with sources, inside a spending limit. Never in a client's
chat.

- Exit test: a real question comes back as a report Golden can use.

## Phase 7: Communication and prospecting inbox

**Status: moved to Zenyra Pipeline, after Koliseum is fully set up.** Step 1, LinkedIn
replies, is live in Koliseum's Inbox and stays there until the move. Nothing more of
this phase is built in Koliseum.

Koliseum is for running projects. Answering people is Pipeline's job: it already has
the leads, the replies waiting and Draft DM. Plan the move then, and wait for
Golden's OK.

1. LinkedIn replies: "Answer their message" in the Draft DM window. Paste their words,
   get two answers, copy, tap Sent. The writing and logging already run in Pipeline
   (`api/_lib/inbox-route.js` there). Drafts only; Golden sends them.
2. Reading email: sorted, matched to leads, with replies drafted. Only the owner's
   Pipeline sign-in may see it, because that mailbox also gets bills and alerts.
3. Sending email replies, each only after Golden's tap.
4. Koliseum: remove the Inbox page. Home shows how many prospects are waiting, linking
   to Pipeline.

- Check first: how well Pipeline works on a phone.
- Exit test: from the phone, Golden answers and logs one real LinkedIn reply, and
  answers one real email.
