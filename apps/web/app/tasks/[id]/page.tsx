import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { readSession } from "@/lib/supabase/server.ts";
import { hasDatabase, loadShell, loadTask } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Shell } from "@/components/shell.tsx";
import { Task } from "@/components/task.tsx";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One agent task: what was asked, how it is going, and merging what came out of it. */
export default async function TaskPage({ params }: PageProps<"/tasks/[id]">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [task, shell, database] = await Promise.all([loadTask(id), loadShell(), hasDatabase(id)]);
  if (!task) notFound();

  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, new Date())}
    >
      <div className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7">
        <div>
          <Link href="/#waiting" className="text-[13px]">← Home</Link>
          <h1 className="mt-2 mb-0 text-[24px] font-bold tracking-[-0.01em] [overflow-wrap:anywhere]">{task.title}</h1>
          <p className="mt-1.5 mb-0 flex flex-wrap gap-x-4 text-[13px] text-muted">
            {task.project ? <span>{task.project}</span> : null}
            {task.conversation_id ? <Link href={`/chat/${task.conversation_id}`}>Open its chat</Link> : null}
          </p>
        </div>
        <Task task={task} database={database} />
      </div>
    </Shell>
  );
}
