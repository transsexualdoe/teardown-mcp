# Teardown MCP server

Lets Claude, or any other MCP client, edit Teardown mods: scenes, `.vox` references, `info.txt` and Lua scripts. It also checks a mod for problems before you launch the game. It works on the files, and can also change a level while you play it.

## Install as a Claude Code plugin

You need Node.js 20 or newer. In Claude Code:

```
/plugin install teardown --marketplace transsexualdoe/teardown-mcp
```

Or in a terminal:

```powershell
claude plugin marketplace add transsexualdoe/teardown-mcp
claude plugin install teardown@teardown-mcp
```

Then restart Claude Code. Nothing needs building.

## Set up by hand

For Claude Desktop chats and other MCP clients, or to work on the code:

```powershell
git clone https://github.com/transsexualdoe/teardown-mcp.git
cd teardown-mcp
npm install
npm run build
```

### Claude Desktop

1. Open **Settings > Developer > Edit Config**.
2. Copy the `teardown` entry from [examples/claude_desktop_config.json](examples/claude_desktop_config.json) into `mcpServers`, with the path to your copy of this folder.
3. Quit Claude Desktop fully and start it again.

### Claude Code

With the path to your copy:

```powershell
claude mcp add --scope user teardown -- node C:\path\to\teardown-mcp\dist\index.js
```

### Settings

Folders are found automatically. To override one, add an `env` block next to `args`:

| Variable | Default |
|---|---|
| `TEARDOWN_MODS_DIR` | `Documents\Teardown\mods` |
| `TEARDOWN_GAME_DIR` | the Steam library that contains Teardown |
| `TEARDOWN_WORKSHOP_DIR` | the Workshop folder in the Steam libraries |
| `TEARDOWN_BACKUP_DIR` | `.teardown-mcp\backups` in your user folder |
| `TEARDOWN_SAVEGAME` | `Teardown\savegame.xml` in your local app data (only read, for the live link) |

Without the game installed, everything works except checking and reading `BUILT-IN/` assets.

## Try it

- "Validate my mod and explain what is wrong."
- "Add three street lights along the road in main.xml, 5 metres apart."
- "Which .vox files in this mod are unused?"

## Change a running level

1. Ask Claude to "set up the Teardown live link". This adds a small mod called **Claude Live Link** to your mods folder.
2. In Teardown, open the Mod Manager, enable it, and start any level.
3. Ask for something, for example "put a red box where I'm looking", "move it up two metres" or "delete what I'm looking at".

### Control the player

Ask for things like "teleport me onto that roof", "kill me", "respawn", "give me the rocket launcher with 50 rounds", "turn on god mode and let me fly", "get in the nearest car and drive forward for five seconds" or "blow up what I'm looking at".

After updating from 1.1, set up the live link again and restart the level, so the game loads the new version of the mod.

Live changes are temporary: they are gone when the level restarts, and your scene files stay as they are. Nothing is injected into the game. Claude leaves numbered files in the mod's `live` folder, the mod runs them, and it answers through its own saved data.

## What it offers

| Area | Tools |
|---|---|
| Mods | `list_mods` `create_mod` `scan_mod` `validate_mod` `get_mod_info` `update_mod_info` `list_backups` `restore_backup` |
| Scenes | `get_scene_tree` `find_entities` `get_entity` `add_entity` `update_entity` `transform_entity` `move_entity` `duplicate_entity` `remove_entity` `read_scene_xml` `write_scene_xml` |
| Assets | `list_vox_assets` `inspect_vox` `find_asset_usage` `replace_asset_reference` `check_asset_paths` |
| Scripts | `read_script` `write_script` `edit_script` `check_lua` |
| Running level | `live_setup` `live_status` `live_find` `live_spawn` `live_move` `live_delete` |
| Player | `live_player` `live_teleport` `live_action` `live_set_player` `live_walk` `live_drive` |

**Resources:** `teardown://mods`, `teardown://reference/entities`, and `teardown://mods/{mod}/` followed by `info`, `scene/{file}` or `script/{file}`.
**Prompts:** `new_mod`, `review_mod`, `add_scripted_object`.

An entity is chosen by exactly one of `path` (`scene/group[2]/vox[1]`), `id`, `name` or `tag`. If several match, the edit is refused and the matches are listed.

## How it protects your work

- It writes only inside your mods folder, and `live_setup` adds one mod there. Built-in and Workshop mods are read-only.
- Each file is backed up before it is overwritten. The newest 20 backups per file are kept.
- If a file changed since Claude last read it, for example because you saved in the editor, the edit is refused.
- Scenes and scripts that would not parse are not saved. A script can be forced with `allow_syntax_errors`.
- Editing one entity leaves every other line of the scene as it was.

## Limits

- **It edits files, not the open editor.** Reload the level to see changes. If you save an older copy in the editor, it overwrites them.
- The live link works while a level runs, not in the editor or while the game is paused. It finds objects by tag, by distance or by where you look, because entity names do not exist in the running game.
- The player tools control the host only. The game gives scripts no way to press keys, so grabbing objects, using menus and pressing the interact key are not possible, and shots and explosions happen directly instead of through the tool in hand. Walking goes in a straight line.
- Lua is checked for syntax only, and only the first error in each file is reported.
- Asset paths that a script builds at run time cannot be checked.
- Moving an entity to another parent keeps its local position, so it can shift in the world.
- `.vox` contents can be listed, not edited.
- Entity rules come from the official mods. An attribute they never use gives a warning, not an error.
- Validating is limited by disk speed. Most mods take under 2 seconds; a Workshop mod with 171 MB of scene files took 45.

## Development

`npm test` builds the server, then runs unit tests and a full test through a real MCP client in temporary folders. If Teardown is installed, it also reads the official mods, without changing them.

After changing the code, run `npm run bundle` to update the copy in `plugin/`. A test fails if you forget.

The code is in `src/`: `tools/` holds the MCP tools, `xml.ts` the lossless scene parser, `validate.ts` the mod checks. See [docs/design.md](docs/design.md) for the reasons behind it.
