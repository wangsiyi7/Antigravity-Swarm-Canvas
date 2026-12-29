import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from './mcp-client.js';
import {
  NODE_W,
  NODE_H,
  computeLayout,
} from './layout.js';
import { createStarfield } from './starfield.js';
import { renderBeeBadgeHtml, getBeeCanvas } from './bee-sprites.js';
import { encodeAnimatedGif, triggerGifDownload } from './gif-encoder.js';
import { createSwarmBoardController } from './swarm-board.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const EDGE_SVG_OFFSET = 4000;
const SNAP_THRESHOLD = 8;
const MAX_AUTO_PACKETS = 6;
const MAX_UNDO = 25;

const app = new App({ name: 'antigravity-swarm-canvas', version: '2.0.0' }, {});
const $ = (id) => document.getElementById(id);

let starfield = null;
let swarmBoard = null;

const state = {
  graph: null,
  graphEtag: '',
  layoutMode: 'project_zones',
  skySkin: 'nebulapkm_void',
  skyFlow: 'normal',
  starIntensity: 'rich',
  galaxyMode: 'spiral',
  followHostLight: false,
  heatmapMode: false,
  toolMode: 'move',
  toolLocked: false,
  spawnMode: 'task',
  spawnPlacement: null,
  spawnFromNoteId: '',
  spaceHeld: false,
  showArchived: false,
  edgeDisplayMode: 'focus', // 'focus' | 'all' | 'manual'
  hoverNodeId: null,
  wheelEndTimer: null,
  showFlowPackets: true,
  focusEgo: false,
  searchQuery: '',
  selectedIds: new Set(),
  activeNodeId: null,
  activeDetail: null,
  inspTab: 'stream',
  activeEdgeId: null,

  camera: { x: 40, y: 40, scale: 0.72 },
  camTarget: { x: 40, y: 40, scale: 0.72 },
  camVel: { vx: 0, vy: 0 },
  camRafId: 0,

  computed: { nodePos: new Map(), zoneBoxes: [] },
  visibleNodes: [],
  visibleEdges: [],
  nodeEls: new Map(),
  zoneEls: new Map(),
  noteEls: new Map(),
  edgePool: new Map(),
  nodeToEdgeIds: new Map(),

  undoStack: [],
  redoStack: [],
  stickyNotes: [],
  pendingEdgeDraft: null,
  drag: null,
  minimapDragging: false,
  saveTimer: null,
  pendingSave: { nodePositions: {}, zonePositions: {} },
  fittedOnce: false,

  cmdItems: [],
  cmdIdx: 0,

  stewardTask: 'auto_wire',
  hudPollTimer: null,

  replayIdx: null,
  replayPlaying: false,
  replaySpeed: 1,
  replayTimer: null,
  replayOrder: [],
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg, tone = 'ok', { duration = 4200, actionLabel = '', onAction = null } = {}) {
  const el = $('toast');
  const msgEl = $('toast-msg');
  const actBtn = $('toast-action');
  const prog = $('toast-progress');
  if (!el || !msgEl) return;

  msgEl.textContent = msg;
  el.className = `toast is-${tone}`;
  el.style.setProperty('--toast-dur', `${duration}ms`);

  if (actionLabel && typeof onAction === 'function') {
    actBtn.textContent = actionLabel;
    actBtn.hidden = false;
    actBtn.onclick = () => { el.hidden = true; onAction(); };
  } else {
    actBtn.hidden = true;
    actBtn.onclick = null;
  }

  prog.classList.remove('is-running');
  el.hidden = false;
  void el.offsetWidth;
  prog.classList.add('is-running');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { el.hidden = true; }, duration);
}

function formatShortTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(5, 10);
  const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
  if (diffMin >= 0 && diffMin < 2) return '刚刚';
  if (diffMin > 0 && diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr > 0 && diffHr < 24) return `${diffHr}h`;
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getEdgeMeta(type) {
  const list = state.graph?.edgeTypes || [];
  return list.find((e) => e.key === type) || { key: type, label: type, color: '#64748b', dash: '4 4' };
}

function bezierPath(x1, y1, x2, y2) {
  const dx = Math.max(58, Math.min(220, Math.abs(x2 - x1) * 0.46));
  const cx1 = x1 + (x2 >= x1 ? dx : dx * 0.65);
  const cx2 = x2 - (x2 >= x1 ? dx : dx * 0.65);
  return `M ${x1 + EDGE_SVG_OFFSET} ${y1 + EDGE_SVG_OFFSET} C ${cx1 + EDGE_SVG_OFFSET} ${y1 + EDGE_SVG_OFFSET}, ${cx2 + EDGE_SVG_OFFSET} ${y2 + EDGE_SVG_OFFSET}, ${x2 + EDGE_SVG_OFFSET} ${y2 + EDGE_SVG_OFFSET}`;
}

// ---------------------------------------------------------------------------
// Sky Skins & Sliding Indicators
// ---------------------------------------------------------------------------

function applySkyPrefs({ skySkin, skyFlow, starIntensity, galaxyMode, followHostLight, heatmapMode }, persist = false) {
  if (skySkin) {
    state.skySkin = skySkin;
    document.documentElement.dataset.sky = skySkin;
    starfield?.setSkin(skySkin);
    document.querySelectorAll('.sky-card').forEach((c) => c.classList.toggle('is-active', c.dataset.sky === skySkin));
  }
  if (skyFlow) {
    state.skyFlow = skyFlow;
    starfield?.setFlow(skyFlow);
    document.querySelectorAll('[data-flow]').forEach((b) => b.classList.toggle('is-on', b.dataset.flow === skyFlow));
  }
  if (starIntensity) {
    state.starIntensity = starIntensity;
    starfield?.setIntensity(starIntensity);
    document.querySelectorAll('[data-intensity]').forEach((b) => b.classList.toggle('is-on', b.dataset.intensity === starIntensity));
  }
  if (galaxyMode) {
    state.galaxyMode = galaxyMode;
    starfield?.setGalaxyMode(galaxyMode);
    document.querySelectorAll('[data-galaxy]').forEach((b) => b.classList.toggle('is-on', b.dataset.galaxy === galaxyMode));
  }
  if (typeof followHostLight === 'boolean') {
    state.followHostLight = followHostLight;
    const chkLight = $('chk-follow-light');
    if (chkLight) chkLight.checked = followHostLight;
    applyThemeContext(app.getHostContext?.());
  }
  if (typeof heatmapMode === 'boolean') {
    state.heatmapMode = heatmapMode;
    $('chk-heatmap').checked = heatmapMode;
    applyHeatmapClasses();
  }
  if (persist) {
    app.callServerTool({
      name: 'app_save_layout',
      arguments: {
        skySkin: state.skySkin,
        skyFlow: state.skyFlow,
        starIntensity: state.starIntensity,
        galaxyMode: state.galaxyMode,
        followHostLight: state.followHostLight,
        heatmapMode: state.heatmapMode,
      },
    }).catch(() => {});
  }
}

function applyHeatmapClasses() {
  const byId = new Map((state.graph?.nodes || []).map((n) => [n.id, n]));
  for (const [id, el] of state.nodeEls.entries()) {
    el.classList.remove('heat-XL', 'heat-H', 'heat-M');
    if (!state.heatmapMode) continue;
    const n = byId.get(id);
    if (n && ['XL', 'H', 'M'].includes(n.costTier)) el.classList.add(`heat-${n.costTier}`);
  }
}

function positionModeIndicator() {
  const ind = $('mode-indicator');
  const active = document.querySelector('.mode-segment .seg-btn.is-active');
  if (!ind || !active) return;
  ind.style.width = `${active.offsetWidth}px`;
  ind.style.transform = `translateX(${active.offsetLeft - 3}px)`;
}

function positionDockIndicator() {
  const ind = $('dock-indicator');
  const active = document.querySelector('#tool-dock .dock-btn.is-active');
  if (!ind || !active) return;
  ind.style.width = `${active.offsetWidth}px`;
  ind.style.transform = `translateX(${active.offsetLeft}px)`;
}

function positionInspTabIndicator() {
  const ind = $('insp-tab-indicator');
  const idx = ['stream', 'overview', 'relations', 'artifacts'].indexOf(state.inspTab);
  if (!ind || idx < 0) return;
  ind.style.transform = `translateX(${idx * 100}%)`;
}

// ---------------------------------------------------------------------------
// Spring Camera + Inertial Pan + Starfield Parallax Sync
// ---------------------------------------------------------------------------

function applyCameraDom() {
  const world = $('world');
  const vp = $('viewport');
  if (!world || !vp) return;
  const { x, y, scale } = state.camera;
  world.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;

  const sm = Math.max(12, Math.min(48, 26 * scale));
  vp.style.setProperty('--cam-x', `${x.toFixed(1)}px`);
  vp.style.setProperty('--cam-y', `${y.toFixed(1)}px`);
  vp.style.setProperty('--grid-sm', `${sm.toFixed(2)}px`);
  vp.style.setProperty('--grid-lg', `${(sm * 5).toFixed(2)}px`);

  starfield?.setCamera(x, y, scale);

  const zr = $('zoom-readout');
  if (zr) zr.textContent = `${Math.round(scale * 100)}%`;
  const mc = $('minimap-coords');
  if (mc) mc.textContent = `${Math.round((-x) / scale)}, ${Math.round((-y) / scale)} · ${Math.round(scale * 100)}%`;
  updateMinimapViewportRect();
}

function ensureCameraLoop() {
  if (state.camRafId) return;
  const tick = () => {
    const c = state.camera;
    const t = state.camTarget;
    const v = state.camVel;
    let keep = false;
    if (Math.abs(v.vx) > 0.15 || Math.abs(v.vy) > 0.15) {
      t.x += v.vx; t.y += v.vy;
      v.vx *= 0.88; v.vy *= 0.88;
      keep = true;
    } else {
      v.vx = 0; v.vy = 0;
    }
    const dx = t.x - c.x;
    const dy = t.y - c.y;
    const ds = t.scale - c.scale;
    if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2 || Math.abs(ds) > 0.0005) {
      c.x += dx * 0.24; c.y += dy * 0.24; c.scale += ds * 0.24;
      keep = true;
    } else {
      c.x = t.x; c.y = t.y; c.scale = t.scale;
    }
    applyCameraDom();
    if (keep) {
      state.camRafId = requestAnimationFrame(tick);
    } else {
      state.camRafId = 0;
      updateOffscreenCulling();
    }
  };
  state.camRafId = requestAnimationFrame(tick);
}

function setCameraImmediate(x, y, scale) {
  state.camVel.vx = 0; state.camVel.vy = 0;
  state.camera.x = x; state.camera.y = y; state.camera.scale = scale;
  state.camTarget.x = x; state.camTarget.y = y; state.camTarget.scale = scale;
  applyCameraDom();
}

function animateCameraTo(x, y, scale) {
  state.camVel.vx = 0; state.camVel.vy = 0;
  state.camTarget.x = x; state.camTarget.y = y;
  state.camTarget.scale = Math.max(0.2, Math.min(2.2, scale));
  ensureCameraLoop();
}

function screenToWorld(clientX, clientY) {
  const rect = $('viewport').getBoundingClientRect();
  return {
    x: (clientX - rect.left - state.camera.x) / state.camera.scale,
    y: (clientY - rect.top - state.camera.y) / state.camera.scale,
  };
}

function getWorldBounds() {
  const boxes = state.computed.zoneBoxes;
  const posList = Array.from(state.computed.nodePos.values());
  if (!boxes.length && !posList.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
  }
  for (const p of posList) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + NODE_W); maxY = Math.max(maxY, p.y + NODE_H);
  }
  return { minX, minY, maxX, maxY, w: Math.max(300, maxX - minX), h: Math.max(240, maxY - minY) };
}

function fitToView(padding = 60, immediate = false) {
  const bounds = getWorldBounds();
  if (!bounds) return;
  const rect = $('viewport').getBoundingClientRect();
  const scale = Math.max(0.22, Math.min(1.12, Math.min((rect.width - padding * 2) / bounds.w, (rect.height - padding * 2) / bounds.h)));
  const x = Math.round((rect.width - bounds.w * scale) / 2 - bounds.minX * scale);
  const y = Math.round((rect.height - bounds.h * scale) / 2 - bounds.minY * scale);
  if (immediate) {
    setCameraImmediate(x, y, scale);
    updateOffscreenCulling();
  } else {
    animateCameraTo(x, y, scale);
  }
}

function panToNode(nodeId, targetScale) {
  const p = state.computed.nodePos.get(nodeId);
  if (!p) return;
  const rect = $('viewport').getBoundingClientRect();
  const scale = Math.max(0.25, Math.min(2.0, targetScale || Math.max(state.camTarget.scale, 0.92)));
  animateCameraTo(Math.round(rect.width / 2 - (p.x + NODE_W / 2) * scale), Math.round(rect.height / 2 - (p.y + NODE_H / 2) * scale), scale);
}

function panToZone(zoneId) {
  const zb = state.computed.zoneBoxes.find((z) => z.id === zoneId);
  if (!zb) return;
  const rect = $('viewport').getBoundingClientRect();
  const scale = Math.max(0.32, Math.min(1.05, Math.min((rect.width - 140) / Math.max(260, zb.w), (rect.height - 140) / Math.max(200, zb.h))));
  animateCameraTo(Math.round(rect.width / 2 - (zb.x + zb.w / 2) * scale), Math.round(rect.height / 2 - (zb.y + zb.h / 2) * scale), scale);
}

// ---------------------------------------------------------------------------
// Direct Conversation Jump
// ---------------------------------------------------------------------------

async function jumpToConversation(nodeId) {
  const n = (state.graph?.nodes || []).find((x) => x.id === nodeId);
  if (!n) return;
  if (!state.showArchived && n.archived) {
    state.showArchived = true;
    $('btn-toggle-archived').classList.add('is-on');
    renderZonesAndNodes();
  }
  state.inspTab = 'stream';
  document.querySelectorAll('.insp-tab').forEach((t) => {
    const active = t.dataset.inspTab === 'stream';
    t.classList.toggle('is-active', active);
    t.setAttribute('aria-selected', String(active));
  });
  positionInspTabIndicator();
  panToNode(nodeId, 0.95);
  await openInspector(nodeId);
  triggerClassPulse(state.nodeEls.get(nodeId), 'is-dropped', 520);

  const caps = app.getHostCapabilities();
  if (caps?.message) {
    showToast(`已打开「${n.title}」对话流`, 'ok', {
      duration: 5000,
      actionLabel: '↗ 发原生跳转',
      onAction: () => sendNativeJumpAnchor(n),
    });
  } else {
    await copyTextWithFallback(n.deepLink, `已复制直达深链：${n.shortId}`);
  }
}

async function sendNativeJumpAnchor(node) {
  try {
    await app.sendMessage({
      content: [{
        type: 'text',
        text: `请打开或参考此对话：[↗ ${node.title}](conversation://${node.id})`,
      }],
    });
    showToast('已在当前对话发送原生直达链接，点击即可跳转', 'ok');
  } catch (err) {
    await copyTextWithFallback(node.deepLink, `会话深链 ${node.shortId}`);
  }
}

// ---------------------------------------------------------------------------
// Tool Mode, Undo & Alignment
// ---------------------------------------------------------------------------

function setToolMode(mode) {
  if (!['hand', 'move', 'box', 'create', 'wire', 'note'].includes(mode)) return;
  state.toolMode = mode;
  document.querySelectorAll('#tool-dock .dock-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.tool === mode));
  const vp = $('viewport');
  vp.classList.toggle('is-hand-mode', mode === 'hand' && !state.spaceHeld);
  vp.classList.toggle('is-box-mode', mode === 'box' && !state.spaceHeld);
  vp.classList.toggle('is-wire-mode', mode === 'wire' && !state.spaceHeld);
  vp.classList.toggle('is-create-mode', mode === 'create' && !state.spaceHeld);
  vp.classList.toggle('is-note-mode', mode === 'note' && !state.spaceHeld);
  positionDockIndicator();
}

function toggleToolLock() {
  state.toolLocked = !state.toolLocked;
  const btn = $('btn-tool-lock');
  if (btn) {
    btn.classList.toggle('is-on', state.toolLocked);
    btn.setAttribute('aria-pressed', String(state.toolLocked));
  }
  showToast(state.toolLocked ? '已锁定当前工具（使用后不自动切回选择）' : '已解除工具锁定', 'ok', { duration: 1800 });
}

function updateUndoRedoButtons() {
  const u = $('btn-undo'); if (u) u.disabled = state.undoStack.length === 0;
  const r = $('btn-redo'); if (r) r.disabled = state.redoStack.length === 0;
}

function captureCurrentCoords(nodeIds, zoneIds = []) {
  const nodes = {};
  for (const id of nodeIds) { const p = state.computed.nodePos.get(id); if (p) nodes[id] = { x: p.x, y: p.y }; }
  const zones = {};
  for (const zid of zoneIds) { const z = state.computed.zoneBoxes.find((b) => b.id === zid); if (z) zones[zid] = { x: z.x, y: z.y }; }
  return { nodes, zones };
}

function applySnapshotCoords(snap) {
  const movedIds = new Set();
  for (const [id, pos] of Object.entries(snap.nodes || {})) {
    state.computed.nodePos.set(id, { ...pos });
    state.graph.layout.nodePositions[id] = { ...pos };
    state.pendingSave.nodePositions[id] = { ...pos };
    const el = state.nodeEls.get(id);
    if (el) { el.style.left = `${pos.x}px`; el.style.top = `${pos.y}px`; triggerClassPulse(el, 'is-settling', 300); }
    movedIds.add(id);
  }
  for (const [zid, pos] of Object.entries(snap.zones || {})) {
    const zb = state.computed.zoneBoxes.find((b) => b.id === zid);
    if (zb) { zb.x = pos.x; zb.y = pos.y; }
    state.graph.layout.zonePositions[zid] = { ...pos };
    state.pendingSave.zonePositions[zid] = { ...pos };
    const zel = state.zoneEls.get(zid);
    if (zel) { zel.style.left = `${pos.x}px`; zel.style.top = `${pos.y}px`; }
  }
  updateEdgesForNodes(movedIds);
  renderMinimap();
  scheduleSaveLayout();
}

function pushUndoSnapshot(nodeIds, zoneIds = []) {
  const snap = captureCurrentCoords(nodeIds, zoneIds);
  if (!Object.keys(snap.nodes).length && !Object.keys(snap.zones).length) return;
  state.undoStack.push(snap);
  if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
  state.redoStack = [];
  updateUndoRedoButtons();
}

function performUndo() {
  const snap = state.undoStack.pop();
  if (!snap || !state.graph?.layout) { updateUndoRedoButtons(); return; }
  const curSnap = captureCurrentCoords(Object.keys(snap.nodes || {}), Object.keys(snap.zones || {}));
  state.redoStack.push(curSnap);
  if (state.redoStack.length > MAX_UNDO) state.redoStack.shift();
  applySnapshotCoords(snap);
  updateUndoRedoButtons();
  showToast('已撤销上次移动', 'ok', { duration: 2200 });
}

function performRedo() {
  const snap = state.redoStack.pop();
  if (!snap || !state.graph?.layout) { updateUndoRedoButtons(); return; }
  const curSnap = captureCurrentCoords(Object.keys(snap.nodes || {}), Object.keys(snap.zones || {}));
  state.undoStack.push(curSnap);
  if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
  applySnapshotCoords(snap);
  updateUndoRedoButtons();
  showToast('已重做移动', 'ok', { duration: 2200 });
}

async function chainWireSelectedNodes() {
  const ids = Array.from(state.selectedIds).filter((id) => state.computed.nodePos.has(id));
  if (ids.length < 2) return;
  ids.sort((a, b) => {
    const pa = state.computed.nodePos.get(a);
    const pb = state.computed.nodePos.get(b);
    return (pa.x - pb.x) || (pa.y - pb.y);
  });
  let created = 0;
  for (let i = 0; i < ids.length - 1; i++) {
    const res = await app.callServerTool({
      name: 'app_manage_edge',
      arguments: { action: 'upsert', source: ids[i], target: ids[i + 1], type: 'feeds_context', label: '串联引用' },
    }).catch(() => null);
    if (res?.structuredContent?.ok) created += 1;
  }
  await refreshGraph(false, true);
  showToast(`已按空间顺序串联 ${created} 条引用连线`, 'ok');
}

function alignSelectedNodes() {
  const ids = Array.from(state.selectedIds).filter((id) => state.computed.nodePos.has(id));
  if (ids.length < 2) return;
  pushUndoSnapshot(ids);
  const items = ids.map((id) => ({ id, p: state.computed.nodePos.get(id) }));
  const xs = items.map((i) => i.p.x);
  const ys = items.map((i) => i.p.y);
  const horizontal = (Math.max(...xs) - Math.min(...xs)) >= (Math.max(...ys) - Math.min(...ys));
  if (horizontal) {
    items.sort((a, b) => a.p.x - b.p.x);
    const baseY = Math.round(ys.reduce((a, b) => a + b, 0) / ys.length);
    const startX = Math.min(...xs);
    items.forEach((it, i) => {
      const next = { x: Math.round(startX + i * (NODE_W + 32)), y: baseY };
      state.computed.nodePos.set(it.id, next);
      state.graph.layout.nodePositions[it.id] = next;
      state.pendingSave.nodePositions[it.id] = next;
      const el = state.nodeEls.get(it.id);
      if (el) { el.style.left = `${next.x}px`; el.style.top = `${next.y}px`; triggerClassPulse(el, 'is-dropped', 480); }
    });
  } else {
    items.sort((a, b) => a.p.y - b.p.y);
    const baseX = Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);
    const startY = Math.min(...ys);
    items.forEach((it, i) => {
      const next = { x: baseX, y: Math.round(startY + i * (NODE_H + 24)) };
      state.computed.nodePos.set(it.id, next);
      state.graph.layout.nodePositions[it.id] = next;
      state.pendingSave.nodePositions[it.id] = next;
      const el = state.nodeEls.get(it.id);
      if (el) { el.style.left = `${next.x}px`; el.style.top = `${next.y}px`; triggerClassPulse(el, 'is-dropped', 480); }
    });
  }
  updateEdgesForNodes(new Set(ids));
  renderMinimap();
  scheduleSaveLayout();
  showToast(`已对齐 ${ids.length} 个节点（${horizontal ? '横向' : '纵向'}）`, 'ok', { actionLabel: '撤销', onAction: performUndo });
}

function triggerClassPulse(el, cls, ms) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), ms);
}

function computeSnapAndShowGuides(dragId, rawX, rawY) {
  const guideH = $('guide-h');
  const guideV = $('guide-v');
  let snappedX = rawX, snappedY = rawY;
  let bestDx = SNAP_THRESHOLD + 1, bestDy = SNAP_THRESHOLD + 1;
  let matchX = null, matchY = null;
  const dragCX = rawX + NODE_W / 2;
  const dragCY = rawY + NODE_H / 2;
  for (const [id, p] of state.computed.nodePos.entries()) {
    if (id === dragId || !state.nodeEls.has(id)) continue;
    const dLeft = Math.abs(rawX - p.x);
    if (dLeft < bestDx) { bestDx = dLeft; snappedX = p.x; matchX = p.x; }
    const dCX = Math.abs(dragCX - (p.x + NODE_W / 2));
    if (dCX < bestDx) { bestDx = dCX; snappedX = p.x; matchX = p.x + NODE_W / 2; }
    const dTop = Math.abs(rawY - p.y);
    if (dTop < bestDy) { bestDy = dTop; snappedY = p.y; matchY = p.y; }
    const dCY = Math.abs(dragCY - (p.y + NODE_H / 2));
    if (dCY < bestDy) { bestDy = dCY; snappedY = p.y; matchY = p.y + NODE_H / 2; }
  }
  if (matchX !== null) {
    const gx = matchX + EDGE_SVG_OFFSET;
    guideV.setAttribute('x1', gx); guideV.setAttribute('x2', gx);
    guideV.setAttribute('y1', EDGE_SVG_OFFSET - 1500); guideV.setAttribute('y2', EDGE_SVG_OFFSET + 4500);
    guideV.hidden = false;
  } else guideV.hidden = true;
  if (matchY !== null) {
    const gy = matchY + EDGE_SVG_OFFSET;
    guideH.setAttribute('y1', gy); guideH.setAttribute('y2', gy);
    guideH.setAttribute('x1', EDGE_SVG_OFFSET - 1500); guideH.setAttribute('x2', EDGE_SVG_OFFSET + 4500);
    guideH.hidden = false;
  } else guideH.hidden = true;
  return { x: snappedX, y: snappedY };
}

function hideSnapGuides() { $('guide-h').hidden = true; $('guide-v').hidden = true; }

// ---------------------------------------------------------------------------
// Graph Render & Retained SVG Edge Pool
// ---------------------------------------------------------------------------

function computeVisibleGraph() {
  const g = state.graph;
  if (!g) { state.visibleNodes = []; state.visibleEdges = []; return; }
  const q = state.searchQuery.trim().toLowerCase();
  const nodes = (g.nodes || []).filter((n) => {
    if (!state.showArchived && n.archived && n.execSpace !== 'running') return false;
    if (!q) return true;
    return `${n.title} ${n.summary} ${n.shortId} ${n.projectName} ${n.domain} ${n.tier} ${n.costTier} ${(n.keywords || []).join(' ')}`
      .toLowerCase().includes(q);
  });
  const visSet = new Set(nodes.map((n) => n.id));
  const edges = (g.edges || []).filter((e) => {
    if (e.origin === 'auto' && state.edgeDisplayMode === 'manual') return false;
    return visSet.has(e.source) && visSet.has(e.target);
  });
  state.visibleNodes = nodes;
  state.visibleEdges = edges;
  state.replayOrder = [...nodes].sort((a, b) => String(a.updateTime || '').localeCompare(String(b.updateTime || ''))).map((n) => n.id);
  const rpSlider = $('cv-rp-slider');
  if (rpSlider) {
    rpSlider.max = String(state.replayOrder.length);
    if (state.replayIdx === null) rpSlider.value = String(state.replayOrder.length);
  }
}

function getFocusAnchors() {
  const arr = Array.from(state.selectedIds);
  if (state.activeNodeId && !arr.includes(state.activeNodeId)) arr.push(state.activeNodeId);
  if (state.hoverNodeId && !arr.includes(state.hoverNodeId)) arr.push(state.hoverNodeId);
  return arr;
}

function setInteracting(active) {
  const vp = $('viewport');
  if (vp) vp.classList.toggle('is-interacting', Boolean(active));
  starfield?.setInteracting?.(Boolean(active));
}

function getNeighborSet(anchorIds) {
  const out = new Set(anchorIds);
  for (const e of state.visibleEdges) {
    if (anchorIds.includes(e.source)) out.add(e.target);
    if (anchorIds.includes(e.target)) out.add(e.source);
  }
  return out;
}

function updateHeaderStats() {
  const g = state.graph;
  if (!g) return;
  const st = g.stats || {};
  $('stats-pill').textContent = `${st.zoneCount ?? 0}星域 · ${st.nodeCount ?? 0}节点 · ${st.totalDiskMB ?? 0}MB`;
  const ns = g.nativeSwarms || [];
  const nsCnt = $('native-swarm-count');
  if (nsCnt) nsCnt.textContent = String(ns.length);
  swarmBoard?.setSwarms(ns);

  const ec = g.quotaOverview?.execCounts || {};
  const pulseBtn = $('swarm-pulse-btn');
  const sp = $('source-pill');
  const running = ec.running || 0;
  const canHostMessage = Boolean(app.getHostCapabilities?.()?.message);
  if (running > 0) sp.textContent = `${running} 运行中`;
  else if (g.lsAvailable) sp.textContent = 'LS 实时';
  else if (canHostMessage) sp.textContent = '宿主联动';
  else sp.textContent = '全局模式';
  pulseBtn.classList.toggle('is-live', running > 0 || g.lsAvailable || canHostMessage);

  const sb = g.sidebarStatus || {};
  const ctlBtn = $('btn-sidebar-ctl');
  const ctlLbl = $('sidebar-ctl-label');
  if (sb.activeInSidebar <= 5 && sb.hasRestoreSnapshot) {
    ctlBtn.classList.add('is-hidden-state');
    ctlLbl.textContent = `还原左侧 (${sb.snapshotCount})`;
  } else {
    ctlBtn.classList.remove('is-hidden-state');
    ctlLbl.textContent = `隐藏左侧 (${sb.activeInSidebar ?? 0})`;
  }

  document.querySelectorAll('.mode-segment .seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.mode === state.layoutMode));
  positionModeIndicator();
  if (!$('exec-hud').hidden) renderExecHud();
}

function updateA2aBar() {
  const bar = $('a2a-bar');
  const cnt = state.selectedIds.size;
  $('btn-align-selected').disabled = cnt < 2;
  if (cnt === 0) { bar.hidden = true; return; }
  bar.hidden = false;
  $('a2a-count').textContent = `已选 ${cnt}`;
  $('btn-a2a-connect').hidden = cnt !== 2;
  $('btn-a2a-align').hidden = cnt < 2;
  const ch = $('btn-a2a-chain'); if (ch) ch.hidden = cnt < 2;
}

function updateOffscreenCulling() {
  if (state.nodeEls.size <= 80) {
    for (const el of state.nodeEls.values()) {
      el.classList.remove('is-offscreen');
    }
    return;
  }
  const vp = $('viewport');
  if (!vp) return;
  const rect = vp.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const scale = state.camera.scale || 1;
  const pad = 420;
  const minX = (-state.camera.x) / scale - pad;
  const minY = (-state.camera.y) / scale - pad;
  const maxX = (rect.width - state.camera.x) / scale + pad;
  const maxY = (rect.height - state.camera.y) / scale + pad;
  for (const [id, el] of state.nodeEls.entries()) {
    const p = state.computed.nodePos.get(id);
    if (!p) continue;
    const off = (p.x + NODE_W < minX) || (p.x > maxX) || (p.y + NODE_H < minY) || (p.y > maxY);
    el.classList.toggle('is-offscreen', off);
  }
}

function renderZonesAndNodes() {
  const zonesLayer = $('zones-layer');
  const nodesLayer = $('nodes-layer');
  const emptyEl = $('canvas-empty');
  computeVisibleGraph();
  if (!state.graph || state.visibleNodes.length === 0) {
    zonesLayer.innerHTML = ''; state.zoneEls.clear();
    nodesLayer.innerHTML = ''; state.nodeEls.clear();
    clearEdgePool();
    emptyEl.hidden = false;
    emptyEl.textContent = state.graph ? '没有匹配的对话节点，试试清空搜索词或开启「含归档」。' : '正在加载图谱…';
    renderMinimap();
    return;
  }
  emptyEl.hidden = true;

  const layout = computeLayout({
    nodes: state.visibleNodes,
    edges: state.visibleEdges,
    zones: state.graph.zones,
    domains: state.graph.domains,
    tiers: state.graph.tiers,
    mode: state.layoutMode,
    savedNodePositions: state.graph.layout?.nodePositions || {},
    savedZonePositions: state.graph.layout?.zonePositions || {},
    collapsedZones: state.graph.layout?.collapsedZones || {},
  });
  state.computed = layout;

  const collapsedNodeIds = new Set();
  for (const zb of layout.zoneBoxes) if (zb.collapsed) for (const id of zb.nodeIds) collapsedNodeIds.add(id);

  // Keyed DOM reconciliation for zones
  const seenZoneIds = new Set();
  for (const zb of layout.zoneBoxes) {
    seenZoneIds.add(zb.id);
    let el = state.zoneEls.get(zb.id);
    if (!el || el.parentNode !== zonesLayer) {
      el = document.createElement('section');
      zonesLayer.appendChild(el);
      state.zoneEls.set(zb.id, el);
    }
    el.className = `zone-card ${zb.collapsed ? 'is-collapsed' : ''}`;
    el.dataset.zoneId = zb.id;
    el.dataset.zoneKind = zb.kind;
    el.style.left = `${zb.x}px`;
    el.style.top = `${zb.y}px`;
    el.style.width = `${zb.w}px`;
    el.style.height = `${zb.h}px`;
    el.style.setProperty('--zone-accent', zb.accent || '#38bdf8');
    const zSig = `${zb.name}\0${zb.count}\0${zb.collapsed ? 1 : 0}`;
    if (el._sig !== zSig) {
      el._sig = zSig;
      el.innerHTML = `
        <div class="zone-head" data-drag-zone="${escapeHtml(zb.id)}">
          <div class="zone-title-wrap">
            <span class="zone-dot"></span>
            <span class="zone-name" title="${escapeHtml(zb.name)}">${escapeHtml(zb.name)}</span>
            <span class="zone-count tabular">${zb.count}</span>
          </div>
          <div class="zone-head-actions">
            <button type="button" class="zone-add-btn" data-zone-add="${escapeHtml(zb.id)}" title="在此星域新建任务 / 空白对话">+</button>
            <button type="button" class="zone-collapse-btn" data-collapse-zone="${escapeHtml(zb.id)}" title="${zb.collapsed ? '展开星域' : '折叠星域'}">${zb.collapsed ? '▸' : '▾'}</button>
          </div>
        </div>
      `;
    }
  }
  for (const [id, el] of state.zoneEls.entries()) {
    if (!seenZoneIds.has(id)) {
      el.remove();
      state.zoneEls.delete(id);
    }
  }

  const anchors = getFocusAnchors();
  const egoSet = state.focusEgo && anchors.length > 0 ? getNeighborSet(anchors) : null;
  const maxCost = Math.max(100, ...(state.visibleNodes.map((x) => x.costScore || 0)));

  // Keyed DOM reconciliation for nodes
  const seenNodeIds = new Set();
  for (const n of state.visibleNodes) {
    if (collapsedNodeIds.has(n.id)) continue;
    const p = layout.nodePos.get(n.id);
    if (!p) continue;
    seenNodeIds.add(n.id);
    let el = state.nodeEls.get(n.id);
    if (!el || el.parentNode !== nodesLayer) {
      el = document.createElement('article');
      nodesLayer.appendChild(el);
      state.nodeEls.set(n.id, el);
    }
    const isSel = state.selectedIds.has(n.id) || state.activeNodeId === n.id;
    const isNeighbor = egoSet ? egoSet.has(n.id) && !isSel : false;
    const isDimmed = egoSet ? !egoSet.has(n.id) : false;
    const isRunning = n.execSpace === 'running';

    el.className = [
      'node-card',
      n.archived ? 'is-archived' : '',
      isSel ? 'is-selected' : '',
      isNeighbor ? 'is-neighbor' : '',
      isDimmed ? 'is-dimmed' : '',
      isRunning ? 'is-running-node' : '',
      n.isSteward ? 'is-steward-node' : '',
      state.heatmapMode && ['XL', 'H', 'M'].includes(n.costTier) ? `heat-${n.costTier}` : '',
    ].filter(Boolean).join(' ');
    el.dataset.nodeId = n.id;
    el.style.left = `${p.x}px`;
    el.style.top = `${p.y}px`;

    const nSig = [
      n.title,
      n.tier,
      n.costTier,
      n.costScore,
      n.costSharePct,
      maxCost,
      n.domain,
      n.isSteward ? 1 : 0,
      isRunning ? 1 : 0,
      n.archived ? 1 : 0,
      n.pinned ? 1 : 0,
      n.starred ? 1 : 0,
      n.stepCount,
      n.fileSizeKB,
      n.childCount,
      n.updateTime,
      n.nativeSwarm?.swarmId || '',
      n.nativeSwarm?.memberCount || 0,
      n.nativeSwarm?.attentionCount || 0,
      n.nativeSwarm?.workingCount || 0,
      n.nativeSwarm?.headline || n.nativeSwarm?.title || '',
    ].join('\0');

    if (el._sig !== nSig) {
      el._sig = nSig;
      const costPct = Math.max(4, Math.min(100, Math.round(((n.costScore || 0) / maxCost) * 100)));
      const costTitle = `体量估算: ${n.costTier} (${n.costScore} 分 · ${n.costSharePct}%) | ${n.stepCount}步 · ${n.fileSizeKB}KB · ${n.childCount}子代理`;
      const sw = n.nativeSwarm;
      const swHasAttn = Boolean(sw && (sw.attentionCount || 0) > 0);
      const swPillTitle = swHasAttn
        ? `${sw.headline || sw.title || '原生蜂群'}（${sw.attentionCount} 项告警）`
        : '打开原生蜂群看板';
      const swPillText = swHasAttn
        ? `蜂群${sw.memberCount} · !${sw.attentionCount}`
        : `蜂群${sw?.memberCount ?? 0}`;
      const beeWorking = isRunning || (sw?.workingCount || 0) > 0;

      el.innerHTML = `
        <div class="node-quick-bar" aria-label="节点快捷操作">
          <button type="button" class="nq-btn" data-nq="jump" data-node-id="${escapeHtml(n.id)}" title="直达对话流">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M7 17L17 7M9 7h8v8" stroke-linecap="round" stroke-linejoin="round"></path></svg>
          </button>
          <button type="button" class="nq-btn" data-nq="focus" data-node-id="${escapeHtml(n.id)}" title="聚焦一跳邻域">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"></circle><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke-linecap="round"></path></svg>
          </button>
          <button type="button" class="nq-btn" data-nq="inject" data-node-id="${escapeHtml(n.id)}" title="注入当前对话">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14" stroke-linecap="round"></path></svg>
          </button>
          <button type="button" class="nq-btn" data-nq="wire" data-node-id="${escapeHtml(n.id)}" title="发起跨对话连线">
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="18" r="2.2"></circle><circle cx="18" cy="6" r="2.2"></circle><path d="M8 18C13 18 11 6 16 6" stroke-linecap="round"></path></svg>
          </button>
        </div>
        <span class="port port-in" data-port="in" data-node-id="${escapeHtml(n.id)}" title="引用入端"></span>
        <div class="node-top">
          <div class="node-badges">
            ${renderBeeBadgeHtml(sw ? 'coordinator' : (n.isSteward ? 'steward' : n.shortId), beeWorking ? 'working' : (n.archived ? 'asleep' : 'waiting'), 20)}
            <span class="tier-chip tier-${escapeHtml(n.tier)}">${escapeHtml(n.tier)}</span>
            <span class="cost-chip is-${escapeHtml(n.costTier)}" title="${escapeHtml(costTitle)}">${escapeHtml(n.costTier)}</span>
            <span class="domain-label">${escapeHtml(n.isSteward ? '管家' : n.domain)}</span>
            ${isRunning ? '<span class="run-dot" title="运行中"></span>' : ''}
          </div>
          ${sw
            ? `<button type="button" class="swarm-node-pill${swHasAttn ? ' has-attn' : ''}" data-open-swarm="${escapeHtml(sw.swarmId)}" title="${escapeHtml(swPillTitle)}">${escapeHtml(swPillText)}</button>`
            : `<span class="node-flags">${escapeHtml(n.pinned ? 'PIN' : (n.starred ? '★' : n.shortId))}</span>`}
        </div>
        <h3 class="node-title" title="${escapeHtml(n.title)}">${escapeHtml(n.title)}</h3>
        <div class="node-foot">
          <div class="node-metrics tabular">
            <span>${n.stepCount}步</span>
            ${n.fileSizeKB > 0 ? `<span>${n.fileSizeKB >= 1024 ? `${(n.fileSizeKB / 1024).toFixed(1)}M` : `${n.fileSizeKB}K`}</span>` : ''}
            ${n.childCount > 0 ? `<span>蜂${n.childCount}</span>` : ''}
          </div>
          <span>${escapeHtml(formatShortTime(n.updateTime))}</span>
        </div>
        <div class="node-cost-bar" title="${escapeHtml(costTitle)}"><span class="node-cost-fill cost-${escapeHtml(n.costTier)}" style="width:${costPct}%"></span></div>
        <span class="port port-out" data-port="out" data-node-id="${escapeHtml(n.id)}" title="拖出连线创建跨对话引用"></span>
      `;
    }
  }
  for (const [id, el] of state.nodeEls.entries()) {
    if (!seenNodeIds.has(id)) {
      el.remove();
      state.nodeEls.delete(id);
    }
  }

  updateOffscreenCulling();
  reconcileEdgesPool(collapsedNodeIds);
  renderStickyNotes();
  renderMinimap();
  updateA2aBar();

  if (!state.fittedOnce) {
    state.fittedOnce = true;
    requestAnimationFrame(() => fitToView(56, false));
  }
}

function clearEdgePool() {
  const group = $('edges-group');
  if (group) group.innerHTML = '';
  state.edgePool.clear();
  state.nodeToEdgeIds.clear();
}

function shouldShowPacket(edge, isActive, autoPacketCount) {
  if (!state.showFlowPackets) return false;
  if (edge.origin === 'manual' || isActive) return true;
  if (state.edgeDisplayMode === 'focus') return false;
  return autoPacketCount < MAX_AUTO_PACKETS;
}

function reconcileEdgesPool(collapsedNodeIdsArg) {
  const group = $('edges-group');
  if (!group) return;
  const collapsedNodeIds = collapsedNodeIdsArg || new Set();
  const anchors = getFocusAnchors();
  const hasFocus = anchors.length > 0;
  const activeSet = new Set();
  let autoPackets = 0;
  state.nodeToEdgeIds.clear();

  for (const e of state.visibleEdges) {
    if (collapsedNodeIds.has(e.source) || collapsedNodeIds.has(e.target)) continue;
    const p1 = state.computed.nodePos.get(e.source);
    const p2 = state.computed.nodePos.get(e.target);
    if (!p1 || !p2) continue;

    activeSet.add(e.id);
    if (!state.nodeToEdgeIds.has(e.source)) state.nodeToEdgeIds.set(e.source, new Set());
    if (!state.nodeToEdgeIds.has(e.target)) state.nodeToEdgeIds.set(e.target, new Set());
    state.nodeToEdgeIds.get(e.source).add(e.id);
    state.nodeToEdgeIds.get(e.target).add(e.id);

    const meta = getEdgeMeta(e.type);
    const d = bezierPath(p1.x + NODE_W, p1.y + NODE_H / 2, p2.x, p2.y + NODE_H / 2);
    const touchesFocus = hasFocus && (anchors.includes(e.source) || anchors.includes(e.target));
    const isActiveEdge = state.activeEdgeId === e.id || touchesFocus;
    const isHiddenFocus = state.edgeDisplayMode === 'focus' && e.origin === 'auto' && !isActiveEdge;
    const isDimmed = state.focusEgo && hasFocus && !touchesFocus;

    let entry = state.edgePool.get(e.id);
    if (!entry) {
      const pathId = `ep_${e.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      const g = document.createElementNS(SVG_NS, 'g');
      const hit = document.createElementNS(SVG_NS, 'path');
      hit.setAttribute('class', 'edge-hit');
      hit.dataset.edgeId = e.id;
      const glow = document.createElementNS(SVG_NS, 'path');
      glow.setAttribute('class', 'edge-glow');
      glow.setAttribute('stroke-width', '7');
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('id', pathId);
      path.setAttribute('class', 'edge-path');
      const packet = document.createElementNS(SVG_NS, 'circle');
      packet.setAttribute('class', 'edge-packet');
      packet.setAttribute('r', e.origin === 'manual' ? '3.4' : '2.6');
      packet.setAttribute('fill', meta.color || '#38bdf8');
      const anim = document.createElementNS(SVG_NS, 'animateMotion');
      anim.setAttribute('dur', `${(e.origin === 'manual' ? 2.1 + Math.random() * 0.7 : 3.3 + Math.random() * 1.4).toFixed(2)}s`);
      anim.setAttribute('repeatCount', 'indefinite');
      const mpath = document.createElementNS(SVG_NS, 'mpath');
      mpath.setAttribute('href', `#${pathId}`);
      anim.appendChild(mpath);
      packet.appendChild(anim);
      g.appendChild(hit); g.appendChild(glow); g.appendChild(path); g.appendChild(packet);
      group.appendChild(g);
      entry = { g, hit, glow, path, packet, edge: e };
      state.edgePool.set(e.id, entry);
    }

    entry.edge = e;
    entry.g.style.display = isHiddenFocus ? 'none' : '';
    entry.hit.setAttribute('d', d);
    entry.glow.setAttribute('d', d);
    entry.glow.setAttribute('stroke', meta.color || '#64748b');
    entry.glow.setAttribute('class', `edge-glow${isActiveEdge ? ' is-active' : ''}${isDimmed ? ' is-dimmed' : ''}`);
    entry.path.setAttribute('d', d);
    const cls = ['edge-path'];
    if (isActiveEdge) cls.push('is-active');
    if (isActiveEdge || e.origin === 'manual') cls.push('is-flow');
    if (isDimmed) cls.push('is-dimmed');
    entry.path.setAttribute('class', cls.join(' '));
    entry.path.setAttribute('stroke', meta.color || '#64748b');
    const edgeW = state.layoutMode === 'mentions_graph'
      ? Math.min(4.2, 1.4 + (e.weight || 1) * 0.4)
      : (e.origin === 'manual' ? 2.2 : 1.45);
    entry.path.setAttribute('stroke-width', String(edgeW));
    entry.path.setAttribute('stroke-opacity', e.origin === 'manual' ? '0.92' : (isActiveEdge ? '0.88' : '0.48'));
    if (meta.dash && !isActiveEdge && e.origin !== 'manual') entry.path.setAttribute('stroke-dasharray', meta.dash);
    else if (!isActiveEdge && e.origin !== 'manual') entry.path.removeAttribute('stroke-dasharray');
    entry.path.setAttribute('marker-end', `url(#arr-${e.type})`);

    const wantPacket = !isHiddenFocus && shouldShowPacket(e, isActiveEdge, autoPackets);
    if (wantPacket && e.origin !== 'manual' && !isActiveEdge) autoPackets += 1;
    entry.packet.style.display = wantPacket ? '' : 'none';
    entry.packet.setAttribute('class', `edge-packet${isDimmed ? ' is-dimmed' : ''}`);
    entry.packet.setAttribute('fill', isActiveEdge ? '#e0f2fe' : (meta.color || '#38bdf8'));
  }

  for (const [id, entry] of state.edgePool.entries()) {
    if (!activeSet.has(id)) { entry.g.remove(); state.edgePool.delete(id); }
  }
}

function updateEdgesForNodes(nodeIds) {
  const touched = new Set();
  for (const nid of nodeIds) {
    const s = state.nodeToEdgeIds.get(nid);
    if (s) for (const eid of s) touched.add(eid);
  }
  for (const eid of touched) {
    const entry = state.edgePool.get(eid);
    if (!entry) continue;
    const p1 = state.computed.nodePos.get(entry.edge.source);
    const p2 = state.computed.nodePos.get(entry.edge.target);
    if (!p1 || !p2) continue;
    const d = bezierPath(p1.x + NODE_W, p1.y + NODE_H / 2, p2.x, p2.y + NODE_H / 2);
    entry.hit.setAttribute('d', d); entry.glow.setAttribute('d', d); entry.path.setAttribute('d', d);
  }
}

function updateEdgeHighlightClasses() {
  const anchors = getFocusAnchors();
  const hasFocus = anchors.length > 0;
  let autoPackets = 0;
  for (const entry of state.edgePool.values()) {
    const e = entry.edge;
    const meta = getEdgeMeta(e.type);
    const touchesFocus = hasFocus && (anchors.includes(e.source) || anchors.includes(e.target));
    const isActiveEdge = state.activeEdgeId === e.id || touchesFocus;
    const isHiddenFocus = state.edgeDisplayMode === 'focus' && e.origin === 'auto' && !isActiveEdge;
    const isDimmed = state.focusEgo && hasFocus && !touchesFocus;
    entry.g.style.display = isHiddenFocus ? 'none' : '';
    if (isHiddenFocus) continue;
    entry.glow.setAttribute('class', `edge-glow${isActiveEdge ? ' is-active' : ''}${isDimmed ? ' is-dimmed' : ''}`);
    const cls = ['edge-path'];
    if (isActiveEdge) cls.push('is-active');
    if (isActiveEdge || e.origin === 'manual') cls.push('is-flow');
    if (isDimmed) cls.push('is-dimmed');
    entry.path.setAttribute('class', cls.join(' '));
    entry.path.setAttribute('stroke-opacity', e.origin === 'manual' ? '0.92' : (isActiveEdge ? '0.88' : '0.48'));
    if (meta.dash && !isActiveEdge && e.origin !== 'manual') entry.path.setAttribute('stroke-dasharray', meta.dash);
    else if (isActiveEdge || e.origin === 'manual') entry.path.removeAttribute('stroke-dasharray');
    const wantPacket = shouldShowPacket(e, isActiveEdge, autoPackets);
    if (wantPacket && e.origin !== 'manual' && !isActiveEdge) autoPackets += 1;
    entry.packet.style.display = wantPacket ? '' : 'none';
    entry.packet.setAttribute('class', `edge-packet${isDimmed ? ' is-dimmed' : ''}`);
    entry.packet.setAttribute('fill', isActiveEdge ? '#e0f2fe' : (meta.color || '#38bdf8'));
  }
}

// ---------------------------------------------------------------------------
// Minimap
// ---------------------------------------------------------------------------

let minimapTransform = null;
function renderMinimap() {
  const svg = $('minimap-svg');
  if (!svg || !state.graph) return;
  const bounds = getWorldBounds();
  if (!bounds) { svg.innerHTML = ''; minimapTransform = null; return; }
  const pad = 8;
  const scale = Math.min((200 - pad * 2) / bounds.w, (116 - pad * 2) / bounds.h);
  const ox = pad + (200 - pad * 2 - bounds.w * scale) / 2;
  const oy = pad + (116 - pad * 2 - bounds.h * scale) / 2;
  minimapTransform = { minX: bounds.minX, minY: bounds.minY, scale, ox, oy };
  const parts = [];
  for (const b of state.computed.zoneBoxes) {
    parts.push(`<rect x="${(ox + (b.x - bounds.minX) * scale).toFixed(1)}" y="${(oy + (b.y - bounds.minY) * scale).toFixed(1)}" width="${Math.max(4, b.w * scale).toFixed(1)}" height="${Math.max(3, b.h * scale).toFixed(1)}" rx="2" fill="rgba(56,189,248,0.08)" stroke="rgba(148,163,184,0.34)" stroke-width="0.7"/>`);
  }
  for (const [id, p] of state.computed.nodePos.entries()) {
    const sel = state.selectedIds.has(id) || state.activeNodeId === id;
    parts.push(`<rect x="${(ox + (p.x - bounds.minX) * scale).toFixed(1)}" y="${(oy + (p.y - bounds.minY) * scale).toFixed(1)}" width="${Math.max(2, NODE_W * scale).toFixed(1)}" height="${Math.max(1.5, NODE_H * scale).toFixed(1)}" rx="0.8" fill="${sel ? '#38bdf8' : 'rgba(203,213,225,0.58)'}"/>`);
  }
  parts.push('<rect id="minimap-vp" x="0" y="0" width="10" height="10" rx="2" fill="rgba(56,189,248,0.12)" stroke="#38bdf8" stroke-width="1.3"/>');
  svg.innerHTML = parts.join('');
  updateMinimapViewportRect();
}

function updateMinimapViewportRect() {
  const el = $('minimap-vp');
  if (!el || !minimapTransform) return;
  const { minX, minY, scale, ox, oy } = minimapTransform;
  const r = $('viewport').getBoundingClientRect();
  el.setAttribute('x', (ox + ((-state.camera.x) / state.camera.scale - minX) * scale).toFixed(1));
  el.setAttribute('y', (oy + ((-state.camera.y) / state.camera.scale - minY) * scale).toFixed(1));
  el.setAttribute('width', Math.max(8, (r.width / state.camera.scale) * scale).toFixed(1));
  el.setAttribute('height', Math.max(6, (r.height / state.camera.scale) * scale).toFixed(1));
}

function scrubMinimap(clientX, clientY, immediate = false) {
  if (!minimapTransform) return;
  const rect = $('minimap-svg').getBoundingClientRect();
  const wx = minimapTransform.minX + (((clientX - rect.left) / rect.width) * 200 - minimapTransform.ox) / minimapTransform.scale;
  const wy = minimapTransform.minY + (((clientY - rect.top) / rect.height) * 116 - minimapTransform.oy) / minimapTransform.scale;
  const vp = $('viewport').getBoundingClientRect();
  const nx = Math.round(vp.width / 2 - wx * state.camera.scale);
  const ny = Math.round(vp.height / 2 - wy * state.camera.scale);
  if (immediate) setCameraImmediate(nx, ny, state.camera.scale);
  else animateCameraTo(nx, ny, state.camera.scale);
}

// ---------------------------------------------------------------------------
// Live Execution HUD Popover + 5s Polling
// ---------------------------------------------------------------------------

function renderExecHud() {
  const g = state.graph;
  if (!g) return;
  const ec = g.quotaOverview?.execCounts || {};
  $('exec-hud-stats').innerHTML = `
    <div class="hud-stat-box"><span class="hud-stat-val" style="color:#34d399">${ec.running || 0}</span><span>运行中</span></div>
    <div class="hud-stat-box"><span class="hud-stat-val" style="color:#fbbf24">${ec.attention || 0}</span><span>待关注</span></div>
    <div class="hud-stat-box"><span class="hud-stat-val" style="color:#38bdf8">${ec.hot || 0}</span><span>24h热</span></div>
    <div class="hud-stat-box"><span class="hud-stat-val" style="color:#a78bfa">${ec.idle || 0}</span><span>空闲</span></div>
  `;
  const priority = (g.nodes || []).filter((n) => n.execSpace === 'running' || n.execSpace === 'attention' || n.isSteward || n.execSpace === 'hot').slice(0, 14);
  const listEl = $('exec-hud-list');
  listEl.innerHTML = priority.length
    ? priority.map((n) => `
      <button type="button" class="insp-item" data-hud-jump="${escapeHtml(n.id)}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${n.execSpace === 'running' ? '● ' : (n.isSteward ? '✦ ' : '')}${escapeHtml(n.title)}</span>
        <span class="kw-chip">${escapeHtml(n.execSpace === 'running' ? '运行' : (n.isSteward ? '管家' : formatShortTime(n.updateTime)))}</span>
      </button>
    `).join('')
    : '<div class="domain-label" style="padding:10px;">当前无运行中或热活跃对话</div>';
}

function toggleHudPolling() {
  const btn = $('btn-hud-poll');
  if (state.hudPollTimer) {
    clearInterval(state.hudPollTimer);
    state.hudPollTimer = null;
    btn.classList.remove('is-on');
    btn.setAttribute('aria-pressed', 'false');
    showToast('已停止 5s 自动轮询', 'ok', { duration: 1800 });
  } else {
    state.hudPollTimer = setInterval(() => {
      if (document.hidden) return;
      refreshGraph(false, true);
    }, 5000);
    btn.classList.add('is-on');
    btn.setAttribute('aria-pressed', 'true');
    showToast('已开启 5s 执行状态自动轮询', 'ok', { duration: 2200 });
  }
}

// ---------------------------------------------------------------------------
// Overview & Quota Observatory Modal
// ---------------------------------------------------------------------------

function renderOverviewModal() {
  const g = state.graph;
  if (!g) return;
  const qo = g.quotaOverview || {};
  const st = g.stats || {};
  const wm = qo.liveWatermark;
  const ec = qo.execCounts || {};
  const totalExec = Math.max(1, (ec.running || 0) + (ec.attention || 0) + (ec.hot || 0) + (ec.idle || 0) + (ec.archived || 0));

  const tierSegs = (qo.tierCostBreakdown || []).map((t) =>
    `<span style="width:${Math.max(2, t.sharePct)}%;background:${t.color}" title="${t.label}: ${t.count} 节点 · ${t.sharePct}%"></span>`
  ).join('');
  const tierLeg = (qo.tierCostBreakdown || []).map((t) =>
    `<span><i class="dist-dot" style="background:${t.color}"></i>${t.label} ${t.count} (${t.sharePct}%)</span>`
  ).join('');

  const execRows = [
    { key: 'running', lbl: '运行中', c: '#34d399', v: ec.running || 0 },
    { key: 'attention', lbl: '待关注', c: '#fbbf24', v: ec.attention || 0 },
    { key: 'hot', lbl: '24h热', c: '#38bdf8', v: ec.hot || 0 },
    { key: 'idle', lbl: '空闲', c: '#a78bfa', v: ec.idle || 0 },
    { key: 'archived', lbl: '已归档', c: '#64748b', v: ec.archived || 0 },
  ];
  const execBar = execRows.filter((r) => r.v > 0).map((r) =>
    `<span style="width:${Math.max(2, (r.v / totalExec) * 100).toFixed(1)}%;background:${r.c}" title="${r.lbl}: ${r.v}"></span>`
  ).join('');
  const execLeg = execRows.map((r) => `<span><i class="dist-dot" style="background:${r.c}"></i>${r.lbl} ${r.v}</span>`).join('');

  const topNodesHtml = (qo.topCostNodes || []).map((n) => `
    <div class="insp-item" style="gap:6px;">
      <button type="button" data-ov-jump="${escapeHtml(n.id)}" style="flex:1;text-align:left;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
        <span class="cost-chip is-${escapeHtml(n.costTier)}">${escapeHtml(n.costTier)}</span>
        ${escapeHtml(n.title)}
      </button>
      <span class="kw-chip tabular">${n.costSharePct}% · ${n.stepCount}步</span>
      ${!n.archived ? `<button type="button" class="mini-btn" style="height:22px;padding:0 6px;font-size:10.5px;" data-ov-archive="${escapeHtml(n.id)}">归档</button>` : '<span class="kw-chip">已档</span>'}
    </div>
  `).join('');

  const projHtml = (qo.projectCosts || []).map((p) => `
    <button type="button" class="insp-item" data-ov-zone="${escapeHtml(p.id)}">
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.name)}</span>
      <span class="kw-chip tabular">${p.count}个 · ${p.sharePct}%</span>
    </button>
  `).join('');

  $('overview-body').innerHTML = `
    <div class="kpi-grid tabular">
      <div class="kpi-card"><div class="kpi-val">${st.zoneCount ?? 0} / ${st.nodeCount ?? 0}</div><div class="kpi-lbl">项目星域 / 对话节点</div></div>
      <div class="kpi-card"><div class="kpi-val" style="color:#34d399">${ec.running || 0} / ${ec.hot || 0}</div><div class="kpi-lbl">运行中 / 24h 热活跃</div></div>
      <div class="kpi-card"><div class="kpi-val">${st.totalDiskMB ?? 0} MB</div><div class="kpi-lbl">轨迹物理总体积 (${st.diskFiles ?? 0} 档)</div></div>
      <div class="kpi-card"><div class="kpi-val">${(qo.totalCostScore ?? 0).toLocaleString()}</div><div class="kpi-lbl">估算总消耗权重</div></div>
    </div>

    <div class="insp-section">
      <h4 class="insp-sec-title">Antigravity 原生双池实时水位（0 Token 探针）</h4>
      <div style="font-size:12px;color:var(--s-text-muted);line-height:1.5;">
        ${wm ? `<strong>${escapeHtml(wm.summary || '')}</strong><div style="font-size:11px;color:var(--s-text-subtle);margin-top:3px;">来源：${escapeHtml(wm.source || '')} · 采样：${escapeHtml(wm.capturedAt ? formatShortTime(wm.capturedAt) : '未知')}</div>` : '尚未读取实时水位，点击右上角「刷新实时水位」调用 <code>agy -p "/usage"</code> 零消耗读取。'}
      </div>
    </div>

    <div class="insp-section">
      <h4 class="insp-sec-title">S1–S4 额度消耗权重分布 · <span style="font-weight:400;text-transform:none;">${escapeHtml(qo.formula || '')}</span></h4>
      <div class="dist-bar">${tierSegs}</div>
      <div class="dist-legend">${tierLeg}</div>
      <h4 class="insp-sec-title" style="margin-top:10px;">执行状态空间分布</h4>
      <div class="dist-bar">${execBar}</div>
      <div class="dist-legend">${execLeg}</div>
    </div>

    <div class="ov-cols">
      <div class="insp-section">
        <h4 class="insp-sec-title">Top 10 额度消耗大户</h4>
        <div class="insp-list">${topNodesHtml}</div>
      </div>
      <div class="insp-section">
        <h4 class="insp-sec-title">星域消耗占比排行</h4>
        <div class="insp-list">${projHtml}</div>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Native-Model Swarm Steward Modal
// ---------------------------------------------------------------------------

function openStewardDialog() {
  const zSel = $('steward-zone-select');
  zSel.innerHTML = `<option value="">全部星域</option>` + (state.graph?.zones || []).map((z) =>
    `<option value="${escapeHtml(z.id)}">${escapeHtml(z.name)} (${z.count})</option>`
  ).join('');
  renderStewardRuns();
  $('dlg-steward').showModal();
}

function renderStewardRuns() {
  const list = state.graph?.stewardRuns || [];
  $('steward-runs-list').innerHTML = list.length
    ? list.map((r) => `
      <button type="button" class="insp-item" data-steward-jump="${escapeHtml(r.conversationId)}">
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${r.status === 'running' ? '● ' : '✓ '}${escapeHtml(r.title)}</span>
        <span class="kw-chip">${escapeHtml(r.model)} · ${r.status === 'running' ? '运行中' : `${r.stepCount}步`}</span>
      </button>
    `).join('')
    : '<div class="domain-label">尚未派发过蜂群管家任务</div>';
}

// ---------------------------------------------------------------------------
// 4-Tab AgentCard Inspector & Direct Transcript
// ---------------------------------------------------------------------------

function renderInspectorTabContent() {
  const det = state.activeDetail;
  const body = $('insp-body');
  if (!det?.ok || !body) return;
  const c = det.agentCard;
  const canMsg = Boolean(app.getHostCapabilities()?.message);

  if (state.inspTab === 'stream') {
    const msgs = (det.transcript || []).length
      ? det.transcript.map((m) => `
        <div class="msg-bubble ${m.role === 'user' ? 'is-user' : 'is-assistant'}">
          <div class="msg-role">${m.role === 'user' ? 'USER' : 'AGENT'}${m.ts ? ` · ${escapeHtml(formatShortTime(m.ts))}` : ''}</div>
          <div>${escapeHtml(m.text)}</div>
        </div>
      `).join('')
      : '<div class="domain-label">该对话暂无可提取的对话流文本</div>';
    body.innerHTML = `
      <div class="insp-section">
        <div class="insp-actions">
          ${canMsg ? `<button type="button" class="bar-btn bar-accent" data-insp-act="native-jump">↗ 原生直达此对话</button>` : ''}
          <button type="button" class="bar-btn bar-primary" data-insp-act="inject">注入当前对话</button>
          <button type="button" class="mini-btn" data-insp-act="copy">复制深链</button>
        </div>
      </div>
      <div class="insp-section">
        <h4 class="insp-sec-title">最近对话流（${(det.transcript || []).length} 条）</h4>
        <div class="msg-stream">${msgs}</div>
      </div>
    `;
  } else if (state.inspTab === 'overview') {
    const kwHtml = (c.keywords || []).map((k) => `<span class="kw-chip">${escapeHtml(k)}</span>`).join('');
    body.innerHTML = `
      <div class="insp-section">
        <div class="insp-actions">
          <button type="button" class="bar-btn bar-primary" data-insp-act="inject">注入当前对话</button>
          <button type="button" class="bar-btn bar-accent" data-insp-act="spawn">从此孵化</button>
          <button type="button" class="mini-btn" data-insp-act="pin">${c.pinned ? '取消置顶' : '置顶'}</button>
          <button type="button" class="mini-btn" data-insp-act="archive">${c.archived ? '恢复左侧' : '归档隐藏'}</button>
        </div>
      </div>
      <div class="insp-section">
        <h4 class="insp-sec-title">节点与额度物理指标</h4>
        <div class="insp-kv">
          <span class="insp-k">ID</span><span class="insp-v tabular"><code>${escapeHtml(c.shortId)}</code></span>
          <span class="insp-k">星域</span><span class="insp-v">${escapeHtml(c.projectName)}</span>
          <span class="insp-k">分层</span><span class="insp-v">${escapeHtml(c.tier)} · ${escapeHtml(c.domain)}</span>
          <span class="insp-k">执行态</span><span class="insp-v">${escapeHtml(c.execSpace)}${c.isSteward ? ' · 蜂群管家' : ''}</span>
          <span class="insp-k">消耗档</span><span class="insp-v tabular"><span class="cost-chip is-${escapeHtml(c.costTier)}">${escapeHtml(c.costTier)}</span> ${c.costScore} 分（占 ${c.costSharePct}%）</span>
          <span class="insp-k">体量</span><span class="insp-v tabular">${c.stepCount} 步 · ${c.fileSizeKB} KB · ${c.childCount} 子代理</span>
          <span class="insp-k">更新</span><span class="insp-v tabular">${escapeHtml(formatShortTime(c.updateTime))}</span>
        </div>
        ${kwHtml ? `<div class="kw-strip">${kwHtml}</div>` : ''}
      </div>
    `;
  } else if (state.inspTab === 'relations') {
    const inHtml = det.incoming.length
      ? det.incoming.map((x) => `<button type="button" class="insp-item" data-jump-node="${escapeHtml(x.peer.id)}"><span>← ${escapeHtml(x.peer.title)}</span><span class="kw-chip">${escapeHtml(getEdgeMeta(x.edge.type).label)}</span></button>`).join('')
      : '<div class="domain-label">暂无入向引用</div>';
    const outHtml = det.outgoing.length
      ? det.outgoing.map((x) => `<button type="button" class="insp-item" data-jump-node="${escapeHtml(x.peer.id)}"><span>→ ${escapeHtml(x.peer.title)}</span><span class="kw-chip">${escapeHtml(getEdgeMeta(x.edge.type).label)}</span></button>`).join('')
      : '<div class="domain-label">暂无出向引用</div>';
    body.innerHTML = `
      <div class="insp-section"><h4 class="insp-sec-title">入向引用（${det.incoming.length}）</h4><div class="insp-list">${inHtml}</div></div>
      <div class="insp-section"><h4 class="insp-sec-title">出向引用（${det.outgoing.length}）</h4><div class="insp-list">${outHtml}</div></div>
      <div class="insp-section">
        <div class="insp-actions">
          <button type="button" class="bar-btn bar-primary" data-insp-act="wire-from">从当前节点拉线</button>
          <button type="button" class="mini-btn" data-insp-act="ego">${state.focusEgo ? '退出聚焦' : '聚焦邻域'}</button>
        </div>
      </div>
    `;
  } else {
    const artHtml = det.artifacts.length
      ? det.artifacts.slice(0, 12).map((a) => `<button type="button" class="insp-item" data-open-uri="${escapeHtml(a.uri)}"><span>${escapeHtml(a.name)}</span><span class="kw-chip tabular">${escapeHtml(formatBytes(a.sizeBytes))}</span></button>`).join('')
      : '<div class="domain-label">无顶层产物文件</div>';
    const childHtml = det.children.length
      ? det.children.slice(0, 12).map((ch) => `<div class="insp-item"><span>${escapeHtml(ch.title)}</span><span class="kw-chip">${escapeHtml(ch.agentName)} · ${ch.stepCount}步</span></div>`).join('')
      : '<div class="domain-label">无子智能体衍生记录</div>';
    body.innerHTML = `
      <div class="insp-section"><h4 class="insp-sec-title">产物文件（${det.artifacts.length}）</h4><div class="insp-list">${artHtml}</div></div>
      <div class="insp-section"><h4 class="insp-sec-title">子智能体蜂群树（${c.childCount}）</h4><div class="insp-list">${childHtml}</div></div>
    `;
  }
}

async function openInspector(nodeId) {
  state.activeNodeId = nodeId;
  state.activeEdgeId = null;
  $('edge-popover').hidden = true;
  $('inspector').hidden = false;
  $('insp-title').textContent = (state.graph?.nodes || []).find((n) => n.id === nodeId)?.title || '加载 AgentCard…';
  $('insp-body').innerHTML = `
    <div class="insp-section"><div class="skel-line"></div><div class="skel-line is-short"></div></div>
    <div class="insp-section"><div class="skel-line"></div><div class="skel-line"></div><div class="skel-line is-short"></div></div>
  `;
  positionInspTabIndicator();
  updateEdgeHighlightClasses();
  highlightSelectionClasses();
  try {
    const res = await app.callServerTool({ name: 'app_get_node_detail', arguments: { conversationId: nodeId } });
    const det = res?.structuredContent;
    if (!det?.ok) { $('insp-body').innerHTML = `<div class="insp-section">${escapeHtml(det?.error || '读取失败')}</div>`; return; }
    state.activeDetail = det;
    $('insp-title').textContent = det.agentCard.title;
    renderInspectorTabContent();
  } catch (err) {
    $('insp-body').innerHTML = `<div class="insp-section">读取失败：${escapeHtml(err?.message || err)}</div>`;
  }
}

function highlightSelectionClasses() {
  const anchors = getFocusAnchors();
  const egoSet = state.focusEgo && anchors.length > 0 ? getNeighborSet(anchors) : null;
  for (const [id, el] of state.nodeEls.entries()) {
    const isSel = state.selectedIds.has(id) || state.activeNodeId === id;
    el.classList.toggle('is-selected', isSel);
    el.classList.toggle('is-neighbor', Boolean(egoSet && egoSet.has(id) && !isSel));
    el.classList.toggle('is-dimmed', Boolean(egoSet && !egoSet.has(id)));
  }
}

// ---------------------------------------------------------------------------
// Command Palette (Ctrl+K)
// ---------------------------------------------------------------------------

function buildCmdItems(query) {
  const q = String(query || '').trim().toLowerCase();
  const items = [];
  if (!state.graph) return items;
  const actions = [
    { kind: 'action', id: 'overview', title: '打开全景概览与额度观测站', sub: '查看磁盘体量、消耗大户与实时双池水位', badge: '面板' },
    { kind: 'action', id: 'steward', title: '召唤原生模型蜂群管家', sub: '自动织网、整理星域或生成额度巡检报告', badge: '管家' },
    { kind: 'action', id: 'exec', title: '切换为执行状态空间视图', sub: '运行中 / 待关注 / 热活跃 / 空闲 / 归档', badge: '视图' },
    { kind: 'action', id: 'fit', title: '适配全图视野', sub: '快捷键 F / 0', badge: '命令' },
    { kind: 'action', id: 'flow', title: state.showFlowPackets ? '暂停流光数据包动画' : '开启流光数据包动画', sub: '工具栏流光开关', badge: '动画' },
  ];
  for (const a of actions) if (!q || `${a.title} ${a.sub}`.toLowerCase().includes(q)) items.push(a);
  for (const z of (state.graph.zones || [])) {
    if (!q || z.name.toLowerCase().includes(q)) items.push({ kind: 'zone', id: z.id, title: z.name, sub: `项目星域 · ${z.count} 个对话`, badge: '星域' });
  }
  const pool = state.graph.nodes || [];
  const matches = q ? pool.filter((n) => `${n.title} ${n.shortId} ${n.projectName} ${n.domain} ${n.tier} ${(n.keywords || []).join(' ')}`.toLowerCase().includes(q)) : pool.slice(0, 12);
  for (const n of matches.slice(0, 18)) {
    items.push({ kind: 'node', id: n.id, title: n.title, sub: `${n.tier} · ${n.costTier} · ${n.projectName}`, badge: n.shortId });
  }
  return items;
}

function renderCmdResults() {
  const list = $('cmd-results');
  if (!state.cmdItems.length) { list.innerHTML = '<div class="domain-label" style="padding:14px;text-align:center;">没有匹配的星域、节点或命令</div>'; return; }
  list.innerHTML = state.cmdItems.map((it, idx) => `
    <button type="button" class="cmd-item ${idx === state.cmdIdx ? 'is-active' : ''}" data-cmd-idx="${idx}" role="option" aria-selected="${idx === state.cmdIdx}">
      <div class="cmd-item-main"><span class="cmd-item-title">${escapeHtml(it.title)}</span><span class="cmd-item-sub">${escapeHtml(it.sub)}</span></div>
      <span class="kw-chip">${escapeHtml(it.badge)}</span>
    </button>
  `).join('');
  list.querySelector('.cmd-item.is-active')?.scrollIntoView({ block: 'nearest' });
}

function openCmdPalette() {
  const inp = $('cmd-input');
  inp.value = '';
  state.cmdItems = buildCmdItems('');
  state.cmdIdx = 0;
  renderCmdResults();
  $('dlg-cmd').showModal();
  setTimeout(() => inp.focus(), 20);
}

function executeCmdItem(item) {
  if (!item) return;
  $('dlg-cmd').close();
  if (item.kind === 'node') jumpToConversation(item.id);
  else if (item.kind === 'zone') panToZone(item.id);
  else if (item.kind === 'action') {
    if (item.id === 'fit') fitToView(56);
    else if (item.id === 'flow') toggleFlowPackets();
    else if (item.id === 'exec') switchLayoutMode('exec_space');
    else if (item.id === 'overview') { renderOverviewModal(); $('dlg-overview').showModal(); }
    else if (item.id === 'steward') openStewardDialog();
  }
}

function switchLayoutMode(next) {
  if (!next || next === state.layoutMode) return;
  const apply = () => { state.layoutMode = next; state.fittedOnce = false; updateHeaderStats(); renderZonesAndNodes(); };
  if (document.startViewTransition) document.startViewTransition(apply);
  else apply();
  app.callServerTool({ name: 'app_save_layout', arguments: { layoutMode: next } }).catch(() => {});
}

function toggleFlowPackets() {
  state.showFlowPackets = !state.showFlowPackets;
  const btn = $('btn-toggle-flow');
  btn.classList.toggle('is-on', state.showFlowPackets);
  btn.setAttribute('aria-pressed', String(state.showFlowPackets));
  updateEdgeHighlightClasses();
  showToast(state.showFlowPackets ? '已开启 A2A 流光数据包' : '已暂停流光数据包', 'ok', { duration: 1800 });
}

// ---------------------------------------------------------------------------
// Dialogs & Helpers
// ---------------------------------------------------------------------------

function getExcalidrawFormArgs() {
  const scope = $('excal-scope-select')?.value || 'global';
  const activeNode = state.graph?.nodes?.find((n) => n.id === state.activeNodeId || state.selectedIds.has(n.id));
  return {
    scope,
    targetDir: $('excal-target-input')?.value.trim() || undefined,
    workspaceDir: $('excal-workspace-input')?.value.trim() || undefined,
    alsoRawJson: Boolean($('excal-raw-json-chk')?.checked),
    conversationId: scope === 'conversation' ? (activeNode?.id || state.excalCtx?.conversationId || '') : undefined,
    projectId: scope === 'project' ? (activeNode?.zoneId || state.excalCtx?.projectId || '') : undefined,
  };
}

function renderExcalidrawWatchers(watchers = []) {
  const list = $('excal-watchers-list');
  if (!list) return;
  if (!watchers.length) {
    list.innerHTML = '<div class="domain-label">当前暂无后台监控进程</div>';
    return;
  }
  list.innerHTML = watchers.map((w) => `
    <div class="excal-watcher-row">
      <div class="excal-watcher-meta" title="${escapeHtml(w.outputFile || '')}">
        <strong style="color:${w.alive ? '#34d399' : '#94a3b8'}">${w.alive ? '运行中' : '已停止'}</strong>
        · ${escapeHtml(w.scope)} · PID ${w.pid || '-'} · 同步 ${w.syncCount || 0} 次
      </div>
      ${w.alive ? `<button type="button" class="mini-btn btn-danger" data-excal-stop="${escapeHtml(w.watchId)}">停止</button>` : ''}
    </div>
  `).join('');
}

function formatExcalPrompt(cmd) {
  return cmd.nearestContext
    ? `[Excalidraw 看板 · 上下文: ${cmd.nearestContext}]\n${cmd.prompt}`
    : `[Excalidraw 看板指令]\n${cmd.prompt}`;
}

async function applyExcalidrawCommand(cmd, modeOverride = '') {
  const mode = modeOverride || cmd.mode || 'composer';
  const text = formatExcalPrompt(cmd);
  const caps = app.getHostCapabilities?.() || {};
  try {
    if (mode === 'new_conversation' && caps.message) {
      const msgRes = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
        _meta: { 'com.google.antigravity/message': { target: 'new' } },
      });
      const newId = msgRes?._meta?.['com.google.antigravity/message']?.conversationId || '';
      await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'excalidraw_ack_command', commandId: cmd.commandId, commandStatus: 'dispatched', receipt: newId ? `new:${newId.slice(0, 8)}` : 'new_conv' } }).catch(() => {});
      showToast(`已从 Excalidraw 新建对话：${cmd.prompt.slice(0, 22)}`, 'ok');
      return true;
    }
    if (mode === 'send_now' && caps.message) {
      await app.sendMessage({ role: 'user', content: [{ type: 'text', text }] });
      await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'excalidraw_ack_command', commandId: cmd.commandId, commandStatus: 'dispatched', receipt: 'sent_current' } }).catch(() => {});
      showToast(`已派发 Excalidraw 指令：${cmd.prompt.slice(0, 22)}`, 'ok');
      return true;
    }
    if (caps.updateModelContext) {
      await app.updateModelContext({
        content: [{
          type: 'text',
          text,
          _meta: { 'com.google.antigravity/ui': { label: `Excalidraw: ${cmd.prompt.slice(0, 18)}`, description: cmd.nearestContext ? `上下文：${cmd.nearestContext}` : '来自 Obsidian Excalidraw 看板指令' } },
        }],
      });
      await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'excalidraw_ack_command', commandId: cmd.commandId, commandStatus: 'synced_composer', receipt: 'composer_pill' } }).catch(() => {});
      showToast(`已同步到对话框 Pill：${cmd.prompt.slice(0, 20)}`, 'ok', caps.message ? {
        actionLabel: '立即发送',
        onAction: () => applyExcalidrawCommand(cmd, 'send_now'),
      } : {});
      return true;
    }
  } catch (err) {
    showToast(`指令同步失败：${err?.message || err}`, 'err');
  }
  return false;
}

function renderExcalidrawInbox(recent = []) {
  state.excalRecentCmds = recent;
  const list = $('excal-inbox-list');
  if (!list) return;
  if (!recent.length) {
    list.innerHTML = '<div class="domain-label">暂无来自 Excalidraw 的指令（在看板 Frame 5 虚线框写字即可触发）</div>';
    return;
  }
  list.innerHTML = recent.slice(0, 6).map((c) => {
    const cls = c.status === 'dispatched' ? 'is-done' : c.status === 'synced_composer' ? 'is-synced' : 'is-pending';
    const lbl = c.status === 'dispatched' ? '已发送' : c.status === 'synced_composer' ? '已填入' : '待同步';
    return `<div class="excal-inbox-row">
      <span class="excal-badge ${cls}">${lbl}</span>
      <span class="excal-inbox-text" title="${escapeHtml(c.prompt)}${c.nearestContext ? ` · 上下文: ${escapeHtml(c.nearestContext)}` : ''}">${escapeHtml(c.prompt)}</span>
      <span class="excal-inbox-actions">
        <button type="button" class="mini-btn" data-excal-fill="${escapeHtml(c.commandId)}">填入</button>
        <button type="button" class="mini-btn bar-primary" data-excal-send="${escapeHtml(c.commandId)}">发送</button>
      </span>
    </div>`;
  }).join('');
}

async function pollExcalidrawInbox(force = false) {
  if (state.excalPolling) return;
  const dlgOpen = Boolean($('dlg-excalidraw')?.open);
  if (!force && !dlgOpen && !state.excalHasAliveWatcher) return;
  state.excalPolling = true;
  try {
    const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'excalidraw_poll_commands' } }).catch(() => null);
    const sc = res?.structuredContent;
    if (!sc?.ok) return;
    if (dlgOpen) renderExcalidrawInbox(sc.recent || []);
    const autoSend = Boolean($('excal-auto-send-chk')?.checked);
    for (const cmd of (sc.pending || [])) {
      const targetMode = (cmd.mode === 'send_now' && !autoSend) ? 'composer' : cmd.mode;
      await applyExcalidrawCommand(cmd, targetMode);
    }
    if ((sc.pending || []).length && dlgOpen) {
      const after = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'excalidraw_poll_commands' } }).catch(() => null);
      if (after?.structuredContent?.ok) renderExcalidrawInbox(after.structuredContent.recent || []);
    }
  } finally {
    state.excalPolling = false;
  }
}

function ensureExcalidrawPollTimer() {
  if (state.excalPollTimer) return;
  state.excalPollTimer = setInterval(() => {
    if (document.hidden) return;
    pollExcalidrawInbox(false);
  }, 3000);
}

async function refreshExcalidrawStatus() {
  const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'excalidraw_status' } }).catch(() => null);
  const sc = res?.structuredContent;
  if (!sc?.ok) return;
  const sel = $('excal-vault-select');
  if (sel) {
    const vaults = sc.detectedVaults || [];
    sel.innerHTML = vaults.length
      ? vaults.map((v) => `<option value="${escapeHtml(v.suggestedDir)}">${escapeHtml(v.name)}${v.excalidrawPluginInstalled ? '（已装插件）' : '（需装 Excalidraw 插件）'}</option>`).join('') + '<option value="">自定义目录…</option>'
      : '<option value="">未检测到 Vault（请手动输入目录）</option>';
    if (!$('excal-target-input').value.trim() && vaults[0]?.suggestedDir) {
      $('excal-target-input').value = vaults[0].suggestedDir;
    }
  }
  const watchers = sc.watchers || [];
  state.excalHasAliveWatcher = watchers.some((w) => w.alive);
  renderExcalidrawWatchers(watchers);
  if (state.excalHasAliveWatcher) ensureExcalidrawPollTimer();
}

async function openExcalidrawDialog(ctx = {}) {
  state.excalCtx = ctx;
  if (ctx.scope && $('excal-scope-select')) $('excal-scope-select').value = ctx.scope;
  const st = $('excal-status-line');
  if (st) st.hidden = true;
  $('dlg-excalidraw')?.showModal();
  ensureExcalidrawPollTimer();
  await refreshExcalidrawStatus();
  await pollExcalidrawInbox(true);
}

async function runExcalidrawAction(action) {
  const btn = action === 'excalidraw_export' ? $('btn-excal-export') : (action === 'excalidraw_animate_draw' ? $('btn-excal-animate') : $('btn-excal-watch'));
  const st = $('excal-status-line');
  if (btn) btn.disabled = true;
  try {
    const args = { action, ...getExcalidrawFormArgs() };
    if (action === 'excalidraw_animate_draw') args.beatDelayMs = 450;
    const res = await app.callServerTool({ name: 'app_a2a_action', arguments: args });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      const stats = sc.stats || sc.initialStats || {};
      const out = sc.outputFile || sc.watcher?.outputFile || '';
      const modeLbl = action === 'excalidraw_export' ? '已增量导出' : (action === 'excalidraw_animate_draw' ? `已完成 ${sc.beatCount || ''} 节拍动态绘制` : '已启动独立监控');
      if (st) {
        st.hidden = false;
        st.textContent = `${modeLbl}：${out}（原型 ${sc.archetype || stats.archetype || 'global'} · 保留手绘 ${stats.preservedUserCount ?? 0} · 总元素 ${stats.totalElements ?? 0}）`;
      }
      showToast(action === 'excalidraw_watch_start' ? `已启动独立监控进程 PID ${sc.watcher?.pid || ''}` : `${modeLbl}`, 'ok');
      await refreshExcalidrawStatus();
    } else {
      showToast(sc?.error || '操作失败', 'err');
    }
  } catch (err) {
    showToast(`操作异常：${err?.message || err}`, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

function openEdgePopover(edgeId) {
  const edge = state.visibleEdges.find((e) => e.id === edgeId);
  if (!edge) return;
  state.activeEdgeId = edgeId;
  const meta = getEdgeMeta(edge.type);
  const byId = new Map((state.graph?.nodes || []).map((n) => [n.id, n]));
  $('edge-pop-type').textContent = `${meta.label}（${edge.origin === 'manual' ? '手动' : '自动'}）`;
  $('edge-pop-desc').textContent = `${byId.get(edge.source)?.title || edge.source.slice(0, 8)} → ${byId.get(edge.target)?.title || edge.target.slice(0, 8)}${edge.label ? ` · ${edge.label}` : ''}`;
  $('btn-edge-pop-delete').textContent = edge.origin === 'manual' ? '删除连线' : '隐藏此自动边';
  $('edge-popover').hidden = false;
  updateEdgeHighlightClasses();
}

function openCreateEdgeDialog(sourceId, targetId) {
  const byId = new Map((state.graph?.nodes || []).map((n) => [n.id, n]));
  const src = byId.get(sourceId); const dst = byId.get(targetId);
  if (!src || !dst || sourceId === targetId) return;
  state.pendingEdgeDraft = { source: sourceId, target: targetId };
  $('dlg-edge-endpoints').textContent = `${src.title}  →  ${dst.title}`;
  $('edge-type-select').value = 'feeds_context';
  $('edge-label-input').value = '';
  $('dlg-edge').showModal();
}

function setSpawnMode(mode) {
  state.spawnMode = mode === 'blank' ? 'blank' : 'task';
  document.querySelectorAll('[data-spawn-mode]').forEach((b) => {
    const act = b.dataset.spawnMode === state.spawnMode;
    b.classList.toggle('is-active', act);
    b.setAttribute('aria-selected', String(act));
  });
  const isBlank = state.spawnMode === 'blank';
  $('spawn-presets-wrap').hidden = isBlank;
  $('spawn-prompt-label').textContent = isBlank
    ? '初始备注（空白对话可留空，0 Token 预建节点）'
    : '首条任务指令（支持 Ctrl+Enter 快速创建）';
  $('spawn-prompt-input').placeholder = isBlank
    ? '空白空闲对话模式：留空直接创建，不消耗任何模型额度…'
    : '描述希望在画布中启动的新任务…（可点击上方模板快速填充）';
  $('btn-spawn-submit').textContent = isBlank ? '创建空白对话 (0 Token)' : '立即创建并派发';
}

function findZoneAtPoint(worldX, worldY) {
  for (const zb of state.computed.zoneBoxes || []) {
    if (zb.collapsed) continue;
    if (worldX >= zb.x && worldX <= zb.x + zb.w && worldY >= zb.y && worldY <= zb.y + zb.h) return zb;
  }
  return null;
}

function openSpawnDialog(sourceIds = [], opts = {}) {
  const ids = Array.from(new Set(sourceIds || []));
  const byId = new Map((state.graph?.nodes || []).map((n) => [n.id, n]));
  const labels = ids.map((id) => byId.get(id)?.title || id.slice(0, 8));
  $('dlg-spawn-sources').textContent = ids.length
    ? `将预载 ${ids.length} 个引用节点并自动连线：${labels.slice(0, 4).join('、')}${labels.length > 4 ? '…' : ''}`
    : '独立新会话（无前置引用，直接映射到画布与原生侧栏）';

  const projSel = $('spawn-project-select');
  const defaultProj = opts.projectId || (ids.length ? byId.get(ids[0])?.projectId : '') || 'outside-of-project';
  const zones = state.graph?.zones || [];
  const projOpts = zones.filter((z) => !z.isSystem).map((z) =>
    `<option value="${escapeHtml(z.id)}" ${z.id === defaultProj ? 'selected' : ''}>${escapeHtml(z.name)}</option>`
  );
  projOpts.push(`<option value="outside-of-project" ${defaultProj === 'outside-of-project' ? 'selected' : ''}>自由会话（Outside of Project）</option>`);
  projSel.innerHTML = projOpts.join('');

  const domSel = $('spawn-domain-select');
  if (domSel) {
    const domains = state.graph?.domains || [];
    domSel.innerHTML = domains.map((d) => `<option value="${escapeHtml(d.key)}">${escapeHtml(d.label)}</option>`).join('');
  }
  $('spawn-tier-select').value = opts.tier || 'S1';
  $('spawn-title-input').value = opts.initialTitle || '';
  $('spawn-prompt-input').value = opts.initialPrompt || '';
  $('spawn-pinned-chk').checked = Boolean(opts.pinned);

  state.spawnPlacement = opts.position && Number.isFinite(opts.position.x) && Number.isFinite(opts.position.y)
    ? { x: Math.round(opts.position.x), y: Math.round(opts.position.y), projectId: defaultProj, zoneName: opts.zoneName || '' }
    : null;
  state.spawnFromNoteId = opts.fromNoteId || '';

  const pill = $('spawn-placement-pill');
  if (pill) {
    if (state.spawnPlacement) {
      const zn = state.spawnPlacement.zoneName || (zones.find((z) => z.id === defaultProj)?.name || '自由星域');
      pill.textContent = `落点 (${state.spawnPlacement.x}, ${state.spawnPlacement.y}) · 星域：${zn}`;
    } else {
      pill.textContent = ids.length ? '落点：将自动落在引用节点右侧并建立 spawns 连线' : '落点：将按当前项目星域自动零重叠落点';
    }
  }

  $('dlg-spawn').dataset.sourceIds = JSON.stringify(ids);
  setSpawnMode(opts.mode || 'task');
  $('dlg-spawn').showModal();
  requestAnimationFrame(() => $('spawn-prompt-input').focus());
}

// ---------------------------------------------------------------------------
// Spatial Sticky Notes (Excalidraw Annotations)
// ---------------------------------------------------------------------------

function renderStickyNotes() {
  const layer = $('notes-layer');
  if (!layer) return;
  const notes = state.graph?.stickyNotes || state.stickyNotes || [];
  state.stickyNotes = notes;
  layer.innerHTML = '';
  state.noteEls.clear();
  for (const nt of notes) {
    const el = document.createElement('div');
    el.className = 'sticky-note';
    el.dataset.noteId = nt.id;
    el.dataset.noteColor = nt.color || 'amber';
    el.style.left = `${nt.x}px`;
    el.style.top = `${nt.y}px`;
    el.style.width = `${nt.w || 210}px`;
    el.style.height = `${nt.h || 148}px`;
    el.innerHTML = `
      <div class="note-bar" data-drag-note="${escapeHtml(nt.id)}">
        <div class="note-swatches">
          ${['amber', 'sky', 'mint', 'violet', 'slate'].map((c) => `<button type="button" class="note-swatch" data-note-color-pick="${c}" data-nc="${c}" data-note-id="${escapeHtml(nt.id)}" title="切换便签色"></button>`).join('')}
        </div>
        <div class="note-actions">
          <button type="button" class="note-act-btn" data-note-to-task="${escapeHtml(nt.id)}" title="将此便签转为新建对话任务" aria-label="转为对话任务"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" stroke-linecap="round" stroke-linejoin="round"></path></svg></button>
          <button type="button" class="note-act-btn" data-note-del="${escapeHtml(nt.id)}" title="删除便签" aria-label="删除便签">×</button>
        </div>
      </div>
      <textarea class="note-textarea" data-note-text="${escapeHtml(nt.id)}" placeholder="随手记下想法…（点右上箭头可一键转为对话任务）">${escapeHtml(nt.text || '')}</textarea>
    `;
    layer.appendChild(el);
    state.noteEls.set(nt.id, el);
  }
}

async function createStickyNoteAt(worldX, worldY) {
  const res = await app.callServerTool({
    name: 'app_save_layout',
    arguments: { upsertNote: { x: Math.round(worldX - 105), y: Math.round(worldY - 20), text: '', color: 'amber' } },
  }).catch(() => null);
  const note = res?.structuredContent?.note;
  if (!note) { showToast('创建便签失败', 'err'); return; }
  if (!state.graph.stickyNotes) state.graph.stickyNotes = [];
  state.graph.stickyNotes = [note, ...state.graph.stickyNotes.filter((n) => n.id !== note.id)];
  renderStickyNotes();
  const ta = state.noteEls.get(note.id)?.querySelector('textarea');
  if (ta) ta.focus();
  if (!state.toolLocked) setToolMode('move');
}

// ---------------------------------------------------------------------------
// Excalidraw Right-Click Context Menu
// ---------------------------------------------------------------------------

function hideContextMenu() {
  const m = $('ctx-menu');
  if (m) m.hidden = true;
}

function openContextMenu(e) {
  e.preventDefault();
  const menu = $('ctx-menu');
  if (!menu) return;
  const w = screenToWorld(e.clientX, e.clientY);
  const nodeEl = e.target.closest?.('[data-node-id]');
  const noteEl = e.target.closest?.('[data-note-id]');
  const hitZone = findZoneAtPoint(w.x, w.y);
  const items = [];

  if (nodeEl) {
    const nid = nodeEl.dataset.nodeId;
    const node = state.visibleNodes.find((n) => n.id === nid);
    items.push(
      { label: '直达原生对话流', kbd: '双击', run: () => jumpToConversation(nid) },
      { label: '基于此节点新建派生任务', kbd: 'N', run: () => openSpawnDialog([nid], { projectId: node?.projectId, position: { x: Math.round(w.x + 180), y: Math.round(w.y - 40) } }) },
      { label: '注入当前输入框', run: () => injectNodesIntoCurrentChat([nid]) },
      { label: '发起 A2A 引用连线', kbd: 'C', run: () => { setToolMode('wire'); startWireDrag(nid, null, $('viewport')); } },
      { label: '导出到 Obsidian Excalidraw', run: () => openExcalidrawDialog({ scope: 'conversation', conversationId: nid }) },
      { label: '动态转译此会话长链到 Excalidraw', run: async () => { await openExcalidrawDialog({ scope: 'conversation', conversationId: nid }); await runExcalidrawAction('excalidraw_animate_draw'); } },
      { sep: true },
      { label: node?.pinned ? '取消置顶' : '置顶此节点', run: async () => { await app.callServerTool({ name: 'app_reassign_zone', arguments: { conversationId: nid, pinned: !node?.pinned } }); await refreshGraph(false, true); } },
      { label: node?.archived ? '从归档恢复至左侧' : '无损归档隐藏', danger: !node?.archived, run: async () => { await app.callServerTool({ name: 'app_reassign_zone', arguments: { conversationId: nid, archived: !node?.archived } }); await refreshGraph(false, true); } },
    );
  } else if (noteEl) {
    const noteId = noteEl.dataset.noteId;
    const nt = (state.graph?.stickyNotes || []).find((x) => x.id === noteId);
    items.push(
      { label: '转为新建对话任务', run: () => openSpawnDialog([], { initialPrompt: nt?.text || '', position: { x: nt?.x || w.x, y: nt?.y || w.y }, fromNoteId: noteId }) },
      { label: '转为空白空闲对话', run: () => openSpawnDialog([], { mode: 'blank', initialTitle: (nt?.text || '').slice(0, 32), position: { x: nt?.x || w.x, y: nt?.y || w.y }, fromNoteId: noteId }) },
      { sep: true },
      { label: '删除便签', danger: true, run: async () => { await app.callServerTool({ name: 'app_save_layout', arguments: { deleteNoteId: noteId } }); state.graph.stickyNotes = (state.graph.stickyNotes || []).filter((x) => x.id !== noteId); renderStickyNotes(); } },
    );
  } else {
    const zp = hitZone ? { projectId: hitZone.id, zoneName: hitZone.name } : {};
    const pos = { x: Math.round(w.x - NODE_W / 2), y: Math.round(w.y - NODE_H / 2) };
    items.push(
      { label: hitZone ? `在「${hitZone.name.slice(0, 14)}」新建任务` : '在此处新建任务 / 对话', kbd: 'N', run: () => openSpawnDialog([], { ...zp, position: pos, mode: 'task' }) },
      { label: '在此处新建空白对话 (0 Token)', run: () => openSpawnDialog([], { ...zp, position: pos, mode: 'blank' }) },
      { label: '在此处放置空间便签', kbd: 'T', run: () => createStickyNoteAt(w.x, w.y) },
      { sep: true },
      { label: '适配全图视野', kbd: 'F', run: () => fitToView(56, false) },
      { label: 'Obsidian Excalidraw 镜像…', run: () => openExcalidrawDialog(hitZone ? { scope: 'project', projectId: hitZone.id } : {}) },
      { label: '快捷键速查表', kbd: '?', run: () => $('dlg-shortcuts').showModal() },
    );
  }

  menu.innerHTML = items.map((it, idx) => it.sep
    ? '<div class="ctx-sep" role="separator"></div>'
    : `<button type="button" class="ctx-item ${it.danger ? 'is-danger' : ''}" role="menuitem" data-ctx-idx="${idx}"><span>${escapeHtml(it.label)}</span>${it.kbd ? `<span class="ctx-kbd">${escapeHtml(it.kbd)}</span>` : ''}</button>`
  ).join('');
  menu._actions = items;
  menu.style.left = `${Math.min(window.innerWidth - 230, Math.max(8, e.clientX))}px`;
  menu.style.top = `${Math.min(window.innerHeight - 240, Math.max(8, e.clientY))}px`;
  menu.hidden = false;
}

async function copyTextWithFallback(text, title = '复制内容') {
  let ok = false;
  try { if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(text); ok = true; } } catch { ok = false; }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select(); ok = document.execCommand('copy'); ta.remove();
    } catch { ok = false; }
  }
  if (ok) showToast(`已复制：${title}`, 'ok');
  else { $('dlg-copy-title').textContent = title; $('dlg-copy-text').value = text; $('dlg-copy').showModal(); $('dlg-copy-text').select(); }
}

async function injectNodesIntoCurrentChat(nodeIds) {
  if (!nodeIds.length) return;
  try {
    const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'build_context_bundle', nodeIds } });
    const bundle = res?.structuredContent;
    if (!bundle?.ok) { showToast(bundle?.error || '构建引用包失败', 'err'); return; }
    if (app.getHostCapabilities()?.updateModelContext) {
      const label = nodeIds.length === 1 ? `A2A引用: ${bundle.cards[0]?.title?.slice(0, 18) || nodeIds[0].slice(0, 8)}` : `A2A引用包 (${bundle.count}节点)`;
      await app.updateModelContext({
        content: [{ type: 'text', text: bundle.markdown, _meta: { 'com.google.antigravity/ui': { label, description: `来自 A2A 蜂群画布的 ${bundle.count} 个对话引用上下文` } } }],
      });
      showToast(`已挂载到当前输入框：${label}`, 'ok');
    } else {
      await copyTextWithFallback(bundle.markdown, `A2A 引用包 (${bundle.count} 节点)`);
    }
  } catch (err) {
    showToast(`注入失败：${err?.message || err}`, 'err');
  }
}

function getBridgeScriptPath() {
  return state.graph?.bridgeScriptPath || '~/.gemini/config/plugins/antigravity-swarm-canvas/server/ls-bridge.mjs';
}

function buildHideBridgeCommand(keepPinned) {
  return `node "${getBridgeScriptPath()}" hide-sidebar ${keepPinned ? '--keep-pinned' : '--no-keep-pinned'}`;
}

function buildRestoreBridgeCommand() {
  return `node "${getBridgeScriptPath()}" restore-sidebar`;
}

function buildCreateBlankBridgeCommand({ title, projectId, tier, domain, pinned, position }) {
  const parts = [`node "${getBridgeScriptPath()}" create-session --allow-blank`];
  if (title) parts.push(`--title="${String(title).replace(/"/g, "'")}"`);
  if (projectId) parts.push(`--project="${projectId}"`);
  if (tier) parts.push(`--tier="${tier}"`);
  if (domain) parts.push(`--domain="${domain}"`);
  if (pinned) parts.push('--pinned');
  if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) {
    parts.push(`--x=${Math.round(position.x)} --y=${Math.round(position.y)}`);
  }
  return parts.join(' ');
}

async function openSidebarDialog() {
  const sb = state.graph?.sidebarStatus || {};
  const lsLive = Boolean(state.graph?.lsAvailable);
  const canHostMsg = Boolean(app.getHostCapabilities?.()?.message);
  const isMostlyHidden = sb.activeInSidebar <= 5 && sb.hasRestoreSnapshot;
  $('dlg-sidebar-title').textContent = isMostlyHidden ? '还原左侧原生列表' : '左侧列表无损收纳';
  $('dlg-sidebar-body').textContent = '正在计算影响范围（dryRun 预览）…';
  $('btn-sidebar-restore').hidden = !sb.hasRestoreSnapshot;
  $('btn-sidebar-confirm').hidden = isMostlyHidden;
  $('sidebar-keep-pinned-wrap').hidden = isMostlyHidden;
  if (lsLive) {
    $('btn-sidebar-confirm').textContent = '确认执行收纳';
    $('btn-sidebar-restore').textContent = '一键还原左侧列表';
  } else if (canHostMsg) {
    $('btn-sidebar-confirm').textContent = '委托当前对话执行收纳';
    $('btn-sidebar-restore').textContent = '委托当前对话还原列表';
  } else {
    $('btn-sidebar-confirm').textContent = '复制一键收纳命令';
    $('btn-sidebar-restore').textContent = '复制一键还原命令';
  }
  $('dlg-sidebar').showModal();
  await refreshSidebarPreview();
}

async function refreshSidebarPreview() {
  const keepPinned = $('chk-keep-pinned').checked;
  const sb = state.graph?.sidebarStatus || {};
  const lsLive = Boolean(state.graph?.lsAvailable);
  const canHostMsg = Boolean(app.getHostCapabilities?.()?.message);
  try {
    const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'hide_sidebar', keepPinned, dryRun: true } });
    const d = res?.structuredContent;
    if (d?.ok) {
      const modeTip = lsLive
        ? ''
        : (canHostMsg
          ? ' [侧边栏宿主联动：确认后将自动委托当前对话 Agent 调用官方 ConversationService 执行并双写快照]'
          : ' [全局视图模式：点击下方按钮复制官方桥接命令，粘贴到任意对话即可一键执行]');
      $('dlg-sidebar-body').textContent = [
        `将无损归档 ${d.wouldArchiveCount} 条左侧对话（保留置顶 ${d.keptPinnedCount} 条 · 已有归档 ${d.alreadyArchivedCount} 条）。`,
        sb.hasRestoreSnapshot ? `已检测到可用回滚快照（${sb.snapshotCount} 条）。` : '执行前会自动双重落盘回滚快照。',
        modeTip,
      ].filter(Boolean).join(' ');
    }
  } catch (err) {
    $('dlg-sidebar-body').textContent = `预览失败：${err?.message || err}`;
  }
}

function scheduleSaveLayout() {
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(async () => {
    const payload = { layoutMode: state.layoutMode, nodePositions: state.pendingSave.nodePositions, zonePositions: state.pendingSave.zonePositions };
    state.pendingSave = { nodePositions: {}, zonePositions: {} };
    try { await app.callServerTool({ name: 'app_save_layout', arguments: payload }); } catch (err) { showToast(`保存坐标失败：${err?.message || err}`, 'warn'); }
  }, 280);
}

async function refreshGraph(forceRefresh = false, silent = false) {
  try {
    const res = await app.callServerTool({
      name: 'app_get_graph',
      arguments: {
        forceRefresh: Boolean(forceRefresh),
        etag: forceRefresh ? '' : (state.graphEtag || ''),
      },
    });
    const sc = res?.structuredContent;
    if (sc?.unchanged === true) {
      if (sc.etag) state.graphEtag = sc.etag;
      if (!silent) showToast('图谱已是最新（ETag 命中）', 'ok', { duration: 1800 });
      return;
    }
    if (sc?.nodes) {
      state.graphEtag = sc.etag || '';
      state.graph = sc;
      if (!silent) showToast(`已刷新：${state.graph.stats.nodeCount} 节点 / ${state.graph.stats.edgeCount} 边`, 'ok');
      updateHeaderStats();
      renderZonesAndNodes();
      if ($('dlg-overview').open) renderOverviewModal();
      if ($('dlg-steward').open) renderStewardRuns();
    }
  } catch (err) {
    showToast(`刷新图谱失败：${err?.message || err}`, 'err');
  }
}

function findDropZoneAt(worldX, worldY, excludeNodeId) {
  if (state.layoutMode !== 'project_zones') return null;
  for (const zb of state.computed.zoneBoxes) {
    if (zb.collapsed) continue;
    if (worldX >= zb.x && worldX <= zb.x + zb.w && worldY >= zb.y && worldY <= zb.y + zb.h) {
      const node = state.visibleNodes.find((n) => n.id === excludeNodeId);
      if (node && node.zoneId !== zb.id) return zb;
    }
  }
  return null;
}

function startWireDrag(sourceId, pointerId, vp) {
  const p = state.computed.nodePos.get(sourceId);
  if (!p) return;
  const startX = p.x + NODE_W; const startY = p.y + NODE_H / 2;
  state.drag = { kind: 'wire', sourceId, startX, startY, targetId: null };
  vp.classList.add('is-wiring');
  const o = $('draft-origin');
  o.setAttribute('cx', startX + EDGE_SVG_OFFSET); o.setAttribute('cy', startY + EDGE_SVG_OFFSET);
  o.hidden = false; $('draft-wire').hidden = false;
  if (pointerId !== null) try { vp.setPointerCapture(pointerId); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// Viewport Pointer Interactions
// ---------------------------------------------------------------------------

function bindViewportInteractions() {
  const vp = $('viewport');
  const draftWire = $('draft-wire');
  const draftOrigin = $('draft-origin');
  const marqueeBox = $('marquee-box');
  const marqueeCount = $('marquee-count');

  vp.addEventListener('wheel', (e) => {
    e.preventDefault();
    setInteracting(true);
    clearTimeout(state.wheelEndTimer);
    state.wheelEndTimer = setTimeout(() => {
      if (!state.drag) setInteracting(false);
      updateOffscreenCulling();
    }, 140);
    const rect = vp.getBoundingClientRect();
    const px = e.clientX - rect.left; const py = e.clientY - rect.top;
    const nextScale = Math.max(0.2, Math.min(2.2, state.camTarget.scale * (e.deltaY < 0 ? 1.14 : 0.875)));
    const ratio = nextScale / state.camTarget.scale;
    animateCameraTo(px - (px - state.camTarget.x) * ratio, py - (py - state.camTarget.y) * ratio, nextScale);
  }, { passive: false });

  // Lightweight hover edge reveal in 'focus' edge mode
  const nodesLayerEl = $('nodes-layer');
  if (nodesLayerEl) {
    nodesLayerEl.addEventListener('pointerover', (e) => {
      if (state.drag) return;
      const card = e.target.closest?.('[data-node-id]');
      const nid = card?.dataset?.nodeId || null;
      if (nid && nid !== state.hoverNodeId) {
        state.hoverNodeId = nid;
        if (state.edgeDisplayMode === 'focus' || state.focusEgo) updateEdgeHighlightClasses();
      }
    });
    nodesLayerEl.addEventListener('pointerout', (e) => {
      const card = e.target.closest?.('[data-node-id]');
      if (!card) return;
      const rel = e.relatedTarget?.closest?.('[data-node-id]');
      if (rel?.dataset?.nodeId === card.dataset.nodeId) return;
      if (state.hoverNodeId === card.dataset.nodeId) {
        state.hoverNodeId = null;
        if (state.edgeDisplayMode === 'focus' || state.focusEgo) updateEdgeHighlightClasses();
      }
    });
  }

  vp.addEventListener('dblclick', (e) => {
    const nodeEl = e.target.closest?.('[data-node-id]');
    if (nodeEl) {
      e.stopPropagation();
      jumpToConversation(nodeEl.dataset.nodeId);
      return;
    }
    if (e.target.closest?.('.sticky-note, .zone-head, .port, button, input, textarea')) return;
    const w = screenToWorld(e.clientX, e.clientY);
    const hitZone = findZoneAtPoint(w.x, w.y);
    openSpawnDialog([], {
      projectId: hitZone && state.layoutMode === 'project_zones' ? hitZone.id : undefined,
      zoneName: hitZone?.name || '',
      position: { x: Math.round(w.x - NODE_W / 2), y: Math.round(w.y - NODE_H / 2) },
    });
  });

  vp.addEventListener('contextmenu', openContextMenu);

  vp.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    $('sky-popover').hidden = true;
    hideContextMenu();

    // Spatial sticky note controls
    const noteToTask = e.target.closest('[data-note-to-task]');
    if (noteToTask) {
      e.stopPropagation();
      const nid = noteToTask.dataset.noteToTask;
      const nt = (state.graph?.stickyNotes || []).find((x) => x.id === nid);
      if (nt) openSpawnDialog([], { initialPrompt: nt.text || '', position: { x: nt.x, y: nt.y }, fromNoteId: nid });
      return;
    }
    const noteDel = e.target.closest('[data-note-del]');
    if (noteDel) {
      e.stopPropagation();
      const nid = noteDel.dataset.noteDel;
      app.callServerTool({ name: 'app_save_layout', arguments: { deleteNoteId: nid } }).catch(() => {});
      state.graph.stickyNotes = (state.graph.stickyNotes || []).filter((x) => x.id !== nid);
      renderStickyNotes();
      return;
    }
    const noteCol = e.target.closest('[data-note-color-pick]');
    if (noteCol) {
      e.stopPropagation();
      const nid = noteCol.dataset.noteId;
      const color = noteCol.dataset.noteColorPick;
      const nt = (state.graph?.stickyNotes || []).find((x) => x.id === nid);
      if (nt) {
        nt.color = color;
        state.noteEls.get(nid)?.setAttribute('data-note-color', color);
        app.callServerTool({ name: 'app_save_layout', arguments: { upsertNote: { id: nid, x: nt.x, y: nt.y, text: nt.text, color } } }).catch(() => {});
      }
      return;
    }
    const noteBar = e.target.closest('[data-drag-note]');
    if (noteBar && !state.spaceHeld) {
      e.stopPropagation();
      const nid = noteBar.dataset.dragNote;
      const nt = (state.graph?.stickyNotes || []).find((x) => x.id === nid);
      if (nt) {
        state.drag = { kind: 'note', noteId: nid, startClientX: e.clientX, startClientY: e.clientY, origX: nt.x, origY: nt.y, moved: false };
        state.noteEls.get(nid)?.classList.add('is-dragging');
        vp.setPointerCapture(e.pointerId);
      }
      return;
    }
    if (e.target.closest?.('.note-textarea')) { e.stopPropagation(); return; }

    // Zone quick "+ New Task" button
    const zAdd = e.target.closest('[data-zone-add]');
    if (zAdd) {
      e.stopPropagation();
      const zid = zAdd.dataset.zoneAdd;
      const zb = state.computed.zoneBoxes.find((z) => z.id === zid);
      const pos = zb ? { x: Math.round(zb.x + 24), y: Math.round(zb.y + zb.h - 24) } : undefined;
      openSpawnDialog([], {
        projectId: state.layoutMode === 'project_zones' ? zid : undefined,
        zoneName: zb?.name || '',
        position: pos,
      });
      return;
    }

    // Excalidraw Create stamp tool (4 / N)
    if (!state.spaceHeld && state.toolMode === 'create' && !e.target.closest?.('button, .node-quick-bar')) {
      e.stopPropagation();
      const w = screenToWorld(e.clientX, e.clientY);
      const hitZone = findZoneAtPoint(w.x, w.y);
      openSpawnDialog([], {
        projectId: hitZone && state.layoutMode === 'project_zones' ? hitZone.id : undefined,
        zoneName: hitZone?.name || '',
        position: { x: Math.round(w.x - NODE_W / 2), y: Math.round(w.y - NODE_H / 2) },
      });
      if (!state.toolLocked) setToolMode('move');
      return;
    }

    // Excalidraw Sticky Note tool (6 / T)
    if (!state.spaceHeld && state.toolMode === 'note' && !e.target.closest?.('button')) {
      e.stopPropagation();
      const w = screenToWorld(e.clientX, e.clientY);
      createStickyNoteAt(w.x, w.y);
      return;
    }

    // Hand tool (1 / H) always pans anywhere
    if (state.toolMode === 'hand' && !e.target.closest?.('button')) {
      e.stopPropagation();
      state.camVel.vx = 0; state.camVel.vy = 0;
      state.drag = { kind: 'pan', startClientX: e.clientX, startClientY: e.clientY, lastX: e.clientX, lastY: e.clientY, lastT: performance.now(), vx: 0, vy: 0, origCamX: state.camera.x, origCamY: state.camera.y, moved: false };
      vp.classList.add('is-panning'); vp.setPointerCapture(e.pointerId);
      return;
    }

    const swBtn = e.target.closest('[data-open-swarm]');
    if (swBtn) {
      e.stopPropagation();
      swarmBoard?.open(swBtn.dataset.openSwarm);
      return;
    }

    const nqBtn = e.target.closest('[data-nq]');
    if (nqBtn) {
      e.stopPropagation();
      const nid = nqBtn.dataset.nodeId;
      const act = nqBtn.dataset.nq;
      if (act === 'jump') jumpToConversation(nid);
      else if (act === 'focus') {
        state.selectedIds = new Set([nid]);
        state.focusEgo = true;
        $('btn-toggle-focus-ego').classList.add('is-on');
        $('btn-toggle-focus-ego').setAttribute('aria-pressed', 'true');
        updateA2aBar(); panToNode(nid, 0.96); openInspector(nid);
      } else if (act === 'inject') injectNodesIntoCurrentChat([nid]);
      else if (act === 'wire') { setToolMode('wire'); startWireDrag(nid, null, vp); }
      return;
    }

    const portEl = e.target.closest('[data-port="out"]');
    if (portEl) { e.stopPropagation(); startWireDrag(portEl.dataset.nodeId, e.pointerId, vp); return; }

    const colBtn = e.target.closest('[data-collapse-zone]');
    if (colBtn) {
      e.stopPropagation();
      const zid = colBtn.dataset.collapseZone;
      const cur = Boolean(state.graph?.layout?.collapsedZones?.[zid]);
      if (cur) delete state.graph.layout.collapsedZones[zid];
      else state.graph.layout.collapsedZones[zid] = true;
      renderZonesAndNodes();
      app.callServerTool({ name: 'app_save_layout', arguments: { collapsedZones: { [zid]: !cur } } }).catch(() => {});
      return;
    }

    const edgeHit = e.target.closest('[data-edge-id]');
    if (edgeHit) { e.stopPropagation(); openEdgePopover(edgeHit.dataset.edgeId); return; }

    const nodeEl = e.target.closest('[data-node-id]');
    if (nodeEl && !state.spaceHeld) {
      e.stopPropagation();
      const nodeId = nodeEl.dataset.nodeId;
      if (state.toolMode === 'wire') { startWireDrag(nodeId, e.pointerId, vp); return; }
      const p = state.computed.nodePos.get(nodeId);
      if (!p) return;
      const isGroup = state.selectedIds.has(nodeId) && state.selectedIds.size > 1 && !e.shiftKey;
      const dragIds = isGroup ? Array.from(state.selectedIds) : [nodeId];
      const origPositions = {};
      for (const id of dragIds) { const np = state.computed.nodePos.get(id); if (np) origPositions[id] = { x: np.x, y: np.y }; }
      const ws = screenToWorld(e.clientX, e.clientY);
      state.drag = { kind: 'node', nodeId, dragIds, origPositions, startClientX: e.clientX, startClientY: e.clientY, wStartX: ws.x, wStartY: ws.y, origX: p.x, origY: p.y, moved: false, shiftKey: e.shiftKey, hoverZoneId: null };
      for (const id of dragIds) state.nodeEls.get(id)?.classList.add('is-dragging');
      setInteracting(true);
      vp.setPointerCapture(e.pointerId);
      return;
    }

    const zoneHead = e.target.closest('[data-drag-zone]');
    if (zoneHead && !state.spaceHeld && state.toolMode !== 'box') {
      e.stopPropagation();
      const zid = zoneHead.dataset.dragZone;
      const zb = state.computed.zoneBoxes.find((z) => z.id === zid);
      if (!zb) return;
      const nodeOrig = {};
      for (const nid of zb.nodeIds) { const np = state.computed.nodePos.get(nid); if (np) nodeOrig[nid] = { x: np.x, y: np.y }; }
      state.drag = { kind: 'zone', zoneId: zid, startClientX: e.clientX, startClientY: e.clientY, origZoneX: zb.x, origZoneY: zb.y, nodeIds: [...zb.nodeIds], nodeOrig, moved: false };
      setInteracting(true);
      vp.setPointerCapture(e.pointerId);
      return;
    }

    if (!state.spaceHeld && (state.toolMode === 'box' || e.shiftKey)) {
      const r = vp.getBoundingClientRect();
      state.drag = { kind: 'marquee', startX: e.clientX - r.left, startY: e.clientY - r.top, additive: e.shiftKey, hits: [] };
      marqueeBox.hidden = false; setInteracting(true); vp.setPointerCapture(e.pointerId); return;
    }

    state.camVel.vx = 0; state.camVel.vy = 0;
    state.drag = { kind: 'pan', startClientX: e.clientX, startClientY: e.clientY, lastX: e.clientX, lastY: e.clientY, lastT: performance.now(), vx: 0, vy: 0, origCamX: state.camera.x, origCamY: state.camera.y, moved: false };
    setInteracting(true);
    vp.classList.add('is-panning'); vp.setPointerCapture(e.pointerId);
  });

  vp.addEventListener('pointermove', (e) => {
    const vpr = vp.getBoundingClientRect();
    if (vpr.width > 0 && vpr.height > 0) {
      const nx = ((e.clientX - vpr.left) / vpr.width) * 2 - 1;
      const ny = ((e.clientY - vpr.top) / vpr.height) * 2 - 1;
      starfield?.setPointer(nx, ny);
    }
    const d = state.drag;
    if (!d) return;
    if (d.kind === 'pan') {
      const dx = e.clientX - d.startClientX; const dy = e.clientY - d.startClientY;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
      const now = performance.now(); const dt = Math.max(8, now - d.lastT);
      d.vx = ((e.clientX - d.lastX) / dt) * 16; d.vy = ((e.clientY - d.lastY) / dt) * 16;
      d.lastX = e.clientX; d.lastY = e.clientY; d.lastT = now;
      setCameraImmediate(d.origCamX + dx, d.origCamY + dy, state.camera.scale);
      return;
    }
    if (d.kind === 'marquee') {
      const r = vp.getBoundingClientRect();
      const cx = e.clientX - r.left; const cy = e.clientY - r.top;
      const left = Math.min(d.startX, cx); const top = Math.min(d.startY, cy);
      const w = Math.abs(cx - d.startX); const h = Math.abs(cy - d.startY);
      marqueeBox.style.left = `${left}px`; marqueeBox.style.top = `${top}px`;
      marqueeBox.style.width = `${w}px`; marqueeBox.style.height = `${h}px`;
      const w1 = screenToWorld(r.left + left, r.top + top);
      const w2 = screenToWorld(r.left + left + w, r.top + top + h);
      const hits = [];
      for (const n of state.visibleNodes) {
        if (!state.nodeEls.has(n.id)) continue;
        const p = state.computed.nodePos.get(n.id); if (!p) continue;
        const hit = !(p.x + NODE_W < w1.x || p.x > w2.x || p.y + NODE_H < w1.y || p.y > w2.y);
        if (hit) hits.push(n.id);
        state.nodeEls.get(n.id)?.classList.toggle('is-wire-target', hit);
      }
      d.hits = hits; marqueeCount.textContent = String(hits.length); return;
    }
    if (d.kind === 'node') {
      if (Math.abs(e.clientX - d.startClientX) > 4 || Math.abs(e.clientY - d.startClientY) > 4) d.moved = true;
      if (!d.moved) return;
      const w = screenToWorld(e.clientX, e.clientY);
      let dx = w.x - d.wStartX; let dy = w.y - d.wStartY;
      if (d.dragIds.length === 1) {
        const sn = computeSnapAndShowGuides(d.nodeId, Math.round(d.origX + dx), Math.round(d.origY + dy));
        dx = sn.x - d.origX; dy = sn.y - d.origY;
      } else hideSnapGuides();
      for (const id of d.dragIds) {
        const o = d.origPositions[id]; if (!o) continue;
        const nx = Math.round(o.x + dx); const ny = Math.round(o.y + dy);
        state.computed.nodePos.set(id, { x: nx, y: ny });
        const el = state.nodeEls.get(id); if (el) { el.style.left = `${nx}px`; el.style.top = `${ny}px`; }
      }
      if (d.dragIds.length === 1) {
        const p = state.computed.nodePos.get(d.nodeId);
        const dropZ = p ? findDropZoneAt(p.x + NODE_W / 2, p.y + NODE_H / 2, d.nodeId) : null;
        if (d.hoverZoneId && d.hoverZoneId !== dropZ?.id) state.zoneEls.get(d.hoverZoneId)?.classList.remove('is-drop-target');
        if (dropZ) { state.zoneEls.get(dropZ.id)?.classList.add('is-drop-target'); d.hoverZoneId = dropZ.id; }
        else d.hoverZoneId = null;
      }
      updateEdgesForNodes(d.dragIds); return;
    }
    if (d.kind === 'zone') {
      const dx = (e.clientX - d.startClientX) / state.camera.scale;
      const dy = (e.clientY - d.startClientY) / state.camera.scale;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) d.moved = true;
      if (!d.moved) return;
      const zb = state.computed.zoneBoxes.find((z) => z.id === d.zoneId);
      if (zb) {
        zb.x = Math.round(d.origZoneX + dx); zb.y = Math.round(d.origZoneY + dy);
        const zel = state.zoneEls.get(d.zoneId); if (zel) { zel.style.left = `${zb.x}px`; zel.style.top = `${zb.y}px`; }
      }
      for (const nid of d.nodeIds) {
        const o = d.nodeOrig[nid]; if (!o) continue;
        const nx = Math.round(o.x + dx); const ny = Math.round(o.y + dy);
        state.computed.nodePos.set(nid, { x: nx, y: ny });
        const el = state.nodeEls.get(nid); if (el) { el.style.left = `${nx}px`; el.style.top = `${ny}px`; }
      }
      updateEdgesForNodes(d.nodeIds); return;
    }
    if (d.kind === 'note') {
      const dx = (e.clientX - d.startClientX) / state.camera.scale;
      const dy = (e.clientY - d.startClientY) / state.camera.scale;
      if (Math.abs(dx) > 2 || Math.abs(dy) > 2) d.moved = true;
      const nt = (state.graph?.stickyNotes || []).find((x) => x.id === d.noteId);
      if (nt) {
        nt.x = Math.round(d.origX + dx); nt.y = Math.round(d.origY + dy);
        const el = state.noteEls.get(d.noteId);
        if (el) { el.style.left = `${nt.x}px`; el.style.top = `${nt.y}px`; }
      }
      return;
    }
    if (d.kind === 'wire') {
      const w = screenToWorld(e.clientX, e.clientY);
      const card = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('[data-node-id]');
      const tid = card && card.dataset.nodeId !== d.sourceId ? card.dataset.nodeId : null;
      if (d.targetId && d.targetId !== tid) state.nodeEls.get(d.targetId)?.classList.remove('is-wire-target');
      if (tid) {
        state.nodeEls.get(tid)?.classList.add('is-wire-target');
        const tp = state.computed.nodePos.get(tid);
        if (tp) draftWire.setAttribute('d', bezierPath(d.startX, d.startY, tp.x, tp.y + NODE_H / 2));
      } else draftWire.setAttribute('d', bezierPath(d.startX, d.startY, w.x, w.y));
      d.targetId = tid;
    }
  });

  vp.addEventListener('pointerup', async (e) => {
    const d = state.drag;
    if (!d) return;
    state.drag = null;
    setInteracting(false);
    vp.classList.remove('is-panning', 'is-wiring');
    hideSnapGuides();
    try { vp.releasePointerCapture(e.pointerId); } catch { /* ignore */ }

    if (d.kind === 'pan') {
      if (!d.moved) { $('edge-popover').hidden = true; state.activeEdgeId = null; updateEdgeHighlightClasses(); }
      else { state.camVel.vx = Math.max(-36, Math.min(36, d.vx)); state.camVel.vy = Math.max(-36, Math.min(36, d.vy)); ensureCameraLoop(); }
      return;
    }
    if (d.kind === 'marquee') {
      marqueeBox.hidden = true;
      for (const el of state.nodeEls.values()) el.classList.remove('is-wire-target');
      if (d.hits.length) {
        state.selectedIds = d.additive ? new Set([...state.selectedIds, ...d.hits]) : new Set(d.hits);
        showToast(`已框选 ${state.selectedIds.size} 个节点`, 'ok', { duration: 1800 });
      } else if (!d.additive) state.selectedIds.clear();
      updateA2aBar(); highlightSelectionClasses(); updateEdgeHighlightClasses(); return;
    }
    if (d.kind === 'node') {
      for (const id of d.dragIds) state.nodeEls.get(id)?.classList.remove('is-dragging');
      if (d.hoverZoneId) state.zoneEls.get(d.hoverZoneId)?.classList.remove('is-drop-target');
      if (!d.moved) {
        if (d.shiftKey) {
          if (state.selectedIds.has(d.nodeId)) state.selectedIds.delete(d.nodeId); else state.selectedIds.add(d.nodeId);
          updateA2aBar(); highlightSelectionClasses(); updateEdgeHighlightClasses();
        } else {
          if (!state.selectedIds.has(d.nodeId)) state.selectedIds = new Set([d.nodeId]);
          updateA2aBar(); openInspector(d.nodeId);
        }
        return;
      }
      state.undoStack.push({ nodes: d.origPositions, zones: {} });
      if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
      state.redoStack = [];
      updateUndoRedoButtons();
      for (const id of d.dragIds) {
        const fp = state.computed.nodePos.get(id); if (!fp) continue;
        state.graph.layout.nodePositions[id] = fp;
        state.pendingSave.nodePositions[id] = fp;
        triggerClassPulse(state.nodeEls.get(id), 'is-settling', 280);
      }
      if (d.dragIds.length === 1 && d.hoverZoneId && state.layoutMode === 'project_zones') {
        const tn = state.graph.nodes.find((n) => n.id === d.nodeId);
        const tz = state.graph.zones.find((z) => z.id === d.hoverZoneId);
        const fp = state.computed.nodePos.get(d.nodeId);
        if (tn && tz && tn.zoneId !== tz.id && fp) {
          tn.zoneId = tz.id; tn.projectName = tz.name;
          showToast(`已移入星域「${tz.name}」`, 'ok', { actionLabel: '撤销', onAction: performUndo });
          app.callServerTool({ name: 'app_reassign_zone', arguments: { conversationId: d.nodeId, zoneId: tz.id, position: fp } }).catch(() => {});
          renderZonesAndNodes(); triggerClassPulse(state.nodeEls.get(d.nodeId), 'is-dropped', 500); return;
        }
      }
      scheduleSaveLayout(); renderMinimap(); return;
    }
    if (d.kind === 'zone') {
      if (!d.moved) return;
      state.undoStack.push({ nodes: d.nodeOrig, zones: { [d.zoneId]: { x: d.origZoneX, y: d.origZoneY } } });
      if (state.undoStack.length > MAX_UNDO) state.undoStack.shift();
      state.redoStack = [];
      updateUndoRedoButtons();
      const zb = state.computed.zoneBoxes.find((z) => z.id === d.zoneId);
      if (zb && state.layoutMode === 'project_zones') {
        state.graph.layout.zonePositions[d.zoneId] = { x: zb.x, y: zb.y };
        state.pendingSave.zonePositions[d.zoneId] = { x: zb.x, y: zb.y };
        for (const nid of d.nodeIds) {
          const np = state.computed.nodePos.get(nid);
          if (np) { state.graph.layout.nodePositions[nid] = np; state.pendingSave.nodePositions[nid] = np; }
        }
        scheduleSaveLayout();
      }
      renderMinimap(); return;
    }
    if (d.kind === 'note') {
      state.noteEls.get(d.noteId)?.classList.remove('is-dragging');
      const nt = (state.graph?.stickyNotes || []).find((x) => x.id === d.noteId);
      if (nt && d.moved) {
        app.callServerTool({ name: 'app_save_layout', arguments: { upsertNote: { id: nt.id, x: nt.x, y: nt.y, text: nt.text, color: nt.color } } }).catch(() => {});
      }
      return;
    }
    if (d.kind === 'wire') {
      draftWire.hidden = true; draftOrigin.hidden = true; draftWire.setAttribute('d', '');
      if (d.targetId) { state.nodeEls.get(d.targetId)?.classList.remove('is-wire-target'); openCreateEdgeDialog(d.sourceId, d.targetId); }
    }
  });

  const mm = $('minimap-svg');
  mm.addEventListener('pointerdown', (e) => { e.stopPropagation(); state.minimapDragging = true; mm.setPointerCapture(e.pointerId); scrubMinimap(e.clientX, e.clientY, false); });
  mm.addEventListener('pointermove', (e) => { if (state.minimapDragging) scrubMinimap(e.clientX, e.clientY, true); });
  mm.addEventListener('pointerup', (e) => {
    if (!state.minimapDragging) return;
    state.minimapDragging = false;
    try { mm.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    updateOffscreenCulling();
  });
}

// ---------------------------------------------------------------------------
// UI Control Bindings
// ---------------------------------------------------------------------------

function bindUiControls() {
  document.querySelectorAll('.mode-segment .seg-btn').forEach((b) => b.addEventListener('click', () => switchLayoutMode(b.dataset.mode)));
  document.querySelectorAll('#tool-dock .dock-btn').forEach((b) => b.addEventListener('click', () => setToolMode(b.dataset.tool)));
  $('btn-toggle-flow').addEventListener('click', toggleFlowPackets);
  $('btn-native-swarms').addEventListener('click', () => swarmBoard?.open());
  $('btn-replay-toggle').addEventListener('click', () => {
    const bar = $('replay-bar');
    const open = bar.hidden;
    bar.hidden = !open;
    $('btn-replay-toggle').classList.toggle('is-on', open);
    $('btn-replay-toggle').setAttribute('aria-pressed', String(open));
    if (!open) { stopCanvasReplay(); applyCanvasReplay(null); }
  });
  $('cv-rp-start').addEventListener('click', () => { stopCanvasReplay(); applyCanvasReplay(0); });
  $('cv-rp-back').addEventListener('click', () => { stopCanvasReplay(); const max = state.replayOrder.length; applyCanvasReplay(Math.max(0, (state.replayIdx === null ? max : state.replayIdx) - 1)); });
  $('cv-rp-fwd').addEventListener('click', () => { stopCanvasReplay(); const max = state.replayOrder.length; applyCanvasReplay(Math.min(max, (state.replayIdx === null ? max : state.replayIdx) + 1)); });
  $('cv-rp-play').addEventListener('click', toggleCanvasReplay);
  $('cv-rp-slider').addEventListener('input', (e) => { stopCanvasReplay(); applyCanvasReplay(Number(e.target.value)); });
  $('cv-rp-speed').addEventListener('change', (e) => { state.replaySpeed = Number(e.target.value) || 1; if (state.replayPlaying) { stopCanvasReplay(); toggleCanvasReplay(); } });
  $('cv-rp-live').addEventListener('click', () => { stopCanvasReplay(); applyCanvasReplay(null); });
  $('cv-rp-gif')?.addEventListener('click', exportCanvasReplayGif);
  $('btn-undo').addEventListener('click', performUndo);
  $('btn-redo')?.addEventListener('click', performRedo);
  $('btn-tool-lock')?.addEventListener('click', toggleToolLock);
  $('btn-shortcuts')?.addEventListener('click', () => $('dlg-shortcuts').showModal());
  $('btn-new-session')?.addEventListener('click', () => openSpawnDialog([]));
  $('btn-align-selected').addEventListener('click', alignSelectedNodes);
  $('btn-a2a-align').addEventListener('click', alignSelectedNodes);
  $('btn-a2a-chain')?.addEventListener('click', chainWireSelectedNodes);

  // Sticky note textarea persistence
  $('notes-layer')?.addEventListener('change', (e) => {
    const ta = e.target.closest?.('[data-note-text]');
    if (!ta) return;
    const nid = ta.dataset.noteText;
    const nt = (state.graph?.stickyNotes || []).find((x) => x.id === nid);
    if (nt) {
      nt.text = ta.value;
      app.callServerTool({ name: 'app_save_layout', arguments: { upsertNote: { id: nid, x: nt.x, y: nt.y, text: nt.text, color: nt.color } } }).catch(() => {});
    }
  });

  // Context menu delegation
  $('ctx-menu')?.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-ctx-idx]');
    if (!btn) return;
    const menu = $('ctx-menu');
    const act = menu._actions?.[Number(btn.dataset.ctxIdx)];
    hideContextMenu();
    if (act?.run) act.run();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest?.('#ctx-menu')) hideContextMenu();
  });

  // New Session dialog mode tabs, presets, Ctrl+Enter submit
  document.querySelectorAll('[data-spawn-mode]').forEach((b) => b.addEventListener('click', () => setSpawnMode(b.dataset.spawnMode)));
  document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
    const ta = $('spawn-prompt-input');
    ta.value = `${b.dataset.preset}${ta.value}`;
    ta.focus();
  }));
  $('spawn-prompt-input')?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      $('form-spawn').requestSubmit();
    }
  });

  // Sky skin popover
  $('btn-sky-picker').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('sky-popover');
    pop.hidden = !pop.hidden;
  });
  document.querySelectorAll('.sky-card').forEach((c) => c.addEventListener('click', () => applySkyPrefs({ skySkin: c.dataset.sky }, true)));
  document.querySelectorAll('[data-flow]').forEach((b) => b.addEventListener('click', () => applySkyPrefs({ skyFlow: b.dataset.flow }, true)));
  document.querySelectorAll('[data-galaxy]').forEach((b) => b.addEventListener('click', () => applySkyPrefs({ galaxyMode: b.dataset.galaxy }, true)));
  document.querySelectorAll('[data-intensity]').forEach((b) => b.addEventListener('click', () => applySkyPrefs({ starIntensity: b.dataset.intensity }, true)));
  $('chk-heatmap').addEventListener('change', (e) => applySkyPrefs({ heatmapMode: e.target.checked }, true));
  $('chk-follow-light')?.addEventListener('change', (e) => applySkyPrefs({ followHostLight: e.target.checked }, true));

  // Overview & Quota Observatory
  $('btn-overview').addEventListener('click', () => { renderOverviewModal(); $('dlg-overview').showModal(); });
  $('btn-refresh-quota').addEventListener('click', async () => {
    const btn = $('btn-refresh-quota'); btn.disabled = true; btn.textContent = '探测中…';
    try {
      const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'refresh_quota' } });
      if (res?.structuredContent?.watermark) {
        if (state.graph?.quotaOverview) state.graph.quotaOverview.liveWatermark = res.structuredContent.watermark;
        renderOverviewModal();
        showToast(res.structuredContent.liveFailed ? '已回退读取本地账本水位' : '已零消耗刷新 Antigravity 实时水位', 'ok');
      }
    } catch (err) { showToast(`刷新水位失败：${err?.message || err}`, 'err'); }
    finally { btn.disabled = false; btn.textContent = '刷新实时水位'; }
  });
  $('overview-body').addEventListener('click', async (e) => {
    const jb = e.target.closest('[data-ov-jump]');
    if (jb) { $('dlg-overview').close(); jumpToConversation(jb.dataset.ovJump); return; }
    const zb = e.target.closest('[data-ov-zone]');
    if (zb) { $('dlg-overview').close(); panToZone(zb.dataset.ovZone); return; }
    const ab = e.target.closest('[data-ov-archive]');
    if (ab) {
      await app.callServerTool({ name: 'app_reassign_zone', arguments: { conversationId: ab.dataset.ovArchive, archived: true } });
      await refreshGraph(false, true);
      showToast('已无损归档该高体量对话', 'ok');
    }
  });

  // Swarm Pulse -> Exec HUD
  $('swarm-pulse-btn').addEventListener('click', () => {
    const hud = $('exec-hud');
    hud.hidden = !hud.hidden;
    if (!hud.hidden) renderExecHud();
  });
  $('btn-hud-close').addEventListener('click', () => { $('exec-hud').hidden = true; });
  $('btn-hud-poll').addEventListener('click', toggleHudPolling);
  $('exec-hud-list').addEventListener('click', (e) => {
    const jb = e.target.closest('[data-hud-jump]');
    if (jb) jumpToConversation(jb.dataset.hudJump);
  });

  // Native-Model Swarm Steward
  $('btn-steward').addEventListener('click', openStewardDialog);
  $('btn-excal-mirror')?.addEventListener('click', () => openExcalidrawDialog());
  $('excal-vault-select')?.addEventListener('change', (e) => {
    if (e.target.value) $('excal-target-input').value = e.target.value;
  });
  $('btn-excal-export')?.addEventListener('click', () => runExcalidrawAction('excalidraw_export'));
  $('btn-excal-animate')?.addEventListener('click', () => runExcalidrawAction('excalidraw_animate_draw'));
  $('btn-excal-watch')?.addEventListener('click', () => runExcalidrawAction('excalidraw_watch_start'));
  $('excal-watchers-list')?.addEventListener('click', async (e) => {
    const sb = e.target.closest('[data-excal-stop]');
    if (!sb) return;
    sb.disabled = true;
    const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'excalidraw_watch_stop', watchId: sb.dataset.excalStop } }).catch(() => null);
    if (res?.structuredContent?.ok) showToast('已停止 Excalidraw 后台监控进程', 'ok');
    else showToast(res?.structuredContent?.error || '停止失败', 'warn');
    refreshExcalidrawStatus();
  });
  $('excal-inbox-list')?.addEventListener('click', async (e) => {
    const fillBtn = e.target.closest('[data-excal-fill]');
    const sendBtn = e.target.closest('[data-excal-send]');
    const cmdId = fillBtn?.dataset?.excalFill || sendBtn?.dataset?.excalSend;
    if (!cmdId) return;
    const cmd = (state.excalRecentCmds || []).find((c) => c.commandId === cmdId);
    if (!cmd) return;
    if (fillBtn) await applyExcalidrawCommand(cmd, 'composer');
    else if (sendBtn) await applyExcalidrawCommand(cmd, cmd.mode === 'new_conversation' ? 'new_conversation' : 'send_now');
    await pollExcalidrawInbox(true);
  });
  document.querySelectorAll('.steward-task-card').forEach((card) => {
    card.addEventListener('click', () => {
      state.stewardTask = card.dataset.stewardTask;
      document.querySelectorAll('.steward-task-card').forEach((x) => x.classList.toggle('is-active', x === card));
    });
  });
  $('btn-steward-preview').addEventListener('click', async () => {
    const custom = $('steward-custom-input').value.trim();
    const res = await app.callServerTool({
      name: 'app_a2a_action',
      arguments: {
        action: 'dispatch_steward',
        taskType: custom ? 'custom' : state.stewardTask,
        model: $('steward-model-select').value,
        scopeZoneId: $('steward-zone-select').value,
        customInstruction: custom,
        dryRun: true,
      },
    });
    const sc = res?.structuredContent;
    if (sc?.ok) {
      $('dlg-copy-title').textContent = `管家任务预览（${sc.model} · 目标 ${sc.targetNodeCount} 节点）`;
      $('dlg-copy-text').value = sc.promptPreview;
      $('dlg-copy').showModal();
    }
  });
  $('form-steward').addEventListener('submit', async (e) => {
    e.preventDefault();
    const custom = $('steward-custom-input').value.trim();
    const btn = $('btn-steward-launch'); btn.disabled = true;
    try {
      const res = await app.callServerTool({
        name: 'app_a2a_action',
        arguments: {
          action: 'dispatch_steward',
          taskType: custom ? 'custom' : state.stewardTask,
          model: $('steward-model-select').value,
          scopeZoneId: $('steward-zone-select').value,
          customInstruction: custom,
          dryRun: false,
        },
      });
      const sc = res?.structuredContent;
      if (sc?.ok) {
        $('dlg-steward').close();
        if (!state.hudPollTimer) toggleHudPolling();
        await refreshGraph(false, true);
        panToNode(sc.conversationId, 0.9);
        showToast(`已启动原生蜂群管家（${sc.model}）`, 'ok', {
          actionLabel: '查看对话流',
          onAction: () => jumpToConversation(sc.conversationId),
        });
      } else if (app.getHostCapabilities?.()?.message) {
        // Fallback via official host sendMessage(target: "new")
        const previewRes = await app.callServerTool({
          name: 'app_a2a_action',
          arguments: {
            action: 'dispatch_steward',
            taskType: custom ? 'custom' : state.stewardTask,
            model: $('steward-model-select').value,
            scopeZoneId: $('steward-zone-select').value,
            customInstruction: custom,
            dryRun: true,
          },
        });
        const promptText = previewRes?.structuredContent?.promptPreview || '';
        if (promptText) {
          const msgRes = await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: promptText }],
            _meta: { 'com.google.antigravity/message': { target: 'new' } },
          });
          const newId = msgRes?._meta?.['com.google.antigravity/message']?.conversationId;
          $('dlg-steward').close();
          if (!state.hudPollTimer) toggleHudPolling();
          showToast('已通过官方宿主通道启动蜂群管家后台对话', 'ok', newId ? { actionLabel: '查看对话', onAction: () => jumpToConversation(newId) } : {});
          setTimeout(() => refreshGraph(false, true), 900);
        } else showToast(sc?.error || '启动失败', 'warn');
      } else showToast(sc?.error || '启动失败', 'warn');
    } catch (err) { showToast(`启动异常：${err?.message || err}`, 'err'); }
    finally { btn.disabled = false; }
  });
  $('steward-runs-list').addEventListener('click', (e) => {
    const jb = e.target.closest('[data-steward-jump]');
    if (jb) { $('dlg-steward').close(); jumpToConversation(jb.dataset.stewardJump); }
  });

  // Command Palette
  $('btn-cmd-open').addEventListener('click', openCmdPalette);
  $('cmd-input').addEventListener('input', (e) => { state.cmdItems = buildCmdItems(e.target.value); state.cmdIdx = 0; renderCmdResults(); });
  $('cmd-input').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); state.cmdIdx = Math.min(Math.max(0, state.cmdItems.length - 1), state.cmdIdx + 1); renderCmdResults(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); state.cmdIdx = Math.max(0, state.cmdIdx - 1); renderCmdResults(); }
    else if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); executeCmdItem(state.cmdItems[state.cmdIdx]); }
  });
  $('cmd-results').addEventListener('click', (e) => { const b = e.target.closest('[data-cmd-idx]'); if (b) executeCmdItem(state.cmdItems[Number(b.dataset.cmdIdx)]); });

  $('search-input').addEventListener('input', (e) => { state.searchQuery = e.target.value; renderZonesAndNodes(); });
  $('btn-toggle-archived').addEventListener('click', (e) => { state.showArchived = !state.showArchived; e.currentTarget.classList.toggle('is-on', state.showArchived); e.currentTarget.setAttribute('aria-pressed', String(state.showArchived)); renderZonesAndNodes(); });
  $('btn-toggle-auto-edges').addEventListener('click', (e) => {
    const order = ['focus', 'all', 'manual'];
    const labels = { focus: '聚焦边', all: '全量边', manual: '仅手动' };
    const idx = order.indexOf(state.edgeDisplayMode);
    state.edgeDisplayMode = order[(idx + 1) % order.length];
    const btn = e.currentTarget;
    btn.textContent = labels[state.edgeDisplayMode];
    const active = state.edgeDisplayMode !== 'manual';
    btn.classList.toggle('is-on', active);
    btn.setAttribute('aria-pressed', String(active));
    renderZonesAndNodes();
    showToast(`关系边模式：${labels[state.edgeDisplayMode]}`, 'ok', { duration: 1600 });
  });
  $('btn-toggle-focus-ego').addEventListener('click', (e) => { state.focusEgo = !state.focusEgo; e.currentTarget.classList.toggle('is-on', state.focusEgo); e.currentTarget.setAttribute('aria-pressed', String(state.focusEgo)); highlightSelectionClasses(); updateEdgeHighlightClasses(); });
  $('btn-refresh').addEventListener('click', () => refreshGraph(true, false));
  $('btn-sidebar-ctl').addEventListener('click', openSidebarDialog);
  $('chk-keep-pinned').addEventListener('change', refreshSidebarPreview);

  $('btn-zoom-in').addEventListener('click', () => {
    const r = $('viewport').getBoundingClientRect();
    const next = Math.min(2.2, state.camTarget.scale * 1.2); const ratio = next / state.camTarget.scale;
    animateCameraTo(r.width / 2 - (r.width / 2 - state.camTarget.x) * ratio, r.height / 2 - (r.height / 2 - state.camTarget.y) * ratio, next);
  });
  $('btn-zoom-out').addEventListener('click', () => {
    const r = $('viewport').getBoundingClientRect();
    const next = Math.max(0.2, state.camTarget.scale * 0.83); const ratio = next / state.camTarget.scale;
    animateCameraTo(r.width / 2 - (r.width / 2 - state.camTarget.x) * ratio, r.height / 2 - (r.height / 2 - state.camTarget.y) * ratio, next);
  });
  $('btn-fit').addEventListener('click', () => fitToView(56, false));
  $('btn-reset-layout').addEventListener('click', async () => {
    if (!state.graph) return;
    state.graph.layout.nodePositions = {}; state.graph.layout.zonePositions = {}; state.graph.layout.collapsedZones = {};
    state.fittedOnce = false;
    await app.callServerTool({ name: 'app_save_layout', arguments: { reset: true, layoutMode: state.layoutMode } }).catch(() => {});
    renderZonesAndNodes();
    requestAnimationFrame(() => fitToView(56, false));
    showToast('已零重叠重排并适配全图', 'ok');
  });

  $('btn-a2a-inject').addEventListener('click', () => injectNodesIntoCurrentChat(Array.from(state.selectedIds)));
  $('btn-a2a-spawn').addEventListener('click', () => openSpawnDialog(Array.from(state.selectedIds)));
  $('btn-a2a-connect').addEventListener('click', () => { const ids = Array.from(state.selectedIds); if (ids.length === 2) openCreateEdgeDialog(ids[0], ids[1]); });
  $('btn-a2a-clear').addEventListener('click', () => { state.selectedIds.clear(); updateA2aBar(); highlightSelectionClasses(); updateEdgeHighlightClasses(); });

  document.querySelectorAll('.insp-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.inspTab = tab.dataset.inspTab;
      document.querySelectorAll('.insp-tab').forEach((t) => { const a = t === tab; t.classList.toggle('is-active', a); t.setAttribute('aria-selected', String(a)); });
      positionInspTabIndicator(); renderInspectorTabContent();
    });
  });
  $('btn-insp-close').addEventListener('click', () => { $('inspector').hidden = true; state.activeNodeId = null; highlightSelectionClasses(); updateEdgeHighlightClasses(); });
  $('insp-body').addEventListener('click', async (e) => {
    const jb = e.target.closest('[data-jump-node]');
    if (jb) { jumpToConversation(jb.dataset.jumpNode); return; }
    const ou = e.target.closest('[data-open-uri]');
    if (ou) {
      const uri = ou.dataset.openUri;
      try { await app.request({ method: 'com.google.antigravity/toggle-aux-pane', params: { tabType: 'fileView', uri } }, { parse: (v) => v }); }
      catch { copyTextWithFallback(uri, '产物文件 URI'); }
      return;
    }
    const ab = e.target.closest('[data-insp-act]');
    if (!ab || !state.activeDetail?.agentCard) return;
    const c = state.activeDetail.agentCard;
    const act = ab.dataset.inspAct;
    if (act === 'native-jump') sendNativeJumpAnchor(c);
    else if (act === 'inject') injectNodesIntoCurrentChat([c.id]);
    else if (act === 'spawn') openSpawnDialog([c.id]);
    else if (act === 'copy') copyTextWithFallback(c.deepLink, '会话深链');
    else if (act === 'wire-from') { setToolMode('wire'); startWireDrag(c.id, null, $('viewport')); }
    else if (act === 'ego') {
      state.focusEgo = !state.focusEgo;
      $('btn-toggle-focus-ego').classList.toggle('is-on', state.focusEgo);
      $('btn-toggle-focus-ego').setAttribute('aria-pressed', String(state.focusEgo));
      highlightSelectionClasses(); updateEdgeHighlightClasses(); renderInspectorTabContent();
    } else if (act === 'pin') {
      await app.callServerTool({ name: 'app_reassign_zone', arguments: { conversationId: c.id, pinned: !c.pinned } });
      await refreshGraph(false, true); openInspector(c.id);
    } else if (act === 'archive') {
      await app.callServerTool({ name: 'app_reassign_zone', arguments: { conversationId: c.id, archived: !c.archived } });
      await refreshGraph(false, true); showToast(c.archived ? '已恢复至左侧列表' : '已无损归档隐藏', 'ok'); openInspector(c.id);
    }
  });

  $('btn-edge-pop-close').addEventListener('click', () => { $('edge-popover').hidden = true; state.activeEdgeId = null; updateEdgeHighlightClasses(); });
  $('btn-edge-pop-focus-src').addEventListener('click', () => { const ed = state.visibleEdges.find((x) => x.id === state.activeEdgeId); if (ed) jumpToConversation(ed.source); });
  $('btn-edge-pop-focus-dst').addEventListener('click', () => { const ed = state.visibleEdges.find((x) => x.id === state.activeEdgeId); if (ed) jumpToConversation(ed.target); });
  $('btn-edge-pop-delete').addEventListener('click', async () => {
    const ed = state.visibleEdges.find((x) => x.id === state.activeEdgeId); if (!ed) return;
    await app.callServerTool({ name: 'app_manage_edge', arguments: { action: 'delete', edgeId: ed.id, origin: ed.origin } });
    $('edge-popover').hidden = true; state.activeEdgeId = null; await refreshGraph(false, true);
    showToast(ed.origin === 'manual' ? '已删除引用连线' : '已隐藏该自动关联边', 'ok');
  });

  document.querySelectorAll('[data-close-dlg]').forEach((b) => b.addEventListener('click', () => $(b.dataset.closeDlg)?.close()));

  $('form-edge').addEventListener('submit', async (e) => {
    e.preventDefault();
    const draft = state.pendingEdgeDraft; if (!draft) return;
    const res = await app.callServerTool({ name: 'app_manage_edge', arguments: { action: 'upsert', source: draft.source, target: draft.target, type: $('edge-type-select').value, label: $('edge-label-input').value.trim() } });
    if (res?.structuredContent?.ok) { $('dlg-edge').close(); await refreshGraph(false, true); showToast('已创建跨对话引用连线', 'ok'); }
    else showToast(res?.content?.[0]?.text || '保存连线失败', 'err');
  });

  $('form-spawn').addEventListener('submit', async (e) => {
    e.preventDefault();
    const isBlank = state.spawnMode === 'blank';
    const prompt = $('spawn-prompt-input').value.trim();
    if (!prompt && !isBlank) { showToast('请输入新任务指令，或切换到「空白空闲对话」模式', 'warn'); return; }
    const sourceIds = JSON.parse($('dlg-spawn').dataset.sourceIds || '[]');
    const title = $('spawn-title-input').value.trim();
    const projectId = $('spawn-project-select').value;
    const model = $('spawn-model-select').value;
    const tier = $('spawn-tier-select').value;
    const domain = $('spawn-domain-select').value;
    const pinned = $('spawn-pinned-chk').checked;
    const pos = state.spawnPlacement ? { x: state.spawnPlacement.x, y: state.spawnPlacement.y } : undefined;
    const fromNoteId = state.spawnFromNoteId;
    const canHostMsg = Boolean(app.getHostCapabilities?.()?.message);

    const btn = $('btn-spawn-submit'); btn.disabled = true;
    try {
      const res = await app.callServerTool({
        name: 'app_a2a_action',
        arguments: {
          action: 'spawn_from_nodes',
          sourceIds,
          prompt,
          title,
          projectId,
          model,
          tier,
          domain,
          pinned,
          allowBlank: isBlank,
          position: pos,
        },
      });
      const sc = res?.structuredContent;

      if (sc?.ok) {
        state.spawnFromNoteId = '';
        state.spawnPlacement = null;
        $('dlg-spawn').close();
        if (fromNoteId) {
          await app.callServerTool({ name: 'app_save_layout', arguments: { deleteNoteId: fromNoteId } }).catch(() => {});
          state.graph.stickyNotes = (state.graph.stickyNotes || []).filter((x) => x.id !== fromNoteId);
        }
        if (sc.launchedVia === 'agy-cli') {
          showToast(`已通过官方 agy CLI 后台启动：${sc.title}（稍后刷新即现）`, 'ok', {
            actionLabel: '立即刷新',
            onAction: () => refreshGraph(false, false),
          });
          setTimeout(() => refreshGraph(false, true), 2600);
          return;
        }
        await refreshGraph(false, true);
        panToNode(sc.conversationId, 0.94);
        triggerClassPulse(state.nodeEls.get(sc.conversationId), 'is-dropped', 580);
        if ($('spawn-open-after-chk').checked) openInspector(sc.conversationId);
        showToast(sc.blank ? `已创建空白对话节点：${sc.title}` : `已创建并派发任务：${sc.title}`, 'ok', { actionLabel: '直达对话', onAction: () => jumpToConversation(sc.conversationId) });
        return;
      }

      // Seamless official host bridge when MCP process lacks ANTIGRAVITY_LS_ADDRESS
      if (sc?.needsHostBridge) {
        if (canHostMsg && !isBlank) {
          const fullPrompt = sc.fullPrompt || prompt;
          const msgRes = await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: fullPrompt }],
            _meta: { 'com.google.antigravity/message': { target: 'new' } },
          });
          const newId = msgRes?._meta?.['com.google.antigravity/message']?.conversationId;
          state.spawnFromNoteId = '';
          state.spawnPlacement = null;
          $('dlg-spawn').close();
          if (fromNoteId) {
            await app.callServerTool({ name: 'app_save_layout', arguments: { deleteNoteId: fromNoteId } }).catch(() => {});
            state.graph.stickyNotes = (state.graph.stickyNotes || []).filter((x) => x.id !== fromNoteId);
          }
          if (newId) {
            await app.callServerTool({
              name: 'app_reassign_zone',
              arguments: { conversationId: newId, zoneId: projectId, position: pos, title: title || undefined, tier, domain, pinned },
            }).catch(() => {});
            for (const sid of sourceIds) {
              await app.callServerTool({
                name: 'app_manage_edge',
                arguments: { action: 'upsert', source: sid, target: newId, type: 'spawns', label: 'A2A 孵化' },
              }).catch(() => {});
            }
          }
          showToast(`已通过官方宿主通道创建新对话${title ? `：${title}` : ''}`, 'ok', newId ? { actionLabel: '查看对话', onAction: () => jumpToConversation(newId) } : {});
          setTimeout(() => refreshGraph(false, true), 900);
          return;
        }
        const cmd = buildCreateBlankBridgeCommand({ title, projectId, tier, domain, pinned, position: pos });
        if (canHostMsg && isBlank) {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: `请在终端执行以下命令为我在 A2A 蜂群画布创建 0-Token 空白对话并映射坐标：\n\n\`${cmd}\`` }],
          });
          state.spawnFromNoteId = '';
          state.spawnPlacement = null;
          $('dlg-spawn').close();
          showToast('已委托当前对话 Agent 执行空白会话创建', 'ok');
          return;
        }
        $('dlg-spawn').close();
        await copyTextWithFallback(cmd, '创建空白对话桥接命令');
        return;
      }

      showToast(sc?.error || '创建失败', 'warn');
    } catch (err) { showToast(`创建异常：${err?.message || err}`, 'err'); }
    finally { btn.disabled = false; }
  });

  $('form-sidebar').addEventListener('submit', async (e) => {
    e.preventDefault();
    const keepPinned = $('chk-keep-pinned').checked;
    const btn = $('btn-sidebar-confirm'); btn.disabled = true;
    try {
      const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'hide_sidebar', keepPinned, dryRun: false } });
      const sc = res?.structuredContent;
      if (sc?.ok) {
        $('dlg-sidebar').close(); state.showArchived = true; $('btn-toggle-archived').classList.add('is-on');
        await refreshGraph(false, true); showToast(`已无损收纳 ${sc.archivedCount} 条左侧对话`, 'ok');
      } else if (sc?.needsHostBridge) {
        const cmd = sc.bridgeCommand || buildHideBridgeCommand(keepPinned);
        $('dlg-sidebar').close();
        if (app.getHostCapabilities?.()?.message) {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: `请在终端执行以下命令，无损收纳左侧原生对话列表（自动双写回滚快照、0 删除）：\n\n\`${cmd}\`\n\n执行后请汇总已归档数量与保留置顶数量。` }],
          });
          showToast('已委托当前对话 Agent 执行左侧无损收纳', 'ok');
        } else {
          await copyTextWithFallback(cmd, '一键收纳左侧列表命令');
        }
      } else showToast(sc?.error || '收纳失败', 'warn');
    } finally { btn.disabled = false; }
  });

  $('btn-sidebar-restore').addEventListener('click', async () => {
    const btn = $('btn-sidebar-restore'); btn.disabled = true;
    try {
      const res = await app.callServerTool({ name: 'app_a2a_action', arguments: { action: 'restore_sidebar', dryRun: false } });
      const sc = res?.structuredContent;
      if (sc?.ok) { $('dlg-sidebar').close(); await refreshGraph(false, true); showToast(`已还原 ${sc.restoredCount} 条左侧对话`, 'ok'); }
      else if (sc?.needsHostBridge) {
        const cmd = sc.bridgeCommand || buildRestoreBridgeCommand();
        $('dlg-sidebar').close();
        if (app.getHostCapabilities?.()?.message) {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: `请在终端执行以下命令，按快照一键还原左侧原生对话列表：\n\n\`${cmd}\`\n\n执行后请汇总已还原数量。` }],
          });
          showToast('已委托当前对话 Agent 执行左侧列表还原', 'ok');
        } else {
          await copyTextWithFallback(cmd, '一键还原左侧列表命令');
        }
      } else showToast(sc?.error || '还原失败', 'warn');
    } finally { btn.disabled = false; }
  });

  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openCmdPalette(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
      e.preventDefault();
      if (e.shiftKey) performRedo(); else performUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); performRedo(); return; }
    if (typing) return;
    if (e.code === 'Space' && !state.spaceHeld) {
      state.spaceHeld = true;
      $('viewport').classList.remove('is-box-mode', 'is-wire-mode', 'is-create-mode', 'is-note-mode');
      return;
    }
    const k = e.key.toLowerCase();
    if (k === '1' || k === 'h') setToolMode('hand');
    else if (k === '2' || k === 'v') setToolMode('move');
    else if (k === '3' || k === 'b') setToolMode('box');
    else if (k === '4') setToolMode('create');
    else if (k === 'n') openSpawnDialog([]);
    else if (k === '5' || k === 'c') setToolMode('wire');
    else if (k === '6' || k === 't') setToolMode('note');
    else if (k === 'q') toggleToolLock();
    else if (e.key === '?') $('dlg-shortcuts').showModal();
    else if (k === 'f' || k === '0') fitToView(56, false);
    else if (k === 'escape') {
      hideContextMenu();
      $('sky-popover').hidden = true;
      $('edge-popover').hidden = true;
      state.activeEdgeId = null;
      state.selectedIds.clear();
      updateA2aBar(); highlightSelectionClasses(); updateEdgeHighlightClasses();
    }
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') { state.spaceHeld = false; setToolMode(state.toolMode); } });
  window.addEventListener('resize', () => { starfield?.resize(); positionModeIndicator(); positionDockIndicator(); positionInspTabIndicator(); updateMinimapViewportRect(); updateOffscreenCulling(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      starfield?.setPaused?.(true);
    } else {
      starfield?.setPaused?.(false);
    }
  });
}

function applyThemeContext(ctx) {
  if (state.followHostLight && ctx?.theme === 'light') {
    applyDocumentTheme('light');
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  } else {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.style.colorScheme = 'dark';
  }
  starfield?.setCamera(state.camera.x, state.camera.y, state.camera.scale);
  starfield?.resize?.();
}

app.ontoolinput = ({ arguments: args }) => {
  if (args?.layoutMode) state.layoutMode = args.layoutMode;
  if (args?.showArchived) state.showArchived = true;
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent;
  if (sc?.etag) state.graphEtag = sc.etag;
  if (sc?.nodes && sc?.edges) {
    state.graph = sc;
    state.layoutMode = sc.initialLayoutMode || sc.layout?.mode || 'project_zones';
    applySkyPrefs({
      skySkin: sc.layout?.skySkin || 'nebulapkm_void',
      skyFlow: sc.layout?.skyFlow || 'normal',
      starIntensity: sc.layout?.starIntensity || 'rich',
      galaxyMode: sc.layout?.galaxyMode || 'spiral',
      followHostLight: Boolean(sc.layout?.followHostLight),
      heatmapMode: Boolean(sc.layout?.heatmapMode),
    }, false);
    if (sc.initialShowArchived) { state.showArchived = true; $('btn-toggle-archived').classList.add('is-on'); }
    updateHeaderStats(); renderZonesAndNodes();
    if (sc.initialFocusNodeId) requestAnimationFrame(() => jumpToConversation(sc.initialFocusNodeId));
  } else refreshGraph(false, true);
};

app.onhostcontextchanged = (ctx) => applyThemeContext(ctx);

function stopCanvasReplay() {
  if (state.replayTimer) { clearInterval(state.replayTimer); state.replayTimer = null; }
  state.replayPlaying = false;
  const b = $('cv-rp-play'); if (b) b.textContent = '▶';
}

function applyCanvasReplay(idx) {
  state.replayIdx = idx;
  const max = state.replayOrder.length;
  const liveBtn = $('cv-rp-live');
  const lbl = $('cv-rp-label');
  const slider = $('cv-rp-slider');
  if (idx === null) {
    liveBtn.classList.add('is-on');
    slider.value = String(max);
    lbl.textContent = `实时全量 (${max})`;
    for (const el of state.nodeEls.values()) el.classList.remove('is-dimmed');
    updateEdgeHighlightClasses();
    return;
  }
  liveBtn.classList.remove('is-on');
  const clamped = Math.max(0, Math.min(max, idx));
  slider.value = String(clamped);
  const shownSet = new Set(state.replayOrder.slice(0, clamped));
  const latestId = clamped > 0 ? state.replayOrder[clamped - 1] : null;
  for (const [id, el] of state.nodeEls.entries()) {
    el.classList.toggle('is-dimmed', !shownSet.has(id));
  }
  if (latestId) {
    const ln = state.visibleNodes.find((n) => n.id === latestId);
    lbl.textContent = `${clamped}/${max} · ${ln ? ln.title.slice(0, 18) : latestId.slice(0, 8)}`;
    triggerClassPulse(state.nodeEls.get(latestId), 'is-dropped', 420);
  } else {
    lbl.textContent = `0/${max} · 起点`;
  }
  for (const entry of state.edgePool.values()) {
    const vis = shownSet.has(entry.edge.source) && shownSet.has(entry.edge.target);
    entry.path.classList.toggle('is-dimmed', !vis);
    entry.glow.classList.toggle('is-dimmed', !vis);
    entry.packet.classList.toggle('is-dimmed', !vis);
  }
}

function toggleCanvasReplay() {
  const max = state.replayOrder.length;
  if (!max) return;
  if (state.replayPlaying) { stopCanvasReplay(); return; }
  if (state.replayIdx === null || state.replayIdx >= max) applyCanvasReplay(0);
  state.replayPlaying = true;
  $('cv-rp-play').textContent = '⏸';
  state.replayTimer = setInterval(() => {
    const next = (state.replayIdx || 0) + 1;
    applyCanvasReplay(next);
    if (next >= max) stopCanvasReplay();
  }, Math.max(120, Math.round(480 / state.replaySpeed)));
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

async function exportCanvasReplayGif() {
  if (!state.graph || !state.replayOrder.length) {
    showToast('当前画布暂无可导出的演化节点', 'warn');
    return;
  }
  const btn = $('cv-rp-gif');
  const origLabel = btn ? btn.textContent : '导出 GIF';
  if (btn) { btn.disabled = true; btn.textContent = '生成中…'; }

  try {
    await new Promise((r) => setTimeout(r, 16));

    const W = 720;
    const H = 420;
    const TOP_HUD = 38;
    const BOT_HUD = 34;
    const MARGIN = 36;

    const total = state.replayOrder.length;
    const maxFrames = 30;
    const stepCounts = [];
    if (total <= maxFrames) {
      for (let i = 1; i <= total; i++) stepCounts.push(i);
    } else {
      for (let f = 0; f < maxFrames; f++) {
        const c = Math.max(1, Math.min(total, Math.round(1 + (f * (total - 1)) / (maxFrames - 1))));
        if (!stepCounts.length || stepCounts[stepCounts.length - 1] !== c) stepCounts.push(c);
      }
      if (stepCounts[stepCounts.length - 1] !== total) stepCounts.push(total);
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const zb of state.computed.zoneBoxes || []) {
      minX = Math.min(minX, zb.x);
      minY = Math.min(minY, zb.y);
      maxX = Math.max(maxX, zb.x + zb.w);
      maxY = Math.max(maxY, zb.y + zb.h);
    }
    for (const p of state.computed.nodePos.values()) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + NODE_W);
      maxY = Math.max(maxY, p.y + NODE_H);
    }
    if (!Number.isFinite(minX)) {
      showToast('画布坐标尚未就绪，无法导出 GIF', 'warn');
      return;
    }

    const worldW = Math.max(200, maxX - minX);
    const worldH = Math.max(160, maxY - minY);
    const availW = W - MARGIN * 2;
    const availH = H - TOP_HUD - BOT_HUD - MARGIN * 2;
    const scale = Math.min(availW / worldW, availH / worldH);
    const ox = MARGIN + (availW - worldW * scale) / 2 - minX * scale;
    const oy = TOP_HUD + MARGIN + (availH - worldH * scale) / 2 - minY * scale;
    const wx = (x) => ox + x * scale;
    const wy = (y) => oy + y * scale;

    const nodeById = new Map(state.visibleNodes.map((n) => [n.id, n]));
    const tierColors = { S1: '#38bdf8', S2: '#34d399', S3: '#a78bfa', S4: '#94a3b8' };
    const modeLabels = {
      project_zones: '项目星域',
      hive_cells: '蜂巢图',
      mentions_graph: '通信图',
      exec_space: '执行空间',
      tier_lanes: 'S1–S4',
      domain_zones: '业务域',
    };

    const cvs = document.createElement('canvas');
    cvs.width = W;
    cvs.height = H;
    const ctx = cvs.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    const bgStars = Array.from({ length: 32 }, (_, i) => ({
      x: ((i * 197 + 53) % (W - 20)) + 10,
      y: TOP_HUD + ((i * 131 + 29) % (H - TOP_HUD - BOT_HUD - 16)) + 8,
      r: (i % 3 === 0) ? 1.3 : 0.85,
      a: 0.25 + (i % 5) * 0.1,
    }));

    const frames = [];
    const baseDelayMs = Math.max(120, Math.round(340 / (state.replaySpeed || 1)));

    for (let fi = 0; fi < stepCounts.length; fi++) {
      const count = stepCounts[fi];
      const revealed = new Set(state.replayOrder.slice(0, count));
      const latestId = state.replayOrder[count - 1];
      const latestNode = nodeById.get(latestId);

      // 1. Deep-space radial background
      ctx.fillStyle = '#060a16';
      ctx.fillRect(0, 0, W, H);
      const rad = ctx.createRadialGradient(W * 0.5, H * 0.48, 24, W * 0.5, H * 0.48, W * 0.62);
      rad.addColorStop(0, 'rgba(56, 189, 248, 0.14)');
      rad.addColorStop(0.55, 'rgba(99, 102, 241, 0.06)');
      rad.addColorStop(1, 'rgba(6, 10, 22, 0)');
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, W, H);

      for (const s of bgStars) {
        ctx.fillStyle = `rgba(226, 232, 240, ${s.a.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // 2. Subtle zone frames
      for (const zb of state.computed.zoneBoxes || []) {
        const zx = wx(zb.x);
        const zy = wy(zb.y);
        const zw = Math.max(8, zb.w * scale);
        const zh = Math.max(8, zb.h * scale);
        ctx.save();
        drawRoundedRectPath(ctx, zx, zy, zw, zh, Math.min(8, Math.max(2, 10 * scale)));
        ctx.fillStyle = 'rgba(15, 23, 42, 0.48)';
        ctx.fill();
        ctx.strokeStyle = zb.accent || '#38bdf8';
        ctx.globalAlpha = 0.34;
        ctx.lineWidth = 1;
        ctx.stroke();
        if (zw >= 52 && zh >= 20) {
          ctx.globalAlpha = 0.72;
          ctx.fillStyle = '#cbd5e1';
          ctx.font = '600 9px "Segoe UI", system-ui, sans-serif';
          const lbl = String(zb.name || '').slice(0, Math.max(4, Math.floor((zw - 10) / 8)));
          ctx.fillText(lbl, zx + 6, zy + 11);
        }
        ctx.restore();
      }

      // 3. Revealed edges
      for (const e of state.visibleEdges) {
        if (!revealed.has(e.source) || !revealed.has(e.target)) continue;
        const p1 = state.computed.nodePos.get(e.source);
        const p2 = state.computed.nodePos.get(e.target);
        if (!p1 || !p2) continue;
        const x1 = wx(p1.x + NODE_W);
        const y1 = wy(p1.y + NODE_H / 2);
        const x2 = wx(p2.x);
        const y2 = wy(p2.y + NODE_H / 2);
        const dx = Math.max(14, Math.min(68, Math.abs(x2 - x1) * 0.45));
        const isManual = e.origin === 'manual';
        const meta = getEdgeMeta(e.type);

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.bezierCurveTo(x1 + dx, y1, x2 - dx, y2, x2, y2);
        ctx.strokeStyle = isManual ? (meta.color || '#38bdf8') : '#64748b';
        ctx.lineWidth = isManual ? 1.6 : 0.9;
        ctx.globalAlpha = isManual ? 0.88 : 0.44;
        ctx.stroke();
        ctx.restore();
      }

      // 4. Revealed node cards + tier stripe + pixel bee icon + latest gold halo
      const nw = Math.max(8, NODE_W * scale);
      const nh = Math.max(5, NODE_H * scale);
      const cardR = Math.min(6, Math.max(1.5, 8 * scale));
      const stripeW = Math.max(2, Math.min(4, nw * 0.08));

      for (const id of revealed) {
        const p = state.computed.nodePos.get(id);
        const n = nodeById.get(id);
        if (!p || !n) continue;
        const nx = wx(p.x);
        const ny = wy(p.y);
        const isLatest = id === latestId;

        ctx.save();
        if (isLatest) {
          drawRoundedRectPath(ctx, nx - 3, ny - 3, nw + 6, nh + 6, cardR + 2);
          ctx.strokeStyle = 'rgba(251, 191, 36, 0.38)';
          ctx.lineWidth = 5;
          ctx.stroke();
          drawRoundedRectPath(ctx, nx - 2.5, ny - 2.5, nw + 5, nh + 5, cardR + 1.5);
          ctx.strokeStyle = '#fde68a';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }

        drawRoundedRectPath(ctx, nx, ny, nw, nh, cardR);
        ctx.fillStyle = isLatest ? '#172554' : '#111827';
        ctx.fill();
        ctx.strokeStyle = isLatest ? '#fbbf24' : 'rgba(148, 163, 184, 0.42)';
        ctx.lineWidth = isLatest ? 1.4 : 0.8;
        ctx.stroke();

        // Tier color stripe
        ctx.fillStyle = tierColors[n.tier] || '#38bdf8';
        ctx.fillRect(nx + 0.5, ny + 1, stripeW, Math.max(2, nh - 2));

        // Pixel bee sprite icon when card fits
        if (nw >= 24 && nh >= 13) {
          const iconSz = Math.min(14, Math.max(8, Math.floor(nh * 0.55)));
          const beeSeed = n.nativeSwarm ? 'coordinator' : (n.isSteward ? 'steward' : n.shortId);
          const beeStatus = (n.execSpace === 'running' || (n.nativeSwarm?.workingCount || 0) > 0)
            ? 'working'
            : (n.archived ? 'asleep' : 'waiting');
          let beeCvs = null;
          try {
            beeCvs = getBeeCanvas(beeSeed, beeStatus);
          } catch {
            beeCvs = null;
          }
          if (beeCvs && beeCvs.width > 0 && beeCvs.height > 0) {
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(beeCvs, nx + stripeW + 3, ny + Math.max(2, (nh - iconSz) * 0.35), iconSz, iconSz);
            ctx.imageSmoothingEnabled = true;
          }
          if (nw >= 54 && nh >= 18) {
            ctx.fillStyle = '#e2e8f0';
            ctx.font = '600 9px "Segoe UI", system-ui, sans-serif';
            const textX = nx + stripeW + iconSz + 6;
            const maxChars = Math.max(3, Math.floor((nx + nw - textX - 4) / 8));
            const titleText = String(n.title || '').slice(0, maxChars);
            ctx.fillText(titleText, textX, ny + Math.min(nh - 4, Math.max(11, nh * 0.58)));
          }
        }
        ctx.restore();
      }

      // 5. Top HUD title bar
      ctx.fillStyle = 'rgba(8, 13, 28, 0.86)';
      ctx.fillRect(0, 0, W, TOP_HUD);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.fillRect(0, TOP_HUD - 1, W, 1);

      ctx.fillStyle = '#38bdf8';
      ctx.font = '700 12px "Segoe UI", system-ui, sans-serif';
      ctx.fillText('A2A SWARM CANVAS · 空间演化回放', 14, 23);

      const rightHud = `${modeLabels[state.layoutMode] || state.layoutMode} · ${total} 节点`;
      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 11px "Segoe UI", system-ui, sans-serif';
      const rightW = ctx.measureText(rightHud).width;
      ctx.fillText(rightHud, W - rightW - 14, 23);

      // 6. Bottom progress bar showing step/total · title
      ctx.fillStyle = 'rgba(8, 13, 28, 0.88)';
      ctx.fillRect(0, H - BOT_HUD, W, BOT_HUD);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.fillRect(0, H - BOT_HUD, W, 1);

      const barX = 14;
      const barY = H - BOT_HUD + 6;
      const barW = W - 28;
      const barH = 4;
      ctx.fillStyle = 'rgba(51, 65, 85, 0.72)';
      ctx.fillRect(barX, barY, barW, barH);
      const progGrad = ctx.createLinearGradient(barX, barY, barX + barW, barY);
      progGrad.addColorStop(0, '#38bdf8');
      progGrad.addColorStop(1, '#fbbf24');
      ctx.fillStyle = progGrad;
      ctx.fillRect(barX, barY, Math.max(4, barW * (count / total)), barH);

      const stepLabel = `${count}/${total} · ${latestNode ? latestNode.title.slice(0, 44) : ''}`;
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
      ctx.fillText(stepLabel, barX, H - 9);

      const imgData = ctx.getImageData(0, 0, W, H);
      frames.push({
        imageData: imgData,
        data: imgData.data,
        rgba: imgData.data,
        delayMs: fi === stepCounts.length - 1 ? 1400 : baseDelayMs,
      });
    }

    const bytes = encodeAnimatedGif({ width: W, height: H, frames });
    triggerGifDownload(bytes, 'antigravity-canvas-evolution.gif');
    showToast(`已导出画布演化 GIF（${frames.length} 帧 · ${(bytes.length / 1024).toFixed(1)} KB）`, 'ok');
  } catch (err) {
    showToast(`导出 GIF 失败：${err?.message || err}`, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = origLabel; }
  }
}

async function init() {
  starfield = createStarfield($('starfield-canvas'));
  swarmBoard = createSwarmBoardController({
    app,
    onJumpConversation: (convId) => jumpToConversation(convId),
    showToast,
  });
  bindViewportInteractions();
  bindUiControls();
  requestAnimationFrame(() => { positionModeIndicator(); positionDockIndicator(); positionInspTabIndicator(); });
  try {
    await app.connect();
    applyThemeContext(app.getHostContext());
    setTimeout(() => { if (!state.graph) refreshGraph(false, true); }, 350);
    setTimeout(() => { refreshExcalidrawStatus(); }, 1800);
  } catch (err) {
    $('canvas-empty').hidden = false;
    $('canvas-empty').textContent = `无法连接宿主 MCP App 通道：${err?.message || err}`;
  }
}

init();
