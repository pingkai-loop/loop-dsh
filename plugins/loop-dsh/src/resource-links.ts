export function loopReferenceUrl(origin: { serverUrl: string; workspaceId: string }, path: string): string {
  const base = new URL(origin.serverUrl);
  if (!/^https?:$/.test(base.protocol) || base.username || base.password || base.search || base.hash || !origin.workspaceId || !path.startsWith("/mentions/")) throw new Error("Invalid Loop resource origin");
  const prefix = `${base.pathname.replace(/\/+$/, "")}/w/${encodeURIComponent(origin.workspaceId)}/mentions/`;
  const url = new URL(`${base.origin}${prefix}${path.slice("/mentions/".length)}`);
  if (!url.pathname.startsWith(prefix) || url.search || url.hash) throw new Error("Invalid Loop resource reference");
  return url.href;
}

export interface LoopReferenceNode {
  id: "loop-resource"; start: number; end: number;
  data: { label: string; url: string; kind: string };
}

/** A canonical link keeps its original server/base path and workspace. */
export function parseLoopReferenceUrl(value: string): { serverUrl: string; workspaceId: string; path: string } | undefined {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) return;
    const match = /^(.*?)\/w\/([^/]+)(\/mentions\/[^/]+\/[^/]+(?:\/[^/]+)*)$/.exec(url.pathname);
    if (!match || /[\x00-\x1f\x7f]/.test(decodeURIComponent(url.pathname))) return;
    return { serverUrl: url.origin + match[1], workspaceId: decodeURIComponent(match[2]!), path: match[3]! };
  } catch { return; }
}

/** Presentation only: retain the canonical source for copy, sync and models.
 * Relative Loop links use the session's existing resource navigation route. */
export const loopReferenceRule = {
  id: "loop-resource", order: 20,
  match(text: string, from: number): LoopReferenceNode | undefined {
    const links = /(?<!!)(?<!\\)\[((?:\\.|[^\]\\\n])+)\]\(([^\s<>()]+)\)/g;
    links.lastIndex = from;
    for (let match = links.exec(text); match; match = links.exec(text)) {
      const url = match[2]!;
      let path: string;
      try {
        const parsed = new URL(url, "https://relative.invalid");
        if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) continue;
        if (url.startsWith("/mentions/")) path = parsed.pathname;
        else if (/^https?:\/\//.test(url)) {
          const scoped = /\/w\/[^/]+(\/mentions\/.+)$/.exec(parsed.pathname);
          if (!scoped) continue;
          path = scoped[1]!;
        } else continue;
        if (!/^\/mentions\/[^/]+\/[^/]+(?:\/[^/]+)*$/.test(path)) continue;
        // Reject malformed escapes and controls without assuming a resource-kind list.
        if (/[\x00-\x1f\x7f]/.test(decodeURIComponent(path))) continue;
      } catch { continue; }
      const label = match[1]!.replace(/\\([\\`*_[\]<>])/g, "$1").replace(/^Loop (?:Agent|KB) · /, "");
      return { id: "loop-resource", start: match.index, end: match.index + match[0].length,
        data: { label, url, kind: path.split("/")[2]! } };
    }
    return undefined;
  },
};
