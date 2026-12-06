/** Turn a board title into a folder-safe slug: "Visa Card Auto Renew" → "visa-card-auto-renew". */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug || 'board';
}

/** First free slug: "login", then "login-2", "login-3", … */
export function uniqueSlug(title: string, taken: ReadonlySet<string>): string {
  const base = slugify(title);
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Next id for a prefix ("c", "s", "n", "l", …), never reusing a number. Mutates `seq`. */
export function nextId(seq: Record<string, number>, prefix: string): string {
  const n = (seq[prefix] ?? 0) + 1;
  seq[prefix] = n;
  return `${prefix}${n}`;
}
