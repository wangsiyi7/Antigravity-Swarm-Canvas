# DIY Customization Guide

Antigravity Swarm Canvas is designed for rapid DIY hacking — from zero-code JSON configuration to custom starfield shaders, layout algorithms, and design tokens.

## 1. Zero-Code Config (`canvas.config.json`)

Copy `canvas.config.example.json` to any of the following locations (in resolution order):

1. Path set by `SWARM_CANVAS_CONFIG`
2. `<PLUGIN_DATA>/canvas.config.json`
3. `~/.gemini/config/plugins/antigravity-swarm-canvas/canvas.config.json`

### What you can customize without touching source code

| Key | Description |
| --- | --- |
| `defaults` | Default `layoutMode`, `skySkin`, `skyFlow`, `starIntensity`, `galaxyMode`, `followHostLight`, `heatmapMode`. |
| `tiers` | Custom strategic tiers (e.g. `S1`–`S4` or `P0`–`P3`) with badge labels and colors. |
| `domains` | Custom domain categories with keyword `patterns` arrays for automatic session classification. |
| `knownKeywords` | Extra repository/project/concept names used to discover semantic edges automatically. |
| `paths` | Optional overrides for local fallback catalog JSON, sidebar snapshot backup, or `agy` binary path. |
| `adapters` | Enable/disable multi-CLI source adapters (`antigravity`, `codex`, `claudeCode`). |

## 2. Adding a Custom Cosmic Sky Skin

Open `web/starfield.js` and add a new entry to `SKINS`:

```js
emerald_nova: {
  voidTop: '#010605',
  voidMid: '#030d0b',
  voidBot: '#051512',
  coreRgb: '236, 253, 245',
  bulgeRgb: '16, 185, 129',
  warmRgb: '52, 211, 153',
  coolRgb: '56, 189, 248',
  outerRgb: '167, 243, 208',
  h2Rgb: '244, 114, 182',
  h2AltRgb: '129, 140, 248',
  dustRgb: '4, 18, 16',
  starColors: ['#ecfdf5', '#a7f3d0', '#bae6fd', '#ffffff', '#6ee7b7'],
  flareColor: '#ecfdf5',
  orbitColor: 'rgba(52, 211, 153, 0.085)',
  constellationColor: 'rgba(110, 231, 183, 0.1)',
  meteorColor: '#34d399',
  aurora: false,
}
```

Then:
1. Add the skin key to `VALID_SKY_SKINS` in `server/graph-engine.mjs` and `SKY_SKIN_ENUM` in `server/index.mjs`.
2. Add a matching `:root[data-sky="emerald_nova"]` OKLCH accent block in `web/styles.css`.
3. Add a preview button in `#sky-popover` inside `web/index.html`.
4. Run `npm run build && npm run deploy`.

## 3. Adding a Custom Layout Mode

Open `web/layout.js` and implement a branch in `computeLayout(...)` that populates `nodePos` (`Map<id, {x, y}>`) and `zoneBoxes`. Finish by calling:

```js
return finalizeLayout(zoneBoxes, nodePos, { nodeGapX: 18, nodeGapY: 16, zoneGap: 48 });
```

This automatically guarantees zero node overlaps and zero zone overlaps across arbitrary saved positions.

## 4. Customizing Theme Tokens (OKLCH)

All surface, text, border, and accent tokens live in `@layer tokens` at the top of `web/styles.css`. Adjust `--p-bg-*`, `--p-ink-*`, `--p-accent`, `--c-zone-bg`, and `--c-node-bg` while preserving `>= 4.5:1` contrast and avoiding `transition: all`.

## 5. Fast UI Iteration Without Full Rebuilds

Run `npm run build`, then set `SWARM_CANVAS_HTML` in your MCP environment to point directly at your working copy's `dist/app.html` so reopening the view reflects every rebuild instantly.
