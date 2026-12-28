/**
 * What of a research report the chat shows: all but its Details, which are on
 * the report's own page, with the sources apart. A report without the usual
 * headings is shown whole.
 */
export interface ReportParts {
  title: string | null;
  short: string;
  /** The list of sources, without its heading. */
  sources: string | null;
  sourceCount: number;
}

export function reportParts(report: string): ReportParts {
  const title = /^\s*# +(.+)\n?/.exec(report);
  const body = (title ? report.slice(title[0].length) : report).trim();
  const parts = body.split(/^(?=## )/m);
  const is = (name: string) => (part: string) => new RegExp(`^## +${name}\\b`, "i").test(part);
  const usual = parts.some(is("short answer"));
  const sources = usual ? parts.find(is("sources"))?.replace(/^.*\n?/, "").trim() || null : null;
  return {
    title: title?.[1]?.trim() ?? null,
    short: (usual ? parts.filter((p) => !is("details")(p) && !(sources && is("sources")(p))).join("") : body).trim(),
    sources,
    sourceCount: sources?.match(/^\s*([-*+]|\d+[.)])\s/gm)?.length ?? 0,
  };
}
