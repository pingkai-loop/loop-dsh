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
