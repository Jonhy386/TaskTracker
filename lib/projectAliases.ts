import type { Project } from './types';

/** "Aquinos, Aquinos Group" -> ["Aquinos", "Aquinos Group"] */
export function parseAliases(aliases: string | null | undefined): string[] {
  return (aliases ?? '')
    .split(',')
    .map((a) => a.trim())
    .filter(Boolean);
}

/** Tidy user input: trimmed, de-duplicated, comma-separated; null when empty. */
export function normalizeAliases(input: string): string | null {
  const seen = new Set<string>();
  const out = parseAliases(input).filter((a) => {
    const k = a.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return out.length ? out.join(', ') : null;
}

/** Name first, then aliases. */
export function projectNames(p: Pick<Project, 'name' | 'aliases'>): string[] {
  return [p.name, ...parseAliases(p.aliases)];
}

/** Exact (case-insensitive) match on the name or any alias. */
export function findProjectByName<P extends Pick<Project, 'name' | 'aliases'>>(
  projects: P[],
  name: string | null | undefined
): P | undefined {
  const n = String(name ?? '').trim().toLowerCase();
  if (!n) return undefined;
  return (
    projects.find((p) => p.name.toLowerCase() === n) ||
    projects.find((p) => parseAliases(p.aliases).some((a) => a.toLowerCase() === n))
  );
}

/**
 * Search box: a project matches when a word of its name or an alias starts with
 * the query ("aqui" -> Aquinos, "cork" -> Amorim Cork Solutions). Needs 3+
 * characters so short searches don't pull in whole projects.
 */
export function projectMatchesSearch(p: Pick<Project, 'name' | 'aliases'>, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length < 3) return false;
  return projectNames(p).some((n) => {
    const s = n.toLowerCase();
    return s.startsWith(q) || s.split(/\s+/).some((w) => w.startsWith(q));
  });
}
