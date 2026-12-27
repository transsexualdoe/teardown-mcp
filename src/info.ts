import { ToolError } from "./errors.js";

const LINE = /^(\s*)([A-Za-z_]\w*)([ \t]*=[ \t]*)(.*?)([ \t]*)$/;

export interface InfoFile {
  values: Record<string, string>;
  /** Lines that are neither blank, comments nor `key = value`. */
  unknownLines: number[];
}

export function parseInfo(text: string): InfoFile {
  const values: Record<string, string> = {};
  const unknownLines: number[] = [];
  text.replace(/^\ufeff/, "").split(/\r?\n/).forEach((line, i) => {
    if (!line.trim() || line.trimStart().startsWith("#")) return;
    const m = LINE.exec(line);
    if (m) values[m[2]!] = m[4]!;
    else unknownLines.push(i + 1);
  });
  return { values, unknownLines };
}

/** Set (string) or remove (null) keys, leaving every other line exactly as it was. */
export function updateInfo(text: string, changes: Record<string, string | null>): string {
  for (const [k, v] of Object.entries(changes)) {
    if (!/^[A-Za-z_]\w*$/.test(k)) throw new ToolError(`"${k}" is not a valid info.txt key.`);
    if (v !== null && /[\r\n\0]/.test(v)) throw new ToolError(`The value of "${k}" must be a single line.`);
  }
  const bom = text.startsWith("\ufeff") ? "\ufeff" : "";
  const body = text.slice(bom.length);
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  const pending = new Map(Object.entries(changes));
  const out: string[] = [];
  let lastKey = -1;
  for (const line of lines) {
    const m = line.trimStart().startsWith("#") ? null : LINE.exec(line);
    const key = m?.[2];
    if (m && key !== undefined && key in changes) {
      const value = changes[key];
      pending.delete(key);
      if (value === null || value === undefined) continue;
      out.push(m[1]! + key + m[3]! + value);
    } else out.push(line);
    if (m) lastKey = out.length - 1;
  }
  const added = [...pending].filter(([, v]) => v !== null).map(([k, v]) => `${k} = ${v}`);
  if (added.length) out.splice(lastKey + 1, 0, ...added);
  return bom + out.join(eol);
}
