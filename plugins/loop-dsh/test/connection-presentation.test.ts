import assert from "node:assert/strict";
import test from "node:test";
import { connectionPresentation, syncDeliveryPresentation, en, zh } from "../src/client.js";
import type { ConnectionView } from "../src/connection-ui.js";

test("connection UI distinguishes local attachment from the selected server's real native connection", () => {
  const view: ConnectionView = { login: { phase: "idle" }, status: {
    config: { schemaVersion: 2, autoDownloadBinary: false, sessionSyncModes: {}, binding: {
      serverUrl: "https://loop.example/prefix", workspaceId: "workspace", machineId: "machine", machineName: "Machine", agentId: "agent", agentName: "Agent", isSuperAgent: true,
    } }, daemonRunning: true, daemonReceipt: null, bridgeConnected: true,
    bridgeStatus: { attached: true, activeStreams: 0 },
  } };
  assert.deepEqual(connectionPresentation(view), { connected: false, label: "serverUnknown" });
  for (const [state, label] of [["connected", "connected"], ["connecting", "serverConnecting"], ["disconnected", "serverDisconnected"], ["revoked", "serverRevoked"], ["unknown", "serverUnknown"]] as const) {
    view.status.bridgeStatus!.serverConnection = { serverUrl: "https://loop.example/prefix/", workspaceId: "workspace", state };
    assert.deepEqual(connectionPresentation(view), { connected: state === "connected", label });
    assert.ok(en[label] && zh[label]);
  }
  view.status.bridgeStatus!.serverConnection = { serverUrl: "https://loop.example/prefix", workspaceId: "workspace", state: "connected" };
  view.status.localSessionsConnecting = true;
  assert.deepEqual(connectionPresentation(view), { connected: false, label: "toolsConnecting" });
  assert.ok(en.toolsConnecting && zh.toolsConnecting);
  view.status.connectionError = "Admission retries exhausted";
  view.status.localSessionsConnecting = false;
  assert.deepEqual(connectionPresentation(view), { connected: false, label: "error" });
  delete view.status.connectionError;
  assert.deepEqual(connectionPresentation(view), { connected: true, label: "connected" });
  view.status.bridgeStatus!.serverConnection = { serverUrl: "https://loop.example/prefix", workspaceId: "other-workspace", state: "connected" };
  assert.equal(connectionPresentation(view).label, "serverUnknown");
  view.status.bridgeConnected = false; assert.equal(connectionPresentation(view).label, "daemonReady");
  view.status.config.enabled = false; assert.equal(connectionPresentation(view).label, "disconnected");
});

test("delivery health reports daemon-wide pending and failed messages without exposing raw errors or claiming queued delivery succeeded", () => {
  const status = { attached: true, activeStreams: 0, localTurnSync: { pending: 2, failed: 1, lastError: "Loop local turn delivery returned HTTP 403" } };
  assert.deepEqual(syncDeliveryPresentation(status), { label: "deliveryFailed", pending: 2, failed: 1, reason: "deliveryAccess", alert: true });
  status.localTurnSync.lastError = "Loop local turn delivery returned HTTP 404";
  assert.equal(syncDeliveryPresentation(status).reason, "deliveryMissing");
  status.localTurnSync = { pending: 3, failed: 0, lastError: "temporary transport failure including secret text" };
  assert.equal(syncDeliveryPresentation({ ...status, serverConnection: { state: "disconnected" } }).reason, "deliveryOffline");
  assert.equal(syncDeliveryPresentation(status).label, "deliveryPending");
  assert.doesNotMatch(JSON.stringify(syncDeliveryPresentation(status)), /secret/);
  status.localTurnSync = { pending: 0, failed: 0, lastError: "journal unavailable" };
  assert.equal(syncDeliveryPresentation(status).label, "deliveryUnavailable");
  status.localTurnSync.lastError = "";
  assert.equal(syncDeliveryPresentation(status).label, "deliveryClear");
  assert.equal(syncDeliveryPresentation().label, "deliveryUnavailable");
  for (const key of ["deliveryTitle", "deliveryFailed", "deliveryPending", "deliveryOffline", "deliveryMissing", "deliveryAccess"] as const) assert.ok(en[key] && zh[key]);
});
