<div align="center">
  <img src="./assets/logo.svg" alt="Antigravity Swarm Canvas Logo" width="76" height="76" />
  <h1>Antigravity Swarm Canvas</h1>
  <p><strong>Spatial A2A Swarm Canvas &amp; 3D Spiral Galaxy Workspace for Antigravity (Excalidraw UX · Native Swarm Board · DIY Ready · Multi-CLI Scaffolds)</strong></p>

  <p>
    <img src="https://img.shields.io/badge/MCP_App-ui%3A%2F%2F-38bdf8?style=flat-square" alt="MCP App" />
    <img src="https://img.shields.io/badge/Node.js-%E2%89%A522-34d399?style=flat-square&logo=node.js&logoColor=white" alt="Node >= 22" />
    <img src="https://img.shields.io/badge/Zero_Overlap-6_Layouts-fbbf24?style=flat-square" alt="Zero Overlap" />
    <img src="https://img.shields.io/badge/3D_Galaxy-Canvas2D-f97316?style=flat-square" alt="3D Galaxy" />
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

## Architecture

```mermaid
flowchart LR
    U["User / Antigravity Host"] --> UI["Bundled MCP App UI (dist/app.html)"]
    UI -->|"tools/call (app-only)"| MCP["MCP Server (server/index.mjs)"]
    AGENT["AI Agent Model"] -->|"3 coarse-grained tools"| MCP
    MCP --> ENG["Graph Engine (graph-engine.mjs)"]
    ENG --> LS["Official ConversationService RPC"]
    ENG --> DB["conversation_summaries.db (read-only SQLite)"]
    ENG --> SW["Native /swarm dir (board/members/plan)"]
    ENG --> CFG["canvas.config.json (DIY config)"]
    ENG --> ADP["Multi-CLI Adapters (Codex / Claude Code stubs)"]
    UI -.->|"official host bridge fallback"| BRIDGE["app.sendMessage / agy CLI / ls-bridge.mjs"]
```

## Key Highlights

- **6 Zero-Overlap Spatial Layouts**: Project Zones, Hive Cells, Mentions Graph, Execution Space, S1–S4 Lanes, and Domain Zones — enforced by a deterministic 2-phase anti-overlap solver.
- **Zero-Dependency 3D Spiral Galaxy Engine**: Offscreen pre-baked radial sprites, 1,356 differentially rotating disk particles, dark dust lanes, H-II star-forming knots, 5 sky skins, and 3 galactic modes (`spiral` / `horizon` / `deepfield`).
- **Excalidraw-Inspired UX**: Top-centered numbered toolbar (`1–6`), tool lock (`Q`), Undo/Redo, right-click context menu, chain wiring, persistent 5-color sticky notes (one-click convert to conversation), and `?` shortcuts modal.
- **Symmetric New Session Creation**: Full parity with Antigravity `CreateConversation` for both **Task Dispatch** and **0-Token Blank Sessions** with exact `(x, y)` spatial placement.
- **Native `/swarm` Board**: 4-tab inspector with pixel-art bee sprites, Hive + Mentions `#seq` timeline replay, board filters, and member roster.
- **Focus-Edge & GPU Fast Path (v5.0)**: Default 3-state edge toggle (`focus` → `all` → `manual`) with hover-node 1-hop reveal, tightened semantic auto-edge scoring (generic stopwords down-weighted, capped cleanly), zero per-card `backdrop-filter` blur, and automatic starfield/animation pause during pan/drag/zoom.
- **Obsidian Excalidraw v6.0 Semantic Storyboard & Live Draw**: Deep `transcript.jsonl` long-chain analyzer (`server/session-analyzer.mjs`) auto-selects dynamic layouts by archetype (`long_chain_engineering` serpentine turn river + file co-edit islands + error→fix octagon loops, `swarm_orchestration` hex constellation, `architecture_research` mind-map, or 5-frame `global_atlas`). Embeds offline SVG charts, `groupIds`, `beat`/`drawOrder` live animation (`animate-draw` + Obsidian `Antigravity Live Draw.md` script), `EBUSY`-safe atomic writes, LZ-String compatibility, and bidirectional `>>`/`@agy!`/`@new!` Composer sync.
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
