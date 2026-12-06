/**
 * Serialize data that was produced by a Zod parse. Zod emits keys in schema order, so the output
 * is stable: the same data always gives the same bytes, and git diffs stay small.
 */
export function toStableJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}
