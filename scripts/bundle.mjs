// Bundles the server and its dependencies into one file, because installing a plugin runs no build step.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const outfile = process.argv[2] ?? "plugin/server/index.mjs";
const { metafile } = await build({
  entryPoints: ["src/index.ts"],
  outfile,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  legalComments: "none",
  metafile: true,
  // CommonJS dependencies call require() for Node's own modules.
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
});

// The licenses of bundled packages ask for their notices to travel with the code.
const packages = [...new Set(Object.keys(metafile.inputs).flatMap((f) => /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(f)?.[1] ?? []))].sort();
const notices = packages.map((name) => {
  const dir = path.join("node_modules", name);
  const { version, license } = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  const file = fs.readdirSync(dir).find((n) => /^licen[cs]e/i.test(n));
  if (!file) console.error(`note: ${name} ships no license file (${license})`);
  return `${name} ${version} (${license})\n\n${file ? fs.readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n").trim() : `License: ${license}`}\n`;
});
fs.writeFileSync(path.join(path.dirname(outfile), "THIRD_PARTY_LICENSES.txt"), notices.join("\n" + "-".repeat(70) + "\n\n"));
