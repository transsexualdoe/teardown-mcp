import { ToolError } from "./errors.js";

export interface VoxObject {
  name: string;
  /** Voxels along x, y, z in MagicaVoxel's axes (z is up). Null for a group. */
  size: [number, number, number] | null;
}

export interface VoxFile {
  version: number;
  modelCount: number;
  voxelCount: number;
  objects: VoxObject[];
}

class Reader {
  constructor(readonly buf: Buffer, public pos = 0, readonly end = buf.length) {}
  int(): number {
    if (this.pos + 4 > this.end) throw new ToolError("The .vox file is damaged or cut short.");
    const v = this.buf.readInt32LE(this.pos);
    this.pos += 4;
    return v;
  }
  count(): number {
    const n = this.int();
    if (n < 0 || n > this.end - this.pos) throw new ToolError("The .vox file is damaged or cut short.");
    return n;
  }
  str(n = this.count()): string {
    if (this.pos + n > this.end) throw new ToolError("The .vox file is damaged or cut short.");
    const s = this.buf.toString("utf8", this.pos, this.pos + n);
    this.pos += n;
    return s;
  }
  dict(): Map<string, string> {
    const d = new Map<string, string>();
    for (let n = this.count(); n > 0; n--) d.set(this.str(), this.str());
    return d;
  }
}

/** Quick check from the first 20+ bytes and the file size. Returns what is wrong, or null. */
export function checkVoxHeader(head: Buffer, fileSize: number): string | null {
  if (head.length < 20 || head.toString("latin1", 0, 4) !== "VOX " || head.toString("latin1", 8, 12) !== "MAIN") return "Not a MagicaVoxel .vox file.";
  const content = head.readInt32LE(12);
  const children = head.readInt32LE(16);
  if (content < 0 || children < 0 || 20 + content + children > fileSize) return "The .vox file is damaged or cut short.";
  return children === 0 ? "The .vox file contains no models." : null;
}

/** Read the structure of a MagicaVoxel file: models and named objects, not the voxels themselves. */
export function readVox(buf: Buffer): VoxFile {
  const r = new Reader(buf);
  if (buf.length < 20 || r.str(4) !== "VOX ") throw new ToolError("Not a MagicaVoxel .vox file.");
  const version = r.int();
  if (r.str(4) !== "MAIN") throw new ToolError("The .vox file has no MAIN chunk.");
  const mainContent = r.count();
  const childBytes = r.int();
  r.pos += mainContent;
  if (childBytes < 0 || r.pos + childBytes > buf.length) throw new ToolError("The .vox file is damaged or cut short.");

  const sizes: [number, number, number][] = [];
  const names: { name: string; child: number }[] = [];
  const shapes = new Map<number, number>();
  let voxelCount = 0;
  const end = r.pos + childBytes;
  while (r.pos < end) {
    const id = r.str(4);
    const content = r.count();
    const children = r.int();
    const next = r.pos + content + children;
    if (children < 0 || next > end) throw new ToolError("The .vox file is damaged or cut short.");
    const c = new Reader(buf, r.pos, r.pos + content);
    if (id === "SIZE") sizes.push([c.int(), c.int(), c.int()]);
    else if (id === "XYZI") voxelCount += c.int();
    else if (id === "nTRN") {
      c.int();
      const name = c.dict().get("_name");
      const child = c.int();
      if (name) names.push({ name, child });
    } else if (id === "nSHP") {
      const node = c.int();
      c.dict();
      if (c.count() > 0) shapes.set(node, c.int());
    }
    r.pos = next;
  }
  if (!sizes.length) throw new ToolError("The .vox file contains no models.");
  const objects = names.map(({ name, child }) => ({ name, size: sizes[shapes.get(child) ?? -1] ?? null }));
  return { version, modelCount: sizes.length, voxelCount, objects };
}
