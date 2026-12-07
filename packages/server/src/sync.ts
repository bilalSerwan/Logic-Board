import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import {
  LogicBoardError,
  cardLabel,
  checkBoardCode,
  exportedSymbols,
  insideRoot,
  isSourceFile,
  langOf,
  typeShapes,
  type Board,
  type BoardOpInput,
  type BoardStore,
  type Card,
  type TypeShape,
} from '@logicboard/core';

const run = promisify(execFile);
const MAX_FILES = 60;
const MAX_NEW_FUNCTIONS = 15;
const MAX_BYTES = 1024 * 1024;

/** One suggested board change. The agent decides; nothing is written by sync_from_code itself. */
export interface Proposal {
  kind: 'fix-function' | 'renamed-function' | 'new-function' | 'contract-fields';
  cardId?: string;
  text: string;
  /** Ops to apply with the matching tools (update_card, upsert_function, upsert_contract). */
  ops: BoardOpInput[];
}

export interface SyncResult {
  boardId: string;
  /** Where the file list came from. */
  source: string;
  files: string[];
  proposals: Proposal[];
}

const git = async (root: string, args: string[]) =>
  (await run('git', ['-C', root, ...args], { maxBuffer: 4 * 1024 * 1024 })).stdout;

/** Files changed on this branch (vs main/master), plus uncommitted and untracked ones. */
export async function changedFiles(root: string): Promise<{ files: string[]; source: string }> {
  try {
    await git(root, ['rev-parse', '--is-inside-work-tree']);
  } catch {
    throw new LogicBoardError(
      'INVALID',
      'This folder is not a git repository, so sync_from_code cannot find changed files. Pass "files" with the paths to check.',
    );
  }
  let base: string | undefined;
  let source = 'uncommitted changes';
  for (const ref of ['origin/main', 'main', 'origin/master', 'master', 'origin/develop', 'develop']) {
    try {
      base = (await git(root, ['merge-base', 'HEAD', ref])).trim();
      const head = (await git(root, ['rev-parse', 'HEAD'])).trim();
      if (base === head)
        base = undefined; // on the base branch itself: use recent commits instead
      else source = `changes since ${ref}`;
      if (base) break;
    } catch {
      /* ref does not exist */
    }
  }
  if (!base) {
    try {
      base = (await git(root, ['rev-parse', 'HEAD~10'])).trim();
      source = 'the last 10 commits and uncommitted changes';
    } catch {
      base = undefined; // fewer than 10 commits: uncommitted only
    }
  }
  const out = new Set<string>();
  if (base)
    for (const f of (await git(root, ['diff', '--name-only', base, 'HEAD'])).split('\n')) out.add(f.trim());
  for (const line of (await git(root, ['status', '--porcelain', '--untracked-files=all'])).split('\n')) {
    const path = line.slice(3).split(' -> ').pop()?.trim();
    if (path) out.add(path.replace(/^"|"$/g, ''));
  }
  return { files: [...out].filter(Boolean), source };
}

async function read(root: string, file: string): Promise<string | undefined> {
  const abs = insideRoot(root, file);
  if (!abs) return undefined;
  try {
    const s = await stat(abs);
    return s.isFile() && s.size <= MAX_BYTES ? await readFile(abs, 'utf8') : undefined;
  } catch {
    return undefined;
  }
}

// ---- type matching -------------------------------------------------------------

const SIMPLE: Record<string, string> = {
  string: 'string',
  str: 'string',
  int: 'number',
  integer: 'number',
  long: 'number',
  double: 'number',
  float: 'number',
  num: 'number',
  number: 'number',
  bool: 'boolean',
  boolean: 'boolean',
  date: 'date',
  datetime: 'date',
};

/** Compare types across languages: String ≈ string, int ≈ number, List<Card> ≈ Card[] ≈ [Card]. */
export function sameType(a: string, b: string): boolean {
  const norm = (t: string): string => {
    let s = t.replace(/\s+/g, '').replace(/\?$/, '');
    const list = /^(?:List|Array|Iterable|Set|Sequence|list)<(.+)>$/i.exec(s) ?? /^\[(.+)\]$/.exec(s);
    if (list) s = `${norm(list[1]!)}[]`;
    else if (s.endsWith('[]')) s = `${norm(s.slice(0, -2))}[]`;
    const lower = s.toLowerCase();
    return SIMPLE[lower] ?? lower;
  };
  return norm(a) === norm(b);
}

const fieldKey = (name: string) => name.replace(/_/g, '').toLowerCase();

/** "/cards/:id/auto-renew" → "autorenew"; "/home" → "home". */
function endpointKey(endpoint: string): string {
  const parts = endpoint.split('/').filter((p) => p && !p.startsWith(':') && !p.startsWith('{'));
  return (parts.pop() ?? '').replace(/[-_]/g, '').toLowerCase();
}

const TYPE_SUFFIX = /(response|request|body|payload|dto|data|model|result|json)$/;

type Contract = Extract<Card, { type: 'contract' }>;

/** The contract a data type describes: by name (HomeResponse ↔ GET /home) or by shared fields. */
export function matchContract(shape: TypeShape, contracts: Contract[]): Contract | undefined {
  const name = shape.name.toLowerCase();
  const stem = name.replace(TYPE_SUFFIX, '').replace(TYPE_SUFFIX, '');
  const byName = contracts.filter((c) => {
    const key = endpointKey(c.endpoint);
    return key && (stem === key || name === key || stem === `${c.method.toLowerCase()}${key}`);
  });
  if (byName.length === 1) return byName[0];
  const keys = new Set(shape.fields.map((f) => fieldKey(f.name)));
  let best: { c: Contract; shared: number } | undefined;
  for (const c of byName.length ? byName : contracts) {
    const shared = c.fields.filter((f) => keys.has(fieldKey(f.name))).length;
    if (shared >= 2 && shared * 2 >= c.fields.filter((f) => f.status !== 'removed').length)
      if (!best || shared > best.shared) best = { c, shared };
  }
  return best?.c;
}

// ---- proposals -----------------------------------------------------------------

const fieldText = (f: { name: string; type: string; nullable: boolean }) =>
  `${f.name}: ${f.type}${f.nullable ? '?' : ''}`;

/** A Function card already covers this symbol (anywhere: cards may point at the old file). */
function functionKnown(board: Board, name: string): boolean {
  return board.cards.some(
    (c) => c.type === 'function' && (c.symbol === name || c.name === name || c.symbol.endsWith(`#${name}`)),
  );
}

/**
 * Proposals for a board from the code: Function cards whose symbol moved, changed line or
 * disappeared (with likely renames), new exported functions in changed files, and fields of data
 * types that match a contract. Read-only.
 */
export async function syncFromCode(
  store: BoardStore,
  boardId: string,
  files?: string[],
): Promise<SyncResult> {
  const { board } = store.get(boardId);
  const root = store.root;
  const listed = files?.length ? { files, source: 'the files you passed' } : await changedFiles(root);
  const sourceFiles = listed.files.filter((f) => isSourceFile(f) && insideRoot(root, f)).slice(0, MAX_FILES);
  const texts = new Map<string, string>();
  for (const f of sourceFiles) {
    const t = await read(root, f);
    if (t !== undefined) texts.set(f, t);
  }
  const proposals: Proposal[] = [];

  // 1. Function cards against the code.
  const status = await checkBoardCode(root, board, [...texts.keys()]);
  for (const card of board.cards) {
    if (card.type !== 'function') continue;
    const s = status[card.id];
    if (!s || s.state === 'ok') continue;
    if (s.state === 'line') {
      proposals.push({
        kind: 'fix-function',
        cardId: card.id,
        text: `${card.name} (${card.id}) is now at line ${s.line} of ${card.file}.`,
        ops: [{ op: 'updateCard', cardId: card.id, patch: { line: s.line } }],
      });
    } else if (s.state === 'moved') {
      proposals.push({
        kind: 'fix-function',
        cardId: card.id,
        text: `${card.name} (${card.id}) moved to ${s.file}:${s.line}.`,
        ops: [{ op: 'updateCard', cardId: card.id, patch: { file: s.file, line: s.line } }],
      });
    } else {
      // Missing: a new, unclaimed export in the same file is probably the renamed function.
      const text = texts.get(card.file) ?? (await read(root, card.file));
      const candidates = text
        ? exportedSymbols(text, langOf(card.file)).filter(
            (x) => x.kind !== 'type' && x.kind !== 'value' && !functionKnown(board, x.name),
          )
        : [];
      if (candidates.length === 1) {
        const c = candidates[0]!;
        proposals.push({
          kind: 'renamed-function',
          cardId: card.id,
          text: `${card.name} (${card.id}) is gone from ${card.file}; ${c.name} (line ${c.line}) looks like its new name.`,
          ops: [{ op: 'updateCard', cardId: card.id, patch: { name: c.name, symbol: c.name, line: c.line } }],
        });
      } else {
        proposals.push({
          kind: 'renamed-function',
          cardId: card.id,
          text:
            s.state === 'missing-file'
              ? `${card.name} (${card.id}): ${card.file} no longer exists. Point the card at the new file, or remove it if the code is gone.`
              : `${card.name} (${card.id}) is no longer declared in ${card.file}.${candidates.length ? ` New exports there: ${candidates.map((x) => x.name).join(', ')}.` : ''} Rename the card or remove it.`,
          ops: [],
        });
      }
    }
  }

  // 2. New exported functions in changed files.
  let added = 0;
  for (const [file, text] of texts) {
    // Data types (classes that only hold fields) are contracts or state, not functions.
    const dataTypes = new Set(typeShapes(text, langOf(file)).map((t) => t.name));
    for (const sym of exportedSymbols(text, langOf(file))) {
      if (sym.kind === 'type' || sym.kind === 'value' || dataTypes.has(sym.name)) continue;
      if (functionKnown(board, sym.name)) continue;
      if (
        proposals.some((p) =>
          p.ops.some((o) => o.op === 'updateCard' && (o.patch as { symbol?: string }).symbol === sym.name),
        )
      )
        continue;
      if (added++ >= MAX_NEW_FUNCTIONS) break;
      proposals.push({
        kind: 'new-function',
        text: `${file}:${sym.line} declares ${sym.kind} ${sym.name}, which is not on the board. Add it if it matters for this feature.`,
        ops: [{ op: 'upsertFunction', name: sym.name, file, line: sym.line }],
      });
    }
  }

  // 3. Data types that describe a contract: new or changed fields.
  const contracts = board.cards.filter((c): c is Contract => c.type === 'contract' && c.status !== 'removed');
  for (const [file, text] of texts) {
    for (const shape of typeShapes(text, langOf(file))) {
      const contract = matchContract(shape, contracts);
      if (!contract) continue;
      const have = new Map(
        contract.fields.filter((f) => f.status !== 'removed').map((f) => [fieldKey(f.name), f]),
      );
      const fresh = shape.fields.filter((f) => !have.has(fieldKey(f.name)));
      const changed = shape.fields.filter((f) => {
        const cur = have.get(fieldKey(f.name));
        return cur && (!sameType(cur.type, f.type) || cur.nullable !== f.nullable);
      });
      const inCode = new Set(shape.fields.map((f) => fieldKey(f.name)));
      const gone = [...have.values()].filter((f) => !inCode.has(fieldKey(f.name)));
      if (!fresh.length && !changed.length && !gone.length) continue;
      const parts = [
        fresh.length ? `new ${fresh.map(fieldText).join(', ')}` : '',
        changed.length
          ? `changed ${changed.map((f) => `${f.name}: ${have.get(fieldKey(f.name))!.type} → ${f.type}${f.nullable ? '?' : ''}`).join(', ')}`
          : '',
        gone.length
          ? `not in the code: ${gone.map((f) => f.name).join(', ')} (removed, or set elsewhere?)`
          : '',
      ].filter(Boolean);
      const upserts = [...fresh, ...changed].map((f) => {
        const cur = have.get(fieldKey(f.name));
        return fieldText({ ...f, name: cur?.name ?? f.name });
      });
      proposals.push({
        kind: 'contract-fields',
        cardId: contract.id,
        text: `${shape.name} (${file}:${shape.line}) matches ${cardLabel(contract)} (${contract.id}): ${parts.join('; ')}.`,
        ops: upserts.length
          ? [{ op: 'upsertContract', method: contract.method, endpoint: contract.endpoint, fields: upserts }]
          : [],
      });
    }
  }

  return { boardId, source: listed.source, files: sourceFiles, proposals };
}

/** The tool's text: what was scanned, then numbered proposals with the call to make. */
export function syncText(r: SyncResult): string {
  const head = `Scanned ${r.files.length} source file${r.files.length === 1 ? '' : 's'} (${r.source}).`;
  if (!r.proposals.length) return `${head} The board matches the code: nothing to propose.`;
  const tool: Record<string, string> = {
    updateCard: 'update_card',
    upsertFunction: 'upsert_function',
    upsertContract: 'upsert_contract',
  };
  const lines = r.proposals.map((p, i) => {
    const calls = p.ops.map(
      ({ op, ...args }) => `   → ${tool[op] ?? op} ${JSON.stringify({ boardId: r.boardId, ...args })}`,
    );
    return [`${i + 1}. ${p.text}`, ...calls].join('\n');
  });
  return `${head} Proposals (nothing was changed; apply the ones that are right inside your change set):\n${lines.join('\n')}`;
}
