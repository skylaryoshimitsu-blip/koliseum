import { describe, expect, it, vi } from "vitest";
import { createProject, noDatabase, slugOf, takenBy } from "../new-project.ts";

const FULL = "skylaryoshimitsu-blip/bake-shop", SINCE = "2026-12-25T01:00:00Z";
const REPO = { id: 7, full_name: FULL, private: true, created_at: "2026-12-25T01:00:02Z", default_branch: "main" };
const SITE = { id: "prj_1", link: { type: "github", org: "skylaryoshimitsu-blip", repo: "bake-shop" } };

const DEPLOY = {
  name: "bake-shop", project: "prj_1", target: "production", projectSettings: { framework: null },
  gitSource: { type: "github", repoId: 7, ref: "main" },
};

interface Store { id: string; name: string; status: string; createdAt: number; externalResourceId?: string; product: { slug: string }; billingPlan: { id: string }; projectsMetadata: { projectId: string }[] }
const REF = "abcdefghijklmnopqrst";
const store = (x: Partial<Store> = {}): Store => ({
  id: "store_1", name: "bake-shop", status: "available", createdAt: Date.parse(SINCE) + 5000, externalResourceId: REF,
  product: { slug: "supabase" }, billingPlan: { id: "free" }, projectsMetadata: [], ...x,
});

interface World {
  repo?: object; site?: object;
  /** What making one answers. "lost" makes it, then drops the connection. */
  makeRepo?: number | "lost"; makeSite?: number | "lost"; siteBody?: object;
  /** What the first deploy answers, and whether there already was one. */
  deploy?: number | "lost"; wasDeployed?: boolean;
  /** Databases there already, and what making and connecting one answers. */
  stores?: Store[]; makeStore?: number | "lost"; join?: number; slow?: number; installed?: boolean;
  plan?: { id: string; disabled?: boolean; disabledReason?: string };
  /** Reads that fail. */
  down?: "github" | "vercel" | "deployments" | "stores";
}
function world(w: World = {}) {
  let { repo, site } = w, deployed = w.wasDeployed ?? false, slow = w.slow ?? 0;
  const stores = [...(w.stores ?? [])], sleep = vi.fn(async () => {});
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
      if (url.endsWith("/stores/integration/direct")) {
        const how = w.makeStore ?? 200;
        if (how === "lost" || how === 200) stores.push(store(slow ? { status: "initializing", externalResourceId: undefined } : {}));
        if (how === "lost") throw new TypeError("connection closed");
        return json(how === 200 ? { store: {} } : w.siteBody ?? {}, how);
      }
      if (url.endsWith("/connections")) {
        const how = w.join ?? 201;
        if (how === 201) stores.find((x) => url.includes(x.id))!.projectsMetadata.push({ projectId: "prj_1" });
        return json(how === 201 ? {} : w.siteBody ?? {}, how);
      }
      const how = (github ? w.makeRepo : w.makeSite) ?? (github ? 201 : 200);
      if (how === "lost" || how < 300) { if (github) repo = REPO; else site = SITE; }
      if (how === "lost") throw new TypeError("connection closed");
      return json(how < 300 ? (github ? REPO : SITE) : w.siteBody ?? {}, how);
    }
    expect(token).toBe(github ? "Bearer read" : "Bearer vercel");
    if (w.down === (github ? "github" : "vercel")) return json({}, 500);
    if (url.includes("/v7/deployments")) return w.down === "deployments" ? json({}, 500) : json({ deployments: deployed ? [{ uid: "dpl_1" }] : [] });
    if (url.includes("/v1/storage/stores")) {
      if (w.down === "stores") return json({}, 500);
      if (stores[0]?.status === "initializing" && slow-- <= 0) Object.assign(stores[0], { status: "available", externalResourceId: REF });
      return json({ stores });
    }
    if (url.includes("/integrations/configurations")) return json(w.installed === false ? [] : [{ id: "icfg_1", slug: "supabase" }]);
    if (url.includes("/plans")) return json({ plans: [w.plan ?? { id: "free", disabled: false }, { id: "pro" }] });
    const found = github ? repo : site;
    return found ? json(found) : json({}, 404);
  });
  return { writes, sleep, deps: { sleep, fetch, githubToken: "read", vercelToken: "vercel", createToken: "create" } };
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
    expect(await createProject("bake-shop", SINCE, false, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes).toEqual([
      { url: "https://api.github.com/user/repos", token: "Bearer create", body: { name: "bake-shop", private: true, auto_init: true } },
      { url: "https://api.vercel.com/v11/projects", token: "Bearer vercel", body: { name: "bake-shop", gitRepository: { type: "github", repo: FULL } } },
      { url: "https://api.vercel.com/v13/deployments", token: "Bearer vercel", body: DEPLOY },
    ]);
  });

  it("does not deploy one that was deployed before", async () => {
    const { deps, writes } = world({ repo: REPO, site: SITE, wasDeployed: true });
    expect(await createProject("bake-shop", SINCE, false, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes).toHaveLength(0);
  });

  it("is not finished without the first deploy, and carries on with only that", async () => {
    const no = world({ deploy: 400, siteBody: { error: { message: "Not now." } } });
    expect(await createProject("bake-shop", SINCE, false, no.deps)).toEqual({ githubId: "7", error: expect.stringContaining("not the first deploy. Vercel said: Not now.") });
    const again = world({ repo: REPO, site: SITE });
    expect(await createProject("bake-shop", SINCE, false, again.deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(again.writes.map((w) => w.body)).toEqual([DEPLOY]);
    const blind = world({ repo: REPO, site: SITE, down: "deployments" });
    expect((await createProject("bake-shop", SINCE, false, blind.deps)).error).toContain("Vercel could not be read");
    expect(blind.writes).toHaveLength(0);
  });

  it("makes nothing twice when the answers are lost", async () => {
    const { deps, writes } = world({ makeRepo: "lost", makeSite: "lost", deploy: "lost" });
    expect(await createProject("bake-shop", SINCE, false, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes).toHaveLength(3);
  });

  it("carries on after an attempt that made only the repo", async () => {
    const { deps, writes } = world({ repo: REPO });
    expect(await createProject("bake-shop", SINCE, false, deps)).toEqual({ githubId: "7", vercelId: "prj_1" });
    expect(writes.map((w) => w.url)).toEqual(["https://api.vercel.com/v11/projects", "https://api.vercel.com/v13/deployments"]);
  });

  it.each([["older", { ...REPO, created_at: "2026-12-01T00:00:00Z" }], ["public", { ...REPO, private: false }], ["renamed", { ...REPO, full_name: "x/other" }]])("leaves a %s repo alone", async (_, repo) => {
    const { deps, writes } = world({ repo });
    const result = await createProject("bake-shop", SINCE, false, deps);
    expect(result).toEqual({ error: expect.stringContaining("left alone") });
    expect(writes).toHaveLength(0);
  });

  it("leaves a site of another repo alone", async () => {
    const { deps, writes } = world({ repo: REPO, site: { id: "prj_9", link: { type: "github", org: "x", repo: "y" } } });
    expect(await createProject("bake-shop", SINCE, false, deps)).toEqual({ githubId: "7", error: expect.stringContaining("not connected") });
    expect(writes).toHaveLength(0);
  });

  it.each([[401, "expired"], [403, "Repository creation"], [500, "answered 500"]])("explains GitHub's %i", async (makeRepo, words) => {
    const { deps, writes } = world({ makeRepo });
    expect(await createProject("bake-shop", SINCE, false, deps)).toEqual({ error: expect.stringContaining(words) });
    expect(writes).toHaveLength(1);
  });

  it("passes on what Vercel said", async () => {
    const { deps } = world({ makeSite: 400, siteBody: { error: { message: "Install the GitHub integration first." } } });
    expect(await createProject("bake-shop", SINCE, false, deps)).toEqual({ githubId: "7", error: expect.stringContaining("Install the GitHub integration first.") });
  });

  it("makes nothing when it cannot look first", async () => {
    const gh = world({ down: "github" });
    expect((await createProject("bake-shop", SINCE, false, gh.deps)).error).toContain("nothing was made");
    expect(gh.writes).toHaveLength(0);
    const vc = world({ repo: REPO, down: "vercel" });
    expect(await createProject("bake-shop", SINCE, false, vc.deps)).toEqual({ githubId: "7", error: expect.stringContaining("Vercel could not be read") });
    expect(vc.writes).toHaveLength(0);
  });
});

describe("noDatabase", () => {
  const ask = (w: World, since: string | null = null) => noDatabase("bake-shop", since, world(w).deps);
  it("is fine with room for one", async () => {
    expect(await ask({})).toBeNull();
    expect(await ask({ stores: [store({ name: "other" })] })).toBeNull();
    expect(await ask({ stores: [store({ name: "a" }), store({ name: "b", status: "suspended" })] })).toBeNull();
  });
  it("says why there is none", async () => {
    expect(await ask({ stores: [store({ name: "a" }), store({ name: "b" })] })).toContain("no room for another free database");
    expect(await ask({ installed: false })).toContain("not installed");
    expect(await ask({ plan: { id: "free", disabled: true, disabledReason: "Limit reached" } })).toContain("Limit reached");
    expect(await ask({ plan: { id: "team" } })).toContain("does not offer a free database");
    expect(await ask({ stores: [store()] })).toContain("already have a database called bake-shop");
  });
  it("carries on with the one its own attempt made, and not with an older one", async () => {
    expect(await ask({ stores: [store()] }, SINCE)).toBeNull();
    expect(await ask({ stores: [store({ createdAt: 0 })] }, SINCE)).toContain("Pick another name");
  });
});

describe("createProject with a database", () => {
  const go = (w: World) => { const x = world(w); return { ...x, result: createProject("bake-shop", SINCE, true, x.deps) }; };
  const MADE = { repo: REPO, site: SITE };
  it("makes a free one, waits for it, and connects it before the first deploy", async () => {
    const { result, writes, sleep } = go({ slow: 2 });
    expect(await result).toEqual({ githubId: "7", vercelId: "prj_1", databaseId: REF });
    expect(sleep).toHaveBeenCalled();
    expect(writes.slice(2).map((w) => [w.url.replace("https://api.vercel.com", ""), w.body])).toEqual([
      ["/v1/storage/stores/integration/direct", { name: "bake-shop", integrationConfigurationId: "icfg_1", integrationProductIdOrSlug: "supabase", billingPlanId: "free", metadata: { region: "sin1", publicEnvVarPrefix: "NEXT_PUBLIC_" } }],
      ["/v1/integrations/installations/icfg_1/resources/store_1/connections", { projectId: "prj_1", envVarEnvironments: ["production", "preview"], makeEnvVarsSensitive: true }],
      ["/v13/deployments", DEPLOY],
    ]);
  });
  it("does not make a second one after a lost answer or a repeat", async () => {
    const lost = go({ makeStore: "lost" });
    expect((await lost.result).databaseId).toBe(REF);
    const again = go({ ...MADE, stores: [store({ projectsMetadata: [{ projectId: "prj_1" }] })] });
    expect((await again.result).vercelId).toBe("prj_1");
    expect(again.writes.map((w) => w.body)).toEqual([DEPLOY]);
  });
  it.each<[string, World, string, boolean]>([
    ["it is refused", { makeStore: 402, siteBody: { error: { message: "Limit reached." } } }, "not the database. Vercel said: Limit reached.", false],
    ["Vercel cannot be read", { down: "stores" }, "so the database is not", false],
    ["there is an older one", { stores: [store({ createdAt: 0 })] }, "left alone", false],
    ["it could not be set up", { stores: [store({ status: "error" })] }, "could not set up", false],
    ["it takes too long", { slow: 999 }, "still being set up", false],
    ["it cannot be connected", { join: 403 }, "not connected yet", true],
  ])("stops before the first deploy when %s", async (_, w, words, known) => {
    const { result, writes } = go({ ...MADE, ...w });
    const { databaseId, error, vercelId } = await result;
    expect(error).toContain(words);
    expect([databaseId, vercelId]).toEqual([known ? REF : undefined, undefined]);
    expect(writes.some((x) => x.url.endsWith("/v13/deployments"))).toBe(false);
  });
});
