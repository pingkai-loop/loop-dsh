/** Browser-side correlation only. Loop authenticates the Human cookie and the
 * daemon validates OAuth. Neither credential is available to this store. */
export class PanelSession {
  private pending?: string;
  private state = { generation: "", principalId: "" };
  private readonly key = "@pingkai/loop-dsh/panel-session";

  constructor(private storage: Pick<Storage, "getItem" | "setItem"> | undefined) {}

  private refresh() {
    try {
      const saved = JSON.parse(this.storage?.getItem(this.key) ?? "null");
      if (typeof saved?.generation === "string" && typeof saved.principalId === "string") this.state = saved;
    } catch { this.storage = undefined; }
  }

  authorizing(generation: string) {
    this.pending = generation;
  }

  connected(generation: string) {
    if (this.pending !== generation) return;
    this.pending = undefined;
    this.save(generation, "");
  }

  matches(generation?: string) {
    this.refresh();
    return Boolean(generation && this.state.generation === generation);
  }

  observePrincipal(generation: string, principalId: string) {
    if (!this.matches(generation) || !principalId) return;
    if (!this.state.principalId) this.save(generation, principalId);
    else if (this.state.principalId !== principalId) this.clear(generation);
  }

  clear(generation: string) {
    if (this.matches(generation)) this.save("", "");
  }

  private save(generation: string, principalId: string) {
    this.state = { generation, principalId };
    try { this.storage?.setItem(this.key, JSON.stringify(this.state)); } catch { this.storage = undefined; }
  }
}
