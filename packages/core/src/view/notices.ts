/** What the Reports and Log pages show, and the switches for it in Settings. */

/** A row of public.reports. `pdf` itself is only read to download it. */
export interface ReportRow {
  id: string;
  kind: string;
  summary: string | null;
  body: string;
  status: string;
  has_pdf: boolean;
  project_ids: string[];
  at: string;
  /** The task a failed deploy was filed as, and the approval its fix asked for. */
  fix_task: string | null;
  fix_status: string | null;
  fix_approval: string | null;
  fix_decision: "pending" | "approved" | "rejected" | null;
}

/** A row of public.notices, without its PDF. */
export interface NoticeRow {
  id: string;
  kind: NoticeKind;
  repo: string | null;
  body: string;
  at: string;
}

/** A row of public.alerts: something the owner is told about, here and on their phone. */
export interface AlertRow {
  id: string;
  kind: NoticeKind;
  title: string;
  body: string;
  at: string;
  read_at: string | null;
}

export type NoticeKind = "approvals" | "agents" | "alerts" | "reports" | "lessons" | "log";

/** The switches, in the order Settings shows them. */
export const NOTICE_KINDS: { kind: NoticeKind; label: string; about: string }[] = [
  { kind: "approvals", label: "Approvals", about: "Something needs your approval. It always shows on Home." },
  { kind: "agents", label: "Agent finished", about: "A session ended, failed or was stopped" },
  { kind: "alerts", label: "Problems", about: "Failed deploys, a check of the live site that found something wrong, stuck agents, critical database warnings, and checks or automations that went wrong" },
  { kind: "reports", label: "Reports", about: "Work reports, checks after going live, the morning brief and the weekly report" },
  { kind: "lessons", label: "Lessons", about: "A new lesson to approve or reject" },
  { kind: "log", label: "Session log", about: "Sessions starting, commits, pushes, plans and proof" },
];

export const REPORT_KINDS: Record<string, string> = {
  "work.report": "Work report",
  "weekly.report": "Weekly report",
  "morning.brief": "Morning brief",
  "database.check": "Database check",
  "deploy.triage": "Failed deploy",
  "live.check": "Live check",
};

/** The repos or projects a work report covers, from its summary "a, b: 1 PR, 2 commits". */
function covered(summary: string | null): string {
  return /^(.+): \d+ PRs?, \d+ commits?$/.exec(summary ?? "")?.[1] ?? "";
}

export function reportTitle({ kind, summary }: Pick<ReportRow, "kind" | "summary">): string {
  const names = kind === "work.report" ? covered(summary) : "";
  return `${REPORT_KINDS[kind] ?? kind}${names ? `: ${names}` : ""}`;
}

export interface ReportText {
  title: string;
  subtitle: string;
  sections: { heading: string; items: string[] }[];
}

/** A work report's stored text, back in the parts its PDF is made of. */
export function readWorkReport(report: Pick<ReportRow, "summary" | "body">): ReportText {
  const [subtitle = "", ...lines] = report.body.split("\n");
  const sections: ReportText["sections"] = [];
  for (const line of lines) {
    const heading = /^\*\*(.+)\*\*$/.exec(line)?.[1];
    if (heading) sections.push({ heading, items: [] });
    else if (line.startsWith("• ")) sections.at(-1)?.items.push(line.slice(2));
  }
  return { title: `Work Report: ${covered(report.summary)}`, subtitle, sections };
}

/** Text written for Discord, as Markdown: there every line break counts, and "•" makes a list. */
export function fromDiscord(text: string): string {
  let code = false;
  let last: "list" | "text" | "none" = "none";
  return text.split("\n").map((line) => {
    if (line.startsWith("```")) code = !code;
    if (code || line.startsWith("```")) { last = "none"; return line; }
    const item = /^(\s*)(?:•|[-*]) (.*)$/.exec(line);
    const kind = item ? "list" : line.trim() ? "text" : "none";
    // Without an empty line, text after a list would join its last point.
    const gap = kind === "text" && last === "list" ? "\n" : "";
    last = kind;
    return `${gap}${item ? `${item[1]}- ${item[2]}` : kind === "text" ? `${line}  ` : line}`;
  }).join("\n");
}
