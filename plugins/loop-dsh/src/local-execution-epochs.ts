import type { DshAgentHandle, DshSessionEvent } from "./runtime-bridge.js";

export interface ExecutionTurnChange {
  dshSessionId: string;
  parentDshSessionId?: string;
  ancestorDshSessionIds?: string[];
  turnId: string;
  phase: "start" | "end";
  executionId?: string;
}
export type UpdateExecutionTurn = (change: ExecutionTurnChange, signal?: AbortSignal) => Promise<{ executionId?: string }>;

interface Epoch {
  turn: number;
  controller: AbortController;
  executionId?: string;
  pending?: Promise<string | undefined>;
  cancelHeartbeat?: () => void;
  removeAbort?: () => void;
}

/** Attest only the live public DSH turn. No transcript or synthetic message is sent. */
export function createLocalExecutionEpoch(agent: DshAgentHandle, update: UpdateExecutionTurn, options: {
  /** Injectable timer for deterministic lifecycle tests; production always uses 30 seconds. */
  schedule?: (callback: () => void, delayMs: number) => () => void;
} = {}) {
  let current: Epoch | undefined;
  let disposed = false;
  let endedThrough = -1;
  const endings = new Set<Promise<unknown>>();
  const starts = new Set<Promise<unknown>>();
  const disposers: Array<() => void> = [];
  const schedule = options.schedule ?? ((callback: () => void, delayMs: number) => {
    const timer = setTimeout(callback, delayMs); timer.unref?.(); return () => clearTimeout(timer);
  });
  const heartbeat = (epoch: Epoch) => {
    if (disposed || current !== epoch) return;
    epoch.cancelHeartbeat = schedule(() => {
      epoch.cancelHeartbeat = undefined;
      if (disposed || current !== epoch) return;
      void ensure(epoch.turn).finally(() => heartbeat(epoch));
    }, 30_000);
  };
  const identity = { dshSessionId: agent.session.id,
    ...(agent.session.header?.origin === "subagent" && agent.session.header.parentSession
      ? { parentDshSessionId: agent.session.header.parentSession } : {}) };
  const end = (epoch: Epoch, executionId = epoch.executionId) => {
    if (!executionId) return;
    epoch.executionId = undefined;
    const task = update({ ...identity, turnId: String(epoch.turn), phase: "end", executionId })
      .catch(() => { /* Detachment/revocation also expires the daemon-owned epoch. */ });
    endings.add(task);
    void task.finally(() => endings.delete(task));
  };
  const clear = () => {
    const previous = current;
    current = undefined;
    if (previous) { previous.cancelHeartbeat?.(); previous.removeAbort?.(); previous.controller.abort(); end(previous); }
  };
  const select = (turn: unknown): Epoch | undefined => {
    if (disposed || typeof turn !== "number" || !Number.isSafeInteger(turn) || turn < 0 || turn <= endedThrough) return;
    if (current?.turn === turn) return current;
    if (current && current.turn > turn) return;
    clear();
    current = { turn, controller: new AbortController() };
    heartbeat(current);
    return current;
  };
  const ensure = async (turn: unknown, signal?: AbortSignal): Promise<string | undefined> => {
    if (signal?.aborted) return;
    const epoch = select(turn);
    if (!epoch) return;
    if (epoch.pending) return epoch.pending;
    // Idempotent start also renews the daemon's bounded lease. Every model
    // step and every Exec call refreshes it rather than retaining an expired ID.
    epoch.pending = (async () => {
      try {
        // The transport has its own short timeout. Keep receiving an in-flight
        // ACK after model cancellation so its minted identity can be ended.
        const result = await update({ ...identity, turnId: String(epoch.turn), phase: "start" });
        if (disposed || current !== epoch || epoch.controller.signal.aborted || signal?.aborted) {
          end(epoch, result.executionId);
          return;
        }
        if (typeof result.executionId !== "string" || !result.executionId) return;
        return epoch.executionId = result.executionId;
      } catch {
        // An unavailable Loop operation must not prevent an ordinary local chat.
        // Native KB operations reject a missing epoch; another step/tool may retry.
        epoch.executionId = undefined;
      } finally { epoch.pending = undefined; }
    })();
    const pending = epoch.pending;
    starts.add(pending);
    void pending.finally(() => starts.delete(pending));
    return epoch.pending;
  };
  const observe = (event: DshSessionEvent) => {
    if (event.type === "turn/start") select(event.data.turn);
    if (event.type === "turn/end" && typeof event.data.turn === "number") {
      endedThrough = Math.max(endedThrough, event.data.turn);
      if (event.data.turn === current?.turn) clear();
    }
  };
  // During reconnect an already-running session may not emit turn/start again.
  // Recover only its still-open turn, never a completed historical execution.
  if (agent.status === "running") {
    let open: number | undefined;
    for (const event of agent.session.snapshotEvents?.() ?? []) {
      if (event.type === "turn/start" && typeof event.data.turn === "number") open = event.data.turn;
      if (event.type === "turn/end" && event.data.turn === open) open = undefined;
    }
    if (open !== undefined) select(open);
  }
  const preStep = agent.ctx.on?.("agent/pre-step", async (payload: { agent: DshAgentHandle; turn: number; signal?: AbortSignal }, next: () => Promise<unknown>) => {
    if (payload.agent === agent) {
      const epoch = select(payload.turn);
      if (epoch && payload.signal && !epoch.removeAbort) {
        const abort = () => { if (current === epoch) { endedThrough = Math.max(endedThrough, epoch.turn); clear(); } };
        payload.signal.addEventListener("abort", abort, { once: true });
        epoch.removeAbort = () => payload.signal!.removeEventListener("abort", abort);
        if (payload.signal.aborted) abort();
      }
      await ensure(payload.turn, payload.signal);
    }
    return next();
  });
  const events = agent.ctx.on?.("session/event", (session: { id?: string }, event: DshSessionEvent) => {
    if (session === agent.session) observe(event);
  });
  if (preStep) disposers.push(preStep);
  if (events) disposers.push(events);
  return {
    /** Recheck immediately before Exec, including the first tool after reconnect. */
    current: (signal?: AbortSignal) => current ? ensure(current.turn, signal) : Promise.resolve(undefined),
    async dispose() {
      disposed = true;
      for (const stop of disposers.splice(0)) stop();
      clear();
      await Promise.allSettled([...starts]);
      await Promise.allSettled([...endings]);
    },
  };
}
