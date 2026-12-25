import { describe, expect, it } from "vitest";
import { fromDiscord, readWorkReport, reportTitle } from "../notices.ts";

describe("reportTitle", () => {
  it("names what a work report covers", () => {
    expect(reportTitle({ kind: "work.report", summary: "agent-kit, koliseum: 1 PR, 2 commits" })).toBe("Work report: agent-kit, koliseum");
    expect(reportTitle({ kind: "work.report", summary: "Failed: no finished session to report" })).toBe("Work report");
    expect(reportTitle({ kind: "morning.brief", summary: "Nothing needs you" })).toBe("Morning brief");
  });
});

describe("readWorkReport", () => {
  it("gives back the sections the report was written from", () => {
    const body = "Mon to Tue (Manila time)\n\n**What was done**\n• One: https://x.y/1\n• • Two\n\n**Time**\n• Hands-on (Golden): 0h 05m";
    expect(readWorkReport({ summary: "Shop: 0 PRs, 1 commit", body })).toEqual({
      title: "Work Report: Shop", subtitle: "Mon to Tue (Manila time)",
      sections: [
        { heading: "What was done", items: ["One: https://x.y/1", "• Two"] },
        { heading: "Time", items: ["Hands-on (Golden): 0h 05m"] },
      ],
    });
  });
});

describe("fromDiscord", () => {
  it("keeps line breaks and makes lists", () => {
    expect(fromDiscord("**T**\na\n• b\nc")).toBe("**T**  \na  \n- b\n\nc  ");
  });
  it("leaves code as it is", () => {
    expect(fromDiscord("```\n• x\ny\n```\nz")).toBe("```\n• x\ny\n```\nz  ");
  });
});
