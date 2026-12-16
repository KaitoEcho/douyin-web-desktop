# AGENTS.md — project rules for automated agents

This repository is a Windows desktop launcher with a signed auto-updater. These rules apply to every agent/tool (DSH, Codex, Claude, Cursor, etc.).

## Releases (mandatory, no exceptions)

- Read `RELEASING.md` before changing versions or releasing.
- Before building anything, you may run `scripts/release.ps1 -PreflightOnly` to validate versions, key, clean tree, branch, origin, gh auth and that the release/tag do not already exist.
- Every release must go through `scripts/release.ps1 -Publish`. It builds, signs with the offline Ed25519 key, verifies the signature with the launcher's embedded public key, commits only `releases/PACKAGE_SHA256.txt`, pushes `main`, creates the GitHub Release with **both** `Douyin-Web-Desktop-Portable.zip` and `Douyin-Web-Desktop-Portable.zip.sig`, and verifies assets/digest/tag/latest.
- Never call `gh release create`, `gh release upload`, or manually upload assets. Never publish without `Douyin-Web-Desktop-Portable.zip.sig`. Never create/tag a release before the corresponding commit is pushed to `main`.
- Signing private key: never commit, log, print, or upload. `scripts/release.ps1` resolves it from `-KeyPath`, `DWD_SIGNING_KEY`, or this clone's local git config `dwd.signingKeyPath` (configured on this machine); on a fresh clone ask the operator for the path; never replace or regenerate the key.
- Keep versions identical in `VERSION`, `src-launcher/Cargo.toml`, `src-launcher/Cargo.lock`, and version literals in `scripts/build-portable.ps1` (`release.ps1` checks).
- Do not release or push unless the operator explicitly asks for a release/push.
