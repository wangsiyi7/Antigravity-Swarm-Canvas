# AGENTS.md — AI Assistant & Contributor Guide

This repository implements **Antigravity Swarm Canvas** (`antigravity-swarm-canvas`), a spatial A2A Swarm Canvas MCP App for Google Antigravity, featuring an Excalidraw-inspired toolbar, a procedural 3D spiral galaxy background engine, lossless sidebar hide/restore, symmetric new-session creation, a DIY configuration layer, and multi-CLI adapter scaffolds for **OpenAI Codex CLI** and **Anthropic Claude Code**.

## Repository Map

```text
├── plugin.json                 # Antigravity plugin manifest
├── mcp_config.json             # Stdio MCP server entrypoint (${PLUGIN_ROOT}, ${PLUGIN_DATA})
├── canvas.config.example.json  # DIY template (tiers, domains, keywords, defaults, paths, adapters)
├── .env.example                # Optional environment variable overrides
├── assets/logo.svg             # Vector logo
├── dist/app.html               # Zero-dep single-file bundled MCP App UI (~294 KiB, < 600 KiB cap)
├── server/
│   ├── index.mjs               # MCP server (10 tools total: 3 model-visible, 7 app-only; ETag support)
│   ├── graph-engine.mjs        # 100x Delta graph builder (ETag < 2ms, SWR LS circuit breaker, persistent SQLite + hybrid FTS, 96KB EOF tail)
│   ├── ls-bridge.mjs           # Auditable CLI bridge for Agent terminals (injects LS env vars)
│   ├── swarm-reader.mjs        # Official @[plugin:swarm] parity reader (O(delta) 64B anchor, #channel/@prefix, view.json, systemAttention)
│   ├── session-analyzer.mjs    # Zero-dep fingerprint-cached transcript.jsonl long-chain & file co-edit analyzer
│   ├── excalidraw-compiler.mjs # Zero-dep v7.0 semantic storyboard (.git mtime cache, Native Swarm War-Room card, embedded SVGs, beats)
│   ├── excalidraw-mirror.mjs   # 5-source watcher, animate-draw streamer, script installer & cmd queue
│   └── excalidraw-scripts/     # Official ExcalidrawAutomate Live Draw script template
│   ├── config-loader.mjs       # DIY config resolver (env -> dataDir -> pluginRoot -> defaults)
│   └── adapters/
│       ├── types.mjs           # CanonicalSession / CanonicalMessage schema
│       ├── codex-stub.mjs      # Read-only OpenAI Codex CLI rollout JSONL adapter scaffold
│       └── claude-code-stub.mjs# Read-only Anthropic Claude Code branching JSONL adapter scaffold
├── web/
│   ├── index.html              # Single-file UI shell (Excalidraw toolbar, dialogs, GIF replay controls)
│   ├── styles.css              # OKLCH 3-tier design tokens, ShimmerText, offscreen culling & frosted deep-space styling
│   ├── mcp-client.js           # Zero-dependency SEP-1865 JSON-RPC postMessage MCP App client (0 Zod)
│   ├── gif-encoder.js          # Zero-dependency animated GIF89a encoder (exact/median-cut palette + delta crop)
│   ├── app.js                  # 60fps Keyed DOM canvas controller, ETag polling, undo/redo, sticky notes, GIF export
│   ├── layout.js               # 6 zero-overlap layout modes + deterministic 2-phase resolver
│   ├── starfield.js            # Zero-dep procedural 3D spiral galaxy & horizon Canvas2D engine
│   ├── bee-sprites.js          # 22x18 3D normal-lit pixel-art bee offscreen Canvas2D sprite cache
│   └── swarm-board.js          # Official-parity 4-tab Swarm Board (view.json, #channel, #seq jump, ShimmerText, GIF export)
├── scripts/
│   ├── build.mjs               # esbuild IIFE bundler -> dist/app.html
│   ├── deploy-plugin.mjs       # Deploys plugin to ~/.gemini/config/plugins/ & runs smoke test
│   ├── smoke-test.mjs          # End-to-end stdio MCP, zero-overlap, CRUD & dryRun assertions
│   ├── install.ps1             # One-line Windows installer
│   └── install.sh              # One-line macOS / Linux installer
└── docs/
    ├── index.html              # Interactive GitHub Pages showcase with live 3D spiral galaxy
    ├── DIY_CUSTOMIZATION.md    # Deep guide for themes, layouts, config & components
    └── ADAPTERS_SPEC.md        # Format comparison: Antigravity vs Codex vs Claude Code
```

## Core Commands

```bash
npm install        # Install dependencies
npm run build      # Bundle web/ into dist/app.html (must stay < 600 KiB)
npm test           # Run scripts/smoke-test.mjs (zero-overlap + CRUD + dryRun)
npm run deploy     # Copy to ~/.gemini/config/plugins/antigravity-swarm-canvas & verify
```

## Architectural Invariants

1. **Strictly 3 model-visible MCP tools**: `open_swarm_canvas`, `canvas_graph_read`, `canvas_a2a_dispatch`. Keep all UI-internal tools marked `_meta: { ui: { visibility: ["app"] } }`.
2. **Zero-overlap layout guarantee**: Every layout mode in `web/layout.js` ends with `finalizeLayout` (`resolveNodeOverlaps` + `tightenZoneBox` + `resolveZoneOverlaps`). Verify with `checkLayoutOverlaps` in `scripts/smoke-test.mjs`.
3. **Bundle size cap**: `dist/app.html` must stay under `600 KiB` (self-contained, zero external scripts/CDNs under MCP App CSP).
4. **No secret/credential scraping**: Never scan host processes or read auth tokens from disk. When `ANTIGRAVITY_LS_ADDRESS` is absent inside a stdio MCP child process, fall back to:
   - `app.sendMessage({ _meta: { "com.google.antigravity/message": { target: "new" } } })` in side-pane views;
   - `agy -p` detached CLI launch for background tasks;
   - `server/ls-bridge.mjs` run by the user/agent in an Antigravity terminal.
5. **Safe automated tests**: All `hide_sidebar`, `dispatch_steward`, and `spawn_from_nodes` tests must pass `dryRun: true`.

## Extending for Codex / Claude Code

Read `docs/ADAPTERS_SPEC.md`, implement full message parsing in `server/adapters/codex-stub.mjs` or `server/adapters/claude-code-stub.mjs`, normalize to `createCanonicalSession(...)`, and toggle via `canvas.config.json` -> `"adapters"`.
