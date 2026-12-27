/** A problem the caller can act on. Its message is shown to the AI client as is. */
export class ToolError extends Error {}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
