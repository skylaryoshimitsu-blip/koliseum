import { describe, expect, it, vi } from "vitest";
import { createProject, slugOf, takenBy } from "../new-project.ts";

const FULL = "skylaryoshimitsu-blip/bake-shop", SINCE = "2026-12-25T01:00:00Z";
const REPO = { id: 7, full_name: FULL, private: true, created_at: "2026-12-25T01:00:02Z", default_branch: "main" };
const SITE = { id: "prj_1", link: { type: "github", org: "skylaryoshimitsu-blip", repo: "bake-shop" } };

const DEPLOY = {
  name: "bake-shop", project: "prj_1", target: "production", projectSettings: { framework: null },
  gitSource: { type: "github", repoId: 7, ref: "main" },
};

interface World {
  repo?: object; site?: object;
  /** What making one answers. "lost" makes it, then drops the connection. */
  makeRepo?: number | "lost"; makeSite?: number | "lost"; siteBody?: object;
  /** What the first deploy answers, and whether there already was one. */
  deploy?: number | "lost"; wasDeployed?: boolean;
  /** Reads that fail. */
  down?: "github" | "vercel" | "deployments";
}
function world(w: World = {}) {
  let { repo, site } = w, deployed = w.wasDeployed ?? false;
  const writes: { url: string; token: string | null; body: unknown }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });
    const github = url.startsWith("https://api.github.com/"), token = new Headers(init.headers).get("authorization");
    if (init.method === "POST") {
      writes.push({ url, token, body: JSON.parse(String(init.body)) });
      if (url.endsWith("/v13/deployments")) {
        const how = w.deploy ?? 200;
        if (how === "lost" || how === 200) deployed = true;
        if (how === "lost") throw new TypeError("connection closed");
        return json(how === 200 ? { id: "dpl_1" } : w.siteBody ?? {}, how);
      }
      const how = (github ? w.makeRepo : w.makeSite) ?? (github ? 201 : 200);
      if (how === "lost" || how < 300) { if (github) repo = REPO; else site = SITE; }
      if (how === "lost") throw new TypeError("connection closed");
      return json(how < 300 ? (github ? REPO : SITE) : w.siteBody ?? {}, how);
    }
    expect(token).toBe(github ? "Bearer read" : "Bearer vercel");
    if (w.down === (github ? "github" : "vercel")) return json({}, 500);
    if (url.includes("/v7/deployments")) return w.down === "deployments" ? json({}, 500) : json({ deployments: deployed ? [{ uid: "dpl_1" }] : [] });
    const found = github ? repo : site;
    return found ? json(found) : json({}, 404);
  });
  return { writes, deps: { fetch, githubToken: "read", vercelToken: "vercel", createToken: "create" } };
}

describe("slugOf", () => {
  it.each([["Bake Shop", "bake-shop"], ["  Slap'd  Café! ", "slapd-cafe"], ["A--B__C", "a-b-c"], ["!!!", null], [`${"a".repeat(59)} b`, "a".repeat(59)]])("%s", (name, slug) => {
    expect(slugOf(name)).toBe(slug);
  });
});

describe("takenBy", () => {
  it("is free when neither has it", async () => expect(await takenBy("bake-shop", world().deps)).toBeNull());
  it("names who has it", async () => {
    expect(await takenBy("bake-shop", world({ repo: REPO }).deps)).toContain("GitHub repo");
    expect(await takenBy("bake-shop", world({ site: SITE }).deps)).toContain("Vercel project");
  });
  it("does not guess when it cannot read", async () => {
    await expect(takenBy("bake-shop", world({ down: "vercel" }).deps)).rejects.toThrow();
  });
});

describe("createProject", () => {
  it("makes a private repo and a site connected to it, each with its own token", async () => {
    const { deps, writes } = world();
    expect(await createProject("bake-shop", SINCE, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes).toEqual([
      { url: "https://api.github.com/user/repos", token: "Bearer create", body: { name: "bake-shop", private: true, auto_init: true } },
      { url: "https://api.vercel.com/v11/projects", token: "Bearer vercel", body: { name: "bake-shop", gitRepository: { type: "github", repo: FULL } } },
      { url: "https://api.vercel.com/v13/deployments", token: "Bearer vercel", body: DEPLOY },
    ]);
  });

  it("does not deploy one that was deployed before", async () => {
    const { deps, writes } = world({ repo: REPO, site: SITE, wasDeployed: true });
    expect(await createProject("bake-shop", SINCE, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes).toHaveLength(0);
  });

  it("is not finished without the first deploy, and carries on with only that", async () => {
    const no = world({ deploy: 400, siteBody: { error: { message: "Not now." } } });
    expect(await createProject("bake-shop", SINCE, no.deps)).toEqual({ githubId: "7", error: expect.stringContaining("not the first deploy. Vercel said: Not now.") });
    const again = world({ repo: REPO, site: SITE });
    expect(await createProject("bake-shop", SINCE, again.deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(again.writes.map((w) => w.body)).toEqual([DEPLOY]);
    const blind = world({ repo: REPO, site: SITE, down: "deployments" });
    expect((await createProject("bake-shop", SINCE, blind.deps)).error).toContain("Vercel could not be read");
    expect(blind.writes).toHaveLength(0);
  });

  it("makes nothing twice when the answers are lost", async () => {
    const { deps, writes } = world({ makeRepo: "lost", makeSite: "lost", deploy: "lost" });
    expect(await createProject("bake-shop", SINCE, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes).toHaveLength(3);
  });

  it("carries on after an attempt that made only the repo", async () => {
    const { deps, writes } = world({ repo: REPO });
    expect(await createProject("bake-shop", SINCE, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes.map((w) => w.url)).toEqual(["https://api.vercel.com/v11/projects", "https://api.vercel.com/v13/deployments"]);
  });

  it.each([["older", { ...REPO, created_at: "2026-12-01T00:00:00Z" }], ["public", { ...REPO, private: false }], ["renamed", { ...REPO, full_name: "x/other" }]])("leaves a %s repo alone", async (_, repo) => {
    const { deps, writes } = world({ repo });
    const result = await createProject("bake-shop", SINCE, deps);
    expect(result).toEqual({ error: expect.stringContaining("left alone") });
    expect(writes).toHaveLength(0);
  });

  it("leaves a site of another repo alone", async () => {
    const { deps, writes } = world({ repo: REPO, site: { id: "prj_9", link: { type: "github", org: "x", repo: "y" } } });
    expect(await createProject("bake-shop", SINCE, deps)).toEqual({ githubId: "7", error: expect.stringContaining("not connected") });
    expect(writes).toHaveLength(0);
  });

  it.each([[401, "expired"], [403, "Repository creation"], [500, "answered 500"]])("explains GitHub's %i", async (makeRepo, words) => {
    const { deps, writes } = world({ makeRepo });
    expect(await createProject("bake-shop", SINCE, deps)).toEqual({ error: expect.stringContaining(words) });
    expect(writes).toHaveLength(1);
  });

  it("passes on what Vercel said", async () => {
    const { deps } = world({ makeSite: 400, siteBody: { error: { message: "Install the GitHub integration first." } } });
    expect(await createProject("bake-shop", SINCE, deps)).toEqual({ githubId: "7", error: expect.stringContaining("Install the GitHub integration first.") });
  });

  it("makes nothing when it cannot look first", async () => {
    const gh = world({ down: "github" });
    expect((await createProject("bake-shop", SINCE, gh.deps)).error).toContain("nothing was made");
    expect(gh.writes).toHaveLength(0);
    const vc = world({ repo: REPO, down: "vercel" });
    expect(await createProject("bake-shop", SINCE, vc.deps)).toEqual({ githubId: "7", error: expect.stringContaining("Vercel could not be read") });
    expect(vc.writes).toHaveLength(0);
  });
});
