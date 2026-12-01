# Publishing the bundled plugin

The plugin release is one universal archive containing six verified headless Loop Daemon archives. The private Loop source repository is not cloned by this public repository's CI.

1. Freeze and test the matching Loop commit. Build `desktop/cmd/loop` with `CGO_ENABLED=0`, `GOEXPERIMENT=arenas`, `-trimpath`, `-tags nomsgpack`, `-ldflags "-s -w ..."` and version/commit/build-time linker fields. Build Darwin, Linux and Windows for amd64 and arm64. Package each binary as a `.tar.zst` archive (`zstd -19`, containing only `loop` or `loop.exe` at its root; `.tar.gz` remains supported for backward compatibility).
2. Record the exact source repository/commit and all six archive names, versions, platforms, architectures and SHA-256 digests in `docs/releases/vX.Y.Z-daemon.json`. Use the manifest schema accepted by `daemon-manager.ts`. Update the package version/lockfile and `docs/releases/vX.Y.Z.md`; push the reviewed release commit.
3. In GitHub Releases, create a **draft** for `vX.Y.Z` targeting that commit/branch. Upload all six archives to the draft and wait for uploads to complete. Do not publish the draft or create the Git tag yet.
4. Create and push `vX.Y.Z` at the exact plugin commit. The tag workflow checks the version, runs checks/tests, downloads the staged archives with the repository's existing Actions token, verifies the committed hashes and archive contents, and builds `loop-dsh.tgz` with its checksum.
5. Only after those steps succeed does CI upload the plugin archive and publish the draft. A failed run leaves the release unpublished; fix the error and rerun before announcing it. Do not move an already published tag.
6. Download the public plugin archive, verify its checksum and all packaged file hashes, inspect its six-platform manifest, and smoke-test installation/execution on the available host. Report cross-compilation separately from native platform acceptance.

To reproduce packaging locally:

```sh
npm run bootstrap
npm run check
npm test
node plugins/loop-dsh/scripts/build-release.mjs /absolute/new-package-dir --daemon-manifest /absolute/staged-daemon/manifest.json
npm pack /absolute/new-package-dir --pack-destination /absolute/artifacts-dir
```

Publishing the plugin does not merge the companion Loop PR or deploy its server. Release notes must identify the required server revision and the tested DSH host version.
