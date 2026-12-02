# Loop-DSH Specifications

> Canonical path: `SPECS.md`
> Status: living-index
> Scope: top-level index for canonical architecture, wire protocol, and product specifications in `loop-dsh`.

`SPECS.md` indexes the canonical specifications for `@pingkai/loop-dsh`. Implementation maps and contributor guides live under [`docs/`](./docs/architecture.md); agent working rules and architectural guardrails live in [`AGENTS.md`](./AGENTS.md).

## Reading Order

1. **Architecture & Design Decision**
   - [Architecture Index](./specs/architecture/README.md)
   - [Unified Machine + Attached Runtime Architecture](./specs/architecture/unified-machine-runtime.md) — architectural decision comparing unified `Machine` + `loop daemon` + attached `deepseek-harness` `Runtime` + standard `Agent` against direct host-to-server agent protocols, plus ownership and security boundaries.
   - [OAuth Bootstrap & Daemon Runtime Bridge Protocol](./specs/architecture/daemon-runtime-protocol.md) — wire contracts for `/api/v1/auth/oauth/*`, `<privateDaemonDir>/run/daemon.json`, `/api/internal/runtimes/deepseek-harness/{attach,status,bindings,local-turns}`, and `OriginAgentFenceID` echo fencing.
   - [Local Source Session Association and Replies](./specs/architecture/source-session-association.md) — explicit future-only Task/Project sharing, frozen owner/sequence/generation, exact original-session reply delivery, and privacy/retry fences.
2. **Product Flow & Session Modes**
   - [Product Flow & Session Sync](./specs/product/README.md) — installation, OAuth PKCE sign-in, bundled headless binary provisioning, `synced` vs `local_only` session modes, CLI usage, and bundled daemon activation.
3. **Implementation & Release Docs**
   - [Developer Architecture & Code Map](./docs/architecture.md)
   - [Super Agent API Usage Guide](./docs/super-agent-api.html) — source-generated action/schema reference and DSH integration examples.
   - [v2.0.0 Release Notes](./docs/releases/v2.0.0.md)

## Upstream Loop Repository Specs

Authoritative server, daemon, and agent runtime contracts in `pingkai/loop`:
- `specs/architecture/host-attached-runtimes.md` — cross-domain unified host-attached runtime architecture and decision rationale.
- `specs/identity/external-oauth-bootstrap.md` — OAuth 2.1 + S256 PKCE login and workspace `Machine` + `Agent` bootstrap contract.
- `specs/agent/deepseek-harness-runtime.md` — `deepseek-harness` runtime, model binding, session lifecycle, and interruption contract.
- `specs/daemon/daemon.md` — `loop daemon` receipt, `/api/internal/*` loopback security boundary, and standalone headless `loop upgrade`.
