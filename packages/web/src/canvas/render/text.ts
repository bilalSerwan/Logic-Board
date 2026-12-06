/** Fonts Excalidraw bundles: Nunito for UI text, Comic Shanns for code. */
export const FONT = { ui: 6, code: 8 } as const;

/** Average glyph width as a share of the font size, for fitting text without measuring. */
const CHAR_W = { ui: 0.56, code: 0.62 } as const;

export function charsFor(px: number, fontSize: number, font: keyof typeof CHAR_W): number {
  return Math.max(4, Math.floor(px / (fontSize * CHAR_W[font])));
}

/** Cut text to `max` characters with an ellipsis at the end. */
export function cut(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
}

/** Cut a path in the middle at folder boundaries: "src/features/…/useHomeHeader.ts". */
export function cutMiddle(path: string, max: number): string {
  if (path.length <= max) return path;
  const slash = path.lastIndexOf('/');
  const file = slash >= 0 ? path.slice(slash + 1) : path;
  const room = max - file.length - 2; // "…/"
  if (room < 4) return cut(file, max);
  const head = path.slice(0, room);
  const cutAt = head.lastIndexOf('/');
  return `${cutAt > 0 ? head.slice(0, cutAt + 1) : head}…/${file}`;
}

/** Word-wrap into at most `maxLines` lines of `chars` characters; the last line gets an ellipsis. */
export function wrap(text: string, chars: number, maxLines: number): string[] {
  const lines: string[] = [];
  let line = '';
  const words = text.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    let word = words[i]!;
    while (word.length > chars) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(word.slice(0, chars));
      word = word.slice(chars);
    }
    const next = line ? `${line} ${word}` : word;
    if (next.length > chars) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    kept[maxLines - 1] = cut(`${kept[maxLines - 1]!} ${lines[maxLines]!}`, chars);
    if (!kept[maxLines - 1]!.endsWith('…')) kept[maxLines - 1] = `${cut(kept[maxLines - 1]!, chars - 1)}…`;
    return kept;
  }
  return lines;
}
