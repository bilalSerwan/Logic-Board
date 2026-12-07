/**
 * Code awareness without a parser: line-based patterns that find where a symbol is declared, which
 * top-level symbols a file exports, and the fields of data types. Pure (works on source text), so
 * it is unit-tested per language and shared by the server and agents' tools.
 *
 * Supported: TypeScript / JavaScript, Dart, Kotlin, Swift, Python. Anything else gets the union of
 * all patterns, which is usually good enough for "is this name still declared here?".
 */

export type Lang = 'ts' | 'dart' | 'kotlin' | 'swift' | 'python' | 'other';

const EXT: Record<string, Lang> = {
  ts: 'ts',
  tsx: 'ts',
  mts: 'ts',
  cts: 'ts',
  js: 'ts',
  jsx: 'ts',
  mjs: 'ts',
  cjs: 'ts',
  dart: 'dart',
  kt: 'kotlin',
  kts: 'kotlin',
  swift: 'swift',
  py: 'python',
};

export function langOf(file: string): Lang {
  const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase() ?? '';
  return EXT[ext] ?? 'other';
}

/** Source files the scanner understands (for proposals from changed files). */
export const isSourceFile = (file: string): boolean => langOf(file) !== 'other';

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Declaration patterns for one name, per language. `N` is the escaped name. */
function declarationPatterns(lang: Lang, N: string): RegExp[] {
  const ts = [
    new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s*\\*?\\s*${N}\\b`),
    new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+${N}\\b\\s*[:=]`),
    new RegExp(`^\\s*(?:export\\s+)?(?:default\\s+)?(?:abstract\\s+)?class\\s+${N}\\b`),
    new RegExp(`^\\s*(?:export\\s+)?(?:declare\\s+)?(?:interface|type|enum)\\s+${N}\\b`),
    // methods and class fields holding functions
    new RegExp(
      `^\\s*(?:(?:public|private|protected|static|async|readonly|override|abstract|get|set)\\s+)*\\*?${N}\\s*(?:<[^>]*>)?\\s*\\([^;]*$`,
    ),
    new RegExp(
      `^\\s*(?:(?:public|private|protected|static|readonly)\\s+)*${N}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\(|function)`,
    ),
  ];
  const dart = [
    new RegExp(
      `^\\s*(?:abstract\\s+|sealed\\s+|final\\s+|base\\s+)*(?:class|mixin|enum|extension)\\s+${N}\\b`,
    ),
    new RegExp(`^\\s*typedef\\s+${N}\\b`),
    // [static] ReturnType name(...)  /  get name  — a declaration, not a call (no trailing ;)
    new RegExp(
      `^\\s*(?:(?:static|external|factory)\\s+)*(?:[\\w<>?,\\[\\]]+\\s+)+${N}\\s*(?:<[^>]*>)?\\s*\\([^;]*$`,
    ),
    new RegExp(`^\\s*(?:static\\s+)?(?:[\\w<>?]+\\s+)?get\\s+${N}\\b`),
    new RegExp(`^\\s*(?:static\\s+|late\\s+)*(?:final|const|var)\\s+(?:[\\w<>?]+\\s+)?${N}\\s*=`),
    new RegExp(`^\\s*${N}\\s*\\([^;]*\\)\\s*(?:async\\s*)?(?:\\{|=>)`), // constructor-less top-level fn
  ];
  const kotlin = [
    new RegExp(`\\bfun\\s+(?:<[^>]*>\\s*)?(?:[\\w.<>?]+\\.)?${N}\\s*\\(`),
    new RegExp(`\\b(?:class|object|interface|typealias)\\s+${N}\\b`),
    new RegExp(
      `^\\s*(?:(?:private|internal|public|protected|override|const|lateinit)\\s+)*(?:val|var)\\s+${N}\\b`,
    ),
  ];
  const swift = [
    new RegExp(`\\bfunc\\s+${N}\\b`),
    new RegExp(`\\b(?:class|struct|enum|protocol|extension|actor|typealias)\\s+${N}\\b`),
    new RegExp(
      `^\\s*(?:(?:private|fileprivate|internal|public|open|static|lazy)\\s+)*(?:let|var)\\s+${N}\\b`,
    ),
  ];
  const python = [
    new RegExp(`^\\s*(?:async\\s+)?def\\s+${N}\\b`),
    new RegExp(`^\\s*class\\s+${N}\\b`),
    new RegExp(`^${N}\\s*(?::[^=]+)?=`),
  ];
  switch (lang) {
    case 'ts':
      return ts;
    case 'dart':
      return dart;
    case 'kotlin':
      return kotlin;
    case 'swift':
      return swift;
    case 'python':
      return python;
    default:
      return [...ts, ...dart, ...kotlin, ...swift, ...python];
  }
}

const NOT_DECL = /^\s*(?:return|await|throw|if|else|for|while|switch|case|new|yield)\b/;
const COMMENT = /^\s*(?:\/\/|\*|\/\*|#)/;

function findLine(lines: string[], lang: Lang, name: string, from = 0): number | undefined {
  const patterns = declarationPatterns(lang, esc(name));
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes(name) || COMMENT.test(line) || NOT_DECL.test(line)) continue;
    if (patterns.some((p) => p.test(line))) return i + 1;
  }
  return undefined;
}

/**
 * 1-based line where `symbol` is declared, or undefined. `Owner#member` and `Owner.member` look
 * for the member after the owner's declaration (a method of a class), and anywhere if the owner
 * is not found.
 */
export function declarationLine(source: string, symbol: string, lang: Lang): number | undefined {
  const lines = source.split(/\r?\n/);
  const m = /^([A-Za-z_$][\w$]*)[#.]([A-Za-z_$][\w$]*)$/.exec(symbol);
  if (m) {
    const owner = findLine(lines, lang, m[1]!);
    return findLine(lines, lang, m[2]!, owner ?? 0) ?? (owner ? undefined : findLine(lines, lang, m[2]!));
  }
  return findLine(lines, lang, symbol);
}

export interface ExportedSymbol {
  name: string;
  line: number;
  kind: 'function' | 'class' | 'value' | 'type';
}

/** Top-level, public declarations of a file: candidates for Function cards. */
export function exportedSymbols(source: string, lang: Lang): ExportedSymbol[] {
  const rules: Array<[RegExp, ExportedSymbol['kind']]> =
    lang === 'ts'
      ? [
          [/^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
          [/^export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
          [
            /^export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function|<)/,
            'function',
          ],
          [/^export\s+(?:interface|type)\s+([A-Za-z_$][\w$]*)/, 'type'],
          [/^export\s+(?:const|let)\s+([A-Za-z_$][\w$]*)/, 'value'],
        ]
      : lang === 'dart'
        ? [
            [
              /^(?:abstract\s+|sealed\s+|final\s+|base\s+)*(?:class|mixin|enum|extension)\s+([A-Za-z]\w*)/,
              'class',
            ],
            [/^(?:[\w<>?,[\]]+\s+)+([a-zA-Z]\w*)\s*(?:<[^>]*>)?\s*\([^;]*$/, 'function'],
          ]
        : lang === 'kotlin'
          ? [
              [
                /^(?:public\s+|internal\s+)?(?:suspend\s+)?fun\s+(?:<[^>]*>\s*)?([A-Za-z]\w*)\s*\(/,
                'function',
              ],
              [
                /^(?:public\s+|internal\s+)?(?:data\s+|sealed\s+|abstract\s+|open\s+)*(?:class|object|interface)\s+([A-Za-z]\w*)/,
                'class',
              ],
            ]
          : lang === 'swift'
            ? [
                [/^(?:public\s+|open\s+|internal\s+)?func\s+([A-Za-z]\w*)/, 'function'],
                [
                  /^(?:public\s+|open\s+|internal\s+|final\s+)*(?:class|struct|enum|protocol|actor)\s+([A-Za-z]\w*)/,
                  'class',
                ],
              ]
            : lang === 'python'
              ? [
                  [/^(?:async\s+)?def\s+([A-Za-z]\w*)/, 'function'],
                  [/^class\s+([A-Za-z]\w*)/, 'class'],
                ]
              : [];
  const out: ExportedSymbol[] = [];
  source.split(/\r?\n/).forEach((line, i) => {
    if (NOT_DECL.test(line)) return;
    for (const [re, kind] of rules) {
      const name = re.exec(line)?.[1];
      if (name && !out.some((s) => s.name === name)) {
        out.push({ name, line: i + 1, kind });
        break;
      }
    }
  });
  return out;
}

export interface TypeField {
  name: string;
  type: string;
  nullable: boolean;
}

export interface TypeShape {
  name: string;
  line: number;
  fields: TypeField[];
}

/** `X | null`, `X?`, `Optional[X]` → { type: X, nullable }. */
function cleanType(raw: string, optional: boolean): { type: string; nullable: boolean } {
  let t = raw.trim().replace(/[;,]$/, '').trim();
  let nullable = optional;
  const opt = /^Optional\[(.+)\]$/.exec(t);
  if (opt) {
    t = opt[1]!;
    nullable = true;
  }
  const parts = t.split('|').map((p) => p.trim());
  if (parts.length > 1 && parts.some((p) => p === 'null' || p === 'undefined' || p === 'None')) {
    nullable = true;
    t = parts.filter((p) => p !== 'null' && p !== 'undefined' && p !== 'None').join(' | ');
  }
  if (t.endsWith('?')) {
    nullable = true;
    t = t.slice(0, -1);
  }
  return { type: t, nullable };
}

/** Lines of a `{ … }` block that starts on line `start`, at depth 1 only. */
function blockBody(lines: string[], start: number, open = '{', close = '}'): string[] {
  const out: string[] = [];
  let depth = 0;
  let started = false;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i]!;
    const before = depth;
    for (const ch of line) {
      if (ch === open) depth++;
      else if (ch === close) depth--;
    }
    if (!started) {
      // Opened and closed on the same line: `type X = { a: number };`
      if (depth <= 0 && line.includes(open) && line.lastIndexOf(close) > line.indexOf(open))
        return [line.slice(line.indexOf(open) + 1, line.lastIndexOf(close))];
      if (depth > 0) {
        started = true;
        const after = line.slice(line.indexOf(open) + 1);
        if (depth === 1 && after.trim()) out.push(after);
      }
      if (started && depth <= 0) return out;
      continue;
    }
    if (before === 1) out.push(depth < 1 ? line.slice(0, line.lastIndexOf(close)) : line);
    if (depth <= 0) return out;
  }
  return out;
}

/**
 * Data types and their fields: TS interfaces and object types, Dart classes, Kotlin data
 * classes, Swift structs and classes, Python dataclasses / TypedDicts / pydantic models.
 */
export function typeShapes(source: string, lang: Lang): TypeShape[] {
  const lines = source.split(/\r?\n/);
  const shapes: TypeShape[] = [];
  const push = (name: string, line: number, fields: TypeField[]) => {
    if (fields.length) shapes.push({ name, line: line + 1, fields });
  };

  lines.forEach((line, i) => {
    if (lang === 'ts') {
      const m =
        /^\s*(?:export\s+)?(?:interface\s+([A-Za-z_$][\w$]*)[^{=]*\{|type\s+([A-Za-z_$][\w$]*)\s*=\s*\{)/.exec(
          line,
        );
      if (!m) return;
      const fields = blockBody(lines, i).flatMap((l) =>
        l.split(';').flatMap((part): TypeField[] => {
          const f = /^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)(\?)?\s*:\s*(.+?)\s*,?\s*$/.exec(part);
          return f ? [{ name: f[1]!, ...cleanType(f[3]!, !!f[2]) }] : [];
        }),
      );
      push(m[1] ?? m[2]!, i, fields);
    } else if (lang === 'dart') {
      const m = /^\s*(?:abstract\s+|sealed\s+|final\s+|base\s+)*class\s+([A-Za-z]\w*)/.exec(line);
      if (!m) return;
      const fields = blockBody(lines, i).flatMap((l): TypeField[] => {
        const f = /^\s*(?:(?:final|late|const)\s+)+([\w<>?,\s[\]]+?)\s+([a-zA-Z]\w*)\s*(?:=[^;]*)?;\s*$/.exec(
          l,
        );
        if (!f || f[2]!.startsWith('_')) return [];
        return [{ name: f[2]!, ...cleanType(f[1]!, false) }];
      });
      push(m[1]!, i, fields);
    } else if (lang === 'kotlin') {
      const m = /\bclass\s+([A-Za-z]\w*)\s*\(/.exec(line);
      if (!m) return;
      const fields = blockBody(lines, i, '(', ')')
        .join('\n')
        .split(/,(?![^<]*>)/)
        .flatMap((p): TypeField[] => {
          const f =
            /^\s*(?:@\w+(?:\([^)]*\))?\s*)*(?:(?:private|public|internal|override)\s+)*(?:val|var)\s+([A-Za-z]\w*)\s*:\s*([^=]+?)\s*(?:=.*)?$/s.exec(
              p,
            );
          return f ? [{ name: f[1]!, ...cleanType(f[2]!, false) }] : [];
        });
      push(m[1]!, i, fields);
    } else if (lang === 'swift') {
      const m = /^\s*(?:(?:public|internal|final|open)\s+)*(?:struct|class)\s+([A-Za-z]\w*)[^{]*\{/.exec(
        line,
      );
      if (!m) return;
      const fields = blockBody(lines, i).flatMap((l): TypeField[] => {
        const f =
          /^\s*(?:(?:public|internal|private\(set\))\s+)*(?:let|var)\s+([A-Za-z]\w*)\s*:\s*([^={]+?)\s*(?:=.*)?$/.exec(
            l,
          );
        return f ? [{ name: f[1]!, ...cleanType(f[2]!, false) }] : [];
      });
      push(m[1]!, i, fields);
    } else if (lang === 'python') {
      const m = /^class\s+([A-Za-z]\w*)\s*(?:\([^)]*\))?\s*:/.exec(line);
      if (!m) return;
      const fields: TypeField[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j]!;
        if (l.trim() && !/^\s/.test(l)) break;
        const f = /^ {4}([a-z_]\w*)\s*:\s*([^=]+?)\s*(?:=.*)?$/.exec(l);
        if (f && !f[1]!.startsWith('_')) fields.push({ name: f[1]!, ...cleanType(f[2]!, false) });
      }
      push(m[1]!, i, fields);
    }
  });
  return shapes;
}
