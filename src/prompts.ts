import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";

const user = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "new_mod",
    { title: "Start a new mod", description: "Plan and create a new Teardown mod.", argsSchema: z.object({ idea: z.string().describe("What the mod should do"), name: z.string().optional().describe("Mod name") }) },
    ({ idea, name }) =>
      user(`Create a Teardown mod${name ? ` called "${name}"` : ""}. The idea: ${idea}

1. Decide whether it is a global mod (runs in every level) or a content mod (its own level), and tell me why.
2. Look at one built-in mod that does something similar (list_mods with source "builtin").
3. Create it with create_mod, then add scripts and entities in small steps. Start scripts with "#version 2": game logic in server.*, drawing and sound in client.*.
4. Run validate_mod and fix every error.
5. Finish by telling me what to try in the game.`),
  );
  server.registerPrompt(
    "review_mod",
    { title: "Review a mod", description: "Find problems in a mod and suggest fixes.", argsSchema: z.object({ mod: z.string().describe("Mod id from list_mods") }) },
    ({ mod }) =>
      user(`Review the Teardown mod "${mod}". Do not change anything yet.

1. Run validate_mod, and list_vox_assets with unused_only.
2. Read main.lua and the outline of main.xml if they exist.
3. Report what will break in the game first, then what is likely a mistake, then clean-up. Give file and line for each, and the fix you suggest.
4. Ask me which fixes to make.`),
  );
  server.registerPrompt(
    "add_scripted_object",
    {
      title: "Add a scripted object",
      description: "Add an object to a scene and a script that drives it.",
      argsSchema: z.object({ mod: z.string().describe("Mod id from list_mods"), object: z.string().describe("The object, such as a sliding door"), behaviour: z.string().describe("What it should do"), scene: z.string().optional().describe("Scene file, default main.xml") }),
    },
    ({ mod, object, behaviour, scene }) =>
      user(`In the Teardown mod "${mod}", add this to ${scene ?? "main.xml"}: ${object}. Behaviour: ${behaviour}

1. Look at the scene with get_scene_tree and pick a sensible place and parent.
2. Check the entity types you need in teardown://reference/entities, and any .vox object names with inspect_vox.
3. Add a <script> entity with the object inside it, and give the parts tags, so the script finds them with FindBody, FindShape, FindJoint and similar.
4. Write the script with write_script.
5. Run validate_mod, fix any errors, and tell me how to test it.`),
  );
}
