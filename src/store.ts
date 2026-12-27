import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Config } from "./config.js";
import { ToolError, errorMessage } from "./errors.js";
import type { ModFile } from "./mods.js";

const MAX_TEXT_BYTES = 32 * 1024 * 1024;

export interface Backup {
  id: string;
  created: string;
  size: number;
}

/**
 * All reading and writing of mod files goes through here. It remembers what the
 * client last saw of each file, so an edit based on an old copy is refused.
 * Everything is synchronous, so two tool calls cannot interleave inside one edit.
 */
export class FileStore {
  private readonly seen = new Map<string, string>();

  constructor(private readonly config: Config) {}

  private key(file: ModFile): string {
    return process.platform === "win32" ? file.abs.toLowerCase() : file.abs;
  }

  private bytes(file: ModFile): Buffer | null {
    const st = fs.statSync(file.abs, { throwIfNoEntry: false });
    if (!st) return null;
    if (!st.isFile()) throw new ToolError(`${file.rel} is not a file.`);
    if (st.size > MAX_TEXT_BYTES) throw new ToolError(`${file.rel} is larger than 32 MB.`);
    return fs.readFileSync(file.abs);
  }

  exists(file: ModFile): boolean {
    return fs.existsSync(file.abs);
  }

  /** Read without recording it as seen by the client. */
  peek(file: ModFile): string {
    const b = this.bytes(file);
    if (!b) throw new ToolError(`${file.rel} does not exist in "${file.mod.id}".`);
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
    } catch {
      throw new ToolError(`${file.rel} is not valid UTF-8 text, so it was left alone.`);
    }
  }

  read(file: ModFile): string {
    const text = this.peek(file);
    this.seen.set(this.key(file), hash(Buffer.from(text)));
    return text;
  }

  /** Read in order to edit. `mustHaveSeen` is for edits that only make sense against a copy already shown. */
  readForEdit(file: ModFile, mustHaveSeen: boolean): string {
    this.assertWritable(file);
    const text = this.peek(file);
    const seen = this.seen.get(this.key(file));
    if (seen === undefined && mustHaveSeen) throw new ToolError(`Read ${file.rel} first, so the edit is based on its current content.`);
    this.assertUnchanged(file, seen, Buffer.from(text));
    if (seen === undefined) this.read(file);
    return text;
  }

  write(file: ModFile, text: string): { backup: string | null } {
    this.assertWritable(file);
    const current = this.bytes(file);
    if (current) {
      const seen = this.seen.get(this.key(file));
      if (seen === undefined) throw new ToolError(`${file.rel} already exists. Read it before overwriting it.`);
      this.assertUnchanged(file, seen, current);
    }
    return this.replace(file, current, Buffer.from(text));
  }

  listBackups(file: ModFile): Backup[] {
    const dir = this.backupDir(file);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((n) => /^\d+-\d+\.bak$/.test(n))
      .map((id) => ({ id, created: new Date(Number(id.split("-")[0])).toISOString(), size: fs.statSync(path.join(dir, id)).size }))
      .sort((a, b) => order(b.id) - order(a.id));
  }

  restore(file: ModFile, id: string): { backup: string | null } {
    this.assertWritable(file);
    if (!this.listBackups(file).some((b) => b.id === id)) throw new ToolError(`No backup "${id}" for ${file.rel}. Use list_backups.`);
    const bytes = fs.readFileSync(path.join(this.backupDir(file), id));
    return this.replace(file, this.bytes(file), bytes);
  }

  private assertWritable(file: ModFile): void {
    if (!file.mod.writable) throw new ToolError(`"${file.mod.id}" is read-only. Only mods in your own mods folder can be changed.`);
  }

  private assertUnchanged(file: ModFile, seen: string | undefined, current: Buffer): void {
    if (seen !== undefined && seen !== hash(current))
      throw new ToolError(`${file.rel} was changed by another program (perhaps the Teardown editor) since it was last read. Nothing was written. Read it again, then redo the edit.`);
  }

  private backupDir(file: ModFile): string {
    return path.join(this.config.backupDir, file.mod.folder, ...file.rel.split("/"));
  }

  private replace(file: ModFile, current: Buffer | null, next: Buffer): { backup: string | null } {
    let backup: string | null = null;
    const temp = path.join(path.dirname(file.abs), `.${path.basename(file.abs)}.${process.pid}.tmp`);
    try {
      if (current && !current.equals(next)) backup = this.backup(file, current);
      fs.mkdirSync(path.dirname(file.abs), { recursive: true });
      fs.writeFileSync(temp, next);
      fs.renameSync(temp, file.abs);
    } catch (e) {
      fs.rmSync(temp, { force: true });
      throw new ToolError(`Could not write ${file.rel}: ${errorMessage(e)}. The original file was left as it was.`);
    }
    this.seen.set(this.key(file), hash(next));
    return { backup };
  }

  private backup(file: ModFile, bytes: Buffer): string {
    const dir = this.backupDir(file);
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    let n = 0;
    while (fs.existsSync(path.join(dir, `${now}-${n}.bak`))) n++;
    const id = `${now}-${n}.bak`;
    fs.writeFileSync(path.join(dir, id), bytes);
    for (const old of this.listBackups(file).slice(this.config.maxBackups)) fs.rmSync(path.join(dir, old.id), { force: true });
    return id;
  }
}

function order(id: string): number {
  const [ms, n] = id.replace(".bak", "").split("-").map(Number);
  return ms! * 1000 + n!;
}

function hash(b: Buffer): string {
  return crypto.createHash("sha256").update(b).digest("hex");
}

/** Convert line endings to match the file being replaced (new files get "\n", as the editor writes). */
export function matchEol(text: string, existing: string | null): string {
  const eol = existing?.includes("\r\n") ? "\r\n" : "\n";
  return text.replace(/\r\n|\n/g, eol);
}
