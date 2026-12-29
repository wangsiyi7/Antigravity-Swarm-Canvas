<div align="center">
  <img src="./assets/logo.svg" alt="Antigravity Swarm Canvas Logo" width="76" height="76" />
  <h1>Antigravity Swarm Canvas</h1>
  <p><strong>v7.0 First-Principles 100× Engine &amp; Official <code>@[plugin:swarm]</code> 1:1 Parity — Spatial A2A Swarm Canvas &amp; 3D Spiral Galaxy Workspace (Excalidraw UX · Zero-Dep GIF89a Replay · Zero-Lag Obsidian Mirror)</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Release-v7.0-f97316?style=flat-square" alt="Release v7.0" />
    <img src="https://img.shields.io/badge/MCP_App-%3C300_KiB-38bdf8?style=flat-square" alt="MCP App < 300 KiB" />
    <img src="https://img.shields.io/badge/ETag_Delta-%3C2_ms-34d399?style=flat-square" alt="ETag Delta < 2ms" />
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-34d399?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 22" />
    <img src="https://img.shields.io/badge/Zero_Overlap-6_Layouts-fbbf24?style=flat-square" alt="Zero Overlap" />
    <img src="https://img.shields.io/badge/License-MIT-a78bfa?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="./README.md">简体中文</a> ·
    <a href="./README.en.md"><strong>English</strong></a> ·
    <a href="https://wangsiyi7.github.io/Antigravity-Swarm-Canvas/"><strong>Live Showcase</strong></a> ·
    <a href="./docs/DIY_CUSTOMIZATION.md">DIY Guide</a> ·
    <a href="./docs/ADAPTERS_SPEC.md">Multi-CLI Spec</a> ·
    <a href="./AGENTS.md">AGENTS.md</a>
  </p>
</div>

---

## v7.0 First-Principles 100× Engine &amp; Official `@[plugin:swarm]` Parity

| Pillar | v7.0 Breakthroughs &amp; Measured Gains |
| --- | --- |
| **Backend 100× Delta Engine** | **`< 2 ms`** ETag short-circuit responses; non-blocking **SWR** Language Server bridge with circuit breaker; persistent read-only SQLite + incremental FTS/FS cache; **`96 KB`** EOF tail reader for instant **`< 10 ms`** node details. |
| **Zero-Zod Frontend Protocol Bridge** | Standalone zero-dependency `web/mcp-client.js` (0 `node_modules` / zero `zod v3 & v4`) shrinks bundled `dist/app.html` from **`560 KiB`** to **`~294 KiB` (`< 300 KiB`)** (~**`2×`** lighter even with full Swarm parity &amp; GIF89a codecs), paired with Keyed DOM reconciliation &amp; offscreen viewport culling. |
| **Official `@[plugin:swarm]` 1:1 Parity** | **`O(delta)` 64B anchor** `board.jsonl` tailing; `#channel` &amp; `@prefix` sharded worker mention resolution; Narrator `view.json` overview; wall-clock `ShimmerText` live tool telemetry; `systemAttention` 4-class alert radar (`quota` / `error` / `stuck` / `needs_you`); 3D normal-lit pixel bee canvas cache; and zero-dep **`GIF89a`** animated replay export for both Swarm &amp; Canvas timelines. |
| **Obsidian Excalidraw v7.0 Zero-Lag Mirror** | `.git` `mtime`-gated workspace snapshot cache + `session-analyzer.mjs` file-fingerprint cache cutting compile latency by **`> 20×`**, plus **Native Swarm War-Room** telemetry projection (active headline, member states, `#channels`, and amber/coral alert badge). |

## Architecture

```mermaid
flowchart LR
    U["User / Antigravity Host"] --> UI["Zero-Zod Bundled UI (dist/app.html < 300 KiB)"]
    UI -->|"web/mcp-client.js (app-only)"| MCP["MCP Server (server/index.mjs)"]
    AGENT["AI Agent Model"] -->|"3 coarse-grained tools"| MCP
    MCP --> ENG["100x Delta Graph Engine (ETag < 2ms)"]
    ENG --> LS["SWR + Circuit-Breaker ConversationService RPC"]
    ENG --> DB["Persistent SQLite + Incremental FTS/FS + 96KB EOF Tail"]
    ENG --> SW["Native /swarm O(delta) Tail (board/members/plan/view)"]
    ENG --> EXC["Obsidian Excalidraw v7 Compiler (mtime/fingerprint cache)"]
    ENG --> CFG["canvas.config.json (DIY config)"]
    ENG --> ADP["Multi-CLI Adapters (Codex / Claude Code stubs)"]
    UI -.->|"official host bridge fallback"| BRIDGE["app.sendMessage / agy CLI / ls-bridge.mjs"]
```

## Key Highlights

- **6 Zero-Overlap Spatial Layouts**: Project Zones, Hive Cells, Mentions Graph, Execution Space, S1–S4 Lanes, and Domain Zones — enforced by a deterministic 2-phase anti-overlap solver, Keyed DOM reconciliation, and offscreen viewport culling.
- **Zero-Dependency 3D Spiral Galaxy Engine**: Offscreen pre-baked radial sprites, 1,356 differentially rotating disk particles, dark dust lanes, H-II star-forming knots, 5 sky skins, and 3 galactic modes (`spiral` / `horizon` / `deepfield`).
- **Excalidraw-Inspired UX**: Top-centered numbered toolbar (`1–6`), tool lock (`Q`), Undo/Redo, right-click context menu, chain wiring, persistent 5-color sticky notes (one-click convert to conversation), and `?` shortcuts modal.
- **Symmetric New Session Creation**: Full parity with Antigravity `CreateConversation` for both **Task Dispatch** and **0-Token Blank Sessions** with exact `(x, y)` spatial placement.
- **Official `@[plugin:swarm]` 1:1 Board (v7.0)**: 4-tab inspector featuring Narrator `view.json` overview, `O(delta)` 64B anchor `board.jsonl` tailing, `#channel` &amp; `@prefix` sharded worker mention resolution, wall-clock `ShimmerText` live tool telemetry, `systemAttention` 4-class radar, 3D normal-lit pixel bee canvas cache, and zero-dep **`GIF89a`** replay export for both Swarm &amp; Canvas timelines.
- **Focus-Edge &amp; GPU Fast Path**: Default 3-state edge toggle (`focus` → `all` → `manual`) with hover-node 1-hop reveal, tightened semantic auto-edge scoring, zero per-card `backdrop-filter` blur, and automatic starfield/animation pause during pan/drag/zoom.
- **Obsidian Excalidraw v7.0 Zero-Lag Mirror**: `.git` `mtime` snapshot cache + `session-analyzer.mjs` file-fingerprint cache cutting compile latency by **`> 20×`**, plus **Native Swarm War-Room** telemetry cards (headline, `working/waiting/killed`, `#channels`, and alert badges). Auto-selects dynamic layouts by archetype (`long_chain_engineering`, `swarm_orchestration`, `architecture_research`, 5-frame `global_atlas`), embeds offline SVG charts, `groupIds`, `beat`/`drawOrder` Live Draw, `EBUSY`-safe atomic writes, LZ-String compatibility, and bidirectional `>>`/`@agy!`/`@new!` Composer sync.
- **Lossless Sidebar Management**: Official `archived` toggle with dual rollback snapshots — zero deletions.
- **Official-Only Host Bridge**: Gracefully falls back to `app.sendMessage(target: "new")`, `agy -p`, and auditable `server/ls-bridge.mjs` when `ANTIGRAVITY_LS_ADDRESS` is not injected into stdio MCP processes.

## Track A · One-Line Quick Install

**Windows PowerShell:**
```powershell
irm https://raw.githubusercontent.com/wangsiyi7/Antigravity-Swarm-Canvas/main/scripts/install.ps1 | iex
```

**macOS / Linux:**
```bash
curl -fsSL https://raw.githubusercontent.com/wangsiyi7/Antigravity-Swarm-Canvas/main/scripts/install.sh | bash
```

Requires **Node.js ≥ 22**, **Git**, and **Antigravity**.

## Track B · DIY Customization & Multi-CLI Roadmap

- Copy `canvas.config.example.json` to `canvas.config.json` to customize tiers, domains, regex classification rules, semantic keywords, and default skins. See [docs/DIY_CUSTOMIZATION.md](./docs/DIY_CUSTOMIZATION.md).
- AI coding assistants can start directly from [AGENTS.md](./AGENTS.md).
- Read-only adapter scaffolds for **OpenAI Codex CLI** (`~/.codex/sessions/.../rollout-*.jsonl`) and **Anthropic Claude Code** (`~/.claude/projects/.../*.jsonl`) are ready in `server/adapters/`. See [docs/ADAPTERS_SPEC.md](./docs/ADAPTERS_SPEC.md).

## License

[MIT License](./LICENSE)
