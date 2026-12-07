import { z } from 'zod';

export const SCHEMA_VERSION = 1 as const;

// ---- primitives -------------------------------------------------------------

export const Slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'expected lowercase-kebab-case, e.g. "visa-auto-renew"');
export const CardId = z.string().regex(/^(c|s|r|f|st|d)\d+$/, 'expected a card id like "c1", "s2" or "st1"');
export const NoteId = z.string().regex(/^n\d+$/, 'expected a note id like "n1"');
export const LinkId = z.string().regex(/^l\d+$/, 'expected a link id like "l1"');
/** "c1" or "c1.homeTitle" / "s1.subtitleLabel" — split on the FIRST dot. */
export const Ref = z
  .string()
  .regex(/^(c|s|r|f|st|d|n)\d+(\..+)?$/, 'expected a ref like "c1" or "c1.fieldName"');
export const SubName = z.string().min(1).max(80).regex(/^\S+$/, 'must not contain spaces');
export const IsoDateTime = z.iso.datetime({ offset: true });
export const IsoDate = z.iso.date();

export const Status = z.enum(['new', 'changed', 'removed', 'unchanged']);
export const Author = z.enum(['ai', 'human']);
export const HttpMethod = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
export const LinkType = z.enum(['displays', 'calls', 'uses', 'decides', 'note-on']);

// ---- card parts -------------------------------------------------------------

export const Field = z.object({
  name: z.string().min(1).max(120), // may contain dots for nested paths
  type: z.string().min(1).max(120), // free type expression: "string", "Card[]", "'ON'|'OFF'"
  nullable: z.boolean().default(false),
  description: z.string().max(500).optional(),
  status: Status.optional(),
  /** The row as it was at the last review ("string", "string?" or a description), while an AI change is unreviewed. */
  was: z.string().max(300).optional(),
});

export const ScreenElement = z.object({
  name: SubName,
  description: z.string().max(300).optional(),
  status: Status.optional(),
  /** The row as it was at the last review ("string", "string?" or a description), while an AI change is unreviewed. */
  was: z.string().max(300).optional(),
});

export const StateKey = z.object({
  name: SubName,
  type: z.string().max(120).optional(),
  status: Status.optional(),
  /** The row as it was at the last review ("string", "string?" or a description), while an AI change is unreviewed. */
  was: z.string().max(300).optional(),
});

const base = { id: CardId, status: Status.optional() };

// ---- cards ------------------------------------------------------------------

export const ContractCard = z.object({
  ...base,
  type: z.literal('contract'),
  method: HttpMethod,
  endpoint: z.string().regex(/^\//, 'endpoint must start with "/"'),
  fields: z.array(Field),
  description: z.string().max(1000).optional(),
});

export const ScreenCard = z.object({
  ...base,
  type: z.literal('screen'),
  name: z.string().min(1).max(80),
  elements: z.array(ScreenElement),
  screenshot: z.string().optional(), // path relative to the board's assets/
});

export const RuleCard = z.object({
  ...base,
  type: z.literal('rule'),
  text: z.string().min(1).max(300),
  condition: z.string().max(300).optional(),
  affects: z.array(Ref).default([]),
});

export const FunctionCard = z.object({
  ...base,
  type: z.literal('function'),
  name: z.string().min(1).max(120),
  file: z.string().min(1), // repo-relative
  symbol: z.string().min(1),
  line: z.number().int().positive().optional(),
  description: z.string().max(500).optional(),
});

export const StateCard = z.object({
  ...base,
  type: z.literal('state'),
  name: z.string().min(1).max(120),
  keys: z.array(StateKey),
});

export const DecisionCard = z.object({
  ...base,
  type: z.literal('decision'),
  text: z.string().min(1).max(300),
  reason: z.string().min(1).max(1000),
  date: IsoDate,
  by: z.string().max(80).optional(),
});

export const Card = z.discriminatedUnion('type', [
  ContractCard,
  ScreenCard,
  RuleCard,
  FunctionCard,
  StateCard,
  DecisionCard,
]);

// ---- links / notes ----------------------------------------------------------

export const Link = z.object({
  id: LinkId,
  from: Ref,
  to: Ref,
  type: LinkType,
  status: Status.optional(),
});

export const Note = z.object({
  id: NoteId,
  text: z.string().min(1).max(1000),
  on: Ref.optional(),
  assignee: Author,
  resolved: z.boolean().default(false),
  answer: z.string().max(2000).optional(),
  status: Status.optional(),
});

// ---- board.json -------------------------------------------------------------

export const BoardRefs = z.object({
  jira: z.string().max(80).optional(),
  branch: z.string().max(200).optional(),
  pr: z.url().optional(),
});

export const Board = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: Slug,
  title: z.string().trim().min(1).max(120),
  archived: z.boolean().default(false),
  refs: BoardRefs.optional(),
  cards: z.array(Card).default([]),
  links: z.array(Link).default([]),
  notes: z.array(Note).default([]),
  seq: z.record(z.string(), z.number().int().nonnegative()).default({}), // last id per prefix; never reused
  updatedAt: IsoDateTime,
});

// ---- layout.json ------------------------------------------------------------

export const Position = z.object({
  x: z.number(),
  y: z.number(),
  w: z.number().positive().optional(),
  h: z.number().positive().optional(),
  pinned: z.boolean().default(false),
});

/** A raw Excalidraw element. Only id + type are checked; everything else is kept as-is. */
export const FreeElement = z.looseObject({ id: z.string().min(1), type: z.string().min(1) });

export const AssetFile = z.object({
  mimeType: z.string().regex(/^image\//, 'only images are supported'),
  path: z.string().regex(/^assets\/[^/\\]+$/, 'expected "assets/<file>"'),
});

export const Layout = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  positions: z.record(z.string(), Position).default({}), // CardId | NoteId → position
  free: z.array(FreeElement).default([]),
  files: z.record(z.string(), AssetFile).default({}), // Excalidraw fileId → asset
});

// ---- change sets ------------------------------------------------------------

export const OpTarget = z.enum(['card', 'link', 'note', 'board']);
export const Op = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), target: OpTarget, id: z.string(), after: z.unknown(), at: IsoDateTime }),
  z.object({
    op: z.literal('update'),
    target: OpTarget,
    id: z.string(),
    before: z.unknown(),
    after: z.unknown(),
    at: IsoDateTime,
  }),
  z.object({
    op: z.literal('remove'),
    target: OpTarget,
    id: z.string(),
    before: z.unknown(),
    reason: z.string().optional(),
    at: IsoDateTime,
  }),
]);

export const ChangeSet = z.object({
  id: z.string().min(1),
  boardId: Slug,
  title: z.string().min(1).max(120),
  author: Author,
  client: z.string().optional(),
  /** Account server: the person whose agent made the change ("Sara" via claude-code). */
  person: z.string().optional(),
  startedAt: IsoDateTime,
  endedAt: IsoDateTime.optional(),
  /** Set when the person accepted the change in review mode. */
  reviewedAt: IsoDateTime.optional(),
  ops: z.array(Op),
});

// ---- .logicboard/config.json ------------------------------------------------

export const WorkspaceConfig = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  editor: z.enum(['vscode', 'cursor']).default('vscode'),
  port: z.number().int().min(1).max(65535).default(4317),
  theme: z.enum(['system', 'light', 'dark']).default('system'),
  /** Jira site, e.g. "https://acme.atlassian.net": the board's Jira key links to <site>/browse/<key>. */
  jiraBaseUrl: z
    .string()
    .regex(/^https?:\/\/[^\s]+$/, 'jiraBaseUrl must start with http:// or https://')
    .optional(),
});

// ---- types ------------------------------------------------------------------

export type Status = z.infer<typeof Status>;
export type Author = z.infer<typeof Author>;
export type HttpMethod = z.infer<typeof HttpMethod>;
export type LinkType = z.infer<typeof LinkType>;
export type Field = z.infer<typeof Field>;
export type ScreenElement = z.infer<typeof ScreenElement>;
export type StateKey = z.infer<typeof StateKey>;
export type ContractCard = z.infer<typeof ContractCard>;
export type ScreenCard = z.infer<typeof ScreenCard>;
export type RuleCard = z.infer<typeof RuleCard>;
export type FunctionCard = z.infer<typeof FunctionCard>;
export type StateCard = z.infer<typeof StateCard>;
export type DecisionCard = z.infer<typeof DecisionCard>;
export type Card = z.infer<typeof Card>;
export type CardType = Card['type'];
export type Link = z.infer<typeof Link>;
export type Note = z.infer<typeof Note>;
export type BoardRefs = z.infer<typeof BoardRefs>;
export type Board = z.infer<typeof Board>;
export type Position = z.infer<typeof Position>;
export type FreeElement = z.infer<typeof FreeElement>;
export type AssetFile = z.infer<typeof AssetFile>;
export type Layout = z.infer<typeof Layout>;
export type Op = z.infer<typeof Op>;
export type ChangeSet = z.infer<typeof ChangeSet>;
export type WorkspaceConfig = z.infer<typeof WorkspaceConfig>;

/** The Jira page for an issue key, when the workspace names its Jira site. */
export function jiraUrl(
  config: { jiraBaseUrl?: string | undefined } | undefined,
  key: string,
): string | undefined {
  if (!config?.jiraBaseUrl || !/^[A-Z][A-Z0-9_]*-\d+$/i.test(key.trim())) return undefined;
  return `${config.jiraBaseUrl.replace(/\/+$/, '')}/browse/${encodeURIComponent(key.trim())}`;
}
