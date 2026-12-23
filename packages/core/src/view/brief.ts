/** Reads the morning brief's stored text back into parts Home can lay out. */

export interface BriefPart {
  text: string;
  /** Set on the parts that are links; always https. */
  url: string | null;
}

export interface BriefSection {
  heading: string;
  items: BriefPart[][];
}

export function briefSections(output: string): BriefSection[] {
  const sections: BriefSection[] = [];
  for (const line of output.split("\n")) {
    const heading = /^\*\*(.+)\*\*$/.exec(line);
    if (heading) sections.push({ heading: heading[1]!, items: [] });
    else if (line.startsWith("• ")) sections.at(-1)?.items.push(parts(line.slice(2)));
  }
  return sections;
}

function parts(line: string): BriefPart[] {
  const out: BriefPart[] = [];
  let from = 0;
  for (const m of line.matchAll(/\[(#\d+)\]\((https:\/\/[^\s)]+)\)/g)) {
    if (m.index > from) out.push({ text: line.slice(from, m.index), url: null });
    out.push({ text: m[1]!, url: m[2]! });
    from = m.index + m[0].length;
  }
  if (from < line.length) out.push({ text: line.slice(from), url: null });
  return out;
}
