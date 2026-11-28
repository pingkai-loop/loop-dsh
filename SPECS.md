# Loop-DSH Specifications

> Canonical path: `SPECS.md`
> Status: living-index
> Scope: top-level index for canonical architecture, wire protocol, and product specifications in `loop-dsh`.

`SPECS.md` indexes the canonical specifications for `@pingkai/loop-dsh`. Implementation maps and contributor guides live under [`docs/`](./docs/architecture.md); agent working rules and anti-regression guardrails live in [`AGENTS.md`](./AGENTS.md).

## Reading Order

1. **Architecture & Design Rationale**
   - [Architecture Index](./specs/architecture/README.md)
   - [Unified Machine + Attached Runtime Architecture](./specs/architecture/unified-machine-runtime.md) — why `@pingkai/loop-dsh` registers the host as a standard `Machine` + `loop daemon` + attached `deepseek-harness` `Runtime` + standard `Agent`, and why standalone external-agent models are permanently retired.
   - [OAuth Bootstrap & Daemon Runtime Bridge Protocol](./specs/architecture/daemon-runtime-protocol.md) — exact wire contracts for `/api/v1/auth/oauth/*`, `~/.loop/run/daemon.json`, `/api/internal/runtimes/deepseek-harness/{attach,status,bindings,local-turns}`, and `OriginAgentFenceID` echo fencing.
2. **Product Flow & Session Modes**
   - [Product Flow & Session Sync](./specs/product/README.md) — installation, OAuth PKCE sign-in, headless binary auto-download, `synced` vs `local_only` session modes, CLI usage, and `loop upgrade`.
3. **Implementation & Release Docs**
   - [Developer Architecture & Code Map](./docs/architecture.md)
   - [v2.0.0 Release Notes](./docs/releases/v2.0.0.md)

## Upstream Loop Repository Specs

Authoritative server, daemon, and agent runtime contracts in `pingkai/loop`:
- `specs/architecture/host-attached-runtimes.md` — cross-domain unified host-attached runtime architecture and anti-regression rules.
- `specs/identity/external-oauth-bootstrap.md` — OAuth 2.1 + S256 PKCE login and workspace `Machine` + `Agent` bootstrap contract.
- `specs/agent/deepseek-harness-runtime.md` — `deepseek-harness` runtime, model binding, session lifecycle, and interruption contract.
- `specs/daemon/daemon.md` — `loop daemon` receipt, `/api/internal/*` loopback security boundary, and standalone headless `loop upgrade`.
