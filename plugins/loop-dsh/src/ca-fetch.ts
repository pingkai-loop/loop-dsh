import { request as httpsRequest } from "node:https";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

/**
 * Returns a fetch implementation that trusts `caPem` for HTTPS requests and
 * otherwise delegates to `baseFetch`. Node's global fetch (undici) cannot be
 * taught new CAs at runtime, so HTTPS requests that need a private CA go
 * through node:https with the CA pinned for that request only.
 */
export function createCaFetch(caPem: string | undefined, baseFetch: typeof fetch = fetch): typeof fetch {
  if (!caPem) {
    return baseFetch;
  }
  return async (input, init) => {
    if (typeof input !== "string" && !(input instanceof URL)) {
      // Request objects are not used by server bootstrap; keep baseFetch for
      // anything we cannot safely rewrite.
      return baseFetch(input, init);
    }
    const url = new URL(input instanceof URL ? input.href : input);
    if (url.protocol !== "https:") {
      return baseFetch(input, init);
    }
    return caFetch(url, init, caPem);
  };
}

function caFetch(url: URL, init: RequestInit | undefined, caPem: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, {
      method: init?.method ?? "GET",
      headers: flattenHeaders(init?.headers),
      ca: caPem,
      rejectUnauthorized: true,
      signal: init?.signal ?? undefined,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => {
        try {
          const encoding = res.headers["content-encoding"];
          const body = decodeBody(Buffer.concat(chunks), encoding);
          const headers = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            if (value === undefined || name === "content-encoding" || name === "content-length") continue;
            if (Array.isArray(value)) {
              for (const item of value) headers.append(name, item);
            } else {
              headers.set(name, String(value));
            }
          }
          const payload = new Uint8Array(body);
          resolve(new Response(payload, {
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? "",
            headers,
          }));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on("error", reject);

    if (init?.body != null) {
      if (typeof init.body === "string") {
        req.write(init.body);
      } else if (init.body instanceof Uint8Array) {
        req.write(Buffer.from(init.body));
      } else if (init.body instanceof ArrayBuffer) {
        req.write(Buffer.from(init.body));
      } else {
        req.destroy(new Error("Unsupported request body type for CA-aware fetch"));
        return;
      }
    }
    req.end();
  });
}

function flattenHeaders(initHeaders: HeadersInit | undefined): Record<string, string> {
  if (!initHeaders) {
    return {};
  }
  const out: Record<string, string> = {};
  if (initHeaders instanceof Headers) {
    for (const [name, value] of initHeaders.entries()) out[name] = value;
    return out;
  }
  if (Array.isArray(initHeaders)) {
    for (const [name, value] of initHeaders) out[name] = value;
    return out;
  }
  for (const [name, value] of Object.entries(initHeaders)) {
    if (value != null) out[name] = String(value);
  }
  return out;
}

function decodeBody(body: Buffer, encoding: string | string[] | undefined): Uint8Array {
  const normalized = (Array.isArray(encoding) ? encoding[0] : encoding)?.trim().toLowerCase();
  switch (normalized) {
    case "gzip":
    case "x-gzip":
      return gunzipSync(body);
    case "deflate":
      return inflateSync(body);
    case "br":
      return brotliDecompressSync(body);
    default:
      return body;
  }
}
