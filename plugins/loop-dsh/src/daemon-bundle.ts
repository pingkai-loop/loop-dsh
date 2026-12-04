import { createHash } from "node:crypto";
import { createZstdDecompress, zstdDecompressSync } from "node:zlib";

export interface BundleMember {
  offset: number;
  size: number;
  sha256: string;
  // Keep the original per-platform owner ID across package formats.
  sourceArchiveSha256: string;
}

export interface BundledDaemonManifest {
  schemaVersion: 1 | 2;
  artifacts: Array<{
    platform: "darwin" | "linux" | "win32";
    arch: "x64" | "arm64";
    version: string;
    archive: string;
    sha256: string;
    member?: BundleMember;
  }>;
}

type Artifact = BundledDaemonManifest["artifacts"][number];
export const groupPlatforms: readonly string[] = ["linux", "darwin", "win32"];
const maxBinarySize = 128 * 1024 * 1024;
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-fA-F0-9]{64}$/.test(value);

export function platformFingerprint(artifact: Artifact): string {
  return (artifact.member?.sourceArchiveSha256 ?? artifact.sha256).toLowerCase();
}

export function validateBundledDaemonManifest(raw: unknown): BundledDaemonManifest {
  if (!raw || typeof raw !== "object") throw new Error("Invalid bundled daemon manifest");
  const manifest = raw as BundledDaemonManifest;
  if (![1, 2].includes(manifest.schemaVersion) || !Array.isArray(manifest.artifacts) || !manifest.artifacts.length) {
    throw new Error("Invalid bundled daemon manifest version or artifacts");
  }
  const seen = new Set<string>();
  for (const artifact of manifest.artifacts) {
    if (!artifact || !groupPlatforms.includes(artifact.platform) || !["x64", "arm64"].includes(artifact.arch) ||
        typeof artifact.version !== "string" || !artifact.version.trim() || typeof artifact.archive !== "string" ||
        !digest(artifact.sha256)) throw new Error("Invalid bundled daemon artifact metadata");
    const target = `${artifact.platform}/${artifact.arch}`;
    if (seen.has(target)) throw new Error(`Duplicate bundled daemon target: ${target}`);
    seen.add(target);
    if (manifest.schemaVersion === 1 && (artifact.member !== undefined ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.tar\.(?:gz|zst)$/.test(artifact.archive))) {
      throw new Error("Invalid bundled daemon artifact metadata");
    }
  }
  if (manifest.schemaVersion === 2) {
    // Each frame contains exactly three consecutive executables, in this order.
    for (const arch of ["arm64", "x64"]) {
      let offset = 0;
      const group = manifest.artifacts.filter(item => item.arch === arch);
      for (const platform of groupPlatforms) {
        const item = group.find(entry => entry.platform === platform);
        const member = item?.member;
        if (!item || item.archive !== `loop-${arch}.bin.zst` || item.sha256 !== group[0].sha256 ||
            item.version !== manifest.artifacts[0].version || !member || member.offset !== offset ||
            !Number.isSafeInteger(member.size) || member.size <= 0 || member.size > maxBinarySize ||
            !digest(member.sha256) || !digest(member.sourceArchiveSha256)) {
          throw new Error("Invalid bundled daemon architecture group");
        }
        offset += member.size;
      }
    }
  }
  return manifest;
}

function verifyMember(bytes: Buffer, member: BundleMember): Buffer {
  if (bytes.length !== member.size || createHash("sha256").update(bytes).digest("hex") !== member.sha256.toLowerCase()) {
    throw new Error("Bundled daemon executable SHA-256 mismatch");
  }
  return bytes;
}

// Preserve the synchronous installer API for callers outside DaemonManager.
export function extractMemberSync(bytes: Buffer, member: BundleMember): Buffer {
  const raw = zstdDecompressSync(bytes, { maxOutputLength: groupPlatforms.length * maxBinarySize });
  return verifyMember(raw.subarray(member.offset, member.offset + member.size), member);
}

export async function extractMember(bytes: Buffer, member: BundleMember): Promise<Buffer> {
  // The compressed frame has already been hashed. Stop at the selected member
  // instead of materializing the entire architecture group in the host.
  const decoder = createZstdDecompress({ chunkSize: 256 * 1024 });
  const result = Buffer.allocUnsafe(member.size);
  let position = 0;
  let written = 0;
  decoder.end(bytes);
  for await (const chunk of decoder) {
    const start = Math.max(0, member.offset - position);
    const end = Math.min(chunk.length, member.offset + member.size - position);
    if (start < end) written += chunk.copy(result, written, start, end);
    if (written === member.size) break;
    position += chunk.length;
  }
  return verifyMember(result.subarray(0, written), member);
}
