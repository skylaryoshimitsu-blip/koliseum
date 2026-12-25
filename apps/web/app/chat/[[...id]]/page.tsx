import { notFound, redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { loadChat, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Chat } from "@/components/chat.tsx";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function ChatPage({ params, searchParams }: PageProps<"/chat/[[...id]]">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { id: [id = null, ...rest] = [] } = await params;
  const { q, project } = await searchParams;
  const filter = {
    query: typeof q === "string" ? q.slice(0, 200) : "",
    project: typeof project === "string" && UUID.test(project) ? project : null,
  };
  const now = new Date();
  const [data, shell] = await Promise.all([loadChat(id, filter), loadShell()]);
  if (rest.length > 0 || (id && !data.conversation)) notFound();

  return (
    <Shell
      fill
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, now)}
    >
      <Chat key={id ?? "new"} data={data} projects={shellProjects(shell.projects)} now={now.toISOString()} />
    </Shell>
  );
}
