// Bundles each function in src/ into the single file Supabase deploys.
//
// They import packages/core by relative path. Supabase deploys only the
// supabase/functions directory, so those imports have to be inlined before the
// function leaves the repo — hence this step rather than a plain copy.
//
// Run from the repo root with:  pnpm build:engine

import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));

/** Source file -> the Supabase function it becomes. */
const FUNCTIONS = { "main.ts": "engine-tick", "webhook.ts": "webhook-in", "chat.ts": "chat", "start.ts": "agent-start", "pull-request.ts": "pull-request", "lessons.ts": "lessons", "new-project.ts": "new-project", "database-changes.ts": "database-changes", "alerts.ts": "alerts", "go-live.ts": "go-live", "research.ts": "research" };

for (const [source, name] of Object.entries(FUNCTIONS)) await bundle(source, name);

async function bundle(source, name) {
  const entry = resolve(here, "src", source);
  const out = resolve(here, "../../supabase/functions", name, "index.ts");

  const banner = `// GENERATED FILE — DO NOT EDIT.
//
// Built from apps/engine/src/${source} and the packages/core jobs and adapters
// it imports. Editing this file directly will be undone by the next build.
//
// To change it, edit apps/engine/src/${source} (or the core jobs and
// adapters), then regenerate from the repo root:
//
//     pnpm build:engine
//
// It is committed rather than built on deploy so that what Supabase runs is
// exactly what was reviewed on the branch.
`;

  await build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    // Resolved by Deno through the function's own deno.json.
    external: ["node:buffer", "pdf-lib", "@anthropic-ai/sdk", "openai", "@zip.js/zip.js"],
    banner: { js: banner },
    legalComments: "none",
    logLevel: "info",
  });

  // esbuild writes LF; make sure the generated header survives verbatim.
  const written = await readFile(out, "utf8");
  if (!written.startsWith("// GENERATED FILE")) {
    await writeFile(out, banner + written, "utf8");
  }

  console.log(`engine bundled -> supabase/functions/${name}/index.ts`);
}
