import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Config {
  /** The user's own mods. The only place the server writes to, apart from backups. */
  modsDir: string;
  /** Game install (contains `data/` and `mods/`), or null when it is not installed. */
  gameDir: string | null;
  workshopDir: string | null;
  backupDir: string;
  maxBackups: number;
  /** Where the game keeps saved data. Only read, to receive replies from a running level. */
  savegame: string;
  liveTimeoutMs: number;
}

const APP_ID = "1167630";

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function steamLibraries(): string[] {
  const roots =
    process.platform === "win32"
      ? [process.env["ProgramFiles(x86)"], process.env.ProgramFiles].flatMap((p) => (p ? [path.join(p, "Steam")] : []))
      : [path.join(os.homedir(), ".steam", "steam"), path.join(os.homedir(), ".local", "share", "Steam")];
  const libs = new Set<string>();
  for (const root of roots) {
    if (!isDir(root)) continue;
    libs.add(root);
    try {
      const vdf = fs.readFileSync(path.join(root, "steamapps", "libraryfolders.vdf"), "utf8");
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1]!.replace(/\\\\/g, "\\"));
    } catch {
      // No library list: only the main Steam folder is searched.
    }
  }
  return [...libs];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const home = os.homedir();
  const libs = env.TEARDOWN_GAME_DIR && env.TEARDOWN_WORKSHOP_DIR ? [] : steamLibraries();
  const modsDirs = [path.join(home, "Documents"), path.join(home, "OneDrive", "Documents")].map((d) => path.join(d, "Teardown", "mods"));
  return {
    modsDir: path.resolve(env.TEARDOWN_MODS_DIR || modsDirs.find(isDir) || modsDirs[0]!),
    gameDir: env.TEARDOWN_GAME_DIR
      ? path.resolve(env.TEARDOWN_GAME_DIR)
      : (libs.map((l) => path.join(l, "steamapps", "common", "Teardown")).find(isDir) ?? null),
    workshopDir: env.TEARDOWN_WORKSHOP_DIR
      ? path.resolve(env.TEARDOWN_WORKSHOP_DIR)
      : (libs.map((l) => path.join(l, "steamapps", "workshop", "content", APP_ID)).find(isDir) ?? null),
    backupDir: path.resolve(env.TEARDOWN_BACKUP_DIR || path.join(home, ".teardown-mcp", "backups")),
    maxBackups: 20,
    savegame: path.resolve(env.TEARDOWN_SAVEGAME || path.join(env.LOCALAPPDATA || path.join(home, "AppData", "Local"), "Teardown", "savegame.xml")),
    liveTimeoutMs: Number(env.TEARDOWN_LIVE_TIMEOUT_MS) || 6000,
  };
}
