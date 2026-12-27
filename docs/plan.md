# Teardown MCP server: build plan

**Spec:** [design.md](design.md). **Stack:** Node >= 20, TypeScript, `@modelcontextprotocol/server` v2, zod, luaparse, vitest.
Each task is test-first: failing test, implementation, passing test.

| # | Files (`src/`) | Produces | Proved by |
|---|---|---|---|
| 1 | `errors` `config` `mods` `store` | sandboxed paths, conflict check, backups, atomic writes | escape attempts refused; stale edit refused; restore works |
| 2 | `xml` | `parseXml`, `serialize`, editing helpers | byte-identical round trip; one-attribute diff; malformed input gives line |
| 3 | `lua` `info` `vox` | syntax check, metadata edit, object names | right line numbers; comments kept; truncated vox rejected |
| 4 | `entities` `scene` | selectors, entity edits, value checks | ambiguous selector refused; bad vectors refused |
| 5 | `assets` `validate` | path resolution, usage, whole-mod report | each issue code triggered by a fixture |
| 6 | `tools/*` `resources` `prompts` `server` `index` | the MCP surface | real stdio client, official mods copied to temp |

## Review focus
1. Scene saved by the editor after it was read: edit refused, file untouched.
2. Mod folder names with spaces, in tools and resource URIs.
3. Paths that escape through `..`, absolute paths, drive letters or links.
4. Files with a BOM, CRLF or no final newline: kept as they were.
5. Game not installed: everything works, and `BUILT-IN/` is reported as unchecked, not broken.
