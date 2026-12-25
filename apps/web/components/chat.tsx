"use client";

/**
 * The Chat screen: conversations on the left, the open one on the right.
 *
 * Sending goes to the `chat` function, which holds the model providers' keys
 * and saves the reply as it is written. What is on screen while that happens is
 * a local copy; the saved rows replace it as soon as they are complete.
 */

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  FILE_LIMITS,
  type ChatCardRow, type ChatLine, type ChatModelRow, type ChatSpecRow, type ConversationRow, type Lookup,
  type MessageRow, type MessageStatus, type TaskAgentRow,
} from "@koliseum/core";
import { stopReply } from "@/app/actions.ts";
import type { ChatData } from "@/lib/shapes.ts";
import { createClient } from "@/lib/supabase/client.ts";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase/env.ts";
import { progressOf, useAgentRecheck } from "./agent-work.tsx";
import { ChatCard } from "./chat-card.tsx";
import { DraftFiles, prepareFile, SentFiles, uploadFile, type DraftFile, type ShownFile } from "./chat-files.tsx";
import { useFolds } from "./folds.tsx";
import { ChatList } from "./chat-list.tsx";
import { ChatDetails, NewChatDetails, SpecAction } from "./chat-tools.tsx";
import { chatHref, dollars, modelLabel } from "./chat-words.ts";
import { Markdown } from "./markdown.tsx";
import type { ShellProject } from "./shell.tsx";

const RECHECK_MS = 2_000;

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

export function Chat({ data, projects, now }: { data: ChatData; projects: ShellProject[]; now: string }) {
  const router = useRouter();
  const { conversations, filter, conversation, messages, specs, cards, agents, files, models, providers, spentUsd, capUsd } = data;

  const [model, setModel] = useState(data.selectedModel);
  const [draft, setDraft] = useState("");
  const [attached, setAttached] = useState<DraftFile[]>([]);
  const [preparing, setPreparing] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const { folds, fold } = useFolds();
  // A new chat starts in the project the list is showing, until another is picked.
  const [picked, setPicked] = useState<{ project: string | null } | null>(null);
  const [withContext, setWithContext] = useState(false);
  const newProject = picked ? picked.project : filter.project;
  const end = useRef<HTMLDivElement>(null);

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
    const timer = setInterval(() => router.refresh(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [unfinished, router]);
  useAgentRecheck([...cards.map((c) => c.agent_progress), ...agents.map(progressOf)]);

  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messages.length, live?.question]);

  const chosenModel = models.find((m) => m.id === model);
  const unreadable = attached.find((f) => f.kind !== "text" && !chosenModel?.files.includes(f.kind));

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
          project: newProject, context: withContext && newProject !== null,
          files: files.map(({ id, name }) => ({ path: id, name })),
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
    if (conversation) router.refresh();
    else {
      const project = newProject === filter.project ? filter.project : null;
      router.push(chatHref(`/chat/${conversationId}`, { query: "", project }));
    }
  }

  const canSend = !busy && !preparing && !unreadable && (draft.trim() !== "" || attached.length > 0);

  function submit() {
    const content = draft.trim();
    if (canSend) void send(content, attached);
  }

  async function stop(messageId: string) {
    const result = await stopReply(messageId);
    if (!result.ok) setError(result.error ?? "Could not stop the reply.");
  }

  const cost = messages.reduce((sum, m) => sum + (m.cost_usd ?? 0), 0);
  const stoppable = live?.messageId ?? messages.find((m) => m.status === "streaming")?.id;

  return (
    <div className="flex min-h-0 flex-1">
      <aside
        aria-label="Conversations"
        className={`${listOpen ? "flex" : "hidden"} w-full flex-none flex-col gap-3 border-r border-line bg-panel px-3 py-5 lg:w-[280px] ${folds.chats ? "lg:hidden" : "lg:flex"}`}
      >
        <ChatList
          rows={conversations}
          filter={filter}
          projects={projects}
          models={models}
          openId={conversation?.id ?? null}
          now={now}
          onOpen={() => setListOpen(false)}
          onHide={() => { setListOpen(false); fold("chats", true); }}
        />
      </aside>

      <section
        aria-label={conversation?.title ?? "New chat"}
        className={`${listOpen ? "hidden" : "flex"} min-w-0 flex-1 flex-col lg:flex`}
      >
        <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5">
          <button
            type="button"
            onClick={() => { setListOpen(true); fold("chats", false); }}
            className={`rounded-[8px] border border-line-strong bg-card px-2.5 py-1.5 text-[12px] text-ink ${folds.chats ? "" : "lg:hidden"}`}
          >
            All chats
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="m-0 truncate text-[16px] font-bold">{conversation?.title ?? "New chat"}</h1>
            <p className="m-0 text-[12px] text-muted">
              {conversation ? `${dollars(cost)} in this chat · ` : ""}
              {dollars(spentUsd)} of ${capUsd} this month
            </p>
          </div>
          <label className="flex max-w-full min-w-0 items-center gap-2 text-[12px] text-muted">
            Model
            <select
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="min-w-0 rounded-[8px] border border-line-strong bg-field px-2 py-1.5 text-[13px] text-ink"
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
          </label>
        </header>
        {conversation ? <ChatDetails chat={conversation} projects={projects} /> : (
          <NewChatDetails
            projects={projects}
            project={newProject}
            withContext={withContext}
            onProject={(project) => setPicked({ project })}
            onContext={setWithContext}
          />
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
          <div className="mx-auto flex max-w-[760px] flex-col gap-6">
            {shown.length === 0 && !live ? (
              <p className="m-0 text-[13px] text-muted">
                Ask anything. The model you pick answers, and each reply shows what it cost.
              </p>
            ) : null}
            {shown.map((m) => m.role === "user"
              ? <Question key={m.id} text={m.content} files={files.filter((f) => f.message_id === m.id)} />
              : (
                <Reply
                  key={m.id}
                  message={m}
                  models={models}
                  source={conversation?.source ?? "koliseum"}
                  spec={specs.find((s) => s.message_id === m.id)}
                  cards={cards.filter((c) => c.message_id === m.id)}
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
            <div ref={end} />
          </div>
        </div>

        <footer className="border-t border-line px-5 py-4">
          <div className="mx-auto flex max-w-[760px] flex-col gap-2">
            {error ? <p role="alert" className="m-0 text-[13px] text-bad">{error}</p> : null}
            {unreadable ? (
              <p role="alert" className="m-0 text-[13px] text-warn">
                {modelLabel(models, model)} cannot read {unreadable.kind === "pdf" ? "PDFs" : "images"}. Pick another model, or remove the file.
              </p>
            ) : null}
            <DraftFiles files={attached} onRemove={(id) => setAttached((now) => now.filter((f) => f.id !== id))} />
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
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
                  void attach(chosen);
                }}
              />
              <button
                type="button"
                disabled={preparing || attached.length >= FILE_LIMITS.perMessage}
                onClick={() => picker.current?.click()}
                className="rounded-[10px] border border-line-strong bg-card px-3 py-2.5 text-[13px] text-ink disabled:opacity-50"
              >
                {preparing ? "Adding…" : "Attach"}
              </button>
              <textarea
                value={draft}
                onPaste={(e) => {
                  const pasted = [...e.clipboardData.files];
                  if (pasted.length === 0) return;
                  e.preventDefault();
                  if (!preparing) void attach(pasted);
                }}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  // On a phone, Enter stays a new line; there is a Send button to tap.
                  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
                  if (window.matchMedia("(pointer: coarse)").matches) return;
                  e.preventDefault();
                  submit();
                }}
                rows={Math.min(8, Math.max(2, draft.split("\n").length))}
                aria-label="Message"
                placeholder="Write a message"
                className="min-w-0 flex-1 resize-none rounded-[10px] border border-line-strong bg-field px-3 py-2.5 text-[16px] text-ink sm:text-[14px]"
              />
              {busy ? (
                <button
                  type="button"
                  disabled={!stoppable}
                  onClick={() => stoppable && void stop(stoppable)}
                  className="rounded-[10px] border border-line-strong bg-card-raised px-4 py-2.5 text-[13px] font-semibold text-ink disabled:opacity-50"
                >
                  Stop
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!canSend}
                  className="rounded-[10px] border-0 bg-accent px-4 py-2.5 text-[13px] font-semibold text-ground disabled:opacity-50"
                >
                  Send
                </button>
              )}
            </form>
            {canRetry ? (
              <button
                type="button"
                onClick={() => void send(null)}
                className="self-start border-0 bg-transparent p-0 text-[13px] text-accent hover:text-accent-bright"
              >
                Try again with {modelLabel(models, model)}
              </button>
            ) : null}
          </div>
        </footer>
      </section>
    </div>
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

function Reply({ message: m, models, source, spec, cards, task, chatTitle }: {
  message: MessageRow;
  models: ChatModelRow[];
  source: ConversationRow["source"];
  spec: ChatSpecRow | undefined;
  cards: ChatCardRow[];
  task: TaskAgentRow | undefined;
  chatTitle: string;
}) {
  const tokens = (m.input_tokens ?? 0) + (m.cached_input_tokens ?? 0) + (m.cache_write_tokens ?? 0) + (m.output_tokens ?? 0);
  // A task card is already the way to send this reply on, unless it was put away or its spec was rejected.
  const hasTask = cards.some((c) => c.kind === "start" ||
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
      {m.status === "streaming" ? null : cards.map((c) => <ChatCard key={c.id} card={c} spec={spec} task={task} />)}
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
