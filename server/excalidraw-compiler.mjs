// Zero-dependency Obsidian Excalidraw adaptive compiler & non-destructive merger (v5.0)
// Generates uncompressed .excalidraw.md (and optional raw .excalidraw JSON) with 4 swimlanes:
//   1. Conversation / Swarm Flow
//   2. Live Progress & Milestones (task.md + git log + exec counts)
//   3. Code & Architecture (2-level workspaceDir modules or domain architecture)
//   4. Live Delta Stream (sync status & recent activity deltas)
// Preserves 100% of user hand-drawn elements and user-moved managed positions.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const BRAIN_DIR = path.join(HOME, '.gemini', 'antigravity', 'brain');
const MANAGED_BY = 'antigravity-swarm-canvas';
const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next',
  '.data', '__pycache__', '.venv', 'venv', 'target', '.obsidian', 'coverage',
]);

function shortHash(input, len = 8) {
  return crypto.createHash('sha1').update(String(input || '')).digest('hex').slice(0, len);
}

function safeSlug(input, maxLen = 28) {
  const s = String(input || 'canvas')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return (s || 'canvas').slice(0, maxLen);
}

export function buildOutputFileName(scope, label, seed) {
  const slug = safeSlug(`swarm-${scope}-${label || 'global'}`, 32);
  const hash = shortHash(`${scope}:${seed || label || 'global'}`, 8);
  return `${slug}_${hash}.excalidraw.md`;
}

export function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8' });
  fs.renameSync(tmpPath, filePath);
}

function getObsidianConfigPath() {
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');
    return path.join(appData, 'obsidian', 'obsidian.json');
  }
  if (process.platform === 'darwin') {
    return path.join(HOME, 'Library', 'Application Support', 'obsidian', 'obsidian.json');
  }
  const xdg = process.env.XDG_CONFIG_HOME || path.join(HOME, '.config');
  return path.join(xdg, 'obsidian', 'obsidian.json');
}

export function detectObsidianVaults() {
  const cfgPath = getObsidianConfigPath();
  const vaults = [];
  try {
    if (!fs.existsSync(cfgPath)) return vaults;
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, ''));
    const entries = raw?.vaults && typeof raw.vaults === 'object' ? Object.entries(raw.vaults) : [];
    for (const [id, info] of entries) {
      const vp = info?.path;
      if (!vp || typeof vp !== 'string') continue;
      const exists = fs.existsSync(vp);
      const excalPluginDir = path.join(vp, '.obsidian', 'plugins', 'obsidian-excalidraw-plugin');
      const excalPluginInstalled = exists && fs.existsSync(excalPluginDir);
      vaults.push({
        id,
        name: path.basename(vp) || vp,
        path: vp,
        exists,
        open: Boolean(info.open),
        excalidrawPluginInstalled: excalPluginInstalled,
        suggestedDir: path.join(vp, 'SwarmCanvas'),
      });
    }
  } catch {
    return vaults;
  }
  vaults.sort((a, b) => Number(b.open) - Number(a.open) || Number(b.excalidrawPluginInstalled) - Number(a.excalidrawPluginInstalled));
  return vaults;
}

function readConversationTaskMd(conversationId) {
  if (!conversationId) return [];
  const taskPath = path.join(BRAIN_DIR, conversationId, 'task.md');
  try {
    if (!fs.existsSync(taskPath)) return [];
    const lines = fs.readFileSync(taskPath, 'utf8').split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      const t = line.trim();
      if (/^#{1,3}\s+/.test(t) || /^[-*]\s+\[[ xX/]\]/.test(t)) {
        out.push(t.replace(/^[-*]\s+/, '').slice(0, 80));
        if (out.length >= 12) break;
      }
    }
    return out;
  } catch {
    return [];
  }
}

function readWorkspaceSnapshot(workspaceDir) {
  const result = { modules: [], gitCommits: [], valid: false };
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return result;
  result.valid = true;

  try {
    const entries = fs.readdirSync(workspaceDir, { withFileTypes: true });
    for (const ent of entries) {
      if (result.modules.length >= 14) break;
      if (ent.name.startsWith('.') || IGNORE_DIRS.has(ent.name)) continue;
      if (ent.isDirectory()) {
        let children = [];
        try {
          children = fs.readdirSync(path.join(workspaceDir, ent.name), { withFileTypes: true })
            .filter((c) => !c.name.startsWith('.') && !IGNORE_DIRS.has(c.name))
            .slice(0, 5)
            .map((c) => (c.isDirectory() ? `${c.name}/` : c.name));
        } catch { /* ignore */ }
        result.modules.push({
          name: `${ent.name}/`,
          detail: children.length ? children.join(', ') : 'module',
          kind: 'dir',
        });
      } else if (ent.isFile() && /\.(mjs|js|ts|tsx|py|go|rs|json|md|html)$/i.test(ent.name)) {
        result.modules.push({ name: ent.name, detail: 'file', kind: 'file' });
      }
    }
  } catch { /* ignore */ }

  try {
    const gitOut = execFileSync('git', ['log', '-n', '8', '--oneline'], {
      cwd: workspaceDir,
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (gitOut) result.gitCommits = gitOut.split(/\r?\n/).slice(0, 8).map((l) => l.slice(0, 80));
  } catch { /* not a git repo or timeout */ }

  return result;
}

function estimateTextBox(text, fontSize = 14) {
  const lines = String(text || '').split('\n');
  const maxUnits = Math.max(4, ...lines.map((l) => {
    let u = 0;
    for (const ch of l) u += ch.charCodeAt(0) > 127 ? 1.85 : 1.0;
    return u;
  }));
  const width = Math.max(110, Math.min(340, Math.round(maxUnits * fontSize * 0.62)));
  const height = Math.max(fontSize + 8, Math.round(lines.length * fontSize * 1.32));
  return { width, height };
}

function makeBaseEl(partial) {
  const seed = Math.abs(parseInt(shortHash(partial.id, 8), 16) || 1);
  return {
    angle: 0,
    strokeColor: '#38bdf8',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: { type: 3 },
    seed,
    version: 1,
    versionNonce: seed,
    isDeleted: false,
    boundElements: null,
    updated: Date.now(),
    link: null,
    locked: false,
    ...partial,
  };
}

function makeCard({ key, lane, x, y, w = 248, h = 74, text, stroke, bg, textColor = '#f8fafc', fontSize = 14 }) {
  const rectId = `asc_r_${shortHash(key, 10)}`;
  const textId = `asc_t_${shortHash(`${key}:txt`, 10)}`;
  const tb = estimateTextBox(text, fontSize);
  const tx = x + 12;
  const ty = y + Math.max(10, Math.round((h - tb.height) / 2));

  const rect = makeBaseEl({
    id: rectId,
    type: 'rectangle',
    x,
    y,
    width: w,
    height: h,
    strokeColor: stroke,
    backgroundColor: bg,
    strokeWidth: 1.5,
    boundElements: [{ id: textId, type: 'text' }],
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'card' },
  });

  const textEl = makeBaseEl({
    id: textId,
    type: 'text',
    x: tx,
    y: ty,
    width: Math.max(80, w - 24),
    height: Math.min(h - 14, tb.height),
    strokeColor: textColor,
    backgroundColor: 'transparent',
    roundness: null,
    text,
    fontSize,
    fontFamily: 2,
    textAlign: 'left',
    verticalAlign: 'middle',
    containerId: rectId,
    originalText: text,
    lineHeight: 1.28,
    customData: { managedBy: MANAGED_BY, key: `${key}:txt`, lane, kind: 'card-text', parentKey: key },
  });

  return { rect, textEl, rectId, textId };
}

function makeLaneFrame({ key, lane, x, y, w, h, title, stroke, bg }) {
  const rectId = `asc_l_${shortHash(key, 10)}`;
  const titleId = `asc_lt_${shortHash(`${key}:title`, 10)}`;
  const rect = makeBaseEl({
    id: rectId,
    type: 'rectangle',
    x,
    y,
    width: w,
    height: h,
    strokeColor: stroke,
    backgroundColor: bg,
    strokeWidth: 1.2,
    strokeStyle: 'dashed',
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'lane' },
  });
  const label = makeBaseEl({
    id: titleId,
    type: 'text',
    x: x + 16,
    y: y + 12,
    width: Math.max(120, w - 32),
    height: 24,
    strokeColor: stroke,
    backgroundColor: 'transparent',
    roundness: null,
    text: title,
    fontSize: 16,
    fontFamily: 2,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    originalText: title,
    lineHeight: 1.25,
    customData: { managedBy: MANAGED_BY, key: `${key}:title`, lane, kind: 'lane-title', parentKey: key },
  });
  return [rect, label];
}

function makeArrow({ key, lane, srcRect, dstRect, color = '#64748b' }) {
  const id = `asc_a_${shortHash(key, 10)}`;
  const sx = srcRect.x + srcRect.width;
  const sy = srcRect.y + srcRect.height / 2;
  const dx = dstRect.x - sx;
  const dy = (dstRect.y + dstRect.height / 2) - sy;
  return makeBaseEl({
    id,
    type: 'arrow',
    x: sx,
    y: sy,
    width: Math.max(1, Math.abs(dx)),
    height: Math.max(1, Math.abs(dy)),
    strokeColor: color,
    strokeWidth: 1.25,
    points: [[0, 0], [dx, dy]],
    lastCommittedPoint: null,
    startBinding: { elementId: srcRect.id, focus: 0, gap: 4 },
    endBinding: { elementId: dstRect.id, focus: 0, gap: 4 },
    startArrowhead: null,
    endArrowhead: 'arrow',
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'arrow', srcKey: srcRect.customData.key, dstKey: dstRect.customData.key },
  });
}

function formatNodeCardText(n) {
  const stateTag = n.execSpace === 'running' ? '● RUN' : (n.archived ? 'ARCH' : n.tier || 'S1');
  const title = String(n.title || n.shortId || 'untitled').replace(/\s+/g, ' ').trim();
  const shortTitle = title.length > 26 ? `${title.slice(0, 25)}…` : title;
  return `[${stateTag}] ${shortTitle}\n${n.projectName || 'Global'} · ${n.stepCount || 0}步 · ${n.costTier || 'L'}`;
}

function statusColors(execSpace) {
  if (execSpace === 'running') return { stroke: '#34d399', bg: '#0b2b24' };
  if (execSpace === 'attention') return { stroke: '#fbbf24', bg: '#2e220b' };
  if (execSpace === 'hot') return { stroke: '#38bdf8', bg: '#0d2236' };
  if (execSpace === 'archived') return { stroke: '#64748b', bg: '#161b22' };
  return { stroke: '#818cf8', bg: '#171933' };
}

function pickScopedNodes(graph, scope, conversationId, projectId) {
  const all = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges : [];
  if (scope === 'conversation' && conversationId) {
    const focus = all.find((n) => n.id === conversationId || n.id.startsWith(conversationId));
    if (focus) {
      const ids = new Set([focus.id]);
      for (const e of edges) {
        if (e.source === focus.id) ids.add(e.target);
        if (e.target === focus.id) ids.add(e.source);
      }
      const picked = all.filter((n) => ids.has(n.id)).slice(0, 18);
      return { nodes: picked, label: focus.shortId || focus.id.slice(0, 8), seed: focus.id, focusNode: focus };
    }
  }
  if (scope === 'project' && projectId) {
    const projNodes = all.filter((n) => n.zoneId === projectId || n.projectId === projectId).slice(0, 24);
    const zone = (graph?.zones || []).find((z) => z.id === projectId);
    if (projNodes.length) {
      return { nodes: projNodes, label: zone?.name || projectId, seed: projectId, focusNode: null };
    }
  }
  const ranked = [...all].sort((a, b) => {
    const score = (x) => (x.execSpace === 'running' ? 100 : 0) + (x.execSpace === 'attention' ? 60 : 0) + (x.execSpace === 'hot' ? 30 : 0) + (x.pinned ? 20 : 0);
    return (score(b) - score(a)) || String(b.updateTime || '').localeCompare(String(a.updateTime || ''));
  }).slice(0, 24);
  return { nodes: ranked, label: 'global', seed: 'global', focusNode: null };
}

export function parseExistingExcalidrawMarkdown(markdown) {
  if (!markdown || typeof markdown !== 'string') return { ok: true, empty: true, doc: null };
  if (markdown.includes('```compressed-json')) {
    return { ok: false, reason: 'existing file uses compressed-json; refusing destructive overwrite' };
  }
  const match = markdown.match(/##?\s+Drawing\s*\r?\n+```json\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (!match) {
    return { ok: false, reason: 'could not find uncompressed ```json Drawing block in existing file' };
  }
  try {
    const doc = JSON.parse(match[1]);
    if (!doc || !Array.isArray(doc.elements)) {
      return { ok: false, reason: 'existing Drawing JSON missing elements array' };
    }
    return { ok: true, empty: false, doc };
  } catch (err) {
    return { ok: false, reason: `invalid existing Drawing JSON: ${err.message}` };
  }
}

function rectsOverlap(a, b, pad = 10) {
  return !(
    a.x + a.width + pad <= b.x
    || b.x + b.width + pad <= a.x
    || a.y + a.height + pad <= b.y
    || b.y + b.height + pad <= a.y
  );
}

function mergeElementsNonDestructively(existingElements, generatedElements) {
  const userElements = [];
  const prevManagedByKey = new Map();

  for (const el of existingElements) {
    if (!el || el.isDeleted) continue;
    const cd = el.customData;
    if (cd && cd.managedBy === MANAGED_BY && typeof cd.key === 'string') {
      prevManagedByKey.set(cd.key, el);
    } else {
      userElements.push(el);
    }
  }

  let preservedManagedPosCount = 0;
  let addedCount = 0;
  const occupiedRects = userElements
    .filter((e) => e.type === 'rectangle' || e.type === 'diamond' || e.type === 'ellipse' || e.type === 'text')
    .map((e) => ({ x: Number(e.x) || 0, y: Number(e.y) || 0, width: Number(e.width) || 120, height: Number(e.height) || 40 }));

  const mergedByKey = new Map();
  const rectShiftByKey = new Map();

  // Pass 1: lane frames & cards
  for (const gen of generatedElements) {
    if (gen.type === 'arrow' || gen.customData?.kind === 'card-text' || gen.customData?.kind === 'lane-title') continue;
    const key = gen.customData.key;
    const prev = prevManagedByKey.get(key);
    if (prev) {
      const next = {
        ...gen,
        x: Number.isFinite(prev.x) ? prev.x : gen.x,
        y: Number.isFinite(prev.y) ? prev.y : gen.y,
        width: Number.isFinite(prev.width) ? prev.width : gen.width,
        height: Number.isFinite(prev.height) ? prev.height : gen.height,
        version: (Number(prev.version) || 1) + 1,
        updated: Date.now(),
      };
      if (next.x !== gen.x || next.y !== gen.y) preservedManagedPosCount += 1;
      rectShiftByKey.set(key, { dx: next.x - gen.x, dy: next.y - gen.y, rect: next });
      mergedByKey.set(key, next);
      if (gen.customData.kind === 'card') occupiedRects.push(next);
    } else {
      const candidate = { ...gen };
      if (gen.customData.kind === 'card') {
        let tries = 0;
        while (tries < 20 && occupiedRects.some((r) => rectsOverlap(candidate, r, 8))) {
          candidate.y += candidate.height + 16;
          tries += 1;
        }
        occupiedRects.push(candidate);
      }
      rectShiftByKey.set(key, { dx: candidate.x - gen.x, dy: candidate.y - gen.y, rect: candidate });
      mergedByKey.set(key, candidate);
      addedCount += 1;
    }
  }

  // Pass 2: card texts & lane titles follow their parent frame/card shift
  for (const gen of generatedElements) {
    if (gen.customData?.kind !== 'card-text' && gen.customData?.kind !== 'lane-title') continue;
    const key = gen.customData.key;
    const parentShift = rectShiftByKey.get(gen.customData.parentKey);
    const prev = prevManagedByKey.get(key);
    const next = {
      ...gen,
      x: gen.x + (parentShift?.dx || 0),
      y: gen.y + (parentShift?.dy || 0),
      version: prev ? (Number(prev.version) || 1) + 1 : 1,
      updated: Date.now(),
    };
    mergedByKey.set(key, next);
  }

  // Pass 3: arrows bind to final card coordinates
  for (const gen of generatedElements) {
    if (gen.type !== 'arrow') continue;
    const srcRect = rectShiftByKey.get(gen.customData.srcKey)?.rect;
    const dstRect = rectShiftByKey.get(gen.customData.dstKey)?.rect;
    if (!srcRect || !dstRect) continue;
    const sx = srcRect.x + srcRect.width;
    const sy = srcRect.y + srcRect.height / 2;
    const dx = dstRect.x - sx;
    const dy = (dstRect.y + dstRect.height / 2) - sy;
    const prev = prevManagedByKey.get(gen.customData.key);
    mergedByKey.set(gen.customData.key, {
      ...gen,
      x: sx,
      y: sy,
      width: Math.max(1, Math.abs(dx)),
      height: Math.max(1, Math.abs(dy)),
      points: [[0, 0], [dx, dy]],
      version: prev ? (Number(prev.version) || 1) + 1 : 1,
      updated: Date.now(),
    });
  }

  // Layer order: lane frames -> user background -> arrows -> cards -> card-texts -> user foreground
  const laneEls = [];
  const cardEls = [];
  const textEls = [];
  const arrowEls = [];
  for (const el of mergedByKey.values()) {
    const kind = el.customData?.kind;
    if (kind === 'lane' || kind === 'lane-title') laneEls.push(el);
    else if (kind === 'arrow') arrowEls.push(el);
    else if (kind === 'card') cardEls.push(el);
    else textEls.push(el);
  }

  return {
    elements: [...laneEls, ...arrowEls, ...cardEls, ...textEls, ...userElements],
    stats: {
      preservedUserCount: userElements.length,
      preservedManagedPosCount,
      addedCount,
      totalElements: laneEls.length + arrowEls.length + cardEls.length + textEls.length + userElements.length,
    },
  };
}

function serializeExcalidrawMarkdown(doc, title) {
  const textLines = [];
  for (const el of doc.elements) {
    if (el.type === 'text' && el.text) {
      textLines.push(`${String(el.text).replace(/\r?\n/g, ' ')} ^${el.id}`);
    }
  }
  const now = new Date().toISOString();
  return [
    '---',
    'excalidraw-plugin: parsed',
    'tags:',
    '  - excalidraw',
    '  - antigravity-swarm-canvas',
    `updated: ${now}`,
    '---',
    `==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠==`,
    '',
    `# ${title}`,
    '',
    '# Text Elements',
    ...textLines,
    '%%',
    '# Drawing',
    '```json',
    JSON.stringify(doc, null, 2),
    '```',
    '%%',
    '',
  ].join('\n');
}

export function compileExcalidrawDocument({
  graph,
  scope = 'global',
  conversationId = '',
  projectId = '',
  workspaceDir = '',
  existingMarkdown = '',
}) {
  if (existingMarkdown) {
    const parsed = parseExistingExcalidrawMarkdown(existingMarkdown);
    if (!parsed.ok) {
      return { ok: false, error: parsed.reason };
    }
    existingMarkdown = { doc: parsed.doc };
  }

  const scoped = pickScopedNodes(graph, scope, conversationId, projectId);
  const ws = readWorkspaceSnapshot(workspaceDir);
  const taskLines = readConversationTaskMd(scoped.focusNode?.id || conversationId);
  const generated = [];
  const cardByNodeId = new Map();

  // Swimlane 1: Conversation / Swarm Flow
  const l1X = 0; const l1Y = 0; const colW = 286; const rowH = 92;
  const flowCols = Math.min(3, Math.max(1, Math.ceil(scoped.nodes.length / 4)));
  const flowRows = Math.max(2, Math.ceil(scoped.nodes.length / flowCols));
  const l1W = Math.max(620, flowCols * colW + 44);
  const l1H = Math.max(300, flowRows * rowH + 80);
  generated.push(...makeLaneFrame({
    key: 'lane_flow', lane: 'flow', x: l1X, y: l1Y, w: l1W, h: l1H,
    title: `1. 对话 / 蜂群流程（${scoped.label} · ${scoped.nodes.length} 节点）`,
    stroke: '#38bdf8', bg: '#071422',
  }));

  scoped.nodes.forEach((n, idx) => {
    const col = idx % flowCols;
    const row = Math.floor(idx / flowCols);
    const colStyle = statusColors(n.execSpace);
    const card = makeCard({
      key: `node:${n.id}`,
      lane: 'flow',
      x: l1X + 24 + col * colW,
      y: l1Y + 54 + row * rowH,
      w: 250,
      h: 72,
      text: formatNodeCardText(n),
      stroke: colStyle.stroke,
      bg: colStyle.bg,
    });
    generated.push(card.rect, card.textEl);
    cardByNodeId.set(n.id, card.rect);
  });

  const scopedSet = new Set(scoped.nodes.map((n) => n.id));
  const flowEdges = (graph?.edges || []).filter((e) => scopedSet.has(e.source) && scopedSet.has(e.target)).slice(0, 28);
  for (const e of flowEdges) {
    const srcRect = cardByNodeId.get(e.source);
    const dstRect = cardByNodeId.get(e.target);
    if (!srcRect || !dstRect) continue;
    generated.push(makeArrow({
      key: `edge:${e.id}`,
      lane: 'flow',
      srcRect,
      dstRect,
      color: e.origin === 'manual' ? '#38bdf8' : '#64748b',
    }));
  }

  // Swimlane 2: Live Progress & Milestones
  const l2X = l1X + l1W + 48; const l2Y = 0; const l2W = 360;
  const ec = graph?.quotaOverview?.execCounts || {};
  const progressItems = [
    `状态统计：运行 ${ec.running || 0} · 关注 ${ec.attention || 0} · 热 ${ec.hot || 0} · 空闲 ${ec.idle || 0}`,
    ...taskLines.map((t) => `任务: ${t}`),
    ...ws.gitCommits.map((c) => `Git: ${c}`),
  ].slice(0, 14);
  const l2H = Math.max(l1H, progressItems.length * 58 + 76);
  generated.push(...makeLaneFrame({
    key: 'lane_progress', lane: 'progress', x: l2X, y: l2Y, w: l2W, h: l2H,
    title: '2. 实时项目进度与里程碑',
    stroke: '#34d399', bg: '#071b16',
  }));
  progressItems.forEach((txt, i) => {
    const card = makeCard({
      key: `prog:${i}:${shortHash(txt, 6)}`,
      lane: 'progress',
      x: l2X + 20,
      y: l2Y + 54 + i * 56,
      w: l2W - 40,
      h: 46,
      text: txt.length > 38 ? `${txt.slice(0, 37)}…` : txt,
      stroke: txt.startsWith('Git:') ? '#2dd4bf' : '#34d399',
      bg: '#0b241d',
      fontSize: 13,
    });
    generated.push(card.rect, card.textEl);
  });

  // Swimlane 3: Code & Architecture
  const l3X = l2X + l2W + 48; const l3Y = 0; const l3W = 360;
  const archItems = ws.valid && ws.modules.length > 0
    ? ws.modules.map((m) => ({ title: m.name, sub: m.detail }))
    : (graph?.domains || []).slice(0, 10).map((d) => {
      const cnt = (graph?.nodes || []).filter((n) => n.domain === d.key).length;
      return { title: d.label || d.key, sub: `${cnt} 对话节点` };
    }).filter((x) => !x.sub.startsWith('0 '));
  const l3H = Math.max(l1H, archItems.length * 64 + 76);
  generated.push(...makeLaneFrame({
    key: 'lane_arch', lane: 'arch', x: l3X, y: l3Y, w: l3W, h: l3H,
    title: ws.valid ? `3. 代码与架构 (${path.basename(workspaceDir)})` : '3. 领域架构分布',
    stroke: '#a78bfa', bg: '#130d24',
  }));
  archItems.forEach((it, i) => {
    const card = makeCard({
      key: `arch:${safeSlug(it.title, 20)}`,
      lane: 'arch',
      x: l3X + 20,
      y: l3Y + 54 + i * 62,
      w: l3W - 40,
      h: 52,
      text: `${it.title}\n${String(it.sub).slice(0, 36)}`,
      stroke: '#a78bfa',
      bg: '#1c1534',
      fontSize: 13,
    });
    generated.push(card.rect, card.textEl);
  });

  // Swimlane 4: Live Delta Stream
  const l4X = 0; const l4Y = Math.max(l1H, l2H, l3H) + 44;
  const l4W = l1W + 48 + l2W + 48 + l3W;
  const deltas = [...scoped.nodes]
    .sort((a, b) => String(b.updateTime || '').localeCompare(String(a.updateTime || '')))
    .slice(0, 6);
  const l4H = 152;
  generated.push(...makeLaneFrame({
    key: 'lane_delta', lane: 'delta', x: l4X, y: l4Y, w: l4W, h: l4H,
    title: `4. 实时变更流（同步于 ${new Date().toLocaleString('zh-CN', { hour12: false })} · 无损增量合并）`,
    stroke: '#fbbf24', bg: '#1b1407',
  }));
  const dw = Math.max(200, Math.floor((l4W - 40 - Math.max(0, deltas.length - 1) * 14) / Math.max(1, deltas.length)));
  deltas.forEach((n, i) => {
    const card = makeCard({
      key: `delta:${n.id}`,
      lane: 'delta',
      x: l4X + 20 + i * (dw + 14),
      y: l4Y + 54,
      w: Math.min(280, dw),
      h: 72,
      text: `${String(n.title || '').slice(0, 22)}\n${n.stepCount || 0}步 · ${String(n.updateTime || '').slice(5, 16).replace('T', ' ')}`,
      stroke: '#fbbf24',
      bg: '#261c0b',
      fontSize: 13,
    });
    generated.push(card.rect, card.textEl);
  });

  const existingEls = existingMarkdown?.doc?.elements || [];
  const merged = mergeElementsNonDestructively(existingEls, generated);

  const doc = {
    type: 'excalidraw',
    version: 2,
    source: 'https://github.com/wangsiyi7/Antigravity-Swarm-Canvas',
    elements: merged.elements,
    appState: {
      ...(existingMarkdown?.doc?.appState || {}),
      viewBackgroundColor: existingMarkdown?.doc?.appState?.viewBackgroundColor || '#090d16',
      gridSize: existingMarkdown?.doc?.appState?.gridSize ?? 20,
      theme: 'dark',
    },
    files: existingMarkdown?.doc?.files || {},
  };

  const fileName = buildOutputFileName(scope, scoped.label, scoped.seed);
  const title = `Swarm Canvas Mirror · ${scoped.label}`;
  return {
    ok: true,
    fileName,
    title,
    markdown: serializeExcalidrawMarkdown(doc, title),
    rawJson: JSON.stringify(doc, null, 2),
    stats: {
      ...merged.stats,
      scopedNodeCount: scoped.nodes.length,
      flowEdgeCount: flowEdges.length,
      hasTaskMd: taskLines.length > 0,
      gitCommitCount: ws.gitCommits.length,
      moduleCount: ws.modules.length,
    },
  };
}
