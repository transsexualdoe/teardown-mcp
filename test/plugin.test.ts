import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { sandbox } from "./helpers.js";

const json = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

it("ships a bundle built from the current source", () => {
  const out = path.join(sandbox().base, "index.mjs");
  execFileSync(process.execPath, ["scripts/bundle.mjs", out], { stdio: "pipe" });
  const same = fs.readFileSync(out, "utf8") === fs.readFileSync("plugin/server/index.mjs", "utf8").replace(/\r\n/g, "\n");
  expect(same, "run: npm run bundle").toBe(true);
});
it("uses one version number everywhere", () => {
  const { version } = json("package.json");
  expect(json("plugin/.claude-plugin/plugin.json").version).toBe(version);
  expect(fs.readFileSync("src/server.ts", "utf8")).toContain(`version: "${version}"`);
});
