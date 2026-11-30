import { randomUUID } from "node:crypto";

import { type ConfigStore, type HostSyncMode, normalizeSyncMode } from "./config.js";
import type { DaemonReceipt } from "./daemon-manager.js";
import { type CordisLikeContext, type SessionRuntimeContext, LOOP_RUNTIME_SOURCE_KIND } from "./runtime-bridge.js";

export type SessionAssociation = { kind: "task"; taskId: string } | { kind: "project"; projectId: string; channelId: string };
export type SessionAssociationSelection = { kind: "task"; taskId: string } | { kind: "project"; projectId: string; channelId?: string };
export type SessionAssociationPreview = SessionAssociationSelection & { target?: string; scopeId?: string; title?: string; linkedChannels?: Array<{ id: string; title: string; target: string }> };
export type ResolvedSessionAssociation = SessionAssociation & { target: string; scopeId: string; title?: string };

export interface HostSessionBinding {
  /** Existing native journal metadata; also identifies the origin of displayed resource references. */
  syncServerUrl?: string;
  syncWorkspaceId?: string;
  agentId: string;
  loopScopeKey: string;
  scopeId?: string;
  target?: string;
  title?: string;
  dshSessionId: string;
  cwd?: string;
  syncMode: HostSyncMode;
  updatedAt: string;
  association?: ResolvedSessionAssociation | null;
  associationGeneration?: number;
  confirmedSourceSequence?: number;
  associationReplyGeneration?: number;
  associationOwnerMemberId?: string;
  associationServerUrl?: string;
  associationWorkspaceId?: string;
  replySubscriptions?: Array<{ scopeId: string; generation: number; pending?: boolean; ownerMemberId: string; serverUrl: string; workspaceId: string }>;
  replyReceipts?: Array<{ inputId: string; scopeId: string; subscriptionGeneration: number }>;
}

/** Read-only classification of the daemon's existing source ownership.
 * This is not an authorization grant: the daemon still validates every attach
 * and write. Unknown/native scope encodings are never adopted as local roots.
 */
export function isLocalSourceSession(agentId: string, sessionId: string, bindings: HostSessionBinding[], context?: SessionRuntimeContext): boolean {
  if (context && (!context.hostSessionOnly || context.agentId !== agentId)) return false;
  const hostKey = ["sk1", Buffer.from(agentId).toString("base64url"), "", Buffer.from(sessionId).toString("base64url"), Buffer.from("host").toString("base64url")].join(":");
  return bindings.filter(binding => binding.dshSessionId === sessionId).every(binding =>
    binding.agentId === agentId && (binding.loopScopeKey === hostKey || binding.loopScopeKey === `${agentId}:host-session:${sessionId}`));
}

export interface UpsertBindingInput {
  agentId: string;
  dshSessionId: string;
  cwd?: string;
  loopScopeKey?: string;
  scopeId?: string;
  target?: string;
  title?: string;
  syncMode?: HostSyncMode;
}

export interface LocalTurnSyncInput {
  agentId: string;
  dshSessionId: string;
  cwd?: string;
  role: "user" | "assistant";
  content: string;
  clientMessageId?: string;
  target?: string;
  title?: string;
  syncMode?: HostSyncMode;
  retry?: boolean;
  sourceSequence?: number;
  associationGeneration?: number;
  expectedOwnerMemberId?: string;
}

export interface LocalTurnSyncResponse {
  synced: boolean;
  queued?: boolean;
  syncMode: HostSyncMode;
  messageId?: string;
  target?: string;
  scopeId?: string;
  seq?: number;
  replayed?: boolean;
  binding?: HostSessionBinding;
}

export interface LocalTurnSyncClientOptions {
  configStore: ConfigStore;
  resolveReceipt: () => Promise<DaemonReceipt | null> | DaemonReceipt | null;
  fetchImpl?: typeof fetch;
  onError?: (error: Error) => void;
  getSessionContext?: (sessionId: string) => SessionRuntimeContext | undefined;
}

class LocalSyncError extends Error {
  constructor(message: string, readonly retryable: boolean) { super(message); }
}

function extractMessageText(data: Record<string, unknown> | undefined): string {
  if (!data) {
    return "";
  }
  if (typeof data.content === "string") {
    return data.content.trim();
  }
  if (Array.isArray(data.content)) {
    return data.content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object" && part.type === "text" && "text" in part && typeof part.text === "string") {
          return part.text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n")
      .trim();
  }
  if (typeof data.text === "string") {
    return data.text.trim();
  }
  return "";
}

/**
 * Syncs local DeepSeek Harness user/assistant turns and session bindings to
 * `/api/internal/runtimes/deepseek-harness/{bindings,local-turns}` on `loop daemon`.
 */
export class LocalTurnSyncClient {
  private readonly configStore: ConfigStore;
  private readonly resolveReceipt: () => Promise<DaemonReceipt | null> | DaemonReceipt | null;
  private readonly fetchImpl: typeof fetch;
  private readonly onError: (error: Error) => void;
  private readonly getSessionContext?: (sessionId: string) => SessionRuntimeContext | undefined;
  private bindingIdentity = "";
  private readonly associationGenerations = new Map<string, number>();
  private readonly associationMutations = new Set<string>();
  private bindingRevision = 0;

  constructor(options: LocalTurnSyncClientOptions) {
    this.configStore = options.configStore;
    this.getSessionContext = options.getSessionContext;
    this.resolveReceipt = options.resolveReceipt;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onError = options.onError ?? ((error) => console.warn(`[loop-dsh] ${error.message}`));
  }

  private async requireReceipt(): Promise<DaemonReceipt> {
    const receipt = await this.resolveReceipt();
    if (!receipt) {
      throw new LocalSyncError("loop daemon is not running; cannot access /api/internal/runtimes/deepseek-harness", true);
    }
    return receipt;
  }

  getSessionSyncMode(dshSessionId: string): HostSyncMode {
    const config = this.configStore.read();
    return config.sessionSyncModes[dshSessionId] ?? "synced";
  }

  private identity(): string {
    const config = this.configStore.read();
    return JSON.stringify([config.enabled !== false, config.connectionGeneration, config.binding?.serverUrl, config.binding?.workspaceId, config.binding?.agentId, config.binding?.ownerMemberId]);
  }

  private resetAssociationIdentity(): string {
    const identity = this.identity();
    if (this.bindingIdentity !== identity) {
      this.bindingIdentity = identity;
      this.associationGenerations.clear();
      this.bindingRevision++;
    }
    return identity;
  }

  /** Capture at event arrival, never when a queued event is later uploaded. */
  private associationGeneration(sessionId: string): number {
    this.resetAssociationIdentity();
    return this.associationMutations.has(sessionId) ? 0 : this.associationGenerations.get(sessionId) ?? 0;
  }

  async listBindings(agentId?: string, dshSessionId?: string): Promise<HostSessionBinding[]> {
    const identity = this.resetAssociationIdentity();
    const revision = this.bindingRevision;
    const receipt = await this.requireReceipt();
    const url = new URL(`${receipt.baseUrl}/api/internal/runtimes/deepseek-harness/bindings`);
    if (agentId?.trim()) {
      url.searchParams.set("agentId", agentId.trim());
    }
    if (dshSessionId) url.searchParams.set("dshSessionId", dshSessionId);
    const response = await this.fetchImpl(url.toString(), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "X-Loop-Control-Token": receipt.controlToken,
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      throw new LocalSyncError(`Failed to list DSH session bindings (${response.status})`, response.status >= 500 || response.status === 429);
    }
    const body = (await response.json()) as { bindings?: HostSessionBinding[] };
    if (identity === this.identity() && revision === this.bindingRevision) {
      for (const binding of body.bindings ?? []) {
        if (!this.associationMutations.has(binding.dshSessionId) && binding.agentId === this.configStore.read().binding?.agentId) {
          this.associationGenerations.set(binding.dshSessionId, binding.associationGeneration ?? 0);
        }
      }
    }
    return body.bindings ?? [];
  }

  async setSessionAssociation(input: {
    dshSessionId: string;
    expectedGeneration: number;
    confirmedSourceSequence: number;
    association: SessionAssociation | null;
  }): Promise<HostSessionBinding> {
    const config = this.configStore.read();
    if (!config.binding || config.enabled === false) throw new Error("Connect to Loop before linking a session");
    if (this.getSessionSyncMode(input.dshSessionId) === "local_only" && input.association) throw new Error("A local-only session cannot share new messages");
    if (this.associationMutations.has(input.dshSessionId)) throw new Error("This session's association is already changing");
    const identity = this.resetAssociationIdentity();
    this.associationMutations.add(input.dshSessionId);
    this.bindingRevision++;
    // A failed/unknown mutation must not keep publishing under a stale cache.
    this.associationGenerations.delete(input.dshSessionId);
    try {
      const receipt = await this.requireReceipt();
      if (identity !== this.identity()) throw new Error("Loop connection changed before linking this session");
      const response = await this.fetchImpl(`${receipt.baseUrl}/api/internal/runtimes/deepseek-harness/bindings/association`, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { "X-Loop-Control-Token": receipt.controlToken, "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ serverUrl: config.binding.serverUrl, workspaceId: config.binding.workspaceId,
          agentId: config.binding.agentId, ...input }),
      });
      if (!response.ok) throw new Error(`Could not change the session association (${response.status}): ${await response.text()}`);
      const { binding } = await response.json() as { binding: HostSessionBinding };
      if (identity !== this.identity()) throw new Error("Loop connection changed while linking this session");
      if (binding.agentId !== config.binding.agentId || binding.dshSessionId !== input.dshSessionId ||
        !Number.isSafeInteger(binding.associationGeneration) || binding.associationGeneration! <= input.expectedGeneration) {
        throw new Error("Loop Daemon returned a mismatched session association");
      }
      this.associationGenerations.set(input.dshSessionId, binding.associationGeneration!);
      return binding;
    } finally {
      this.bindingRevision++;
      this.associationMutations.delete(input.dshSessionId);
    }
  }

  async resolveSessionAssociation(dshSessionId: string, association: SessionAssociationSelection): Promise<SessionAssociationPreview> {
    const config = this.configStore.read();
    if (!config.binding || config.enabled === false) throw new Error("Connect to Loop before selecting a shared target");
    const identity = this.identity();
    const receipt = await this.requireReceipt();
    if (identity !== this.identity()) throw new Error("Loop connection changed before resolving the target");
    const response = await this.fetchImpl(`${receipt.baseUrl}/api/internal/runtimes/deepseek-harness/bindings/association/resolve`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: { "X-Loop-Control-Token": receipt.controlToken, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ serverUrl: config.binding.serverUrl, workspaceId: config.binding.workspaceId, agentId: config.binding.agentId, dshSessionId, association }),
    });
    if (!response.ok) throw new Error(`Could not resolve this target (${response.status}): ${await response.text()}`);
    const resolved = await response.json() as { association: SessionAssociationSelection; target?: string; scopeId?: string; title?: string; linkedChannels?: SessionAssociationPreview["linkedChannels"] };
    if (identity !== this.identity()) throw new Error("Loop connection changed while resolving the target");
    const projectPreview = !resolved.target && !resolved.scopeId && resolved.association?.kind === "project" && typeof resolved.association.projectId === "string" && Boolean(resolved.association.projectId.trim()) && !resolved.association.channelId &&
      (resolved.linkedChannels === undefined || Array.isArray(resolved.linkedChannels));
    if (!resolved.association || (!(resolved.target && resolved.scopeId) && !projectPreview)) throw new Error("Loop Daemon did not return a canonical target");
    // The native response omits an empty linkedChannels slice. An empty
    // canonical Project preview is valid, but still cannot confirm a target.
    return { ...resolved.association, target: resolved.target, scopeId: resolved.scopeId, title: resolved.title, linkedChannels: projectPreview ? resolved.linkedChannels ?? [] : resolved.linkedChannels };
  }

  async upsertBinding(input: UpsertBindingInput): Promise<HostSessionBinding> {
    const syncMode = input.syncMode ? normalizeSyncMode(input.syncMode) : undefined;
    if (syncMode) {
      this.configStore.update((current) => ({
        ...current,
        sessionSyncModes: {
          ...current.sessionSyncModes,
          [input.dshSessionId]: syncMode,
        },
      }));
    }
    const receipt = await this.requireReceipt();
    const response = await this.fetchImpl(
      `${receipt.baseUrl}/api/internal/runtimes/deepseek-harness/bindings`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          "X-Loop-Control-Token": receipt.controlToken,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          ...input,
          syncMode,
        }),
      },
    );
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Failed to upsert DSH session binding (${response.status}): ${errText}`);
    }
    const body = (await response.json()) as { binding: HostSessionBinding };
    return body.binding;
  }

  async setSessionSyncMode(
    dshSessionId: string,
    mode: HostSyncMode,
    options: { agentId?: string; target?: string; title?: string } = {},
  ): Promise<HostSessionBinding | null> {
    const normalized = normalizeSyncMode(mode);
    const config = this.configStore.update((current) => ({
      ...current,
      sessionSyncModes: {
        ...current.sessionSyncModes,
        [dshSessionId]: normalized,
      },
    }));
    const agentId = options.agentId ?? config.binding?.agentId;
    const receipt = await this.resolveReceipt();
    if (!agentId || !receipt) {
      return null;
    }
    return await this.upsertBinding({
      agentId,
      dshSessionId,
      target: options.target,
      title: options.title,
      syncMode: normalized,
    });
  }

  async syncLocalTurn(input: LocalTurnSyncInput, isCurrent: () => boolean = () => true): Promise<LocalTurnSyncResponse> {
    const config = this.configStore.read();
    const effectiveMode = normalizeSyncMode(
      config.sessionSyncModes[input.dshSessionId] === "local_only"
        ? "local_only"
        : input.syncMode ?? this.getSessionSyncMode(input.dshSessionId),
    );
    if (!isCurrent() || config.enabled === false || effectiveMode === "local_only") {
      return { synced: false, syncMode: effectiveMode };
    }
    const receipt = await this.requireReceipt();
    if (!isCurrent()) return { synced: false, syncMode: effectiveMode };
    const binding = config.binding;
    const expectedOwnerMemberId = input.expectedOwnerMemberId ?? binding?.ownerMemberId;
    if (input.expectedOwnerMemberId && input.expectedOwnerMemberId !== binding?.ownerMemberId) {
      return { synced: false, syncMode: effectiveMode };
    }
    // A restored DSH Agent can be a native inbound session or another Loop
    // Agent's session even while its transient runtime context is still absent.
    // Read all owners for this exact source, not only the selected SuperAgent.
    const sourceBindings = binding ? await this.listBindings(undefined, input.dshSessionId) : [];
    if (binding && (input.agentId !== binding.agentId || !isLocalSourceSession(binding.agentId, input.dshSessionId, sourceBindings, this.getSessionContext?.(input.dshSessionId)))) {
      return { synced: false, syncMode: effectiveMode };
    }
    let target = input.target?.trim();
    if (!target && binding?.ownerMemberId) {
      const existing = sourceBindings.find(item => item.dshSessionId === input.dshSessionId);
      target = existing?.target || `dm:@${binding.ownerMemberId}`;
    }
    // Daemon discovery may await process/network I/O. A disconnect, workspace
    // change, or privacy switch made meanwhile must take effect before upload.
    const current = this.configStore.read();
    if (!isCurrent() || current.enabled === false || current.sessionSyncModes[input.dshSessionId] === "local_only" ||
      current.binding?.agentId !== config.binding?.agentId || current.binding?.serverUrl !== config.binding?.serverUrl ||
      current.binding?.workspaceId !== config.binding?.workspaceId ||
      current.binding?.ownerMemberId !== config.binding?.ownerMemberId ||
      current.connectionGeneration !== config.connectionGeneration ||
      (binding && !isLocalSourceSession(binding.agentId, input.dshSessionId, sourceBindings, this.getSessionContext?.(input.dshSessionId)))) {
      return { synced: false, syncMode: current.sessionSyncModes[input.dshSessionId] ?? effectiveMode };
    }
    const clientMessageId = input.clientMessageId?.trim() || `dsh-local-${randomUUID()}`;
    const response = await this.fetchImpl(
      `${receipt.baseUrl}/api/internal/runtimes/deepseek-harness/local-turns`,
      {
        method: "POST",
        redirect: "error",
        headers: {
          "X-Loop-Control-Token": receipt.controlToken,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          ...(target && binding && binding.agentId === input.agentId ? { serverUrl: binding.serverUrl, workspaceId: binding.workspaceId } : {}),
          agentId: input.agentId,
          dshSessionId: input.dshSessionId,
          cwd: input.cwd,
          role: input.role,
          content: input.content,
          clientMessageId,
          target,
          title: input.title,
          syncMode: effectiveMode,
          retry: input.retry,
          sourceSequence: input.sourceSequence,
          associationGeneration: input.associationGeneration ?? 0,
          expectedOwnerMemberId,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!response.ok) {
      const errText = await response.text();
      throw new LocalSyncError(`Failed to sync local DSH turn (${response.status}): ${errText}`, response.status >= 500 || response.status === 429 || response.status === 408);
    }
    return (await response.json()) as LocalTurnSyncResponse;
  }

  /**
   * Subscribes to DSH `session/event` notifications and forwards strictly local
   * turns (never Loop-dispatched `source.kind === "loop-runtime"` turns) to `loop daemon`.
   */
  attachCordisSessionListener(
    ctx: CordisLikeContext,
    isLoopTurnActive: (sessionId: string) => boolean,
  ): () => void {
    if (!ctx.on) {
      return () => {};
    }
    const localTurnActive = new Set<string>();
    const loopOwnedTurns = new Set<string>();
    const pendingAssistant = new Map<string, { input: LocalTurnSyncInput; identity: string }>();
    const queues = new Map<string, Promise<void>>();
    let disposed = false;
    const enqueue = (input: LocalTurnSyncInput) => {
      const identity = () => {
        const config = this.configStore.read();
        return JSON.stringify([config.connectionGeneration, config.binding?.serverUrl, config.binding?.workspaceId, config.binding?.agentId, config.binding?.ownerMemberId]);
      };
      const acceptedIdentity = identity();
      const next = (queues.get(input.dshSessionId) ?? Promise.resolve()).then(async () => {
        for (let attempt = 0; !disposed && identity() === acceptedIdentity; attempt++) {
          try { await this.syncLocalTurn(input, () => !disposed && identity() === acceptedIdentity); return; }
          catch (error) {
            const retryable = error instanceof LocalSyncError ? error.retryable : error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
            if (!retryable || attempt >= 5) throw error;
            await new Promise<void>(resolve => setTimeout(resolve, Math.min(500 * 2 ** attempt, 8_000)));
          }
        }
      }).catch((error: unknown) => {
        this.onError(new Error(`Local session ${input.dshSessionId} could not sync to loop daemon: ${error instanceof Error ? error.message : String(error)}`));
      });
      queues.set(input.dshSessionId, next);
      void next.then(() => { if (queues.get(input.dshSessionId) === next) queues.delete(input.dshSessionId); });
    };

    const unsubscribe = ctx.on("session/event", (rawSession: unknown, rawEvent: unknown) => {
      const session = rawSession as { id?: string; title?: string; header?: { cwd?: string } } | undefined;
      const sessionId = session?.id?.trim();
      if (!sessionId) {
        return;
      }
      const config = this.configStore.read();
      const agentId = config.binding?.agentId;
      if (!agentId || config.enabled === false || config.sessionSyncModes[sessionId] === "local_only") {
        localTurnActive.delete(sessionId);
        loopOwnedTurns.delete(sessionId);
        pendingAssistant.delete(sessionId);
        return;
      }

      const event = rawEvent as {
        seq?: number;
        type?: string;
        data?: Record<string, unknown>;
      };
      if (!event?.type) {
        return;
      }

      if (event.type === "turn/start" || event.type === "turn/end") {
        const pending = pendingAssistant.get(sessionId);
        pendingAssistant.delete(sessionId);
        const reason = event.data?.reason as { kind?: string } | undefined;
        if (event.type === "turn/end" && reason?.kind === "completed" && pending &&
          localTurnActive.has(sessionId) && !loopOwnedTurns.has(sessionId) && !isLoopTurnActive(sessionId) &&
          pending.identity === this.identity()) {
          enqueue(pending.input);
        }
        localTurnActive.delete(sessionId);
        loopOwnedTurns.delete(sessionId);
        return;
      }
      if (event.type === "step/start") pendingAssistant.delete(sessionId);

      const source = event.data?.source as { kind?: string } | undefined;
      if (source?.kind === LOOP_RUNTIME_SOURCE_KIND) {
        pendingAssistant.delete(sessionId);
        localTurnActive.delete(sessionId);
        loopOwnedTurns.add(sessionId);
        return;
      }
      // A local steering message can enter a running Loop-owned turn. Its
      // continuation still belongs to that native stream; do not mirror it a
      // second time to the owner's DM. A later ordinary local turn is separate.
      if (loopOwnedTurns.has(sessionId) || isLoopTurnActive(sessionId)) {
        pendingAssistant.delete(sessionId);
        localTurnActive.delete(sessionId);
        return;
      }

      if (event.type === "user/message") {
        if (source?.kind && source.kind !== "user") {
          return;
        }
        const content = extractMessageText(event.data);
        if (!content) {
          return;
        }
        pendingAssistant.delete(sessionId);
        localTurnActive.add(sessionId);
        const msgId =
          typeof event.data?.id === "string" && event.data.id.trim()
            ? event.data.id.trim()
            : `dsh-user-${sessionId}-${event.seq ?? Date.now()}`;
        enqueue({
          agentId,
          dshSessionId: sessionId,
          cwd: session?.header?.cwd,
          role: "user",
          content,
          clientMessageId: msgId,
          title: session?.title,
          sourceSequence: Number.isSafeInteger(event.seq) && event.seq! >= 0 ? event.seq : undefined,
          associationGeneration: this.associationGeneration(sessionId),
          expectedOwnerMemberId: config.binding?.ownerMemberId,
        });
        return;
      }

      if (event.type === "assistant/message" && localTurnActive.has(sessionId)) {
        pendingAssistant.delete(sessionId);
        const message = event.data?.message && typeof event.data.message === "object"
          ? event.data.message as Record<string, unknown>
          : event.data;
        // DSH settles an assistant message for every model step, including
        // tool-call commentary and interrupted prefixes. Only a completed
        // turn's final text belongs in Loop; publishing progress can otherwise
        // invalidate the same turn's native message freshness checks.
        if (event.data?.interrupted || (Array.isArray(message?.content) &&
          message.content.some(part => part && typeof part === "object" && part.type === "tool-call"))) return;
        const content = extractMessageText(message);
        if (!content) {
          return;
        }
        const msgId =
          typeof message?.id === "string" && message.id.trim()
            ? message.id.trim()
            : `dsh-assistant-${sessionId}-${event.seq ?? Date.now()}`;
        pendingAssistant.set(sessionId, { identity: this.identity(), input: {
          agentId,
          dshSessionId: sessionId,
          cwd: session?.header?.cwd,
          role: "assistant",
          content,
          clientMessageId: msgId,
          title: session?.title,
          sourceSequence: Number.isSafeInteger(event.seq) && event.seq! >= 0 ? event.seq : undefined,
          associationGeneration: this.associationGeneration(sessionId),
          expectedOwnerMemberId: config.binding?.ownerMemberId,
        } });
        return;
      }

    });
    return () => { disposed = true; unsubscribe(); localTurnActive.clear(); loopOwnedTurns.clear(); pendingAssistant.clear(); queues.clear(); };
  }
}
