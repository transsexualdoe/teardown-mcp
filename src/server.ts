import { McpServer } from "@modelcontextprotocol/server";
import type { Config } from "./config.js";
import type { Context } from "./context.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { FileStore } from "./store.js";
import { registerAssetTools } from "./tools/assets.js";
import { registerLiveTools } from "./tools/live.js";
import { registerModTools } from "./tools/mods.js";
import { registerPlayerTools } from "./tools/player.js";
import { registerSceneTools } from "./tools/scenes.js";
import { registerScriptTools } from "./tools/scripts.js";

const INSTRUCTIONS = `Edits Teardown mod files on disk. Begin with list_mods, then get_scene_tree or scan_mod. Prefer entity tools over write_scene_xml, and run validate_mod after changes.
It does not control the editor: the user must reload the level to see scene changes, and saving an older copy in the editor overwrites them. If a tool says a file changed, read it again before editing.
Every change to an existing file makes a backup, which restore_backup can bring back.
The live_ tools change a level while it is being played and control the player (teleport, kill, tools, vehicles and more), through a companion mod (live_setup, then live_status). Those changes are temporary; to keep one, also edit the scene file.`;

export function createServer(config: Config): McpServer {
  const server = new McpServer({ name: "teardown-mcp", title: "Teardown Mod Editor", version: "1.2.0" }, { instructions: INSTRUCTIONS });
  const ctx: Context = { config, store: new FileStore(config) };
  registerModTools(server, ctx);
  registerSceneTools(server, ctx);
  registerAssetTools(server, ctx);
  registerScriptTools(server, ctx);
  registerLiveTools(server, ctx);
  registerPlayerTools(server, ctx);
  registerResources(server, ctx);
  registerPrompts(server);
  return server;
}
