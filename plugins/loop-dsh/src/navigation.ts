/** Canonical Loop pages; authorization and business UI remain owned by Loop. */
export const loopPages = [
  { id: "tasks", en: "Tasks", zh: "任务", path: "/tasks/views/related-to-me", icon: "M9 11l2 2 4-4M8 4H6a2 2 0 0 0-2 2v14h16V6a2 2 0 0 0-2-2h-2M8 2h8v4H8z" },
  { id: "inbox", en: "Inbox", zh: "收件箱", path: "/inbox", icon: "M4 4h16v16H4zM4 14h5l1 2h4l1-2h5" },
  { id: "contacts", en: "Contacts", zh: "通讯录", path: "/contacts", icon: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M17 4a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-4" },
  { id: "projects", en: "Projects", zh: "项目", path: "/projects", icon: "M3 7V4h7l2 3h9v13H3z" },
  { id: "workflows", en: "Workflows", zh: "工作流", path: "/workflows/schedules", icon: "M8 3h8v5H8zM2 16h7v5H2zM15 16h7v5h-7zM12 8v4M5 16v-4h14v4" },
  { id: "knowledge", en: "Knowledge", zh: "知识库", path: "/kb", icon: "M12 5C8 2 4 3 2 4v16c4-2 7-1 10 1 3-2 6-3 10-1V4c-2-1-6-2-10 1v16" },
  { id: "drive", en: "Drive", zh: "云盘", path: "/drives", icon: "M5 4h14l3 12v4H2v-4zM2 16h20M6 18h1M10 18h1" },
  { id: "dataspaces", en: "DataSpaces", zh: "数据空间", path: "/dataspaces", icon: "M3 6a9 3 0 1 0 18 0 9 3 0 1 0-18 0M3 6v12a9 3 0 0 0 18 0V6M3 12a9 3 0 0 0 18 0" },
  { id: "experts", en: "Experts & Skills", zh: "专家 · 技能", path: "/exports/roles", icon: "M12 3l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z" },
  { id: "connectors", en: "Connectors", zh: "连接器", path: "/connectors", icon: "M8 2v5M16 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5" },
] as const;
export type LoopPage = typeof loopPages[number];
export const loopPanelId = (page: LoopPage): string => `@pingkai/loop-dsh/${page.id}`;

export function loopPageUrl(binding: { serverUrl: string; workspaceId: string }, page: LoopPage): string {
  return `${binding.serverUrl.replace(/\/+$/, "")}/w/${encodeURIComponent(binding.workspaceId)}${page.path}`;
}

/** Existing Loop browser contract: isolated partitioned Human cookies, never Agent credentials. */
export function loopPageFrameName(serverUrl: string): string {
  const entry = new URL(`${serverUrl.replace(/\/+$/, "")}/external-page-session.html`).pathname;
  return `__loop_external_page__:${JSON.stringify({ mode: "oauth-page", entry })}`;
}
