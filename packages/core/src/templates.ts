import type { BoardOpInput } from './ops/inputs.js';

/**
 * Board templates (FR-24): a starting skeleton for common kinds of work. The cards are
 * placeholders the person or the agent renames; open notes say what to fill in. No Function cards:
 * they need a real file, and a placeholder path would only show a "not in file" warning.
 */
export const TEMPLATE_NAMES = ['blank', 'api-screen', 'bug', 'refactor'] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

export const TEMPLATES: Record<TemplateName, { label: string; description: string; ops: BoardOpInput[] }> = {
  blank: { label: 'Blank', description: 'An empty board.', ops: [] },
  'api-screen': {
    label: 'API → screen',
    description: 'An endpoint, the screen that shows it, its state and one rule.',
    ops: [
      {
        op: 'upsertContract',
        method: 'GET',
        endpoint: '/resource',
        fields: ['title: string', 'items: Item[]'],
        description: 'Rename to the real endpoint and fields.',
      },
      {
        op: 'upsertScreen',
        name: 'Screen',
        elements: [
          { name: 'titleLabel', description: 'Shows the title' },
          { name: 'itemList', description: 'One row per item' },
        ],
      },
      { op: 'upsertState', name: 'store', keys: ['items: Item[]', 'loading: boolean'] },
      { op: 'link', from: 'GET /resource.title', to: 'Screen.titleLabel', type: 'displays' },
      { op: 'link', from: 'GET /resource.items', to: 'Screen.itemList', type: 'displays' },
      { op: 'upsertRule', text: 'Show an empty state when there are no items', affects: ['Screen.itemList'] },
      {
        op: 'addNote',
        text: 'Replace the placeholders with the real endpoint, screen and store, and add Function cards for the code.',
        assignee: 'ai',
      },
      { op: 'addNote', text: 'Which errors should the screen show?', on: 'Screen', assignee: 'human' },
    ],
  },
  bug: {
    label: 'Bug',
    description: 'Where it happens, expected vs actual, and the cause once found.',
    ops: [
      {
        op: 'upsertScreen',
        name: 'AffectedScreen',
        elements: [{ name: 'brokenElement', description: 'What looks or acts wrong' }],
      },
      {
        op: 'upsertRule',
        text: 'Expected: describe the correct behavior',
        condition: 'when the bug happens',
        affects: ['AffectedScreen.brokenElement'],
      },
      { op: 'addNote', text: 'Steps to reproduce: 1. … 2. … 3. …', assignee: 'human' },
      { op: 'addNote', text: 'Actual: what happens instead (logs, screenshot).', assignee: 'human' },
      {
        op: 'addNote',
        text: 'Find the cause: add the Function cards involved and a Decision for the fix.',
        assignee: 'ai',
      },
    ],
  },
  refactor: {
    label: 'Refactor',
    description: 'What moves, what must not change, and why.',
    ops: [
      { op: 'upsertState', name: 'Before', keys: ['currentModule: Shape'] },
      { op: 'upsertState', name: 'After', keys: ['targetModule: Shape'] },
      { op: 'upsertRule', text: 'Behavior stays the same: no visible change for users', affects: [] },
      { op: 'addNote', text: 'Why now? What does the refactor unblock?', assignee: 'human' },
      {
        op: 'addNote',
        text: 'Add a Function card for each function that moves or changes, with its file, and record each choice as a Decision.',
        assignee: 'ai',
      },
    ],
  },
};
