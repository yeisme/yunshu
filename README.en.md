<div align="center">

<img src="docs/assets/yunshu-icon.png" width="112" height="112" alt="Yunshu Icon" />

# Yunshu (云枢)

**Local-First, Agent-Native Personal Wealth Workbench**

[简体中文](README.md) · **English** · [Live Showcase (GitHub Pages)](https://yeisme.github.io/yunshu/) · [Product Overview](docs/PRODUCT_OVERVIEW.md) · [Changelog](CHANGELOG.md)

[![Release v2.3.0](https://img.shields.io/badge/Release-v2.3.0-2563EB?style=flat-square)](https://github.com/yeisme/yunshu/releases)
[![CI](https://github.com/yeisme/yunshu/actions/workflows/ci.yml/badge.svg)](https://github.com/yeisme/yunshu/actions/workflows/ci.yml)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-111827?style=flat-square)](https://github.com/yeisme/yunshu/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-16A34A?style=flat-square)](LICENSE)
[![SQLite FTS5](https://img.shields.io/badge/SQLite-WAL%20%2B%20FTS5-0F766E?style=flat-square)](#2-100-local-sqlite-turbo-engine)
[![68 MCP Tools](https://img.shields.io/badge/MCP-68%20Tools-7C3AED?style=flat-square)](spec/agent-api.md)

<br />

<img src="docs/assets/hero-recurring-dark.jpg" width="100%" alt="Yunshu — 3D Brand Subscription Ticket Passes & Decision Hub (Dark Mode)" />

<sub><i>3D brand subscription passes with spring-animated ruler, same-day clusters, and decision feed (sandbox demo data driven by real local Go SQLite)</i></sub>

</div>

---

## Why Yunshu?

Personal finance tools have been stuck in a false dichotomy: **cloud SaaS apps** hold your financial history hostage behind accounts and recurring subscriptions, while **spreadsheets** give you control at the cost of tedious manual entry and zero AI workflow ergonomics.

**Yunshu** returns 100% of your financial sovereignty to a single local SQLite file, lets your own external AI agents (**Claude, Codex, DeepSeek, Feishu/Lark bots**) handle structured capture and receipt archival, and reserves final sign-off and museum-grade visual craft for you.

| Dimension | Cloud Finance SaaS | Yunshu `v2.3.0` |
| :--- | :--- | :--- |
| **Data Sovereignty** | Mandatory account, vendor cloud lock-in | **Single local SQLite file (Schema v23)**, zero cloud dependency, read-only SQL access & verifiable `.ysarchive.zip` bundles |
| **AI Integration** | Closed in-app chatbox, double-charged AI tiers | **Agent-First open platform**: 68-tool Stdio MCP Server + native `yunshu` CLI + human review queue |
| **Accounting Precision** | Floating-point drift, opaque auto-posting | **End-to-end `int64` integer minor units (`amount_minor`)** + deterministic `Asia/Shanghai` business days + append-only SHA-256 audit chain |
| **Speed & Offline Craft** | Heavy Electron shell, sluggish UI, external font CDNs | **Pure Go (`CGO_ENABLED=0`) + native WebView**, `< 1 ms` queries at 50k rows, zero ECharts/Recharts, 5 bundled SIL OFL 1.1 offline fonts |
| **Desktop Experience** | Generic chart templates & cramped forms | **OKLCH 3D brand ticket passes**, zero-flicker frosted tooltips, monthly heatmaps, native macOS Dock & Windows 11 polish |

---

### 1. Agent-First Financial Capture Loop

Instead of locking you into a proprietary AI wrapper, Yunshu ships a dedicated **`Agents & Connections` (`#/agents`)** command center:

- **68-Tool Stdio MCP Server (`yunshu-mcp`)**: Connects locally over stdio to Claude Desktop, Claude Code, Codex CLI, and Cursor—covering ledger entries, accounts, multi-currency FX settlements, investment portfolios, subscriptions, cashflow/budget planning, multi-goal coordination, rules, anomalies, and archive export.
- **Native CLI (`yunshu`)**: Built for terminal power users and external automation pipelines (e.g., **Feishu/Lark + DeepSeek**) with `--json`, `--dry-run`, and hybrid remote receipt attachment via `yunshu ledger attach --url <url> --mode archive|link` (`archive` safely fetches & stores images locally behind strict Go SSRF protection; `link` stores remote references with one-click local promotion).
- **Four-Layer Human Safety Net**:
  1. **Argon2id Key Vault**: Issue per-channel MCP / CLI keys with pause, revoke, and one-click global Kill Switch.
  2. **R / D / C Permission Intersection**: Strict separation of Read (`R`), Draft (`D`), and Confirm (`C`); high-risk `C` mutations require a single-use, revision-bound human confirmation token.
  3. **Human Review Queue**: Agent writes land in `pending` without polluting confirmed reports, triaged rapidly with keyboard shortcuts (`J / K / C / X`).
  4. **14-Day Observability**: Daily write/call SVG chart, per-key activity counters, and immutable audit log feed.

<details open>
<summary><b>Copy-Paste Integration: Claude Desktop, Codex CLI, and Feishu + DeepSeek</b></summary>

#### Claude Desktop / Cursor / Claude Code (`claude_desktop_config.json` / `.mcp.json`)

```json
{
  "mcpServers": {
    "yunshu": {
      "command": "/usr/local/bin/yunshu-mcp",
      "args": ["--db", "~/Library/Application Support/Yunshu/yunshu.db"],
      "env": {
        "YUNSHU_AGENT_KEY": "<paste ys_mcp_... key issued in Yunshu Agents Hub>"
      }
    }
  }
}
```

> On Windows, set `command` to `yunshu-mcp.exe` (or `C:\\Program Files\\Yunshu\\yunshu-mcp.exe`) and `--db` to `%APPDATA%\\Yunshu\\yunshu.db` (or omit `--db` to auto-resolve the default ledger).

#### Codex CLI (One-Line Setup)

```bash
codex mcp add yunshu --env YUNSHU_AGENT_KEY="<ys_mcp_...>" -- \
  yunshu-mcp --db "~/Library/Application Support/Yunshu/yunshu.db"
```

#### Automated Capture Pipeline (e.g., Feishu / Slack Bot + DeepSeek)

```bash
export YUNSHU_AGENT_KEY="<ys_cli_...>"

# 1. Write structured draft to the human review queue (integer minor units: 3850 = 38.50)
yunshu ledger add \
  --amount-minor 3850 --currency CNY --direction expense \
  --merchant "Starbucks" --occurred-at "2026-12-08T12:30:00+08:00" \
  --note "Captured via chat bot + LLM extraction"

# 2. Archive remote receipt URL safely to local vault (SSRF-hardened; or use --mode link)
yunshu ledger attach \
  --entry "<returned_entry_id>" \
  --url "https://files.example.com/receipts/2026-12-08.jpg" \
  --mode archive --role receipt
```

</details>

---

### 2. 100× Local SQLite Turbo Engine

Powered by pure-Go SQLite (`modernc.org/sqlite`, `CGO_ENABLED=0`) tuned with `WAL` mode, `64 MiB` page cache, `256 MiB` mmap, `FTS5 Trigram` search, and 7 covering composite indexes. Measured on a deterministic **50,000-entry SQLite ledger**:

| Benchmark (50,000 SQLite Entries) | Before (Warm) | Yunshu (Cold / Warm) | Speedup | Key Optimization |
| :--- | ---: | ---: | ---: | :--- |
| `SearchFast(">500")` (18,085 hits) | `848.34 ms` | **`0.75 / 0.56 ms`** | **1,526×** | Covering index `idx_ledger_occurred_amt` |
| `SearchFast("阿里云")` (223 hits) | `89.64 ms` | **`1.03 / 0.60 ms`** | **148.4×** | SQLite FTS5 Trigram index |
| `SearchFast("星巴克")` (672 hits) | `70.28 ms` | **`1.79 / 0.84 ms`** | **83.4×** | SQLite FTS5 Trigram index |
| `CalendarMonth("2026-11")` (30-day rollup) | `48.82 ms` | **`0.69 / 0.79 ms`** | **71.4×** | Single-pass covering-index aggregation |
| Full 40K Confirmed Scan (200 pages) | `15,823 ms` | **`713 / 670.6 ms`** | **23.6×** | Eliminated 200 TEMP B-TREE sorts |
| `SubscriptionForecastFast` | *new direct query* | **`0.102 / 0.038 ms`** | **38 µs warm** | Zero ledger scan cadence index |

- **Zero Heavy Charting Libraries**: Removed `echarts` and `recharts` entirely. Every chart runs on a bespoke accessible native SVG engine, trimming the non-font frontend bundle to **`847 KiB` gzip**.
- **Lean Codebase**: `v2.2.0` pruned **81,008 LOC** of legacy bloat and fake preview mocks; every audit and preview runs against the real Go SQLite backend.

---

### 3. Museum-Grade Desktop Visual Craft

- **3D Brand Subscription Passes**: OKLCH WCAG AA (`>= 4.5:1`) brand cards with perforated ticket notches, same-day multi-subscription clusters, multi-frame spring jump animations, and a wide scrollable decisions feed.
- **Zero-Flicker Floating Tooltips**: Net worth curves, 90-day smart break-axis daily bars, Pareto attribution, and 14-day Agent charts all render viewport-clamped frosted popovers with `0px` layout shift.
- **Monthly Heatmap Calendar & Goal Planning**: 4-tier OKLCH spending calendar with zero-spend streak tracking, monthly cashflow waterfall, multi-goal pool conflict coordinator, and 360-period mortgage/loan amortization simulator.
- **First-Class macOS & Windows Parity**: Porcelain Seal transparent squircle icon (`Icon C`), macOS HIG Dock sizing & Windows 7-layer `.ico`, OS-native shortcut pills (`⌘K / ⌘V` ↔ `Ctrl K / Ctrl+V`), and 5 offline **SIL OFL 1.1** fonts bundled directly in the app.

---

### 4. 100% Local Data Sovereignty

- **Single SQLite File + Integer Precision**: All monetary values flow end-to-end as `int64` minor units (`amount_minor`) with native multi-currency support (CNY, USD, HKD, EUR, JPY) and FX settlement locking.
- **Tamper-Evident Audit & Portable Archives**: Append-only SHA-256 hash chain (`audit_events` + `VerifyAuditChain`), no physical deletion of confirmed ledger entries (corrections via reversals only), and verifiable `.ysarchive.zip` bundles containing database, receipts, and integrity manifest.
- **Isolated Demo Sandbox**: Explore a rich 12-month dataset immediately on launch without touching your real ledger.

---

## Visual Showcase

<table>
  <tr>
    <td width="50%">
      <img src="docs/assets/hero-recurring-light.jpg" alt="Same-Day Multi-Subscriptions 3D Ticket Deck (Light)" />
      <br />
      <b>Recurring & Goals (Light)</b> — Same-day 3-item subscription cluster, 3D ticket pass notches, <code>×3</code> ruler badges, and scrollable decisions feed
    </td>
    <td width="50%">
      <img src="docs/assets/hero-agents-light.jpg" alt="Standalone Agents & Connections Hub" />
      <br />
      <b>Agents & Connections Hub</b> — 14-day integer bar chart, active CLI/MCP key telemetry, human review queue, and live audit stream
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/hero-overview-dark.jpg" alt="Executive Overview (Dark)" />
      <br />
      <b>Executive Overview (Dark)</b> — Native SVG break-axis daily spending chart, 100% source coverage ring, and pending review queue
    </td>
    <td width="50%">
      <img src="docs/assets/hero-planning-light.jpg" alt="Planning & Tools — Monthly Cashflow Waterfall & Pareto" />
      <br />
      <b>Planning & Analytics</b> — Real-time monthly cashflow waterfall, drift alerts, and category Pareto concentration chart
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/assets/hero-accounts-hover.jpg" alt="Accounts & Net Worth — Floating Frosted Tooltip" />
      <br />
      <b>Accounts & Net Worth</b> — Stacked asset/liability curve with zero-flicker frosted tooltip and multi-currency exposure breakdown
    </td>
    <td width="50%">
      <img src="docs/assets/hero-settings-dark.jpg" alt="Settings — macOS Theme Thumbnails & Offline Fonts" />
      <br />
      <b>Native-Style Preferences</b> — Split Light/Dark/System window thumbnails, custom accents, motion control, and 5 offline SIL OFL 1.1 fonts
    </td>
  </tr>
</table>

---

## Install & Quickstart

### Option 1: Prebuilt Releases (Recommended)

Download artifacts from [GitHub Releases](https://github.com/yeisme/yunshu/releases) and verify integrity against `SHA256SUMS.txt`:

#### macOS (Apple Silicon / Intel)

1. Download `yunshu-<version>-arm64.dmg` (or `.app.zip`) and drag **`云枢.app`** into `/Applications`.
2. **Gatekeeper Note (Unsigned / Ad-hoc Open-Source Build)**: Because community releases are ad-hoc signed rather than Apple-notarized, clear the quarantine attribute once if macOS warns on first launch:
   ```bash
   xattr -cr /Applications/云枢.app
   ```
3. Optional CLI & MCP binaries (`yunshu-darwin-arm64`, `yunshu-mcp-darwin-arm64`):
   ```bash
   mkdir -p ~/.local/bin
   mv yunshu-darwin-arm64 ~/.local/bin/yunshu
   mv yunshu-mcp-darwin-arm64 ~/.local/bin/yunshu-mcp
   chmod +x ~/.local/bin/yunshu ~/.local/bin/yunshu-mcp
   ```

#### Windows (x64)

1. Download the NSIS installer **`yunshu-<version>-windows-amd64-setup.exe`** or the portable zip **`yunshu-windows-amd64.zip`** (bundles `云枢.exe`, `yunshu-cli.exe`, `yunshu-mcp.exe`, and `THIRD_PARTY_FONT_LICENSES.md`).
2. **SmartScreen Note**: Open-source builds without an EV code-signing certificate may show a Windows SmartScreen prompt; choose **More info → Run anyway**.
3. Add the extracted directory containing `yunshu-cli.exe` and `yunshu-mcp.exe` to your `PATH` to use the CLI or wire up Claude Desktop / Codex CLI.

#### Default Local Database Paths

| Platform | Default Path (overridable via `--db` or `YUNSHU_DB`) |
| :--- | :--- |
| **macOS** | `~/Library/Application Support/Yunshu/yunshu.db` |
| **Windows** | `%APPDATA%\Yunshu\yunshu.db` |
| **Linux** | `~/.config/Yunshu/yunshu.db` |

---

### Option 2: Build from Source

#### Prerequisites

- **Go** `1.27.3+` (pure-Go `CGO_ENABLED=0` builds—no C compiler required)
- **Bun** `1.4.5+` (frontend dependencies & unit tests via `web/bun.lock`)
- **Node.js** `26+` (verification gate & headless Chrome CDP audits)
- **Optional**: `makensis` (NSIS) to emit Windows setup `.exe` installers

#### Dev, Packaging & Verification Gate

```bash
# 1. Frontend dev preview
cd web && bun install --frozen-lockfile && bun run dev:web

# 2. Native desktop dev mode (MyGo)
cd web && bun run dev

# 3. Package macOS app + DMG + CLI + MCP
cd web && bash ./build-macos.sh

# 4. Cross-package Windows x64 app + NSIS installer + CLI + MCP (CGO_ENABLED=0)
cd web && bash ./build-windows.sh amd64

# 5. Full verification gate (4 Go modules + FE + 4 real-Go CDP audits + 8 repo contracts)
./tools/gate/run.sh

# 6. Individual Go tests (always CGO_ENABLED=0, never -race)
cd internal && CGO_ENABLED=0 go test ./...
```

---

## Repository Architecture (`v2.3.0`)

| Path | Responsibility |
| :--- | :--- |
| `internal/` | Pure-Go domain core: SQLite storage (Schema v23, WAL + FTS5), integer-minor ledger & multi-currency engine, subscriptions & cashflow planner, loan schedules, Argon2id Agent Key Vault, SSRF-hardened remote receipt archiver, SHA-256 audit chain, `.ysarchive.zip` backup/restore, and desktop RPC bindings (`internal/desktop`) |
| `web/` | React 19 + TypeScript + Tailwind CSS v4 UI, zero-dependency native SVG charts, MyGo desktop shell (`web/main.go`, `web/tray.go`, `web/mygo.config.ts`), real Go HTTP RPC preview server (`web/cmd/preview`), and 4 headless Chrome CDP audit suites (`web/tools/`) |
| `cmd/yunshu/` | Native CLI supporting human-readable & `--json` output, `--dry-run`, remote URL evidence attachment (`ledger attach --url`), and key management |
| `cmd/yunshu-mcp/` | 68-tool Stdio MCP Server with R / D / C permission isolation, single-use human confirmation tokens, and resource scoping |
| `spec/` | Canonical domain, accounting, timezone, and Agent API (CLI / MCP) specifications |
| `tools/gate/` | Unified verification gate (`run.sh`, 3-lane parallel DAG runner, 8 automated repository contracts, and Git hooks) |
| `docs/` | Product overview ([PRODUCT_OVERVIEW.md](docs/PRODUCT_OVERVIEW.md)), design references, and README showcase assets (`docs/assets/`) |

---

## Font Licenses & Open-Source Attribution

Yunshu bundles 5 offline **SIL OFL 1.1** open-source commercial fonts (**Inter**, **JetBrains Mono**, **Noto Sans SC**, **LXGW WenKai**, and **Noto Serif SC**) with zero runtime CDN requests, and automatically ships the full license archive inside macOS & Windows distributions.

- [Product Overview](docs/PRODUCT_OVERVIEW.md)
- [Changelog](CHANGELOG.md)
- [Agent API Specification (CLI & 68 MCP Tools)](spec/agent-api.md)
- [Verification Gate Guide](tools/gate/README.md)
- [Third-Party Font Licenses (SIL OFL 1.1)](THIRD_PARTY_FONT_LICENSES.md)
- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy & Responsible Disclosure](SECURITY.md)
- [MIT License](LICENSE)

---

<div align="center">

<sub>Built with pure Go (<code>CGO_ENABLED=0</code>), SQLite WAL + FTS5, React 19, and native SVG craft. Licensed under the <a href="LICENSE">MIT License</a>.</sub>

</div>
