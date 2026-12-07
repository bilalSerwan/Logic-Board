import type { BoardOpInput, Card, SymbolStatus } from '@logicboard/core/browser';

type FunctionCard = Extract<Card, { type: 'function' }>;

export interface CodeView {
  tone: 'ok' | 'warn' | 'error';
  text: string;
  /** One-click fix for the card, when the code says where the symbol is now. */
  fix?: { label: string; op: BoardOpInput };
}

/** What the inspector says about a Function card's code, and how to fix the card. */
export function codeView(card: FunctionCard, status: SymbolStatus | undefined): CodeView | undefined {
  if (!status) return undefined;
  switch (status.state) {
    case 'ok':
      return { tone: 'ok', text: `${card.symbol} found at line ${status.line}.` };
    case 'line':
      return {
        tone: 'warn',
        text: `${card.symbol} is now at line ${status.line} (card says ${card.line}).`,
        fix: {
          label: `Use line ${status.line}`,
          op: { op: 'updateCard', cardId: card.id, patch: { line: status.line } },
        },
      };
    case 'moved':
      return {
        tone: 'warn',
        text: `${card.symbol} moved to ${status.file}:${status.line}.`,
        fix: {
          label: 'Point the card there',
          op: { op: 'updateCard', cardId: card.id, patch: { file: status.file, line: status.line } },
        },
      };
    case 'missing':
      return {
        tone: 'error',
        text: `${card.symbol} is no longer declared in ${card.file}. Renamed or deleted? Fix the symbol below, or ask your agent to run sync_from_code.`,
      };
    case 'missing-file':
      return {
        tone: 'error',
        text: `${card.file} does not exist. Fix the file below, or ask your agent to run sync_from_code.`,
      };
  }
}
