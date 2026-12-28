import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { reportParts } from "@koliseum/core";
import { readSession } from "@/lib/supabase/server.ts";
import { loadResearch, loadShell } from "@/lib/data.ts";
import { shellProjects, engineStatus } from "@/lib/shell-props.ts";
import { Markdown } from "@/components/markdown.tsx";
import { PrintReport, ReportFacts } from "@/components/research.tsx";
import { Shell } from "@/components/shell.tsx";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Also the name a saved PDF is given. */
export async function generateMetadata({ params }: PageProps<"/research/[id]">): Promise<Metadata> {
  const { id } = await params;
  const found = UUID.test(id) ? await loadResearch(id) : null;
  return { title: found ? found.job.title : "Koliseum" };
}

/** One research report, whole. Printed, it is only the report, dark on white. */
export default async function ResearchPage({ params, searchParams }: PageProps<"/research/[id]">) {
  const session = await readSession();
  if (!session.userId) redirect("/sign-in");
  if (session.needsEnrolment || session.needsSecondFactor) redirect("/mfa");

  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const [found, shell, { print }] = await Promise.all([loadResearch(id), loadShell(), searchParams]);
  if (!found) notFound();
  const { job, report } = found;
  const { title } = reportParts(report);

  return (
    <Shell
      projects={shellProjects(shell.projects)}
      engine={engineStatus(shell.connections, shell.syncStates, new Date())}
    >
      <article className="flex min-h-screen max-w-[860px] flex-col gap-5 px-5 py-6 sm:px-8 sm:py-7 print:min-h-0 print:p-0">
        <div>
          <Link href={`/chat/${job.conversation_id}`} className="text-[13px] print:hidden">← Its chat</Link>
          <h1 className="mt-2 mb-0 text-[24px] font-bold tracking-[-0.01em] [overflow-wrap:anywhere]">{title ?? job.title}</h1>
          <ReportFacts job={job} />
        </div>
        <div className="print:hidden"><PrintReport now={print !== undefined} /></div>
        <div className="text-[14px] leading-relaxed"><Markdown text={title ? report.replace(/^\s*# +.+\n?/, "") : report} /></div>
        <details className="text-[13px] text-muted print:hidden">
          <summary className="cursor-pointer">What the researcher was asked</summary>
          <p className="mt-2 mb-0 whitespace-pre-line [overflow-wrap:anywhere]">{job.brief}</p>
        </details>
      </article>
    </Shell>
  );
}
