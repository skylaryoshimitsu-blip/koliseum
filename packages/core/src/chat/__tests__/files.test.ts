import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { readAttachments } from "../attachments.ts";
import { estimateUsage, pdfPages, type HistoryMessage } from "../index.ts";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
const PLAIN = bytes("%PDF-1.4\n1 0 obj <</Type /Pages /Count 2>> 2 0 obj <</Type /Page>> 3 0 obj <</Type/Page/Parent 1 0 R>>");

describe("pdfPages", () => {
  it("counts pages, not the page tree", async () => {
    expect(await pdfPages(PLAIN)).toBe(2);
  });

  it("counts pages inside compressed object streams", async () => {
    const packed = deflateSync(Buffer.from("<</Type/Pages/Count 3>><</Type/Page>><</Type/Page>><</Type /Page /Rotate 0>>"));
    const pdf = Buffer.concat([
      Buffer.from(`%PDF-1.5\n5 0 obj <</Type/ObjStm/N 4/Filter/FlateDecode/Length ${packed.length}>>\nstream\n`),
      packed, Buffer.from("\nendstream\nendobj"),
    ]);
    expect(await pdfPages(new Uint8Array(pdf))).toBe(3);
  });

  it("says when it cannot tell", async () => {
    expect(await pdfPages(bytes("%PDF-1.5 locked"))).toBeNull();
  });
});

describe("readAttachments", () => {
  const files: Record<string, Uint8Array> = { a: new Uint8Array([0x89, 0x50]), b: new Uint8Array([0xff, 0xd8]), c: PLAIN, d: bytes("line 1") };
  const download = async (path: string) => files[path] ?? Promise.reject(new Error("gone"));
  const history: HistoryMessage[] = [
    { role: "user", content: "Look", files: [
      { path: "a", name: "shot.png", kind: "image" }, { path: "b", name: "photo.jpg", kind: "image" },
      { path: "c", name: "doc.pdf", kind: "pdf" }, { path: "d", name: 'log ".txt', kind: "text" },
    ] },
    { role: "assistant", content: "Seen", files: [] },
  ];

  it("sends pictures and PDFs as files, and text files as text before the message", async () => {
    const [first, second] = await readAttachments(history, ["image", "pdf"], download);
    expect(first?.files?.map((f) => [f.kind, f.mediaType, f.data])).toEqual([
      ["image", "image/png", "iVA="], ["image", "image/jpeg", "/9g="], ["pdf", "application/pdf", Buffer.from(PLAIN).toString("base64")],
    ]);
    expect(first?.files?.[2]?.tokens).toBe(7_000);
    expect(first?.content).toBe('<file name="log \\".txt">\nline 1\n</file>\n\nLook');
    expect(second).toEqual({ role: "assistant", content: "Seen" });
  });

  it("tells a model about a file it cannot read, without fetching it", async () => {
    const [only] = await readAttachments([{ role: "user", content: "", files: [{ path: "missing", name: "x.pdf", kind: "pdf" }] }], ["image"], download);
    expect(only).toEqual({ role: "user", content: '<file name="x.pdf">You cannot read this kind of file. Say so if it matters.</file>' });
  });

  it("fails rather than answer without a file", async () => {
    await expect(readAttachments([{ role: "user", content: "", files: [{ path: "missing", name: "x", kind: "text" }] }], [], download)).rejects.toThrow("gone");
  });
});

it("counts attached files when a reply ends before the provider reports", () => {
  expect(estimateUsage(null, ["1234567"], "", 3_000).inputTokens).toBe(3_002);
});
