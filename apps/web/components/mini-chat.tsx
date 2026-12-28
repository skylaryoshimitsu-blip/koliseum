"use client";

/**
 * The floating chat, on every page but Chat. It lives in the root layout, so a
 * conversation carries on while moving between pages, and it is saved like any
 * other chat.
 */

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import type { OpenChat } from "@/lib/shapes.ts";
import { Composer, ModelPicker, Thread, useChatTurn } from "./chat-turn.tsx";
import { useFolds } from "./folds.tsx";
import { RefreshProvider } from "./refresh.tsx";

/** Which chat was open, so a reload keeps it. */
const KEPT = "mini-chat";
const WITHOUT = ["/chat", "/sign-in", "/mfa"];
const NOTHING: OpenChat = {
  conversation: null, messages: [], specs: [], cards: [], research: [], agents: [], files: [],
  models: [], providers: [], selectedModel: "", web: "off", spentUsd: 0, capUsd: 0,
};

const keep = (id: string | null) => {
  if (id) sessionStorage.setItem(KEPT, id);
  else sessionStorage.removeItem(KEPT);
};

/** The chat that is kept, or what a new one needs. */
async function read(): Promise<{ id: string | null; next: OpenChat | null }> {
  const id = sessionStorage.getItem(KEPT);
  const next = await fetch(`/chat/open${id ? `?id=${id}` : ""}`)
    .then((r) => r.ok ? r.json() as Promise<OpenChat> : null).catch(() => null);
  return { id, next };
}

export function MiniChat() {
  const path = usePathname();
  const away = WITHOUT.some((p) => path === p || path.startsWith(`${p}/`));
  const [data, setData] = useState(NOTHING);
  const [failed, setFailed] = useState(false);
  // Goes up for a new chat, so nothing of the last one is left.
  const [round, setRound] = useState(0);

  const refresh = useCallback(() => {
    return read().then(({ id, next }) => {
      // Another chat was opened, or a new one started, while this was on its way.
      if (sessionStorage.getItem(KEPT) !== id) return;
      setFailed(!next);
      if (!next) return;
      // It was deleted.
      if (id && !next.conversation) { keep(null); setRound((r) => r + 1); }
      setData(next);
    });
  }, []);
  useEffect(() => { if (!away) void refresh(); }, [away, refresh]);

  return (
    <RefreshProvider value={refresh}>
      <Box
        key={round} data={data} away={away} failed={failed}
        onStarted={(id) => { keep(id); refresh(); }}
        onNew={() => {
          keep(null);
          setData({ ...NOTHING, models: data.models, providers: data.providers, selectedModel: data.selectedModel });
          setRound(round + 1);
          refresh();
        }}
      />
    </RefreshProvider>
  );
}

function Box({ data, away, failed, onStarted, onNew }: {
  data: OpenChat;
  /** Not shown here, but a reply being written goes on. */
  away: boolean;
  failed: boolean;
  onStarted: (id: string) => void;
  onNew: () => void;
}) {
  const { folds } = useFolds();
  const turn = useChatTurn(data, onStarted);
  const [folded, setFolded] = useState(false);
  const { conversation } = data;
  const started = conversation !== null || turn.live !== null;
  const open = started && !folded;
  if (away) return null;

  return (
    <div className={`pointer-events-none print:hidden fixed inset-x-0 bottom-6 z-20 flex justify-center px-4 ${folds.menu ? "md:left-[48px]" : "md:left-[230px]"}`}>
      <section aria-label="Quick chat" className="pointer-events-auto flex w-full max-w-[560px] flex-col rounded-[18px] border border-line-strong bg-card shadow-[0_12px_40px_rgb(0_0_0/0.55)]">
        {started ? (
          <header className={`flex items-center gap-1 py-2 pr-2 pl-4 ${open ? "border-b border-line" : ""}`}>
            <h2 className="m-0 min-w-0 flex-1 truncate text-[13px] font-semibold">{conversation?.title ?? "New chat"}</h2>
            {open ? <ModelPicker turn={turn} className="max-w-[150px]" /> : null}
            {conversation ? <Link href={`/chat/${conversation.id}`} className={`${SMALL} text-accent`}>Open in Chat</Link> : null}
            <button type="button" disabled={turn.busy} onClick={onNew} className={`${SMALL} text-muted hover:text-ink disabled:opacity-50`}>New</button>
            <button type="button" aria-expanded={open} onClick={() => setFolded(open)} className={`${SMALL} text-muted hover:text-ink`}>{open ? "Hide" : "Show"}</button>
          </header>
        ) : null}
        {open ? <Thread turn={turn} follow className="max-h-[min(46dvh,440px)] px-4 py-4" /> : null}
        <div className={started ? "p-2" : ""}>
          {failed ? <p role="alert" className="m-0 px-3 py-2 text-[13px] text-bad">The chat could not be loaded. Reload the page to try again.</p> : null}
          {/* Sending brings the conversation back into view. */}
          <div onSubmit={() => setFolded(false)}><Composer turn={turn} rows={1} /></div>
        </div>
      </section>
    </div>
  );
}

const SMALL = "flex-none rounded-[8px] border-0 bg-transparent px-2 py-1.5 text-[12px]";
