import { z } from 'zod';
import { LinkType } from '../schema.js';

/**
 * Inputs for board operations. The MCP tools use these same schemas (plus `boardId`), so the
 * descriptions are written for an LLM.
 */

const Mode = z
  .enum(['merge', 'replace'])
  .default('merge')
  .describe(
    '"merge" (default): rows you list are added or updated, other existing rows stay. "replace": rows you do not list are marked removed.',
  );

export const FieldInput = z.union([
  z.string().describe('Shorthand "name: type", e.g. "homeSubtitle: string?" (a trailing ? means nullable).'),
  z.object({
    name: z.string().min(1).describe('Field name as in the JSON payload, e.g. "homeSubtitle".'),
    type: z.string().min(1).describe('Type, e.g. "string", "number", "Card[]", "\'ON\'|\'OFF\'".'),
    nullable: z.boolean().optional().describe('True when the field can be null or missing.'),
    description: z.string().max(500).optional(),
  }),
]);

export const RowInput = z.union([
  z.string().describe('Row name, e.g. "subtitleLabel" (for state keys you may write "autoRenew: boolean").'),
  z.object({
    name: z.string().min(1),
    type: z.string().optional().describe('State keys only: the value type.'),
    description: z.string().max(300).optional().describe('Screen elements only: what the element shows.'),
  }),
]);

export const UpsertContractInput = z.object({
  method: z.string().describe('HTTP method: GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS.'),
  endpoint: z.string().min(1).describe('Path starting with "/", e.g. "/home" or "/cards/:id".'),
  fields: z.array(FieldInput).default([]).describe('Response (or request) fields.'),
  description: z.string().max(1000).optional(),
  mode: Mode,
});

export const UpsertScreenInput = z.object({
  name: z.string().min(1).max(80).describe('Screen name, e.g. "Home". Matching is by name.'),
  elements: z
    .array(RowInput)
    .default([])
    .describe('UI elements on the screen, e.g. ["titleLabel", "renewToggle"].'),
  screenshot: z.string().optional().describe('Path of an image inside the board assets/ folder.'),
  mode: Mode,
});

export const UpsertRuleInput = z.object({
  id: z
    .string()
    .optional()
    .describe('Existing rule id (e.g. "r1") to update it. Without id, rules match by exact text.'),
  text: z
    .string()
    .min(1)
    .max(300)
    .describe('The rule in plain words, e.g. "Show subtitle only when auto-renew is ON".'),
  condition: z
    .string()
    .max(300)
    .optional()
    .describe('The condition in code, e.g. "card.autoRenew === true".'),
  affects: z
    .array(z.string())
    .default([])
    .describe(
      'Screen elements the rule controls, e.g. ["Home.subtitleLabel"] or ["s1.subtitleLabel"]. Creates "decides" links.',
    ),
});

export const UpsertFunctionInput = z.object({
  name: z.string().min(1).max(120).describe('Function, hook or component name, e.g. "useHomeHeader".'),
  file: z.string().min(1).describe('Repo-relative path, e.g. "src/features/home/useHomeHeader.ts".'),
  symbol: z
    .string()
    .optional()
    .describe('Exported symbol name, if different from name. Matching is by file + symbol.'),
  line: z.number().int().positive().optional(),
  description: z.string().max(500).optional(),
});

export const UpsertStateInput = z.object({
  name: z.string().min(1).max(120).describe('Store or state name, e.g. "cardStore".'),
  keys: z.array(RowInput).default([]).describe('Keys, e.g. ["autoRenew: boolean", "expiresAt: Date"].'),
  mode: Mode,
});

export const AddDecisionInput = z.object({
  text: z.string().min(1).max(300).describe('What was decided.'),
  reason: z.string().min(1).max(1000).describe('Why.'),
  by: z.string().max(80).optional().describe('Who decided, e.g. "ai" or a name.'),
});

export const AddNoteInput = z.object({
  text: z.string().min(1).max(1000).describe('A question, edge case or TODO.'),
  on: z.string().optional().describe('Card or row the note is about, e.g. "r1" or "Home.subtitleLabel".'),
  assignee: z
    .enum(['human', 'ai'])
    .default('human')
    .describe('"human" when you need an answer from the person; "ai" for agents.'),
});

export const AnswerNoteInput = z.object({
  noteId: z.string().describe('Note id, e.g. "n1".'),
  answer: z.string().min(1).max(2000),
  resolve: z.boolean().default(true).describe('Mark the note resolved (default true).'),
});

export const LinkInput = z.object({
  from: z.string().describe('Source card or row, e.g. "c1.homeTitle" or "GET /home.homeTitle".'),
  to: z.string().describe('Target card or row, e.g. "s1.titleLabel" or "Home.titleLabel".'),
  type: LinkType.describe(
    'displays: contract field → screen element. calls: screen (element) → function. uses: function → contract or state. decides: rule → screen element. note-on: note → any card.',
  ),
});

export const UnlinkInput = z.object({ linkId: z.string().describe('Link id, e.g. "l3".') });

export const RemoveCardInput = z.object({
  cardId: z.string().describe('Card id (e.g. "c1") or name (e.g. "Home", "GET /home").'),
  reason: z.string().max(300).optional(),
});

// ---- inspector-only operations (not MCP tools) ------------------------------------

export const UpdateCardInput = z.object({
  cardId: z.string(),
  /** New values for the card's own properties (not id or type). */
  patch: z.record(z.string(), z.unknown()),
  /** Row renames, old → new, so links and rule targets follow (e.g. a renamed field). */
  renames: z.record(z.string(), z.string()).default({}),
});

export const UpdateNoteInput = z.object({
  noteId: z.string(),
  text: z.string().min(1).max(1000).optional(),
  assignee: z.enum(['human', 'ai']).optional(),
  resolved: z.boolean().optional(),
  on: z.string().nullable().optional(),
});

export const RemoveNoteInput = z.object({ noteId: z.string() });

export const AcceptChangesInput = z.object({
  /** Card, note or link ids to accept; all of them when left out. */
  ids: z.array(z.string()).optional(),
});

/** Review mode's Reject: the store fills `restore` from the change sets (see rejectPlan). */
export const RejectChangesInput = z.object({
  restore: z.array(
    z.object({ target: z.enum(['card', 'link', 'note']), id: z.string(), before: z.unknown() }),
  ),
});

// ---- the union ---------------------------------------------------------------------

export const BoardOp = z.discriminatedUnion('op', [
  UpsertContractInput.extend({ op: z.literal('upsertContract') }),
  UpsertScreenInput.extend({ op: z.literal('upsertScreen') }),
  UpsertRuleInput.extend({ op: z.literal('upsertRule') }),
  UpsertFunctionInput.extend({ op: z.literal('upsertFunction') }),
  UpsertStateInput.extend({ op: z.literal('upsertState') }),
  AddDecisionInput.extend({ op: z.literal('addDecision') }),
  AddNoteInput.extend({ op: z.literal('addNote') }),
  AnswerNoteInput.extend({ op: z.literal('answerNote') }),
  LinkInput.extend({ op: z.literal('link') }),
  UnlinkInput.extend({ op: z.literal('unlink') }),
  RemoveCardInput.extend({ op: z.literal('removeCard') }),
  UpdateCardInput.extend({ op: z.literal('updateCard') }),
  UpdateNoteInput.extend({ op: z.literal('updateNote') }),
  RemoveNoteInput.extend({ op: z.literal('removeNote') }),
  AcceptChangesInput.extend({ op: z.literal('acceptChanges') }),
  RejectChangesInput.extend({ op: z.literal('rejectChanges') }),
]);

export type BoardOp = z.infer<typeof BoardOp>;
export type BoardOpInput = z.input<typeof BoardOp>;
export type FieldInput = z.infer<typeof FieldInput>;
export type RowInput = z.infer<typeof RowInput>;
