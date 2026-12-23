/** Lays a report out as a plain, forwardable PDF. */

import type { PDFFont } from "pdf-lib";
import type { ReportSection } from "./work-report.ts";

const PAGE: [number, number] = [612, 792];
const MARGIN = 62;
const WIDTH = PAGE[0] - 2 * MARGIN;
const INDENT = 14;

export async function reportPdf(
  title: string, subtitle: string, sections: ReportSection[],
): Promise<Uint8Array> {
  // Loaded only when a report is built, so other engine calls stay light.
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.1);
  const grey = rgb(0.35, 0.35, 0.35);

  let page = doc.addPage(PAGE);
  let y = PAGE[1] - MARGIN;
  const write = (text: string, font: PDFFont, size: number, color = ink, bullet = false) => {
    const x = MARGIN + (bullet ? INDENT : 0);
    wrap(text, font, size, WIDTH - (bullet ? INDENT : 0)).forEach((line, i) => {
      y -= size * 1.4;
      if (y < MARGIN) {
        page = doc.addPage(PAGE);
        y = PAGE[1] - MARGIN - size * 1.4;
      }
      if (bullet && i === 0) page.drawText("•", { x: MARGIN + 2, y, size, font, color });
      page.drawText(line, { x, y, size, font, color });
    });
  };

  write(title, bold, 18);
  write(subtitle, regular, 10, grey);
  for (const { heading, items } of sections) {
    y -= 14;
    // Never leave a heading alone at the foot of a page.
    if (y < MARGIN + 50) y = 0;
    write(heading, bold, 13);
    y -= 2;
    for (const item of items) write(item, regular, 11, ink, true);
  }
  return await doc.save();
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  // The built-in fonts cover Western text only; drop what they cannot draw.
  const drawable = new Set(font.getCharacterSet());
  const clean = [...text.replace(/→/g, "->").replace(/\s+/g, " ")]
    .filter((c) => drawable.has(c.codePointAt(0)!)).join("");
  const fits = (s: string) => font.widthOfTextAtSize(s, size) <= width;

  const lines: string[] = [];
  let line = "";
  for (const word of clean.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) { line = next; continue; }
    if (line) lines.push(line);
    line = word;
    // A link longer than the line is cut where it must be.
    while (!fits(line)) {
      let n = line.length - 1;
      while (n > 1 && !fits(line.slice(0, n))) n--;
      lines.push(line.slice(0, n));
      line = line.slice(n);
    }
  }
  if (line) lines.push(line);
  return lines;
}
