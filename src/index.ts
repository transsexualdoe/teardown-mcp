#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

// stdout carries the protocol, so everything meant for people goes to stderr.
const config = loadConfig();
console.error(`[teardown-mcp] mods: ${config.modsDir}`);
console.error(`[teardown-mcp] game: ${config.gameDir ?? "not found (set TEARDOWN_GAME_DIR to check built-in assets)"}`);

serveStdio(() => createServer(config), { onerror: (e) => console.error("[teardown-mcp]", e.message) });
