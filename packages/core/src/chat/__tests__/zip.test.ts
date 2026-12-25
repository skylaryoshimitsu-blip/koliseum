import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { describe, expect, it } from "vitest";
import { readAttachments } from "../attachments.ts";
import { zipProblem, zipText } from "../zip.ts";

async function zip(files: Record<string, string | Uint8Array>, password?: string) {
  const writer = new ZipWriter(new Uint8ArrayWriter());
  for (const [name, body] of Object.entries(files)) {
    await writer.add(name, new Uint8ArrayReader(typeof body === "string" ? new TextEncoder().encode(body) : body), { password });
  }
  return await writer.close();
}

describe("zipProblem", () => {
  it("lets an ordinary hand-off through", async () => {
    expect(await zipProblem(await zip({ "HANDOFF.md": "Do it.", ".env.example": "KEY=" }))).toBeNull();
  });

  it.each([
    ["secrets", zip({ "app/.env.local": "KEY=1" }), "holds secrets (app/.env.local)"],
    ["a password", zip({ "a.txt": "a" }, "pw"), "locked with a password"],
    ["nothing", zip({ "__MACOSX/a": "x" }), "is empty"],
    ["no zip at all", Promise.resolve(new TextEncoder().encode("not a zip")), "could not be opened"],
  ])("refuses one with %s", async (_, made, reason) => {
    expect(await zipProblem(await made)).toContain(reason);
  });
});

describe("zipText", () => {
  it("lists every file and puts notes first", async () => {
    const text = await zipText(await zip({ "1.sql": "select 1;", "logo.png": new Uint8Array([0x89, 0x50, 0, 1]), "HANDOFF.md": "Read me – first." }));
    expect(text).toContain("logo.png (4 bytes)");
    expect(text).not.toContain('<file name="logo.png">');
    expect(text.indexOf("Read me – first.")).toBeGreaterThan(-1);
    expect(text.indexOf("Read me – first.")).toBeLessThan(text.indexOf("select 1;"));
    expect(text).not.toContain("Cut here");
  });

  it("cuts a long file, says so, and stops when there is no room", async () => {
    const long = "é".repeat(300_000);
    const one = await zipText(await zip({ "a.patch": long }));
    expect(one).toContain("(Cut here. The agent gets the whole file.)");
    expect(one.length).toBeLessThan(41_000);
    const many = await zipText(await zip(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`${i}.patch`, long]))));
    expect(many).toContain("No room for the rest here");
    expect(many.length).toBeLessThan(152_000);
  });

  it("goes to a model that reads only text", async () => {
    const bytes = await zip({ "a.md": "Hello" });
    const [message] = await readAttachments(
      [{ role: "user", content: "Do this", files: [{ path: "p", name: "h.zip", kind: "zip" }] }], [], async () => bytes);
    expect(message!.content).toMatch(/^<zip name="h.zip">[^]*Hello[^]*<\/zip>\n\nDo this$/);
    expect(message!.files).toBeUndefined();
  });
});
