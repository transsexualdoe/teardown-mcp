# Teardown MCP server: design

Approved 2026-12-27.

**Intent.** Let an AI client edit Teardown mods (scenes, `.vox` references, `info.txt`, Lua) without breaking files, and check a mod before it is launched.

**Goals.** Structured scene edits, whole-mod validation with file and line numbers, minimal diffs, undo.
**Non-goals.** Driving the editor, editing voxels, publishing to Workshop.
**Must never happen.** Writing outside the user's mods folder, silently overwriting newer work, reformatting untouched parts of a scene.

## Approaches considered
| Approach | Trade-off |
|---|---|
| **TypeScript + SDK v2 (picked by the user)** | Lua 5.1 parser is pure JavaScript, so no Lua install |
| Python + SDK | Equivalent, but Lua checking needs a native module or a separate Lua |
| Plain text file tools | Smallest, but nothing stops a broken scene |

## Facts measured on the official mods (834 XML, 499 Lua files)
- CRLF and tab indented; comments appear; most entities have no `id_`.
- `MOD/` is the mod root. `BUILT-IN/` is `<game>/data/built-in/`. `LEVEL/` is the folder named after the scene file (`main.xml` -> `main/`).
- Bare script names resolve in `<game>/data/script/`, bare vox names in `<game>/data/built-in/vox/`. Some game data ships as `<name>.tde`.
- Lua files contain `#version` and `#include`. A line may also begin with the length operator `#`, so only those two directives are stripped.

## Decisions
- **Lossless XML.** Own small parser; an element is re-rendered only if it was changed.
- **Addressing.** By path (`scene/group[2]/vox[1]`), `id_`, name or Teardown tag. Ambiguous selectors are refused and list the matches.
- **Conflicts.** The server remembers the content it last showed for each file. If the disk differs, the edit is refused. Paths and full overwrites need a prior read.
- **Backups.** Copy to `~/.teardown-mcp/backups` before each overwrite, newest 20 per file. Not inside the mod, which would be uploaded with it.
- **Sources.** Own mods are writable; `builtin:<name>` and `workshop:<id>` are read-only.
- **Live link.** Game scripts have no network or file access, but `HasFile` sees files added while a level runs. So commands are numbered prefab files holding one tagged location, and the companion mod replies through `savegame.mod`, which the game writes to disk at once. The server never writes the savegame. Commands are data; all logic is in the mod. Unanswered commands are withdrawn, and any left over are skipped at level start, so nothing runs late. Commands the game needs a moment for, such as leaving a vehicle, are answered once they took effect; walking and driving are answered at once and run on in the mod. The player commands are tested by running the mod's Lua against a small simulated game.
- **No injection, no automatic editor reload.** Injection breaks with each game update. The editor has no reload command, and driving its Open dialog coincided with a crash in testing.
- **Lua and XML writes** that do not parse are refused.
