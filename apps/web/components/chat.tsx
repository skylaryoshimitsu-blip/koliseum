"use client";

/** The Chat screen: conversations on the left, the open one on the right. */

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ChatData } from "@/lib/shapes.ts";
import { ChatList } from "./chat-list.tsx";
import { ChatDetails, NewChatDetails } from "./chat-tools.tsx";
import { Composer, ModelPicker, Thread, useChatTurn } from "./chat-turn.tsx";
import { dollars } from "./chat-words.ts";
import { useFolds } from "./folds.tsx";
import type { ShellProject } from "./shell.tsx";

export function Chat({ data, projects, now }: { data: ChatData; projects: ShellProject[]; now: string }) {
  const router = useRouter();
  const { conversations, filter, conversation, messages, models, spentUsd, capUsd } = data;
  const [listOpen, setListOpen] = useState(false);
  const { folds, fold } = useFolds();
  // What a new chat is linked to.
  const [newProject, setNewProject] = useState<string | null>(null);
  const [withContext, setWithContext] = useState(false);
  const turn = useChatTurn(data, (id) => router.push(`/chat/${id}`), { project: newProject, context: withContext });
  const cost = messages.reduce((sum, m) => sum + (m.cost_usd ?? 0), 0);

  return (
    <div className="flex min-h-0 flex-1">
      {/* Lighter than the chat beside it, with the main menu's shadow falling on it. */}
      <aside
        aria-label="Conversations"
        className={`${listOpen ? "flex" : "hidden"} w-full flex-none flex-col gap-3 border-r border-line bg-card px-3 py-5 md:max-lg:pr-[120px] lg:w-[280px] lg:shadow-[inset_16px_0_16px_-12px_rgb(0_0_0/0.8)] ${folds.chats ? "lg:hidden" : "lg:flex"}`}
      >
        <ChatList
          rows={conversations}
          filter={filter}
          projects={data.chatProjects}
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
        <header className="flex flex-wrap items-center gap-3 border-b border-line px-5 py-3.5 md:pr-[120px]">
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
            <span aria-hidden="true">Model</span>
            <ModelPicker turn={turn} />
          </label>
        </header>
        {conversation ? <ChatDetails chat={conversation} projects={projects} /> : (
          <NewChatDetails
            projects={projects}
            project={newProject}
            withContext={withContext}
            onProject={setNewProject}
            onContext={setWithContext}
          />
        )}

        <Thread turn={turn} className="flex-1 px-5 py-6" />

        <footer className="border-t border-line px-5 py-4">
          <div className="mx-auto max-w-[760px]"><Composer turn={turn} rows={2} /></div>
        </footer>
      </section>
    </div>
  );
}
