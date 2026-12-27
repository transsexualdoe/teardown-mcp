import { type McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import type { Context } from "./context.js";
import { ENTITIES, describeType } from "./entities.js";
import { ToolError } from "./errors.js";
import { listMods, resolveInMod, resolveMod, walkMod } from "./mods.js";
import { modInfo } from "./tools/mods.js";
import { modType } from "./validate.js";

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");

function entityReference(): string {
  const parts = Object.entries(ENTITIES).map(([tag, s]) => {
    const attrs = Object.entries(s.attrs).map(([k, t]) => `- \`${k}\`: ${describeType(t)}${s.required?.includes(k) ? " (required)" : ""}`);
    if (s.open) attrs.push(`- also names matching \`${s.open.source}\``);
    return `## ${tag}\n${s.about}\n${attrs.join("\n")}`;
  });
  return `# Teardown scene entities\n\nCollected from the official mods. All values are strings in the XML.\n\nAsset paths: \`MOD/\` is the mod folder, \`LEVEL/\` the folder named after the scene file, \`BUILT-IN/\` the game's own assets.\n\n${parts.join("\n\n")}\n`;
}

export function registerResources(server: McpServer, ctx: Context): void {
  const { config, store } = ctx;
  const text = (uri: URL, mimeType: string, body: string) => ({ contents: [{ uri: uri.href, mimeType, text: body }] });
  const mods = () => listMods(config, "own");
  const complete = { mod: (v: string) => mods().map((m) => m.id).filter((id) => id.toLowerCase().startsWith(v.toLowerCase())) };

  server.registerResource("mods", "teardown://mods", { title: "Your mods", description: "Mods in your Teardown mods folder.", mimeType: "application/json" }, (uri) =>
    text(uri, "application/json", JSON.stringify(mods().map((m) => ({ id: m.id, type: modType(m), info: modInfo(m) })), null, 1)));

  server.registerResource("entity-reference", "teardown://reference/entities", { title: "Scene entity reference", description: "Entity types and their attributes.", mimeType: "text/markdown" }, (uri) =>
    text(uri, "text/markdown", entityReference()));

  const perMod = (name: string, kind: string, title: string, mimeType: string, ext: string) =>
    server.registerResource(
      name,
      new ResourceTemplate(`teardown://mods/{mod}/${kind}/{+file}`, {
        list: () => ({
          resources: mods().flatMap((m) =>
            walkMod(m).filter((f) => f.rel.toLowerCase().endsWith(ext)).slice(0, 200).map((f) => ({ uri: `teardown://mods/${encodeURIComponent(m.id)}/${kind}/${enc(f.rel)}`, name: `${m.id}: ${f.rel}`, mimeType })),
          ),
        }),
        complete,
      }),
      { title, mimeType },
      (uri) => {
        const [mod, , ...file] = segments(uri);
        return text(uri, mimeType, store.read(resolveInMod(resolveMod(config, mod!), file.join("/"), [ext])));
      },
    );

  server.registerResource(
    "mod-info",
    new ResourceTemplate("teardown://mods/{mod}/info", {
      list: () => ({ resources: mods().map((m) => ({ uri: `teardown://mods/${encodeURIComponent(m.id)}/info`, name: `${m.id}: info.txt`, mimeType: "text/plain" })) }),
      complete,
    }),
    { title: "Mod info.txt", mimeType: "text/plain" },
    (uri) => text(uri, "text/plain", store.read(resolveInMod(resolveMod(config, segments(uri)[0]!), "info.txt"))),
  );
  perMod("scene", "scene", "Scene or prefab XML", "application/xml", ".xml");
  perMod("script", "script", "Lua script", "text/x-lua", ".lua");
}

/** Decoded path segments after teardown://mods/ */
function segments(uri: URL): string[] {
  try {
    return uri.pathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    throw new ToolError(`"${uri.href}" is not a valid address.`);
  }
}
