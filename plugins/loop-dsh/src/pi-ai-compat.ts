export interface PiAiRegistration {
  (): void;
  replace(profile: unknown): void;
}

export interface PiAiProvidersLike {
  register(route: string, profile: unknown): PiAiRegistration;
}

interface CordisContextLike {
  get?(name: string): unknown;
  on?(event: string, listener: (...args: any[]) => any, options?: { global?: boolean }): () => void;
  inject?(deps: string[], callback: (ctx: any) => unknown): unknown;
  waterfall?(event: string, ...args: any[]): any;
  fiber?: unknown;
  logger?: unknown;
  llm?: unknown;
}

interface LegacyPiAiModule {
  apply(ctx: unknown, config: { providers: { get(): Record<string, unknown> } }): void;
}

const fallbackRegistries = new WeakMap<object, Promise<PiAiProvidersLike>>();

async function createLegacyPiAiRegistry(
  ctx: CordisContextLike,
  llm: object,
  loadPiAiPlugin?: () => Promise<unknown>,
): Promise<PiAiProvidersLike> {
  const moduleName = "@deepseek-ai/dsh-llm-pi-ai";
  const rawModule = await (loadPiAiPlugin?.() ?? import(moduleName)) as LegacyPiAiModule & { default?: LegacyPiAiModule };
  const piAi = typeof rawModule.apply === "function" ? rawModule : rawModule.default;
  if (!piAi || typeof piAi.apply !== "function") {
    throw new Error("DSH @deepseek-ai/dsh-llm-pi-ai does not expose a compatible apply() entry");
  }

  let currentDict: Record<string, unknown> = {};
  let notifyVolatile = () => {};
  const noopDirectory = Object.assign(() => {}, { replace() {} });

  const proxyLlm = new Proxy(llm as Record<PropertyKey, any>, {
    get(target, prop, receiver) {
      if (prop === "registerConfigurableProviders") return () => noopDirectory;
      if (prop === "registerModelDiscovery") return () => () => {};
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  const proxyCtx = new Proxy(ctx as Record<PropertyKey, any>, {
    get(target, prop, receiver) {
      if (prop === "llm") return proxyLlm;
      if (prop === "fiber") return target.fiber ?? { entry: undefined };
      if (prop === "logger") return target.logger ?? console;
      if (prop === "get") {
        return (name: string) => (name === "llm" ? proxyLlm : target.get?.(name));
      }
      if (prop === "inject") {
        return (deps: string[], callback: (inner: unknown) => unknown) => {
          if (Array.isArray(deps) && (deps.includes("settings") || deps.includes("authorization"))) return undefined;
          return target.inject?.(deps, callback);
        };
      }
      if (prop === "on") {
        return (event: string, listener: (...args: any[]) => any, options?: { global?: boolean }) => {
          if (event === "loader/volatile-update") {
            notifyVolatile = () => { listener(); };
            return () => { notifyVolatile = () => {}; };
          }
          if (event === "internal/config") return () => {};
          return target.on?.(event, listener, options) ?? (() => {});
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  piAi.apply(proxyCtx, { providers: { get: () => currentDict } });

  const active = new Map<string, unknown>();
  const sync = () => {
    const next: Record<string, unknown> = {};
    for (const [route, profile] of active) next[route] = profile;
    currentDict = next;
    notifyVolatile();
  };

  return {
    register(route: string, profile: unknown): PiAiRegistration {
      let disposed = false;
      const previous = active.get(route);
      active.set(route, profile);
      try {
        sync();
      } catch (error) {
        if (previous === undefined) active.delete(route);
        else active.set(route, previous);
        throw error;
      }
      const release = (() => {
        if (disposed) return;
        disposed = true;
        if (!active.has(route)) return;
        active.delete(route);
        sync();
      }) as PiAiRegistration;
      release.replace = (nextProfile: unknown) => {
        if (disposed) throw new Error(`Provider registration "${route}" has already been released`);
        const prior = active.get(route);
        active.set(route, nextProfile);
        try {
          sync();
        } catch (error) {
          if (prior === undefined) active.delete(route);
          else active.set(route, prior);
          throw error;
        }
      };
      return release;
    },
  };
}

/**
 * Resolves `ctx.piAiProviders` natively on DSH >= 0.2.3-alpha.3, and falls back
 * on DSH 0.2.2-rc.x / 0.2.3-alpha.1..2 to an isolated `@deepseek-ai/dsh-llm-pi-ai`
 * adapter backed by `ctx.llm` so public DSH Desktop builds get full Loop model support.
 */
export async function resolvePiAiProviders(
  ctx: CordisContextLike,
  loadPiAiPlugin?: () => Promise<unknown>,
): Promise<PiAiProvidersLike | undefined> {
  const native = ctx.get?.("piAiProviders") as PiAiProvidersLike | undefined;
  if (native) return native;
  const llm = (ctx.get?.("llm") ?? ctx.llm) as object | undefined;
  if (!llm || typeof llm !== "object") return undefined;
  let pending = fallbackRegistries.get(llm);
  if (!pending) {
    pending = createLegacyPiAiRegistry(ctx, llm, loadPiAiPlugin).catch((error) => {
      fallbackRegistries.delete(llm);
      throw error;
    });
    fallbackRegistries.set(llm, pending);
  }
  return await pending;
}

/**
 * Checks whether the host's `@deepseek-ai/dsh-mcp-client` supports `toolLoading: "on-demand"`
 * (introduced in DSH 0.2.3-alpha). Test doubles without a `Config` schema keep the modern fields.
 */
export function mcpPluginSupportsOnDemand(mcpPlugin: unknown): boolean {
  const schema = (mcpPlugin as { Config?: unknown } | null | undefined)?.Config;
  if (!schema) return true;
  try {
    return JSON.stringify(schema).includes("toolLoading");
  } catch {
    return false;
  }
}
