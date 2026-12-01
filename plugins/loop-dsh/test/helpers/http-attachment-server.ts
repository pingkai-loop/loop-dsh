import type { IncomingMessage, ServerResponse } from "node:http";

export interface MockHttpAttachment {
  id: string;
  index: number;
  hello: Record<string, unknown>;
  sseRes?: ServerResponse;
  closed: boolean;
  heartbeats: number;
  sendFrame(frame: Record<string, unknown>): void;
  close(): void;
}

export interface MockHttpAttachmentHandlerOptions {
  controlToken?: string;
  daemonInstanceId?: (index: number) => string;
  heartbeatDelayMs?: (index: number) => number | undefined;
  onAttachment?: (att: MockHttpAttachment) => void;
  onFrame?: (att: MockHttpAttachment, frame: Record<string, unknown>) => void;
}

export function createMockHttpAttachmentRouter(options: MockHttpAttachmentHandlerOptions = {}) {
  const attachments: MockHttpAttachment[] = [];
  const byId = new Map<string, MockHttpAttachment>();
  const timers = new Set<NodeJS.Timeout>();

  const readJson = async (req: IncomingMessage): Promise<unknown> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    return text ? JSON.parse(text) : {};
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const match = /^\/api\/local\/v1\/runtimes\/[^/]+\/attachments(?:\/([^/]+)(?:\/(events|frames|heartbeat))?)?$/.exec(url.pathname);
    if (!match) return false;

    if (req.headers.origin) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "origin forbidden" }));
      return true;
    }
    if (options.controlToken && req.headers["x-loop-control-token"] !== options.controlToken) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return true;
    }

    const attachmentId = match[1];
    const sub = match[2];

    if (req.method === "POST" && !attachmentId) {
      const hello = (await readJson(req)) as Record<string, unknown>;
      const index = attachments.length;
      const id = `att_${index}`;
      const daemonInstanceId = options.daemonInstanceId ? options.daemonInstanceId(index) : "instance";
      const pending: Array<Record<string, unknown>> = [];
      const att: MockHttpAttachment = {
        id,
        index,
        hello,
        closed: false,
        heartbeats: 0,
        sendFrame(frame) {
          if (att.closed) return;
          if (!att.sseRes || att.sseRes.writableEnded) {
            pending.push(frame);
            return;
          }
          att.sseRes.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`);
        },
        close() {
          if (att.closed) return;
          att.closed = true;
          if (att.sseRes && !att.sseRes.writableEnded) {
            att.sseRes.end();
          }
        },
      };
      (att as MockHttpAttachment & { _pending?: Array<Record<string, unknown>> })._pending = pending;
      (att as MockHttpAttachment & { _instanceId?: string })._instanceId = daemonInstanceId;
      attachments.push(att);
      byId.set(id, att);
      options.onAttachment?.(att);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ attachmentId: id, protocolVersion: 1, daemonInstanceId }));
      return true;
    }

    const att = attachmentId ? byId.get(attachmentId) : undefined;
    if (!att) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "attachment not found" }));
      return true;
    }

    if (req.method === "GET" && sub === "events") {
      if (att.closed) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "attachment closed" }));
        return true;
      }
      att.sseRes = res;
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const instanceId = (att as MockHttpAttachment & { _instanceId?: string })._instanceId ?? "instance";
      res.write(`event: ready\ndata: ${JSON.stringify({ attachmentId: att.id, protocolVersion: 1, daemonInstanceId: instanceId })}\n\n`);
      const pending = (att as MockHttpAttachment & { _pending?: Array<Record<string, unknown>> })._pending ?? [];
      for (const frame of pending.splice(0)) {
        res.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`);
      }
      req.on("close", () => {
        att.closed = true;
      });
      return true;
    }

    if (req.method === "POST" && sub === "frames") {
      if (att.closed) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "attachment closed" }));
        return true;
      }
      const body = (await readJson(req)) as { frames?: Array<Record<string, unknown>> } & Record<string, unknown>;
      const list = Array.isArray(body.frames) ? body.frames : [body];
      for (const frame of list) {
        options.onFrame?.(att, frame);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted: list.length }));
      return true;
    }

    if (req.method === "POST" && sub === "heartbeat") {
      if (att.closed) {
        res.writeHead(409, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "attachment closed" }));
        return true;
      }
      att.heartbeats++;
      const delay = options.heartbeatDelayMs ? options.heartbeatDelayMs(att.index) : 0;
      if (delay === undefined) {
        // Simulate uplink blackhole: hold response open until client aborts or closes.
        req.on("close", () => {
          if (!res.writableEnded) res.end();
        });
        return true;
      }
      const reply = () => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        }
      };
      if (delay <= 0) {
        reply();
      } else {
        const timer = setTimeout(() => {
          timers.delete(timer);
          reply();
        }, delay);
        timers.add(timer);
      }
      return true;
    }

    if (req.method === "DELETE" && !sub) {
      att.close();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ detached: true }));
      return true;
    }

    return false;
  };

  const closeAll = () => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const att of attachments) att.close();
  };

  return { handle, attachments, closeAll };
}
