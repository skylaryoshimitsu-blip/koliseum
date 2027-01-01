/** This repo is public. The check itself is .githooks/private.py, which also runs before every push. */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("names no client and holds no checklist, grade or log", () => {
  const check = spawnSync("python3", [fileURLToPath(new URL("../../../../.githooks/private.py", import.meta.url))], { encoding: "utf8" });
  expect(check.stdout + check.stderr).toMatch(/^PASS /);
}, 30_000);
