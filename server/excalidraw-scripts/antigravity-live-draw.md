/*
 * Antigravity Live Draw — Obsidian ExcalidrawAutomate Script (v6.0)
 * Replays the current board's native elements progressively by customData.beat / drawOrder
 * with optional smooth camera follow. Zero external dependencies.
 */
//```js
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const view = ea.targetView;
if (!view || !view.excalidrawAPI) {
  new Notice("Please open an Excalidraw drawing first.");
  return;
}

const api = view.excalidrawAPI;
const allElements = (api.getSceneElementsIncludingDeleted?.() || api.getSceneElements() || []).filter((e) => !e.isDeleted);
if (allElements.length === 0) {
  new Notice("Current drawing is empty.");
  return;
}

const choice = await utils.suggester(
  ["Director Mode (180ms/beat + Camera Follow)", "Fast Replay (80ms/beat)", "Storytelling Mode (360ms/beat + Camera Follow)", "Cancel"],
  [
    { delay: 180, follow: true, label: "Director" },
    { delay: 80, follow: false, label: "Fast" },
    { delay: 360, follow: true, label: "Storytelling" },
    null,
  ],
  "Choose Antigravity Live Draw Speed"
);
if (!choice) return;

// Group elements by beat (falls back to drawOrder / creation order)
const sorted = [...allElements].sort((a, b) => {
  const ba = Number(a.customData?.beat || 999);
  const bb = Number(b.customData?.beat || 999);
  if (ba !== bb) return ba - bb;
  const da = Number(a.customData?.drawOrder || 99999);
  const db = Number(b.customData?.drawOrder || 99999);
  return da - db;
});

const beatMap = new Map();
for (const el of sorted) {
  const b = Number(el.customData?.beat || 1);
  if (!beatMap.has(b)) beatMap.set(b, []);
  beatMap.get(b).push(el);
}
const beats = Array.from(beatMap.keys()).sort((a, b) => a - b);

new Notice(`Live Draw started: ${beats.length} beats / ${sorted.length} elements...`);

// Preserve appState & clear scene temporarily
const appState = api.getAppState();
const shown = [];
api.updateScene({ elements: [], appState });
await wait(120);

for (const b of beats) {
  const group = beatMap.get(b) || [];
  // Draw containers/frames first, then edges/lines/shapes, then text inside the beat
  const chunkSize = Math.max(1, Math.min(8, Math.ceil(group.length / 3)));
  for (let i = 0; i < group.length; i += chunkSize) {
    const slice = group.slice(i, i + chunkSize);
    shown.push(...slice);
    api.updateScene({ elements: [...shown] });
    if (choice.follow && i === 0 && slice.length > 0) {
      try {
        api.scrollToContent(group, { fitToContent: true, animate: true });
      } catch { /* ignore older API versions */ }
    }
    await wait(Math.max(40, Math.round(choice.delay / 2)));
  }
  await wait(choice.delay);
}

try {
  api.scrollToContent(shown, { fitToContent: true, animate: true });
} catch { /* ignore */ }
new Notice(`Live Draw complete (${choice.label}): ${shown.length} elements rendered!`);
//```
