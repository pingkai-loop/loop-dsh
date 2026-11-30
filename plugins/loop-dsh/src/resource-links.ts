export function loopReferenceUrl(origin: { serverUrl: string; workspaceId: string }, path: string): string {
  const base = new URL(origin.serverUrl);
  if (!/^https?:$/.test(base.protocol) || base.username || base.password || base.search || base.hash || !origin.workspaceId || !path.startsWith("/mentions/")) throw new Error("Invalid Loop resource origin");
  const prefix = `${base.pathname.replace(/\/+$/, "")}/w/${encodeURIComponent(origin.workspaceId)}/mentions/`;
  const url = new URL(`${base.origin}${prefix}${path.slice("/mentions/".length)}`);
  if (!url.pathname.startsWith(prefix) || url.search || url.hash) throw new Error("Invalid Loop resource reference");
  return url.href;
}
