import { notFound, redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadChat, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Chat } from "@/components/chat.tsx";

export default async function ChatPage({ params }: PageProps<"/chat/[[...id]]">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { id: [id = null, ...rest] = [] } = await params;
  const now = new Date();
  const [data, shell] = await Promise.all([loadChat(id), loadShell()]);
  if (rest.length > 0 || (id && !data.conversation)) notFound();

  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, now)}
    >
      <Chat key={id ?? "new"} data={data} now={now.toISOString()} />
    </Shell>
  );
}
