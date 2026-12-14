# Publishing the bundled plugin

Each plugin release publishes one universal plugin archive (`loop-dsh.tgz`) and its `.sha256` checksum. The archive contains all six verified headless Loop Daemon executables in two zstd frames. Standalone users can download the same six executables as a ZIP or a smaller tar.xz archive. Each has a matching SHA-256 file. Neither is a DSH installation package. The private Loop source repository is not cloned by this public repository's CI.

1. Test the matching Loop source and keep its revision in private build records. Build `desktop/cmd/loop` with `CGO_ENABLED=0`, `GOEXPERIMENT=arenas`, `-buildvcs=false`, `-trimpath`, `-tags nomsgpack`, `-ldflags "-s -w ..."` and version and build-time linker fields. Omit the `version.Commit` linker flag. Build Darwin, Linux and Windows for amd64 and arm64. Package each binary as a `.tar.zst` archive (`zstd --ultra -22`, containing only `loop` or `loop.exe` at its root; `.tar.gz` remains supported for backward compatibility).
2. Record only the schema version and all six archive names, versions, platforms, architectures and SHA-256 digests in `docs/releases/vX.Y.Z-daemon.json`. Use the manifest schema accepted by `daemon-manager.ts`. Update the package version/lockfile and `docs/releases/vX.Y.Z.md`; push the reviewed release commit.
3. In GitHub Releases, create a **draft** for `vX.Y.Z` targeting that commit/branch. Upload all six archives to the draft and wait for uploads to complete. Do not publish the draft or create the Git tag yet.
4. Create and push `vX.Y.Z` at the exact plugin commit. The tag workflow checks the version, runs checks/tests, downloads the staged archives with the repository's existing Actions token, verifies the committed hashes and archive contents, and builds `loop-dsh.tgz`, both standalone Daemon archives and their `.sha256` checksums.
5. Only after those steps succeed does CI upload the three archives and their checksums, publish the draft, and remove the raw `loop_*.tar.*` staging inputs from the public release so users see `loop-dsh.tgz`, both standalone archives and their `.sha256` checksums. A failed run leaves the release unpublished with its staging inputs intact; fix the error and rerun before announcing it. Do not move an already published tag.
6. Download `loop-dsh.tgz`, verify its checksum and packaged `artifact.sha256` file hashes, inspect the manifest, and smoke-test installation/execution on the available host. Report cross-compilation separately from native platform acceptance.

The pinned release input uses schema 1 even when the universal output uses schema 2. Reuse unchanged per-platform inputs and their daemon version for plugin-only updates. The packager verifies the original archives, builds two architecture groups with Node zstd level 22 and checks every executable with the streaming decoder. Local single-platform builds keep their original archive and schema.

To reproduce packaging locally:

```sh
npm run bootstrap
npm run check
npm test
# Universal 6-platform archive (~57 MiB):
node plugins/loop-dsh/scripts/build-release.mjs /absolute/new-package-dir --daemon-manifest /absolute/staged-daemon/manifest.json
npm pack /absolute/new-package-dir --pack-destination /absolute/artifacts-dir

# Optional local-only single-platform archive (~16–19 MiB; e.g. darwin-arm64, darwin-x64, linux-x64, linux-arm64, win32-x64, win32-arm64):
node plugins/loop-dsh/scripts/build-release.mjs /absolute/new-package-darwin-arm64 --daemon-manifest /absolute/staged-daemon/manifest.json --target darwin-arm64 --skip-build
npm pack /absolute/new-package-darwin-arm64 --pack-destination /absolute/artifacts-dir
```

Describe required server capabilities and the tested DSH host version in release notes. Keep private source URLs, pull requests, revisions and build commands out of public files and packages.
