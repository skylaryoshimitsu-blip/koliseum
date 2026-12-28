"use client";

/**
 * One conversation: sending, what is being written, the messages and the box to
 * write in. The Chat page and the floating chat are both made of these.
 *
 * Sending goes to the `chat` function, which holds the model providers' keys
 * and saves the reply as it is written. What is on screen while that happens is
 * a local copy; the saved rows replace it as soon as they are complete.
 */

import { useEffect, useRef, useState } from "react";
import {
  FILE_LIMITS,
  type ChatCardRow, type ChatLine, type ChatModelRow, type ChatSpecRow, type ConversationRow, type Lookup,
  type MessageRow, type MessageStatus, type ResearchRow, type TaskAgentRow, type WebSwitch,
} from "@koliseum/core";
import { stopReply } from "@/app/actions.ts";
import type { OpenChat } from "@/lib/shapes.ts";
import { createClient } from "@/lib/supabase/client.ts";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase/env.ts";
import { progressOf, useAgentRecheck } from "./agent-work.tsx";
import { ChatCard } from "./chat-card.tsx";
import { DraftFiles, prepareFile, SentFiles, uploadFile, type DraftFile, type ShownFile } from "./chat-files.tsx";
import { SpecAction } from "./chat-tools.tsx";
import { dollars, modelLabel } from "./chat-words.ts";
import { Markdown } from "./markdown.tsx";
import { useRefresh } from "./refresh.tsx";
import { ResearchCard, ResearchReport, useResearchRecheck, type ResearchChoices } from "./research.tsx";

const RECHECK_MS = 2_000;
/** In pixels. */
const NEAR_END = 120;

const ENDED: Partial<Record<MessageStatus, string>> = {
  cut_off: "Cut off before the end. Send “continue” to pick it up.",
  stopped: "Stopped.",
};

/** The turn being written, until the saved rows include it. */
interface Pending {
  question: string | null;
  files: ShownFile[];
  text: string;
  messageId: string | null;
  /** What it is looking up, until it writes again. */
  lookup: string | null;
}

/** What a new chat is linked to. */
const UNLINKED = { project: null as string | null, context: false };

export function useChatTurn(data: OpenChat, onStarted: (id: string) => void, link = UNLINKED) {
  const refresh = useRefresh();
  const { conversation, messages, cards, research, agents, models } = data;
  const [picked, setModel] = useState<string | null>(null);
  const model = picked ?? data.selectedModel;
  const [webPicked, setWeb] = useState<boolean | null>(null);
  const web: WebSwitch = data.web === "never" || webPicked === null ? data.web : webPicked ? "on" : "off";
  const [draft, setDraft] = useState("");
  const [attached, setAttached] = useState<DraftFile[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saved = pending?.messageId != null &&
    messages.some((m) => m.id === pending.messageId && m.status !== "streaming");
  const live = pending && !saved ? pending : null;
  const shown = live?.messageId
    ? messages.filter((m) => m.id !== live.messageId)
    : messages;
  const elsewhere = !live && messages.some((m) => m.status === "streaming");
  const busy = live !== null || elsewhere;
  const last = messages.at(-1);
  const canRetry = !busy && last?.role === "assistant" && (last.status === "failed" || last.status === "refused");

  // A reply still being written from another tab, or from before a reload, or a
  // run that a card started.
  const unfinished = elsewhere || cards.some((c) => c.run_status === "running");
  useEffect(() => {
    if (!unfinished) return;
    const timer = setInterval(() => refresh(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [unfinished, refresh]);
  useResearchRecheck(research);
  useAgentRecheck([...cards.map((c) => c.agent_progress), ...agents.map(progressOf)]);

  const chosenModel = models.find((m) => m.id === model);
  const unreadable = attached.find((f) => f.kind !== "text" && f.kind !== "zip" && !chosenModel?.files.includes(f.kind));

  async function attach(chosen: File[]) {
    if (chosen.length === 0) return;
    setError(null);
    setPreparing(true);
    const room = FILE_LIMITS.perMessage - attached.length;
    const results = await Promise.allSettled(chosen.slice(0, room).map(prepareFile));
    setAttached((now) => [...now, ...results.flatMap((r) => r.status === "fulfilled" ? [r.value] : [])]);
    const failed = results.find((r) => r.status === "rejected");
    if (failed) setError((failed.reason as Error).message);
    else if (chosen.length > room) setError(`Attach up to ${FILE_LIMITS.perMessage} files to a message.`);
    setPreparing(false);
  }

  async function send(content: string | null, files: DraftFile[] = []) {
    setError(null);
    setDraft("");
    setAttached([]);
    setPending({ question: content, files, text: "", messageId: null, lookup: null });
    let conversationId = conversation?.id ?? null;
    let started = false;
    try {
      const supabase = createClient();
      await Promise.all(files.map((f) => uploadFile(supabase, f)));
      const { data: { session } } = await supabase.auth.getSession();
      const response = await fetch(`${SUPABASE_URL}/functions/v1/chat`, {
        method: "POST",
        headers: {
          apikey: SUPABASE_PUBLISHABLE_KEY,
          authorization: `Bearer ${session?.access_token ?? ""}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          conversation: conversationId, model, content,
          project: link.project, context: link.context && link.project !== null,
          files: files.map(({ id, name }) => ({ path: id, name })),
          // Saved with the message, so what the switch showed is what the reply was given.
          ...(webPicked === null ? {} : { web: webPicked }),
        }),
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "That could not be sent. Try again.");
      }
      for await (const line of lines(response.body)) {
        if (line.type === "start") {
          started = true;
          conversationId = line.conversationId;
          setPending((p) => p && { ...p, messageId: line.messageId });
        } else if (line.type === "text") {
          setPending((p) => p && { ...p, text: p.text + line.text, lookup: null });
        } else if (line.type === "lookup") {
          setPending((p) => p && { ...p, lookup: line.label });
        }
      }
    } catch (cause) {
      if (!started) {
        setPending(null);
        setDraft(content ?? "");
        setAttached(files);
        setError(cause instanceof Error ? cause.message : "That could not be sent. Try again.");
        return;
      }
      // The connection dropped; the reply carries on and is picked up from its saved copy.
      setPending(null);
    }
    if (conversation) refresh();
    else onStarted(conversationId!);
  }

  const canSend = !busy && model !== "" && !preparing && !unreadable && (draft.trim() !== "" || attached.length > 0);

  function submit() {
    const content = draft.trim();
    if (canSend) void send(content, attached);
  }

  async function stop(messageId: string) {
    const result = await stopReply(messageId);
    if (!result.ok) setError(result.error ?? "Could not stop the reply.");
  }

  const stoppable = live?.messageId ?? messages.find((m) => m.status === "streaming")?.id;
  return {
    data, model, setModel, web, setWeb, draft, setDraft, attached, setAttached, preparing, error,
    live, shown, busy, canRetry, unreadable, canSend, stoppable, attach, send, submit, stop,
  };
}

export type ChatTurn = ReturnType<typeof useChatTurn>;

export function ModelPicker({ turn: { data: { models, providers }, model, setModel }, className = "" }: { turn: ChatTurn; className?: string }) {
  return (
    <select
      aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)}
      className={`min-w-0 rounded-[8px] border border-line-strong bg-field px-2 py-1.5 text-[13px] text-ink ${className}`}
    >
      {providers.map((p) => (
        <optgroup key={p.id} label={p.label}>
          {models.filter((m) => m.provider_id === p.id && (m.enabled || m.id === model)).map((m) => (
            <option key={m.id} value={m.id} disabled={!m.enabled}>
              {m.hint ? `${m.label} · ${m.hint}` : m.label}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

export function Thread({ turn, className, follow = false }: {
  turn: ChatTurn;
  className: string;
  /** Keeps up with a reply being written, unless scrolled away from its end. */
  follow?: boolean;
}) {
  const { data: { conversation, specs, cards, research, agents, files, models, providers, spentUsd, capUsd, messages }, live, shown, model } = turn;
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scroller.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages.length, live?.question]);
  const text = live?.text;
  useEffect(() => {
    const box = scroller.current;
    if (follow && text && box && box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END) box.scrollTop = box.scrollHeight;
  }, [follow, text]);
  return (
    <div ref={scroller} className={`min-h-0 overflow-y-auto ${className}`}>
      <div className="mx-auto flex max-w-[760px] flex-col gap-6">
        {shown.length === 0 && !live ? (
          <p className="m-0 text-[13px] text-muted">
            Ask anything. The model you pick answers, and each reply shows what it cost.
          </p>
        ) : null}
        {shown.map((m) => m.role === "user"
          ? <Question key={m.id} text={m.content} files={files.filter((f) => f.message_id === m.id)} />
          : research.some((r) => r.message_id === m.id)
          ? <ResearchReport key={m.id} job={research.find((r) => r.message_id === m.id)!} text={m.content} models={models} />
          : (
            <Reply
              key={m.id}
              message={m}
              models={models}
              source={conversation?.source ?? "koliseum"}
              spec={specs.find((s) => s.message_id === m.id)}
              cards={cards.filter((c) => c.message_id === m.id)}
              research={research}
              choices={{ models, providers, spentUsd, capUsd }}
              task={agents.find((t) => t.message_id === m.id)}
              chatTitle={conversation?.title ?? ""}
            />
          ))}
        {live && live.question !== null ? <Question text={live.question} files={live.files} /> : null}
        {live ? (
          <div aria-busy="true">
            <Byline label={modelLabel(models, model)} />
            {live.text ? <Markdown text={live.text} /> : null}
            {live.lookup ? <Working text={`Looking up ${live.lookup}…`} /> : live.text ? null : <Working />}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** The box to write in, with what goes wrong above it. */
export function Composer({ turn, rows }: { turn: ChatTurn; /** Its height while empty. */ rows: number }) {
  const { data: { models }, model, web, setWeb, draft, setDraft, attached, setAttached, preparing, error, busy, canRetry, unreadable, canSend, stoppable } = turn;
  const picker = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-col gap-2">
      {error ? <p role="alert" className="m-0 text-[13px] text-bad">{error}</p> : null}
      {unreadable ? (
        <p role="alert" className="m-0 text-[13px] text-warn">
          {modelLabel(models, model)} cannot read {unreadable.kind === "pdf" ? "PDFs" : "images"}. Pick another model, or remove the file.
        </p>
      ) : null}
      <DraftFiles files={attached} onRemove={(id) => setAttached((now) => now.filter((f) => f.id !== id))} />
      <form
        className="flex items-center gap-1 rounded-[14px] border border-line-strong bg-field px-1.5 py-1 focus-within:border-muted"
        onSubmit={(e) => {
          e.preventDefault();
          turn.submit();
        }}
      >
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          aria-label="Files to attach"
          onChange={(e) => {
            const chosen = [...e.target.files ?? []];
            e.target.value = "";
            void turn.attach(chosen);
          }}
        />
        <button
          type="button" aria-label="Attach files" title="Attach files" aria-busy={preparing}
          disabled={preparing || attached.length >= FILE_LIMITS.perMessage}
          onClick={() => picker.current?.click()}
          className={`${ICON} text-ink disabled:opacity-50 ${preparing ? "animate-pulse" : ""}`}
        >
          <Icon><path d="M12 5v14M5 12h14" /></Icon>
        </button>
        <button
          type="button" aria-label="Use the web" aria-pressed={web === "on"} disabled={web === "never"}
          title={WEB_TITLE[web]} onClick={() => setWeb(web !== "on")}
          className={web === "on"
            ? "flex h-9 flex-none items-center gap-1.5 rounded-full border border-accent bg-transparent px-2.5 text-[13px] whitespace-nowrap text-accent hover:bg-card-raised"
            : `${ICON} text-ink disabled:opacity-40`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3c2.6 2.6 3.8 5.7 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.7-3.8-9S9.4 5.6 12 3z" />
          </svg>
          {web === "on" ? "Web on" : null}
        </button>
        <textarea
          value={draft}
          onPaste={(e) => {
            const pasted = [...e.clipboardData.files];
            if (pasted.length === 0) return;
            e.preventDefault();
            if (!preparing) void turn.attach(pasted);
          }}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // On a phone, Enter stays a new line; there is a button to tap.
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            if (window.matchMedia("(pointer: coarse)").matches) return;
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }}
          rows={Math.min(8, Math.max(rows, draft.split("\n").length))}
          aria-label="Message"
          placeholder="Write a message"
          className="min-w-0 flex-1 resize-none border-0 bg-transparent px-1.5 py-2 text-[16px] text-ink focus-visible:outline-none sm:text-[14px]"
        />
        {busy ? (
          <button
            type="button" aria-label="Stop" title="Stop" disabled={!stoppable}
            onClick={() => stoppable && void turn.stop(stoppable)} className={`${ICON} text-blood`}
          >
            <Icon><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" /></Icon>
          </button>
        ) : (
          <button type="submit" aria-label="Send" title="Send" disabled={!canSend} className={`${ICON} text-blood`}>
            <Icon><path d="M20 5v7a3 3 0 0 1-3 3H5M9.5 10.5 5 15l4.5 4.5" /></Icon>
          </button>
        )}
      </form>
      {canRetry ? (
        <button
          type="button"
          onClick={() => void turn.send(null)}
          className="self-start border-0 bg-transparent p-0 text-[13px] text-accent hover:text-accent-bright"
        >
          Try again with {modelLabel(models, model)}
        </button>
      ) : null}
    </div>
  );
}

const WEB_TITLE: Record<WebSwitch, string> = {
  on: "This chat may use the web. Turn it off",
  off: "Let this chat use the web",
  never: "The web stays off in a client's chats",
};

const ICON = "flex size-10 flex-none items-center justify-center rounded-[10px] border-0 bg-transparent p-0 hover:bg-card-raised";

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

function Question({ text, files }: { text: string; files: ShownFile[] }) {
  return (
    <div className="flex max-w-[85%] flex-col gap-2 self-end rounded-[12px] bg-card-raised px-4 py-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
      <SentFiles files={files} />
      {text || null}
    </div>
  );
}

function Reply({ message: m, models, source, spec, cards, research, choices, task, chatTitle }: {
  message: MessageRow;
  models: ChatModelRow[];
  source: ConversationRow["source"];
  spec: ChatSpecRow | undefined;
  cards: ChatCardRow[];
  research: ResearchRow[];
  choices: ResearchChoices;
  task: TaskAgentRow | undefined;
  chatTitle: string;
}) {
  const tokens = (m.input_tokens ?? 0) + (m.cached_input_tokens ?? 0) + (m.cache_write_tokens ?? 0) + (m.output_tokens ?? 0);
  // A task card is already the way to send this reply on, unless it was put away or its spec was rejected.
  // Research is a question, not a job for an agent.
  const hasTask = cards.some((c) => c.kind === "start" || c.kind === "research" ||
    (c.kind === "task" && (c.state === "suggested" || (c.state === "confirmed" && spec?.decision !== "rejected"))));
  return (
    <div>
      <Byline
        label={modelLabel(models, m.model, source)}
        detail={tokens > 0
          ? `${tokens.toLocaleString("en-US")} tokens · ${m.cost_estimated ? "about " : ""}${dollars(m.cost_usd ?? 0)}`
          : undefined}
      />
      {m.content ? <Markdown text={m.content} /> : m.status === "streaming" ? <Working /> : null}
      {m.lookups.length > 0 ? <Lookups lookups={m.lookups} writing={m.status === "streaming"} /> : null}
      {m.error || ENDED[m.status] ? (
        <p className={`mt-2 mb-0 text-[12px] ${m.error ? "text-bad" : "text-warn"}`}>{m.error ?? ENDED[m.status]}</p>
      ) : null}
      {m.status === "streaming" ? null : cards.map((c) => c.kind === "research"
        ? <ResearchCard key={c.id} card={c} job={research.find((r) => r.action_id === c.id)} choices={choices} />
        : <ChatCard key={c.id} card={c} spec={spec} task={task} />)}
      {m.content && m.status !== "streaming" && !hasTask ? <SpecAction message={m} spec={spec} task={task} chatTitle={chatTitle} /> : null}
    </div>
  );
}

function Byline({ label, detail }: { label: string; detail?: string }) {
  return (
    <p className="mt-0 mb-1.5 text-[12px] text-faint">
      <span className="font-semibold text-muted">{label}</span>
      {detail ? ` · ${detail}` : null}
    </p>
  );
}

function Lookups({ lookups, writing }: { lookups: Lookup[]; writing: boolean }) {
  return (
    <p className="mt-2 mb-0 text-[12px] text-faint [overflow-wrap:anywhere]">
      Looked up: {lookups.map((l) =>
        l.ok ? l.label : `${l.label} (${l.ok === null ? (writing ? "in progress" : "not finished") : "not available"})`).join(" · ")}
    </p>
  );
}

function Working({ text = "Thinking…" }: { text?: string }) {
  return <p role="status" className="m-0 animate-pulse text-[13px] text-muted">{text}</p>;
}

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<ChatLine> {
  const reader = body.pipeThrough(new TextDecoderStream() as TransformStream<Uint8Array, string>).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const parts = (rest + value).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) if (part) yield JSON.parse(part) as ChatLine;
  }
}
