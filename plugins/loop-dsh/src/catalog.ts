import { loopReferenceUrl } from "./resource-links.js";

export type CatalogKind = "agents" | "knowledge";
export interface CatalogEntry { id: string; name: string; memberId?: string; description?: string }
export interface CatalogIdentity { serverUrl: string; workspaceId: string; agentId: string }
export interface CatalogPage {
  identity: CatalogIdentity;
  entries: CatalogEntry[];
  hasMore: boolean;
  nextCursor?: string;
}
export interface CatalogReference {
  kind: CatalogKind;
  identity: CatalogIdentity;
  entry: CatalogEntry;
}

const WORD_CHAR = /[\p{L}\p{N}]/u;
const UPPER_CHAR = /\p{Lu}/u;
const LOWER_CHAR = /\p{Ll}/u;
const UNSPACED_SCRIPT = /[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}]/u;
const COMBINING_DIACRITIC = /[\u0300-\u036f]/gu;
const COMPACT_SEPARATORS = /[\s\-_./·:()[\]{}]+/gu;

function stripText(value: string): string {
  return value.normalize("NFKD").replace(COMBINING_DIACRITIC, "").normalize("NFKC");
}

function foldText(value: string): string {
  return stripText(value).toLowerCase();
}

function compactText(value: string): string {
  return foldText(value).replace(COMPACT_SEPARATORS, "");
}

function codePointAtOffset(text: string, index: number): string {
  return String.fromCodePoint(text.codePointAt(index)!);
}

function codePointBeforeOffset(text: string, index: number): string {
  const low = text.charCodeAt(index - 1);
  const start = low >= 0xdc00 && low <= 0xdfff && index >= 2 ? index - 2 : index - 1;
  return codePointAtOffset(text, start);
}

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true;
  const char = codePointAtOffset(text, index);
  const prev = codePointBeforeOffset(text, index);
  if (!WORD_CHAR.test(prev) || UNSPACED_SCRIPT.test(char) || UNSPACED_SCRIPT.test(prev)) return true;
  if (UPPER_CHAR.test(char)) {
    if (LOWER_CHAR.test(prev)) return true;
    const nextOffset = index + char.length;
    if (nextOffset < text.length && LOWER_CHAR.test(codePointAtOffset(text, nextOffset))) return true;
  }
  return false;
}

function wordStartSubsequenceScore(termFolded: string, nameStripped: string, nameFolded: string): number | undefined {
  const chars = Array.from(termFolded);
  if (chars.length < 2) return undefined;
  const starts: number[] = [];
  for (let i = 0; i < nameStripped.length;) {
    const cp = codePointAtOffset(nameStripped, i);
    if (isWordStart(nameStripped, i)) starts.push(i);
    i += cp.length;
  }
  const startSet = new Set(starts);

  const matchFrom = (charIdx: number, textOffset: number, allowConsecutive: boolean): number | undefined => {
    if (charIdx >= chars.length) return 0;
    const target = chars[charIdx]!;
    let best: number | undefined;
    if (allowConsecutive && textOffset < nameFolded.length) {
      const nextCp = codePointAtOffset(nameFolded, textOffset);
      if (nextCp === target) {
        const rest = matchFrom(charIdx + 1, textOffset + nextCp.length, true);
        if (rest !== undefined) best = 0.04 + rest;
      }
    }
    for (const ws of starts) {
      if (ws < textOffset) continue;
      const wsCp = codePointAtOffset(nameFolded, ws);
      if (wsCp !== target) continue;
      const rest = matchFrom(charIdx + 1, ws + wsCp.length, true);
      if (rest !== undefined) {
        const candidate = (ws === 0 ? 0.08 : startSet.has(ws) ? 0.05 : 0) + rest;
        best = best === undefined ? candidate : Math.max(best, candidate);
      }
    }
    return best;
  };

  const bonus = matchFrom(0, 0, false);
  return bonus === undefined ? undefined : 2 + Math.min(bonus, 0.95);
}

interface PreparedTerm {
  readonly stripped: string;
  readonly folded: string;
  readonly compacted: string;
}

function scoreTermAgainstEntry(term: PreparedTerm, entry: CatalogEntry): number | undefined {
  const nameStripped = stripText(entry.name);
  const nameFolded = nameStripped.toLowerCase();
  const nameCompacted = nameFolded.replace(COMPACT_SEPARATORS, "");
  const lengthBias = Math.min(0.09, 0.09 / Math.max(1, nameFolded.length));

  if (nameFolded === term.folded) return 6 + lengthBias;
  if (term.compacted.length >= 2 && nameCompacted === term.compacted) return 5.9 + lengthBias;
  if (nameFolded.startsWith(term.folded)) return 5 + lengthBias;
  if (term.compacted.length >= 2 && nameCompacted.startsWith(term.compacted)) return 4.8 + lengthBias;

  let searchFrom = 1;
  while (searchFrom < nameFolded.length) {
    const at = nameFolded.indexOf(term.folded, searchFrom);
    if (at === -1) break;
    if (isWordStart(nameStripped, at)) return 4 + lengthBias;
    searchFrom = at + 1;
  }

  if (nameFolded.includes(term.folded)) return 3.2 + lengthBias;
  if (term.compacted.length >= 2 && nameCompacted.includes(term.compacted)) return 3 + lengthBias;

  if (term.compacted.length >= 2) {
    const subseq = wordStartSubsequenceScore(term.compacted, nameStripped, nameFolded);
    if (subseq !== undefined) return subseq + lengthBias;
  }

  const idFolded = foldText(entry.id);
  if (idFolded === term.folded) return 2.9;
  if (term.folded.length >= 3 && idFolded.startsWith(term.folded)) return 1.5;

  return undefined;
}

export function parseCatalogQuery(rawQuery: string): { effectiveQuery: string; isDisplayedPrefixOnly: boolean } {
  const trimmed = rawQuery.trim();
  if (!trimmed) return { effectiveQuery: "", isDisplayedPrefixOnly: false };
  const stripped = trimmed.replace(/^loop\s*(?:·\s*|\s+)(?=\S)/iu, "").trim();
  const isDisplayedPrefixOnly = /^l(?:o(?:o(?:p)?)?)?$/iu.test(trimmed) || /^loop\s*·$/iu.test(trimmed);
  return { effectiveQuery: stripped, isDisplayedPrefixOnly };
}

/**
 * Splits a spaceless compound query (such as `DSHAssistant` or `loop材料`) at
 * script and camelCase boundaries so server-side substring endpoints can still
 * retrieve candidate pages before client-side ranking runs.
 */
export function fallbackServerSubterm(query: string): string | undefined {
  const stripped = stripText(query.trim());
  if (!stripped) return undefined;
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < stripped.length;) {
    const cp = codePointAtOffset(stripped, i);
    if (!WORD_CHAR.test(cp)) {
      if (current) { parts.push(current); current = ""; }
      i += cp.length;
      continue;
    }
    if (current && i > 0) {
      const prev = codePointBeforeOffset(stripped, i);
      const scriptBoundary = UNSPACED_SCRIPT.test(cp) !== UNSPACED_SCRIPT.test(prev);
      const nextOffset = i + cp.length;
      const camelBoundary = UPPER_CHAR.test(cp) && (
        LOWER_CHAR.test(prev) ||
        (UPPER_CHAR.test(prev) && nextOffset < stripped.length && LOWER_CHAR.test(codePointAtOffset(stripped, nextOffset)))
      );
      if (scriptBoundary || camelBoundary) {
        parts.push(current);
        current = "";
      }
    }
    current += cp;
    i += cp.length;
  }
  if (current) parts.push(current);
  const distinct = parts.map(part => part.trim()).filter(part => part.length >= 2 && part.toLowerCase() !== stripped.toLowerCase());
  if (distinct.length === 0) return undefined;
  const nonLoop = distinct.filter(part => part.toLowerCase() !== "loop");
  const pool = nonLoop.length > 0 ? nonLoop : distinct;
  return pool.sort((a, b) => Array.from(b).length - Array.from(a).length)[0];
}

/**
 * Filters and ranks catalog entries by name/ID relevance, eliminating noisy
 * server-side description/owner/machine hits while supporting spaceless,
 * prefix, word-boundary, CJK, and word-start acronym matching.
 */
export function rankCatalogEntries(entries: readonly CatalogEntry[], query: string): CatalogEntry[] {
  const terms = query
    .trim()
    .split(/\s+/u)
    .map((term): PreparedTerm => ({ stripped: stripText(term), folded: foldText(term), compacted: compactText(term) }))
    .filter(term => term.folded !== "");
  if (terms.length === 0) return [...entries];

  const scored: Array<{ index: number; score: number }> = [];
  entries.forEach((entry, index) => {
    let total = 0;
    for (const term of terms) {
      const hit = scoreTermAgainstEntry(term, entry);
      if (hit === undefined) return;
      total += hit;
    }
    scored.push({ index, score: total });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map(item => entries[item.index]!);
}

/** Resource IDs are context for the model; they never confer permissions. */
export function serializeCatalogReference(value: unknown, identity: CatalogIdentity): string {
  const ref = value as Partial<CatalogReference> | null;
  if (!ref || (ref.kind !== "agents" && ref.kind !== "knowledge") ||
      ref.identity?.serverUrl !== identity.serverUrl || ref.identity.workspaceId !== identity.workspaceId || ref.identity.agentId !== identity.agentId) {
    throw new Error("This Loop reference belongs to a different connection. Select it again in the current workspace.");
  }
  const entry = ref.entry;
  if (!entry || typeof entry.id !== "string" || !entry.id || entry.id.length > 255 || /[\/\\\s\x00-\x1f]/.test(entry.id) || entry.id === "." || entry.id === ".." ||
      typeof entry.name !== "string" || entry.name.length > 1000 ||
      (entry.memberId !== undefined && (typeof entry.memberId !== "string" || entry.memberId.length > 255))) throw new Error("Invalid Loop resource reference");
  const kind = ref.kind === "agents" ? "agent" : "kb";
  const label = `Loop ${ref.kind === "agents" ? "Agent" : "KB"} · ${entry.name}`
    .replace(/[\\`*_[\]<>]/g, "\\$&").replace(/[\r\n]+/g, " ");
  // The same canonical resource link is readable in chat and discoverable by
  // the model. Namespace and stable identity live in the URL, not a preloaded
  // resource body or an internal JSON envelope in the user's message.
  const url = loopReferenceUrl(identity, `/mentions/${kind}/${encodeURIComponent(entry.id)}`);
  return `[${label}](${url.replace(/[()]/g, char => char === "(" ? "%28" : "%29")})`;
}
