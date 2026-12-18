# Changelog

## 1.1.0

- **Signed Dual-Track Dynamic Updates**: Desktop builds support Ed25519-signed full and bsdiff delta updates with mandatory pre-update SQLite `VACUUM INTO` backups, plus live Web UI OTA hot-swaps guarded by an automatic RPC contract gate and 10-second crash-rollback watchdog.
- **Authenticated Hub Cache Proxy & Self-Update**: `yunshud` now exposes a paired-device authenticated `/v1/updates/*` cache proxy (512 MiB disk LRU); `yunshu self-update` and `yunshud self-update` support Ed25519-verified atomic upgrades and systemd healthz rollback.
- **UI-SYSTEM-V3 Craft Overhaul**: Archival paper/porcelain/enamel 3D flip cards, elevated light/dark surface hierarchy, unified shell pointer light & motion rhythm, and de-AI Subscriptions & Today views.
- **Native Agent Copilot & Remote Login v3**: Local Agent Copilot runtime (`schema_v24`) with C-level approval vouchers, zero-plaintext Argon2id challenge-response login, pure-Go WebAuthn Passkeys, remote MCP Streamable HTTP, multi-hub CLI contexts, and guest passes.

## 1.0.0

- The macOS disk image and app ZIP run on Apple Silicon and Intel. The standalone CLI and MCP server are also universal binaries.
- Linux amd64 and arm64 each have a DEB, RPM, tarball with a per-user installer, Arch PKGBUILD, CLI and MCP server. The Windows x64 release includes an NSIS installer and a portable ZIP.
- Agent connection settings provide separate macOS, Linux and Windows examples for MCP clients, the CLI and read-only SQLite queries.
- The local ledger supports CSV imports, pending-entry review, recurring payments, budgets and backup export. The CLI, MCP server, new backup manifests and About panel report version 1.0.0.
- Each platform has a checksum manifest. The combined release manifest covers all platform downloads.

[Installation](README.en.md) · [Interactive showcase](https://yeisme.github.io/yunshu/)
