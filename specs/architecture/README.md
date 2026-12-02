# Architecture Specifications

> Canonical path: `specs/architecture/README.md`

This directory defines the canonical architectural boundaries and wire contracts for `@pingkai/loop-dsh`:

1. [Unified Machine + Attached Runtime Architecture](./unified-machine-runtime.md) — architectural rationale, four-layer responsibility split, single-instance `loop daemon` discovery/provisioning, environment scrubbing, and anti-regression invariants.
2. [OAuth Bootstrap & Daemon Runtime Bridge Protocol](./daemon-runtime-protocol.md) — OAuth 2.1 + PKCE `/api/v1/auth/oauth/*` flow, `<privateDaemonDir>/run/daemon.json` receipt validation, WebSocket JSON-RPC 2.0 `/api/internal/runtimes/deepseek-harness/attach`, session bindings, and bidirectional turn sync.
