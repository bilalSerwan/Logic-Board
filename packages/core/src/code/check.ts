import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import type { CodeStatus, SymbolStatus } from '../protocol.js';
import type { Board } from '../schema.js';
import { declarationLine, isSourceFile, langOf } from './symbols.js';

const MAX_BYTES = 2 * 1024 * 1024;

/** Repo-relative path → absolute, or undefined when it points outside the repo. */
export function insideRoot(root: string, file: string): string | undefined {
  if (isAbsolute(file)) return undefined;
  const abs = normalize(join(root, file));
  const rel = relative(root, abs);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? abs : undefined;
}

async function readSource(abs: string): Promise<string | undefined> {
  try {
    const s = await stat(abs);
    if (!s.isFile() || s.size > MAX_BYTES) return undefined;
    return await readFile(abs, 'utf8');
  } catch {
    return undefined;
  }
}

const toPosix = (p: string) => p.split(sep).join('/');

/** Source files next to `file` (same folder), repo-relative. */
async function siblings(root: string, file: string): Promise<string[]> {
  const dir = insideRoot(root, dirname(file) || '.') ?? (dirname(file) === '.' ? root : undefined);
  if (!dir) return [];
  try {
    const names = await readdir(dir);
    return names
      .map((n) => toPosix(relative(root, join(dir, n))))
      .filter((f) => f !== toPosix(file) && isSourceFile(f));
  } catch {
    return [];
  }
}

/**
 * Check one Function card's symbol against the code. When it is not in its own file, it is looked
 * for in the same folder and in `candidates` (e.g. files changed on the branch), so a moved
 * function is found instead of reported missing.
 */
export async function checkSymbol(
  root: string,
  card: { file: string; symbol: string; line?: number | undefined },
  candidates: string[] = [],
): Promise<SymbolStatus> {
  const abs = insideRoot(root, card.file);
  const source = abs ? await readSource(abs) : undefined;
  if (source !== undefined) {
    const line = declarationLine(source, card.symbol, langOf(card.file));
    if (line !== undefined)
      return card.line === undefined || card.line === line ? { state: 'ok', line } : { state: 'line', line };
  }
  const others = [...new Set([...(await siblings(root, card.file)), ...candidates])].filter(
    (f) => f !== card.file,
  );
  for (const other of others) {
    const otherAbs = insideRoot(root, other);
    const text = otherAbs ? await readSource(otherAbs) : undefined;
    if (text === undefined) continue;
    const line = declarationLine(text, card.symbol, langOf(other));
    if (line !== undefined) return { state: 'moved', file: other, line };
  }
  return source === undefined ? { state: 'missing-file' } : { state: 'missing' };
}

/** Every Function card on a board (removed ones are skipped). */
export async function checkBoardCode(
  root: string,
  board: Board,
  candidates: string[] = [],
): Promise<CodeStatus> {
  const out: CodeStatus = {};
  for (const card of board.cards) {
    if (card.type !== 'function' || card.status === 'removed') continue;
    out[card.id] = await checkSymbol(root, card, candidates);
  }
  return out;
}

/** Repo-relative files the board's Function cards point at, for watching. */
export function referencedFiles(board: Board): string[] {
  return [
    ...new Set(board.cards.flatMap((c) => (c.type === 'function' && c.status !== 'removed' ? [c.file] : []))),
  ];
}

/** One line per problem, for get_board and sync_from_code. Empty when all is well. */
export function describeCodeStatus(board: Board, status: CodeStatus): string[] {
  return board.cards.flatMap((c) => {
    const s = status[c.id];
    if (c.type !== 'function' || !s) return [];
    const where = `${c.name} (${c.id})`;
    switch (s.state) {
      case 'ok':
        return [];
      case 'line':
        return [`${where}: ${c.symbol} is now at ${c.file}:${s.line} (card says line ${c.line}).`];
      case 'moved':
        return [`${where}: ${c.symbol} moved from ${c.file} to ${s.file}:${s.line}.`];
      case 'missing':
        return [`${where}: ${c.symbol} is no longer declared in ${c.file} (renamed or deleted?).`];
      case 'missing-file':
        return [`${where}: ${c.file} does not exist.`];
    }
  });
}
