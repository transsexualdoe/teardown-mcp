import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import type { Config } from "../src/config.js";

const made: string[] = [];
afterAll(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A throwaway mods folder, fake game folder and backup folder. */
export function sandbox(files: Record<string, string | Buffer> = {}): Config & { base: string } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "tdmcp-"));
  made.push(base);
  const config = {
    base,
    modsDir: path.join(base, "mods"),
    gameDir: path.join(base, "game"),
    workshopDir: path.join(base, "workshop"),
    backupDir: path.join(base, "backups"),
    maxBackups: 3,
  };
  for (const d of [config.modsDir, config.gameDir, config.workshopDir]) fs.mkdirSync(d, { recursive: true });
  for (const [rel, body] of Object.entries(files)) put(base, rel, body);
  return config;
}

export function put(base: string, rel: string, body: string | Buffer): string {
  const p = path.join(base, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, body);
  return p;
}

/** Build a small, valid MagicaVoxel file with one named object per entry. */
export function makeVox(objects: { name: string; size: [number, number, number] }[]): Buffer {
  const i32 = (...n: number[]) => {
    const b = Buffer.alloc(4 * n.length);
    n.forEach((v, i) => b.writeInt32LE(v, i * 4));
    return b;
  };
  const str = (s: string) => Buffer.concat([i32(Buffer.byteLength(s)), Buffer.from(s)]);
  const dict = (d: Record<string, string>) =>
    Buffer.concat([i32(Object.keys(d).length), ...Object.entries(d).flatMap(([k, v]) => [str(k), str(v)])]);
  const chunk = (id: string, body: Buffer) => Buffer.concat([Buffer.from(id), i32(body.length, 0), body]);
  const body: Buffer[] = [];
  for (const o of objects) {
    body.push(chunk("SIZE", i32(...o.size)));
    body.push(chunk("XYZI", Buffer.concat([i32(1), Buffer.from([0, 0, 0, 1])])));
  }
  objects.forEach((o, i) => {
    const trn = 2 + i * 2;
    body.push(chunk("nTRN", Buffer.concat([i32(trn), dict({ _name: o.name }), i32(trn + 1, -1, 0, 1), dict({})])));
    body.push(chunk("nSHP", Buffer.concat([i32(trn + 1), dict({}), i32(1), i32(i), dict({})])));
  });
  const children = Buffer.concat(body);
  return Buffer.concat([Buffer.from("VOX "), i32(150), Buffer.from("MAIN"), i32(0, children.length), children]);
}
