// Zero-dependency Obsidian Excalidraw Studio War Room compiler & bidirectional extractor (v5.2)
// Full native Excalidraw v2 expressiveness:
//   - 3 font families (1: Hand-drawn display, 2: Sans UI, 3: Monospace code/KPIs)
//   - Mixed fillStyle (solid / hachure / cross-hatch) & roughness (0 crisp / 1 organic)
//   - 3D offset shadows, accent strips, sticky-note fold lines, freedraw hero swoosh,
//     closed hexagon polygons (swarm badges), dual-ring Swarm Core, pipeline diagram,
//     10-segment progress bar, vertical git timeline, horizontal storage bar chart,
//     dark terminal transcript card, curved arrows with dot/bar/triangle arrowheads & labels.
//   - Open Color Studio Light palette (#f8fafc, theme: "light") — auto-inverts cleanly in Dark Mode.
//   - Supports both ```json and LZ-String ```compressed-json Drawing blocks.
//   - Non-destructive merge preserves 100% of user elements & moved managed card coordinates.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HOME = os.homedir();
const AG_DIR = path.join(HOME, '.gemini', 'antigravity');
const BRAIN_DIR = path.join(AG_DIR, 'brain');
const CONVERSATIONS_DIR = path.join(AG_DIR, 'conversations');
const MANAGED_BY = 'antigravity-swarm-canvas';
const B64_KEY = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
const B64_REV = Object.create(null);
for (let i = 0; i < B64_KEY.length; i++) B64_REV[B64_KEY.charAt(i)] = i;

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next',
  '.data', '__pycache__', '.venv', 'venv', 'target', '.obsidian', 'coverage',
]);

// Open Color Studio high-contrast palette (light native)
const PAL = {
  bg: '#f8fafc',
  cardBg: '#ffffff',
  shadow: '#dce3ec',
  ink: '#1e293b',
  muted: '#475569',
  subtle: '#64748b',
  line: '#cbd5e1',
  blue: { stroke: '#1971c2', bg: '#e7f5ff', accent: '#228be6' },
  green: { stroke: '#2f9e44', bg: '#ebfbee', accent: '#40c057' },
  amber: { stroke: '#e67700', bg: '#fff9db', accent: '#fab005' },
  violet: { stroke: '#6741d9', bg: '#f3f0ff', accent: '#7950f2' },
  rose: { stroke: '#c92a2a', bg: '#fff5f5', accent: '#fa5252' },
  cyan: { stroke: '#0c8599', bg: '#e3fafc', accent: '#15aabf' },
  slate: { stroke: '#495057', bg: '#f1f3f5', accent: '#868e96' },
  terminal: { stroke: '#334155', bg: '#0f172a', text: '#e2e8f0', cyan: '#38bdf8', green: '#4ade80', amber: '#fbbf24' },
};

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

function toFileUrl(absPath) {
  if (!absPath) return null;
  const norm = String(absPath).replace(/\\/g, '/');
  if (/^[a-zA-Z]:\//.test(norm)) return `file:///${encodeURI(norm)}`;
  return `file://${encodeURI(norm.startsWith('/') ? norm : `/${norm}`)}`;
}

// ---------------------------------------------------------------------------
// Zero-dep LZ-String Base64 codec (compatible with Obsidian Excalidraw)
// ---------------------------------------------------------------------------

function lzDecompress(length, resetValue, getNextValue) {
  const dictionary = [];
  let enlargeIn = 4;
  let dictSize = 4;
  let numBits = 3;
  let entry = '';
  const result = [];
  const data = { val: getNextValue(0), position: resetValue, index: 1 };

  const readBits = (count) => {
    let bits = 0;
    const maxpower = 1 << count;
    let power = 1;
    while (power !== maxpower) {
      const resb = data.val & data.position;
      data.position >>= 1;
      if (data.position === 0) {
        data.position = resetValue;
        data.val = getNextValue(data.index++);
      }
      bits |= (resb > 0 ? 1 : 0) * power;
      power <<= 1;
    }
    return bits;
  };

  for (let i = 0; i < 3; i++) dictionary[i] = i;

  const first = readBits(2);
  let c = '';
  if (first === 0) c = String.fromCharCode(readBits(8));
  else if (first === 1) c = String.fromCharCode(readBits(16));
  else if (first === 2) return '';
  dictionary[3] = c;
  let w = c;
  result.push(c);

  while (true) {
    if (data.index > length) return '';
    let cc = readBits(numBits);
    if (cc === 0) {
      dictionary[dictSize++] = String.fromCharCode(readBits(8));
      cc = dictSize - 1;
      enlargeIn--;
    } else if (cc === 1) {
      dictionary[dictSize++] = String.fromCharCode(readBits(16));
      cc = dictSize - 1;
      enlargeIn--;
    } else if (cc === 2) {
      return result.join('');
    }
    if (enlargeIn === 0) {
      enlargeIn = 1 << numBits;
      numBits++;
    }
    if (dictionary[cc] !== undefined) {
      entry = dictionary[cc];
    } else if (cc === dictSize) {
      entry = w + w.charAt(0);
    } else {
      return null;
    }
    result.push(entry);
    dictionary[dictSize++] = w + entry.charAt(0);
    enlargeIn--;
    w = entry;
    if (enlargeIn === 0) {
      enlargeIn = 1 << numBits;
      numBits++;
    }
  }
}

export function decompressFromBase64(input) {
  if (!input) return '';
  const clean = String(input).replace(/\s+/g, '');
  if (!clean) return '';
  return lzDecompress(clean.length, 32, (index) => {
    const ch = clean.charAt(index);
    return ch in B64_REV ? B64_REV[ch] : 0;
  });
}

function lzCompress(uncompressed, bitsPerChar, getCharFromInt) {
  if (uncompressed == null) return '';
  const contextDict = Object.create(null);
  const contextDictToCreate = Object.create(null);
  let contextC = '';
  let contextWC = '';
  let contextW = '';
  let contextEnlargeIn = 2;
  let contextDictSize = 3;
  let contextNumBits = 2;
  const contextData = [];
  let contextDataVal = 0;
  let contextDataPosition = 0;

  const writeBit = (bit) => {
    contextDataVal = (contextDataVal << 1) | bit;
    if (contextDataPosition === bitsPerChar - 1) {
      contextDataPosition = 0;
      contextData.push(getCharFromInt(contextDataVal));
      contextDataVal = 0;
    } else {
      contextDataPosition++;
    }
  };
  const writeBits = (n, v) => {
    let cur = v;
    for (let k = 0; k < n; k++) {
      writeBit(cur & 1);
      cur >>= 1;
    }
  };
  const emitToken = (token) => {
    if (Object.prototype.hasOwnProperty.call(contextDictToCreate, token)) {
      if (token.charCodeAt(0) < 256) {
        writeBits(contextNumBits, 0);
        writeBits(8, token.charCodeAt(0));
      } else {
        writeBits(contextNumBits, 1);
        writeBits(16, token.charCodeAt(0));
      }
      contextEnlargeIn--;
      if (contextEnlargeIn === 0) {
        contextEnlargeIn = 1 << contextNumBits;
        contextNumBits++;
      }
      delete contextDictToCreate[token];
    } else {
      writeBits(contextNumBits, contextDict[token]);
    }
    contextEnlargeIn--;
    if (contextEnlargeIn === 0) {
      contextEnlargeIn = 1 << contextNumBits;
      contextNumBits++;
    }
  };

  for (let ii = 0; ii < uncompressed.length; ii++) {
    contextC = uncompressed.charAt(ii);
    if (!Object.prototype.hasOwnProperty.call(contextDict, contextC)) {
      contextDict[contextC] = contextDictSize++;
      contextDictToCreate[contextC] = true;
    }
    contextWC = contextW + contextC;
    if (Object.prototype.hasOwnProperty.call(contextDict, contextWC)) {
      contextW = contextWC;
    } else {
      emitToken(contextW);
      contextDict[contextWC] = contextDictSize++;
      contextW = String(contextC);
    }
  }
  if (contextW !== '') emitToken(contextW);
  writeBits(contextNumBits, 2);

  while (true) {
    contextDataVal <<= 1;
    if (contextDataPosition === bitsPerChar - 1) {
      contextData.push(getCharFromInt(contextDataVal));
      break;
    }
    contextDataPosition++;
  }
  return contextData.join('');
}

export function compressToBase64(input) {
  if (input == null) return '';
  const res = lzCompress(String(input), 6, (a) => B64_KEY.charAt(a));
  const rem = res.length % 4;
  if (rem === 1) return `${res}===`;
  if (rem === 2) return `${res}==`;
  if (rem === 3) return `${res}=`;
  return res;
}

// ---------------------------------------------------------------------------
// File naming, atomic write & Obsidian vault discovery
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Smart Live Data Readers (prioritize workspace-matched task.md)
// ---------------------------------------------------------------------------

function findSmartBrainTask(preferredConvId = '', workspaceDir = '', runningIds = []) {
  const tryDir = (id) => {
    if (!id) return null;
    const dir = path.join(BRAIN_DIR, id);
    if (!fs.existsSync(dir)) return null;
    const taskPath = path.join(dir, 'task.md');
    let mtime = 0;
    try { mtime = fs.statSync(taskPath).mtimeMs; } catch { /* ignore */ }
    return { convId: id, dir, taskPath: mtime > 0 ? taskPath : '', mtime };
  };

  if (preferredConvId) {
    const hit = tryDir(preferredConvId);
    if (hit) return hit;
  }

  const wsName = workspaceDir ? path.basename(workspaceDir).toLowerCase() : '';
  let wsMatch = null;
  let newest = null;

  try {
    if (fs.existsSync(BRAIN_DIR)) {
      const candidates = [];
      for (const name of fs.readdirSync(BRAIN_DIR)) {
        if (!/^[0-9a-f-]{8,}$/i.test(name)) continue;
        const taskPath = path.join(BRAIN_DIR, name, 'task.md');
        try {
          const st = fs.statSync(taskPath);
          candidates.push({ convId: name, dir: path.join(BRAIN_DIR, name), taskPath, mtime: st.mtimeMs });
        } catch { /* ignore */ }
      }
      candidates.sort((a, b) => b.mtime - a.mtime);
      newest = candidates[0] || null;

      if (wsName) {
        for (const c of candidates.slice(0, 24)) {
          try {
            const sample = fs.readFileSync(c.taskPath, 'utf8').slice(0, 2000).toLowerCase();
            if (sample.includes(wsName)) { wsMatch = c; break; }
          } catch { /* ignore */ }
        }
      }
      if (!wsMatch && runningIds.length) {
        const runHit = candidates.find((c) => runningIds.includes(c.convId));
        if (runHit) return runHit;
      }
    }
  } catch { /* ignore */ }

  return wsMatch || newest;
}

function readProgressSnapshot(conversationId = '', workspaceDir = '', runningIds = []) {
  const target = findSmartBrainTask(conversationId, workspaceDir, runningIds);
  const items = [];
  const artifacts = [];
  let done = 0;
  let doing = 0;
  let todo = 0;

  if (target?.taskPath && fs.existsSync(target.taskPath)) {
    try {
      const lines = fs.readFileSync(target.taskPath, 'utf8').split(/\r?\n/);
      for (const line of lines) {
        const t = line.trim();
        const m = t.match(/^[-*]\s+\[([ xX/])\]\s+(.*)$/);
        if (!m) continue;
        const mark = m[1].toLowerCase();
        const text = m[2].trim().replace(/`/g, '').slice(0, 56);
        if (mark === 'x') { done += 1; items.push({ status: 'done', text }); }
        else if (mark === '/') { doing += 1; items.push({ status: 'doing', text }); }
        else { todo += 1; items.push({ status: 'todo', text }); }
      }
    } catch { /* ignore */ }
  }

  if (target?.dir) {
    for (const fname of ['task.md', 'implementation_plan.md', 'walkthrough.md']) {
      const fp = path.join(target.dir, fname);
      if (fs.existsSync(fp)) {
        artifacts.push({ name: fname, path: fp, url: toFileUrl(fp) });
      }
    }
  }

  const total = done + doing + todo;
  const pct = total > 0 ? Math.round(((done + doing * 0.5) / total) * 100) : 0;
  return { convId: target?.convId || '', shortId: (target?.convId || '').slice(0, 8), items: items.slice(0, 5), artifacts, done, doing, todo, total, pct };
}

function readWorkspaceSnapshot(workspaceDir) {
  const result = { coreModules: [], metaModules: [], gitCommits: [], gitStatus: [], valid: false, rootName: '' };
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return result;
  result.valid = true;
  result.rootName = path.basename(workspaceDir) || workspaceDir;

  const coreNames = new Set(['server', 'web', 'src', 'app', 'lib', 'packages', 'api', 'core', 'components']);
  const allMods = [];
  try {
    const entries = fs.readdirSync(workspaceDir, { withFileTypes: true });
    for (const ent of entries) {
      if (allMods.length >= 16) break;
      if (ent.name.startsWith('.') || IGNORE_DIRS.has(ent.name)) continue;
      const fullPath = path.join(workspaceDir, ent.name);
      if (ent.isDirectory()) {
        let children = [];
        try {
          children = fs.readdirSync(fullPath, { withFileTypes: true })
            .filter((c) => !c.name.startsWith('.') && !IGNORE_DIRS.has(c.name))
            .map((c) => (c.isDirectory() ? `${c.name}/` : c.name));
        } catch { /* ignore */ }
        allMods.push({
          name: `${ent.name}/`,
          fileCount: children.length,
          detail: children.length ? children.slice(0, 3).join(', ') : 'empty',
          url: toFileUrl(fullPath),
          kind: coreNames.has(ent.name.toLowerCase()) ? 'core' : 'meta',
        });
      } else if (ent.isFile() && /\.(mjs|js|ts|tsx|py|go|rs|json|md|html|css)$/i.test(ent.name)) {
        if (ent.name === 'package-lock.json') continue;
        let sizeKB = 0;
        try { sizeKB = Math.max(1, Math.round(fs.statSync(fullPath).size / 1024)); } catch { /* ignore */ }
        allMods.push({
          name: ent.name,
          fileCount: 1,
          detail: `${sizeKB} KB`,
          url: toFileUrl(fullPath),
          kind: /\.(mjs|js|ts|py|go|rs)$/i.test(ent.name) ? 'core' : 'meta',
        });
      }
    }
  } catch { /* ignore */ }

  result.coreModules = allMods.filter((m) => m.kind === 'core').slice(0, 5);
  result.metaModules = allMods.filter((m) => m.kind !== 'core').slice(0, 6);
  if (result.coreModules.length === 0 && result.metaModules.length > 0) {
    result.coreModules = result.metaModules.slice(0, 3);
    result.metaModules = result.metaModules.slice(3, 8);
  }

  try {
    const gitOut = execFileSync('git', ['log', '-n', '5', '--oneline'], {
      cwd: workspaceDir, encoding: 'utf8', timeout: 2500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (gitOut) result.gitCommits = gitOut.split(/\r?\n/).slice(0, 5).map((l) => l.slice(0, 44));
  } catch { /* ignore */ }

  try {
    const statusOut = execFileSync('git', ['status', '--short'], {
      cwd: workspaceDir, encoding: 'utf8', timeout: 2500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (statusOut) result.gitStatus = statusOut.split(/\r?\n/).slice(0, 12).map((l) => l.trim().slice(0, 48));
  } catch { /* ignore */ }

  return result;
}

function readTranscriptTail(conversationId, maxBytes = 32768) {
  const events = [];
  if (!conversationId) return events;
  const tp = path.join(BRAIN_DIR, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  try {
    if (!fs.existsSync(tp)) return events;
    const st = fs.statSync(tp);
    const start = Math.max(0, st.size - maxBytes);
    const len = st.size - start;
    if (len <= 0) return events;
    const fd = fs.openSync(tp, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);
    const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0 && events.length < 5; i--) {
      try {
        const obj = JSON.parse(lines[i]);
        const role = String(obj.role || obj.type || 'evt').slice(0, 8);
        let txt = '';
        if (typeof obj.content === 'string') txt = obj.content;
        else if (typeof obj.text === 'string') txt = obj.text;
        else if (Array.isArray(obj.content)) txt = obj.content.map((p) => p?.text || p?.type || '').join(' ');
        else if (obj.tool_name || obj.name) txt = `[tool] ${obj.tool_name || obj.name}`;
        txt = String(txt || '').replace(/\s+/g, ' ').trim();
        if (txt) events.push(`> ${role}: ${txt.slice(0, 32)}`);
      } catch { /* skip partial first line */ }
    }
  } catch { /* ignore */ }
  return events;
}

function readSessionFileMonitors(focusConvId = '') {
  const sessions = [];
  let totalSizeMB = 0;
  try {
    if (fs.existsSync(CONVERSATIONS_DIR)) {
      const entries = [];
      for (const name of fs.readdirSync(CONVERSATIONS_DIR)) {
        if (!name.endsWith('.db') && !name.endsWith('.db-wal')) continue;
        const fp = path.join(CONVERSATIONS_DIR, name);
        try {
          const st = fs.statSync(fp);
          entries.push({ name, path: fp, sizeMB: st.size / 1048576, mtimeMs: st.mtimeMs });
        } catch { /* ignore */ }
      }
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const e of entries.slice(0, 6)) {
        totalSizeMB += e.sizeMB;
        const t = new Date(e.mtimeMs).toLocaleTimeString('zh-CN', { hour12: false });
        const id = e.name.replace(/\.db(-wal)?$/i, '').slice(0, 8);
        const kind = e.name.endsWith('-wal') ? 'WAL' : 'DB';
        sessions.push({
          key: `sess:${e.name}`,
          id,
          kind,
          sizeMB: e.sizeMB,
          label: `${id} [${kind}]`,
          sizeText: `${e.sizeMB.toFixed(1)} MB · ${t}`,
          isWal: kind === 'WAL',
          url: toFileUrl(e.path),
        });
      }
    }
  } catch { /* ignore */ }

  const tailEvents = readTranscriptTail(focusConvId || '');
  return { sessions, totalSizeMB: Number(totalSizeMB.toFixed(1)), tailEvents };
}

// ---------------------------------------------------------------------------
// Rich Native Excalidraw v2 Element Factories
// ---------------------------------------------------------------------------

function makeBaseEl(partial) {
  const seed = Math.abs(parseInt(shortHash(partial.id, 8), 16) || 1);
  return {
    angle: 0,
    strokeColor: PAL.ink,
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1.5,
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

function makeText({ key, lane, parentKey = null, x, y, w = 220, h = 24, text, color = PAL.ink, fontSize = 13, fontFamily = 2, align = 'left', vAlign = 'top', containerId = null, kind = 'label', lineHeight = 1.28 }) {
  const lines = Math.max(1, String(text || '').split('\n').length);
  return makeBaseEl({
    id: `asc_t_${shortHash(key, 10)}`,
    type: 'text',
    x, y, width: w, height: Math.max(h, Math.round(lines * fontSize * lineHeight)),
    strokeColor: color,
    backgroundColor: 'transparent',
    roundness: null,
    text,
    fontSize,
    fontFamily,
    textAlign: align,
    verticalAlign: vAlign,
    containerId,
    originalText: text,
    lineHeight,
    customData: { managedBy: MANAGED_BY, key, lane, kind, parentKey },
  });
}

function makeFrame({ key, lane, x, y, w, h, name }) {
  return makeBaseEl({
    id: `asc_f_${shortHash(key, 10)}`,
    type: 'frame',
    name,
    x, y, width: w, height: h,
    strokeColor: PAL.line,
    backgroundColor: 'transparent',
    roundness: null,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'frame' },
  });
}

function makeShadowRect({ key, lane, parentKey, x, y, w, h, dx = 5, dy = 5, color = PAL.shadow }) {
  return makeBaseEl({
    id: `asc_sh_${shortHash(key, 10)}`,
    type: 'rectangle',
    x: x + dx, y: y + dy, width: w, height: h,
    strokeColor: 'transparent',
    backgroundColor: color,
    fillStyle: 'solid',
    strokeWidth: 0,
    roughness: 0,
    opacity: 75,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'shadow', parentKey },
  });
}

function makeHexPolygon({ key, lane, parentKey = null, cx, cy, r = 13, stroke = PAL.amber.stroke, bg = PAL.amber.bg }) {
  const pts = [];
  for (let i = 0; i <= 6; i++) {
    const ang = (Math.PI / 3) * i - Math.PI / 6;
    pts.push([Math.round(Math.cos(ang) * r), Math.round(Math.sin(ang) * r)]);
  }
  return makeBaseEl({
    id: `asc_hx_${shortHash(key, 10)}`,
    type: 'line',
    x: cx, y: cy, width: r * 2, height: r * 2,
    strokeColor: stroke,
    backgroundColor: bg,
    fillStyle: 'solid',
    strokeWidth: 1.6,
    roughness: 0,
    roundness: null,
    points: pts,
    lastCommittedPoint: null,
    startArrowhead: null,
    endArrowhead: null,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'hex', parentKey },
  });
}

function makeLine({ key, lane, parentKey = null, x, y, points, stroke = PAL.line, strokeWidth = 1.6, strokeStyle = 'solid', roughness = 0 }) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return makeBaseEl({
    id: `asc_ln_${shortHash(key, 10)}`,
    type: 'line',
    x, y,
    width: Math.max(1, Math.max(...xs) - Math.min(...xs)),
    height: Math.max(1, Math.max(...ys) - Math.min(...ys)),
    strokeColor: stroke,
    strokeWidth,
    strokeStyle,
    roughness,
    roundness: null,
    points,
    lastCommittedPoint: null,
    startArrowhead: null,
    endArrowhead: null,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'line', parentKey },
  });
}

function makeFreedrawSwoosh({ key, lane, x, y, w = 520, color = PAL.amber.accent }) {
  const pts = [];
  const steps = 18;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push([Math.round(t * w), Math.round(Math.sin(t * Math.PI * 1.4) * 5 + Math.cos(t * Math.PI * 3.1) * 1.8)]);
  }
  return makeBaseEl({
    id: `asc_fd_${shortHash(key, 10)}`,
    type: 'freedraw',
    x, y, width: w, height: 14,
    strokeColor: color,
    backgroundColor: 'transparent',
    strokeWidth: 3.2,
    roughness: 1,
    roundness: null,
    points: pts,
    pressures: pts.map((_, i) => 0.45 + 0.45 * Math.sin((i / steps) * Math.PI)),
    simulatePressure: false,
    lastCommittedPoint: null,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'freedraw' },
  });
}

function makeCurvedArrow({ key, lane, srcEl, dstEl, color = PAL.subtle, strokeWidth = 1.6, startArrowhead = null, endArrowhead = 'triangle', label = '', fromSide = 'right', toSide = 'left', curveBias = 0 }) {
  const sx = fromSide === 'bottom' ? srcEl.x + srcEl.width / 2 : fromSide === 'left' ? srcEl.x : srcEl.x + srcEl.width;
  const sy = fromSide === 'bottom' ? srcEl.y + srcEl.height : fromSide === 'top' ? srcEl.y : srcEl.y + srcEl.height / 2;
  const tx = toSide === 'top' ? dstEl.x + dstEl.width / 2 : toSide === 'right' ? dstEl.x + dstEl.width : dstEl.x;
  const ty = toSide === 'top' ? dstEl.y : toSide === 'bottom' ? dstEl.y + dstEl.height : dstEl.y + dstEl.height / 2;
  const dx = tx - sx;
  const dy = ty - sy;
  const midX = Math.round(dx * 0.5);
  const midY = Math.round(dy * 0.5 + curveBias);
  const arrowId = `asc_a_${shortHash(key, 10)}`;

  const els = [makeBaseEl({
    id: arrowId,
    type: 'arrow',
    x: sx, y: sy,
    width: Math.max(1, Math.abs(dx)),
    height: Math.max(1, Math.abs(dy)),
    strokeColor: color,
    strokeWidth,
    roughness: 0,
    roundness: { type: 2 },
    points: [[0, 0], [midX, midY], [dx, dy]],
    lastCommittedPoint: null,
    startBinding: { elementId: srcEl.id, focus: 0, gap: 4 },
    endBinding: { elementId: dstEl.id, focus: 0, gap: 4 },
    startArrowhead,
    endArrowhead,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'arrow', srcKey: srcEl.customData.key, dstKey: dstEl.customData.key, fromSide, toSide, curveBias },
  })];

  if (label) {
    els.push(makeText({
      key: `${key}:lbl`, lane, parentKey: key,
      x: Math.round(sx + midX - Math.max(40, label.length * 4.5)),
      y: Math.round(sy + midY - 18),
      w: Math.max(80, label.length * 10),
      h: 18,
      text: label,
      color,
      fontSize: 11,
      fontFamily: 1,
      align: 'center',
      kind: 'arrow-label',
    }));
  }
  return els;
}

function makeRichCard({ key, lane, x, y, w = 296, h = 84, title, meta, scheme = PAL.blue, fillStyle = 'solid', roughness = 0, strokeWidth = 1.6, link = null, statusDot = false, hexBadge = false, shadow = true, titleFont = 2, metaFont = 3 }) {
  const els = [];
  if (shadow) els.push(makeShadowRect({ key: `${key}:sh`, lane, parentKey: key, x, y, w, h, dx: 4, dy: 4 }));

  const rect = makeBaseEl({
    id: `asc_r_${shortHash(key, 10)}`,
    type: 'rectangle',
    x, y, width: w, height: h,
    strokeColor: scheme.stroke,
    backgroundColor: scheme.bg,
    fillStyle,
    strokeWidth,
    roughness,
    link,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'card', cardTitle: String(title || '').slice(0, 48) },
  });
  els.push(rect);

  // Left crisp color accent bar
  els.push(makeBaseEl({
    id: `asc_ab_${shortHash(key, 10)}`,
    type: 'rectangle',
    x: x + 1, y: y + 7, width: 6, height: h - 14,
    strokeColor: 'transparent',
    backgroundColor: scheme.accent,
    fillStyle: 'solid',
    strokeWidth: 0,
    roughness: 0,
    roundness: { type: 2 },
    customData: { managedBy: MANAGED_BY, key: `${key}:bar`, lane, kind: 'accent-bar', parentKey: key },
  }));

  // Title (Sans UI / Hand-drawn display) + Meta (Monospace)
  const rightPad = statusDot ? 30 : 14;
  els.push(makeText({
    key: `${key}:title`, lane, parentKey: key,
    x: x + 16, y: y + 12, w: w - 16 - rightPad, h: 38,
    text: title, color: PAL.ink, fontSize: 13.5, fontFamily: titleFont,
    kind: 'card-text', lineHeight: 1.25,
  }));
  if (meta) {
    els.push(makeText({
      key: `${key}:meta`, lane, parentKey: key,
      x: x + 16, y: y + h - 25, w: w - 28, h: 16,
      text: meta, color: PAL.muted, fontSize: 10.5, fontFamily: metaFont,
      kind: 'card-text', lineHeight: 1.15,
    }));
  }

  if (statusDot) {
    els.push(makeBaseEl({
      id: `asc_e_${shortHash(`${key}:dot`, 10)}`,
      type: 'ellipse',
      x: x + w - 20, y: y + 12, width: 10, height: 10,
      strokeColor: scheme.stroke, backgroundColor: scheme.accent, fillStyle: 'solid',
      strokeWidth: 1, roughness: 0,
      customData: { managedBy: MANAGED_BY, key: `${key}:dot`, lane, kind: 'status-dot', parentKey: key },
    }));
  }

  if (hexBadge) {
    els.push(makeHexPolygon({
      key: `${key}:hex`, lane, parentKey: key,
      cx: x - 2, cy: y + h / 2, r: 10,
      stroke: PAL.amber.stroke, bg: PAL.amber.bg,
    }));
  }

  return { rect, els };
}

function makeKpiCard({ key, lane, x, y, w = 240, h = 92, label, value, sub, scheme = PAL.blue }) {
  const els = [
    makeShadowRect({ key: `${key}:sh`, lane, parentKey: key, x, y, w, h, dx: 5, dy: 5 }),
    makeBaseEl({
      id: `asc_kpi_${shortHash(key, 10)}`,
      type: 'rectangle',
      x, y, width: w, height: h,
      strokeColor: scheme.stroke, backgroundColor: PAL.cardBg,
      fillStyle: 'solid', strokeWidth: 1.6, roughness: 0,
      customData: { managedBy: MANAGED_BY, key, lane, kind: 'card', cardTitle: label },
    }),
    makeBaseEl({
      id: `asc_kt_${shortHash(key, 10)}`,
      type: 'rectangle',
      x: x + 1, y: y + 1, width: w - 2, height: 10,
      strokeColor: 'transparent', backgroundColor: scheme.accent,
      fillStyle: 'hachure', strokeWidth: 0, roughness: 0, roundness: null,
      customData: { managedBy: MANAGED_BY, key: `${key}:top`, lane, kind: 'accent-bar', parentKey: key },
    }),
    makeText({
      key: `${key}:lbl`, lane, parentKey: key,
      x: x + 14, y: y + 14, w: w - 28, h: 15,
      text: label, color: PAL.subtle, fontSize: 10.5, fontFamily: 2, kind: 'card-text',
    }),
    makeText({
      key: `${key}:val`, lane, parentKey: key,
      x: x + 14, y: y + 30, w: w - 28, h: 30,
      text: String(value), color: scheme.stroke, fontSize: 24, fontFamily: 3, kind: 'card-text',
    }),
    makeText({
      key: `${key}:sub`, lane, parentKey: key,
      x: x + 14, y: y + 63, w: w - 28, h: 16,
      text: sub, color: PAL.muted, fontSize: 10.5, fontFamily: 3, kind: 'card-text',
    }),
  ];
  return els;
}

function makeShapeNode({ key, lane, type = 'ellipse', x, y, w, h, label, scheme = PAL.blue, fillStyle = 'solid', roughness = 1, fontFamily = 1, fontSize = 12, strokeWidth = 1.8 }) {
  const id = `asc_sn_${shortHash(key, 10)}`;
  const els = [
    makeBaseEl({
      id, type, x, y, width: w, height: h,
      strokeColor: scheme.stroke, backgroundColor: scheme.bg,
      fillStyle, strokeWidth, roughness,
      roundness: type === 'diamond' ? null : { type: 2 },
      customData: { managedBy: MANAGED_BY, key, lane, kind: type === 'diamond' ? 'diamond' : 'ellipse' },
    }),
  ];
  if (label) {
    const lines = Math.max(1, String(label).split('\n').length);
    const th = Math.round(lines * fontSize * 1.28);
    els.push(makeText({
      key: `${key}:txt`, lane, parentKey: key,
      x: x + 8, y: y + Math.round((h - th) / 2), w: w - 16, h: th,
      text: label, color: scheme.stroke, fontSize, fontFamily, align: 'center', vAlign: 'middle',
      kind: 'card-text', lineHeight: 1.2,
    }));
  }
  return { node: els[0], els };
}

function execScheme(execSpace) {
  if (execSpace === 'running') return PAL.green;
  if (execSpace === 'attention') return PAL.amber;
  if (execSpace === 'hot') return PAL.blue;
  if (execSpace === 'archived') return PAL.slate;
  return PAL.violet;
}

function shortTitle(text, max = 20) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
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
      return { nodes: all.filter((n) => ids.has(n.id)).slice(0, 12), label: focus.shortId || focus.id.slice(0, 8), seed: focus.id, focusNode: focus };
    }
  }
  if (scope === 'project' && projectId) {
    const projNodes = all.filter((n) => n.zoneId === projectId || n.projectId === projectId).slice(0, 12);
    const zone = (graph?.zones || []).find((z) => z.id === projectId);
    if (projNodes.length) {
      return { nodes: projNodes, label: zone?.name || projectId, seed: projectId, focusNode: null };
    }
  }
  const ranked = [...all].sort((a, b) => {
    const score = (x) => (x.execSpace === 'running' ? 100 : 0) + (x.execSpace === 'attention' ? 60 : 0) + (x.execSpace === 'hot' ? 30 : 0) + (x.pinned ? 20 : 0);
    return (score(b) - score(a)) || String(b.updateTime || '').localeCompare(String(a.updateTime || ''));
  }).slice(0, 12);
  return { nodes: ranked, label: 'global', seed: 'global', focusNode: null };
}

// ---------------------------------------------------------------------------
// Parsing & Bidirectional Command Extraction
// ---------------------------------------------------------------------------

export function parseExistingExcalidrawMarkdown(markdown) {
  if (!markdown || typeof markdown !== 'string') return { ok: true, empty: true, doc: null };

  const rawJsonMatch = markdown.match(/##?\s+Drawing\s*\r?\n+```json\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (rawJsonMatch) {
    try {
      const doc = JSON.parse(rawJsonMatch[1]);
      if (!doc || !Array.isArray(doc.elements)) {
        return { ok: false, reason: 'existing Drawing JSON missing elements array' };
      }
      return { ok: true, empty: false, doc, compressed: false };
    } catch (err) {
      return { ok: false, reason: `invalid existing Drawing JSON: ${err.message}` };
    }
  }

  const compMatch = markdown.match(/##?\s+Drawing\s*\r?\n+```compressed-json\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (compMatch) {
    try {
      const decoded = decompressFromBase64(compMatch[1]);
      if (!decoded) return { ok: false, reason: 'compressed-json failed LZ-String decompression' };
      const doc = JSON.parse(decoded);
      if (!doc || !Array.isArray(doc.elements)) {
        return { ok: false, reason: 'decompressed Drawing JSON missing elements array' };
      }
      return { ok: true, empty: false, doc, compressed: true };
    } catch (err) {
      return { ok: false, reason: `invalid compressed-json Drawing block: ${err.message}` };
    }
  }

  return { ok: false, reason: 'could not find ```json or ```compressed-json Drawing block in existing file' };
}

function pointInRect(px, py, rect) {
  return px >= rect.x && px <= rect.x + rect.width && py >= rect.y && py <= rect.y + rect.height;
}

function findNearestContext(el, contextCards) {
  const cx = (Number(el.x) || 0) + (Number(el.width) || 0) / 2;
  const cy = (Number(el.y) || 0) + (Number(el.height) || 0) / 2;
  let best = null;
  let bestDist = 380;
  for (const c of contextCards) {
    const tx = (Number(c.x) || 0) + (Number(c.width) || 0) / 2;
    const ty = (Number(c.y) || 0) + (Number(c.height) || 0) / 2;
    const dist = Math.hypot(cx - tx, cy - ty);
    if (dist < bestDist) {
      bestDist = dist;
      best = c.customData?.cardTitle || c.customData?.key || '';
    }
  }
  return best || '';
}

function parseCommandText(rawText, inInbox) {
  const t = String(rawText || '').trim();
  if (!t) return null;
  if (/^>>!\s*/.test(t)) return { mode: 'send_now', prompt: t.replace(/^>>!\s*/, '').trim() };
  if (/^@agy!\s*/i.test(t)) return { mode: 'send_now', prompt: t.replace(/^@agy!\s*/i, '').trim() };
  if (/^@new!\s*/i.test(t)) return { mode: 'new_conversation', prompt: t.replace(/^@new!\s*/i, '').trim() };
  if (/^>>\s*/.test(t)) return { mode: 'composer', prompt: t.replace(/^>>\s*/, '').trim() };
  if (/^@agy:\s*/i.test(t)) return { mode: 'composer', prompt: t.replace(/^@agy:\s*/i, '').trim() };
  if (/^CMD:\s*/i.test(t)) return { mode: 'composer', prompt: t.replace(/^CMD:\s*/i, '').trim() };
  if (inInbox && t.length >= 2) return { mode: 'composer', prompt: t };
  return null;
}

export function extractUserCommandsFromMarkdown(markdown) {
  const parsed = parseExistingExcalidrawMarkdown(markdown);
  if (!parsed.ok) return { ok: false, error: parsed.reason, commands: [] };
  if (parsed.empty || !parsed.doc) return { ok: true, commands: [] };

  const els = parsed.doc.elements.filter((e) => e && !e.isDeleted);
  const inboxRect = els.find((e) => e.customData?.managedBy === MANAGED_BY && e.customData?.kind === 'inbox-zone');
  const contextCards = els.filter((e) => e.customData?.managedBy === MANAGED_BY && e.customData?.kind === 'card');

  const commands = [];
  for (const el of els) {
    if (el.type !== 'text') continue;
    if (el.customData?.managedBy === MANAGED_BY) continue;
    const rawText = String(el.text || el.originalText || '').trim();
    if (!rawText) continue;
    const cx = (Number(el.x) || 0) + (Number(el.width) || 0) / 2;
    const cy = (Number(el.y) || 0) + (Number(el.height) || 0) / 2;
    const inInbox = Boolean(inboxRect && pointInRect(cx, cy, inboxRect));
    const parsedCmd = parseCommandText(rawText, inInbox);
    if (!parsedCmd || !parsedCmd.prompt) continue;
    const nearestContext = findNearestContext(el, contextCards);
    commands.push({
      elementId: el.id,
      rawText,
      prompt: parsedCmd.prompt,
      mode: parsedCmd.mode,
      inInbox,
      nearestContext,
      cmdHash: shortHash(`${el.id}:${parsedCmd.mode}:${parsedCmd.prompt}`, 16),
      detectedAt: new Date().toISOString(),
    });
  }
  return { ok: true, commands };
}

// ---------------------------------------------------------------------------
// Non-Destructive Incremental Merge (all v5.2 element kinds supported)
// ---------------------------------------------------------------------------

function rectsOverlap(a, b, pad = 6) {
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
    .filter((e) => e.type === 'rectangle' || e.type === 'diamond' || e.type === 'ellipse')
    .map((e) => ({ x: Number(e.x) || 0, y: Number(e.y) || 0, width: Number(e.width) || 120, height: Number(e.height) || 40 }));

  const mergedByKey = new Map();
  const shiftByKey = new Map();
  const primaryKinds = new Set(['frame', 'card', 'inbox-zone', 'diamond', 'ellipse', 'bar-track']);

  // Pass 1: primary shapes / cards / frames
  for (const gen of generatedElements) {
    const kind = gen.customData?.kind;
    if (!primaryKinds.has(kind)) continue;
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
      shiftByKey.set(key, { dx: next.x - gen.x, dy: next.y - gen.y, rect: next });
      mergedByKey.set(key, next);
      if (kind === 'card' && gen.customData.lane === 'flow') occupiedRects.push(next);
    } else {
      const candidate = { ...gen };
      if (kind === 'card' && gen.customData.lane === 'flow') {
        let tries = 0;
        while (tries < 14 && occupiedRects.some((r) => rectsOverlap(candidate, r, 6))) {
          candidate.y += candidate.height + 16;
          tries += 1;
        }
        occupiedRects.push(candidate);
      }
      shiftByKey.set(key, { dx: candidate.x - gen.x, dy: candidate.y - gen.y, rect: candidate });
      mergedByKey.set(key, candidate);
      if (!prev) addedCount += 1;
    }
  }

  // Pass 2: arrows follow final primary element coordinates
  for (const gen of generatedElements) {
    if (gen.type !== 'arrow') continue;
    const srcRect = shiftByKey.get(gen.customData.srcKey)?.rect;
    const dstRect = shiftByKey.get(gen.customData.dstKey)?.rect;
    if (!srcRect || !dstRect) continue;
    const fsSide = gen.customData.fromSide || 'right';
    const tsSide = gen.customData.toSide || 'left';
    const sx = fsSide === 'bottom' ? srcRect.x + srcRect.width / 2 : fsSide === 'left' ? srcRect.x : srcRect.x + srcRect.width;
    const sy = fsSide === 'bottom' ? srcRect.y + srcRect.height : fsSide === 'top' ? srcRect.y : srcRect.y + srcRect.height / 2;
    const tx = tsSide === 'top' ? dstRect.x + dstRect.width / 2 : tsSide === 'right' ? dstRect.x + dstRect.width : dstRect.x;
    const ty = tsSide === 'top' ? dstRect.y : tsSide === 'bottom' ? dstRect.y + dstRect.height : dstRect.y + dstRect.height / 2;
    const dx = tx - sx;
    const dy = ty - sy;
    const bias = Number(gen.customData.curveBias) || 0;
    const midX = Math.round(dx * 0.5);
    const midY = Math.round(dy * 0.5 + bias);
    const prev = prevManagedByKey.get(gen.customData.key);
    mergedByKey.set(gen.customData.key, {
      ...gen,
      x: sx, y: sy,
      width: Math.max(1, Math.abs(dx)),
      height: Math.max(1, Math.abs(dy)),
      points: [[0, 0], [midX, midY], [dx, dy]],
      version: prev ? (Number(prev.version) || 1) + 1 : 1,
      updated: Date.now(),
    });
    shiftByKey.set(gen.customData.key, { dx: sx - gen.x, dy: sy - gen.y, rect: { x: sx, y: sy } });
  }

  // Pass 3: dependent elements (shadows, accent-bars, dots, hex, bar-fill, lines, freedraw, labels, texts)
  for (const gen of generatedElements) {
    const kind = gen.customData?.kind;
    if (primaryKinds.has(kind) || kind === 'arrow') continue;
    const key = gen.customData.key;
    const parentShift = gen.customData?.parentKey ? shiftByKey.get(gen.customData.parentKey) : null;
    const prev = prevManagedByKey.get(key);
    mergedByKey.set(key, {
      ...gen,
      x: gen.x + (parentShift?.dx || 0),
      y: gen.y + (parentShift?.dy || 0),
      version: prev ? (Number(prev.version) || 1) + 1 : 1,
      updated: Date.now(),
    });
  }

  // Clean painter's z-order
  const buckets = { frame: [], shadow: [], zone: [], arrow: [], line: [], card: [], accent: [], badge: [], text: [] };
  for (const el of mergedByKey.values()) {
    const k = el.customData?.kind;
    if (k === 'frame') buckets.frame.push(el);
    else if (k === 'shadow') buckets.shadow.push(el);
    else if (k === 'inbox-zone' || k === 'bar-track') buckets.zone.push(el);
    else if (k === 'arrow') buckets.arrow.push(el);
    else if (k === 'line' || k === 'freedraw') buckets.line.push(el);
    else if (k === 'card' || k === 'diamond' || k === 'ellipse') buckets.card.push(el);
    else if (k === 'accent-bar' || k === 'bar-fill') buckets.accent.push(el);
    else if (k === 'status-dot' || k === 'hex') buckets.badge.push(el);
    else buckets.text.push(el);
  }

  const elements = [
    ...buckets.frame,
    ...buckets.shadow,
    ...buckets.zone,
    ...buckets.arrow,
    ...buckets.line,
    ...buckets.card,
    ...buckets.accent,
    ...buckets.badge,
    ...buckets.text,
    ...userElements,
  ];
  return {
    elements,
    stats: {
      preservedUserCount: userElements.length,
      preservedManagedPosCount,
      addedCount,
      frameCount: buckets.frame.length,
      totalElements: elements.length,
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

function receiptStatusInfo(status) {
  if (status === 'synced_composer') return { label: '[已填入对话框]', scheme: PAL.blue };
  if (status === 'dispatched') return { label: '[已派发执行]', scheme: PAL.green };
  if (status === 'dismissed') return { label: '[已忽略]', scheme: PAL.slate };
  return { label: '[待同步]', scheme: PAL.amber };
}

// ---------------------------------------------------------------------------
// Main v5.2 Studio War Room Compiler (Hero + 5 Rich Native Frames)
// ---------------------------------------------------------------------------

export function compileExcalidrawDocument({
  graph,
  scope = 'global',
  conversationId = '',
  projectId = '',
  workspaceDir = '',
  existingMarkdown = '',
  commandQueue = [],
}) {
  let parsedExisting = null;
  if (existingMarkdown) {
    const parsed = parseExistingExcalidrawMarkdown(existingMarkdown);
    if (!parsed.ok) return { ok: false, error: parsed.reason };
    parsedExisting = parsed.doc;
  }

  const scoped = pickScopedNodes(graph, scope, conversationId, projectId);
  const runningIds = (graph?.nodes || []).filter((n) => n.execSpace === 'running').map((n) => n.id);
  const progress = readProgressSnapshot(scoped.focusNode?.id || conversationId, workspaceDir, runningIds);
  const ws = readWorkspaceSnapshot(workspaceDir);
  const monitor = readSessionFileMonitors(scoped.focusNode?.id || conversationId || progress.convId);
  const ec = graph?.quotaOverview?.execCounts || {};
  const generated = [];

  // Overall horizontal geometry (clean Studio grid, zero clipped titles)
  const F1_W = 1020;
  const F2_W = 480;
  const F3_W = 680;
  const GAP = 44;
  const TOTAL_W = F1_W + GAP + F2_W + GAP + F3_W;

  // ---------------- Top Open Hero Banner & 5 3D KPI Cards ----------------
  const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  generated.push(makeText({
    key: 'hero_title', lane: 'hero', x: 10, y: -236, w: 980, h: 46,
    text: 'ANTIGRAVITY SWARM  ·  LIVE DEV WAR ROOM',
    color: PAL.ink, fontSize: 32, fontFamily: 1, kind: 'label',
  }));
  generated.push(makeFreedrawSwoosh({
    key: 'hero_swoosh', lane: 'hero', x: 12, y: -188, w: 690, color: PAL.amber.accent,
  }));
  generated.push(makeText({
    key: 'hero_sub', lane: 'hero', x: 14, y: -170, w: 1200, h: 20,
    text: `scope: ${scoped.label}   |   workspace: ${ws.valid ? ws.rootName : 'global'}   |   heartbeat: ${nowStr}   |   engine: excalidraw-v2 studio`,
    color: PAL.subtle, fontSize: 12, fontFamily: 3, kind: 'label',
  }));

  const kpiGap = 24;
  const kpiW = Math.floor((TOTAL_W - kpiGap * 4) / 5);
  const kpis = [
    { key: 'kpi_nodes', label: 'ACTIVE SESSIONS', value: `${ec.running || 0} / ${graph?.stats?.nodeCount || scoped.nodes.length}`, sub: `活跃 ${ec.hot || 0} · 关注 ${ec.attention || 0}`, scheme: PAL.green },
    { key: 'kpi_progress', label: 'TASK COMPLETION', value: `${progress.pct}%`, sub: progress.total ? `${progress.done}完 / ${progress.doing}行 / ${progress.todo}待 · ${progress.shortId}` : '实时管线就绪', scheme: PAL.blue },
    { key: 'kpi_arch', label: 'CODE & GIT', value: `${ws.coreModules.length + ws.metaModules.length} mods`, sub: ws.valid ? `Git 变更 ${ws.gitStatus.length} · 提交 ${ws.gitCommits.length}` : '领域分布视图', scheme: PAL.violet },
    { key: 'kpi_wal', label: 'SESSION STORAGE', value: `${monitor.totalSizeMB} MB`, sub: `监控 ${monitor.sessions.length} 个 .db / .wal`, scheme: PAL.cyan },
    { key: 'kpi_cmd', label: 'BIDIR INBOX', value: `${commandQueue.length}`, sub: `待同步 ${commandQueue.filter((q) => q.status === 'pending').length} · 900ms`, scheme: PAL.amber },
  ];
  kpis.forEach((k, i) => {
    generated.push(...makeKpiCard({
      key: k.key, lane: 'hero', x: i * (kpiW + kpiGap), y: -132, w: kpiW, h: 92,
      label: k.label, value: k.value, sub: k.sub, scheme: k.scheme,
    }));
  });

  // ---------------- Frame 1: 会话与蜂群拓扑 · Constellation ----------------
  const F1_X = 0; const F1_Y = 0; const F1_H = 588;
  generated.push(makeFrame({
    key: 'frame_01_flow', lane: 'flow', x: F1_X, y: F1_Y, w: F1_W, h: F1_H,
    name: `01 · 会话与蜂群拓扑 · Constellation (${scoped.label} · ${scoped.nodes.length})`,
  }));

  // Dual-ring Swarm Core ellipse hub
  const coreOuter = makeShapeNode({
    key: 'swarm_core_outer', lane: 'flow', type: 'ellipse',
    x: F1_X + F1_W / 2 - 122, y: F1_Y + 26, w: 244, h: 72,
    label: 'Swarm Core\nOrchestrator Hub', scheme: PAL.violet,
    fillStyle: 'cross-hatch', roughness: 1, fontFamily: 1, fontSize: 12.5, strokeWidth: 2,
  });
  generated.push(...coreOuter.els);
  generated.push(makeText({
    key: 'swarm_core_hint', lane: 'flow', x: F1_X + F1_W - 250, y: F1_Y + 46, w: 220, h: 30,
    text: '六边形徽章 = 含子代理/蜂群\n虚线斜纹 = 实时运行中', color: PAL.subtle, fontSize: 11, fontFamily: 1, align: 'right',
  }));

  const cardW = 296; const cardH = 84; const colGap = 32; const rowGap = 24;
  const cardByNodeId = new Map();
  scoped.nodes.forEach((n, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const cx = F1_X + 34 + col * (cardW + colGap);
    const cy = F1_Y + 132 + row * (cardH + rowGap);
    const isRun = n.execSpace === 'running';
    const scheme = execScheme(n.execSpace);
    const tag = isRun ? '● RUN' : (n.archived ? 'ARCH' : n.tier || 'S1');
    const c = makeRichCard({
      key: `node:${n.id}`, lane: 'flow', x: cx, y: cy, w: cardW, h: cardH,
      title: `${shortTitle(n.title, 21)}`,
      meta: `${tag} · ${shortTitle(n.projectName, 10)} · ${n.stepCount || 0}步 · ${n.costTier || 'L'}`,
      scheme, fillStyle: isRun ? 'hachure' : 'solid',
      roughness: isRun ? 1 : 0, strokeWidth: isRun ? 2.4 : 1.5,
      link: n.deepLink || `conversation://${n.id}`,
      statusDot: true, hexBadge: Boolean(n.nativeSwarm || n.childCount > 0),
    });
    generated.push(...c.els);
    cardByNodeId.set(n.id, c.rect);

    if (row === 0 && (isRun || idx < 3)) {
      generated.push(...makeCurvedArrow({
        key: `core_edge:${n.id}`, lane: 'flow',
        srcEl: coreOuter.node, dstEl: c.rect,
        color: isRun ? PAL.green.stroke : PAL.violet.stroke,
        strokeWidth: isRun ? 2 : 1.3,
        startArrowhead: 'dot', endArrowhead: 'triangle',
        label: isRun ? 'live' : (idx === 1 ? 'sync' : ''),
        fromSide: 'bottom', toSide: 'top',
        curveBias: idx === 0 ? -10 : idx === 2 ? -10 : 0,
      }));
    }
  });

  const scopedSet = new Set(scoped.nodes.map((n) => n.id));
  const flowEdges = (graph?.edges || []).filter((e) => scopedSet.has(e.source) && scopedSet.has(e.target)).slice(0, 12);
  for (const e of flowEdges) {
    const srcEl = cardByNodeId.get(e.source);
    const dstEl = cardByNodeId.get(e.target);
    if (srcEl && dstEl) {
      generated.push(...makeCurvedArrow({
        key: `edge:${e.id}`, lane: 'flow', srcEl, dstEl,
        color: e.origin === 'manual' ? PAL.blue.stroke : PAL.subtle,
        strokeWidth: e.origin === 'manual' ? 2 : 1.3,
        startArrowhead: null, endArrowhead: 'arrow',
      }));
    }
  }

  // ---------------- Frame 2: 开发管线与里程碑 · Pipeline & Git ----------------
  const F2_X = F1_X + F1_W + GAP; const F2_Y = 0; const F2_H = F1_H;
  generated.push(makeFrame({
    key: 'frame_02_progress', lane: 'progress', x: F2_X, y: F2_Y, w: F2_W, h: F2_H,
    name: `02 · 开发管线与里程碑 · Pipeline (${progress.pct}%)`,
  }));

  // Mini native pipeline diagram (ellipse -> rect -> diamond -> rect -> ellipse)
  const pStages = [
    { key: 'stg_1', type: 'ellipse', label: '构思', w: 66, h: 42, scheme: PAL.cyan, fill: 'solid' },
    { key: 'stg_2', type: 'rectangle', label: '规划', w: 66, h: 40, scheme: PAL.blue, fill: 'solid' },
    { key: 'stg_3', type: 'diamond', label: '门禁', w: 72, h: 50, scheme: PAL.amber, fill: 'cross-hatch' },
    { key: 'stg_4', type: 'rectangle', label: '部署', w: 66, h: 40, scheme: PAL.violet, fill: 'solid' },
    { key: 'stg_5', type: 'ellipse', label: '运行', w: 66, h: 42, scheme: PAL.green, fill: 'hachure' },
  ];
  let sx = F2_X + 20;
  let prevStage = null;
  for (const st of pStages) {
    const sy = F2_Y + 42 + Math.round((52 - st.h) / 2);
    const sn = makeShapeNode({
      key: st.key, lane: 'progress', type: st.type, x: sx, y: sy, w: st.w, h: st.h,
      label: st.label, scheme: st.scheme, fillStyle: st.fill, roughness: 1, fontFamily: 1, fontSize: 11.5, strokeWidth: 1.6,
    });
    generated.push(...sn.els);
    if (prevStage) {
      generated.push(...makeCurvedArrow({
        key: `stg_arr:${st.key}`, lane: 'progress', srcEl: prevStage, dstEl: sn.node,
        color: PAL.muted, strokeWidth: 1.4, endArrowhead: 'arrow',
      }));
    }
    prevStage = sn.node;
    sx += st.w + 25;
  }

  // 10-segment native progress bar
  const segX = F2_X + 24; const segY = F2_Y + 124; const segW = 30; const segGap = 6;
  const filledSegs = Math.round((progress.total ? progress.pct : Math.min(100, (ec.running || 0) * 15 + 30)) / 10);
  generated.push(makeText({
    key: 'seg_lbl', lane: 'progress', x: segX, y: segY - 20, w: 360, h: 16,
    text: progress.total ? `任务清单 (${progress.shortId}) · ${progress.done}完 / ${progress.doing}行 / ${progress.todo}待` : `活跃管线估算 · 运行 ${ec.running || 0} / 热 ${ec.hot || 0}`,
    color: PAL.muted, fontSize: 11, fontFamily: 3,
  }));
  for (let i = 0; i < 10; i++) {
    const isOn = i < filledSegs;
    generated.push(makeBaseEl({
      id: `asc_seg_${shortHash(`seg:${i}`, 8)}`,
      type: 'rectangle',
      x: segX + i * (segW + segGap), y: segY, width: segW, height: 18,
      strokeColor: isOn ? PAL.green.stroke : PAL.line,
      backgroundColor: isOn ? PAL.green.accent : '#e2e8f0',
      fillStyle: isOn ? 'hachure' : 'solid',
      strokeWidth: 1.2, roughness: 0, roundness: { type: 2 },
      customData: { managedBy: MANAGED_BY, key: `seg:${i}`, lane: 'progress', kind: 'bar-fill' },
    }));
  }
  generated.push(makeText({
    key: 'seg_pct', lane: 'progress', x: segX + 366, y: segY - 4, w: 72, h: 26,
    text: `${progress.total ? progress.pct : filledSegs * 10}%`,
    color: PAL.green.stroke, fontSize: 20, fontFamily: 3, align: 'right',
  }));

  // Sticky-note artifact cards (hand-drawn hachure + dog-ear fold line)
  const artY = F2_Y + 162;
  const artList = progress.artifacts.slice(0, 3);
  const artW = 136;
  artList.forEach((a, i) => {
    const ax = F2_X + 24 + i * (artW + 12);
    const scheme = i === 0 ? PAL.amber : i === 1 ? PAL.cyan : PAL.green;
    generated.push(makeShadowRect({ key: `art_sh:${a.name}`, lane: 'progress', parentKey: `art:${a.name}`, x: ax, y: artY, w: artW, h: 52, dx: 3, dy: 3 }));
    generated.push(makeBaseEl({
      id: `asc_art_${shortHash(a.name, 8)}`,
      type: 'rectangle', x: ax, y: artY, width: artW, height: 52,
      strokeColor: scheme.stroke, backgroundColor: scheme.bg,
      fillStyle: 'hachure', strokeWidth: 1.5, roughness: 1, link: a.url,
      customData: { managedBy: MANAGED_BY, key: `art:${a.name}`, lane: 'progress', kind: 'card', cardTitle: a.name },
    }));
    generated.push(makeLine({
      key: `art_fold:${a.name}`, lane: 'progress', parentKey: `art:${a.name}`,
      x: ax + artW - 14, y: artY, points: [[0, 0], [0, 14], [14, 14]],
      stroke: scheme.stroke, strokeWidth: 1.2,
    }));
    const shortArtName = a.name.replace('implementation_plan.md', 'impl_plan').replace('.md', '');
    generated.push(makeText({
      key: `art_txt:${a.name}`, lane: 'progress', parentKey: `art:${a.name}`,
      x: ax + 10, y: artY + 10, w: artW - 22, h: 34,
      text: `★ ${shortArtName}\n点击打开文件`, color: PAL.ink, fontSize: 11.5, fontFamily: 1, kind: 'card-text',
    }));
  });

  // Compact task checklist rows
  const taskStartY = F2_Y + 232;
  progress.items.slice(0, 3).forEach((it, i) => {
    const sch = it.status === 'done' ? PAL.green : it.status === 'doing' ? PAL.amber : PAL.slate;
    generated.push(makeBaseEl({
      id: `asc_tk_${shortHash(`tk:${i}`, 8)}`,
      type: 'rectangle', x: F2_X + 24, y: taskStartY + i * 38, width: F2_W - 48, height: 32,
      strokeColor: sch.stroke, backgroundColor: sch.bg, fillStyle: 'solid', strokeWidth: 1.2, roughness: 0,
      customData: { managedBy: MANAGED_BY, key: `tk:${i}`, lane: 'progress', kind: 'card' },
    }));
    generated.push(makeText({
      key: `tk_txt:${i}`, lane: 'progress', parentKey: `tk:${i}`,
      x: F2_X + 34, y: taskStartY + i * 38 + 8, w: F2_W - 68, h: 18,
      text: `${it.status === 'done' ? '✓' : it.status === 'doing' ? '◐' : '○'} ${shortTitle(it.text, 40)}`,
      color: PAL.ink, fontSize: 11.5, fontFamily: 2, kind: 'card-text',
    }));
  });

  // Vertical Git Timeline
  const gitTopY = F2_Y + 362;
  generated.push(makeText({
    key: 'git_head', lane: 'progress', x: F2_X + 24, y: gitTopY - 6, w: F2_W - 48, h: 18,
    text: `GIT TIMELINE  ·  脏工作区 ${ws.gitStatus.length} 项`,
    color: PAL.blue.stroke, fontSize: 11.5, fontFamily: 3,
  }));
  const commits = ws.gitCommits.length ? ws.gitCommits : ['(非 Git 目录或暂无提交)'];
  generated.push(makeLine({
    key: 'git_spine', lane: 'progress',
    x: F2_X + 34, y: gitTopY + 24,
    points: [[0, 0], [0, Math.max(30, (commits.length - 1) * 38)]],
    stroke: PAL.blue.stroke, strokeWidth: 2,
  }));
  commits.slice(0, 5).forEach((c, i) => {
    const cy = gitTopY + 20 + i * 38;
    generated.push(makeBaseEl({
      id: `asc_gd_${shortHash(`gd:${i}`, 8)}`,
      type: 'ellipse', x: F2_X + 28, y: cy + 2, width: 12, height: 12,
      strokeColor: PAL.blue.stroke, backgroundColor: i === 0 ? PAL.green.accent : PAL.blue.bg,
      fillStyle: 'solid', strokeWidth: 1.8, roughness: 0,
      customData: { managedBy: MANAGED_BY, key: `gd:${i}`, lane: 'progress', kind: 'status-dot' },
    }));
    generated.push(makeText({
      key: `gc:${i}`, lane: 'progress',
      x: F2_X + 50, y: cy, w: F2_W - 76, h: 20,
      text: c, color: i === 0 ? PAL.ink : PAL.muted, fontSize: 11, fontFamily: 3,
    }));
  });

  // ---------------- Frame 3: 代码架构全景 · Layered Architecture ----------------
  const F3_X = F2_X + F2_W + GAP; const F3_Y = 0; const F3_H = F1_H;
  generated.push(makeFrame({
    key: 'frame_03_arch', lane: 'arch', x: F3_X, y: F3_Y, w: F3_W, h: F3_H,
    name: `03 · 代码架构全景 · ${ws.valid ? ws.rootName : 'Domains'}`,
  }));

  const rootShape = makeShapeNode({
    key: 'arch_root', lane: 'arch', type: 'diamond',
    x: F3_X + 18, y: F3_Y + 228, w: 176, h: 116,
    label: ws.valid ? `${shortTitle(ws.rootName, 11)}\nEntry Hub` : 'Swarm\nRoot Hub',
    scheme: PAL.violet, fillStyle: 'cross-hatch', roughness: 1, fontFamily: 1, fontSize: 12, strokeWidth: 2,
  });
  generated.push(...rootShape.els);

  const coreColX = F3_X + 228;
  const metaColX = F3_X + 456;
  const modW = 198; const modH = 68;

  generated.push(makeText({
    key: 'arch_col_core', lane: 'arch', x: coreColX, y: F3_Y + 36, w: modW, h: 18,
    text: 'CORE RUNTIME', color: PAL.violet.stroke, fontSize: 11, fontFamily: 3,
  }));
  generated.push(makeText({
    key: 'arch_col_meta', lane: 'arch', x: metaColX, y: F3_Y + 36, w: modW, h: 18,
    text: 'SCRIPTS / DOCS / CFG', color: PAL.cyan.stroke, fontSize: 11, fontFamily: 3,
  }));

  const coreList = ws.valid ? ws.coreModules : (graph?.domains || []).slice(0, 4).map((d) => ({ name: d.label || d.key, fileCount: 0, detail: 'domain', url: null }));
  const metaList = ws.valid ? ws.metaModules : [];
  let firstCoreRect = null;

  coreList.forEach((m, i) => {
    const mc = makeRichCard({
      key: `core:${safeSlug(m.name, 16)}:${i}`, lane: 'arch',
      x: coreColX, y: F3_Y + 66 + i * 94, w: modW, h: modH,
      title: m.name, meta: `${m.fileCount} item · ${shortTitle(m.detail, 18)}`,
      scheme: PAL.violet, fillStyle: 'hachure', roughness: 1, link: m.url || null, shadow: true,
    });
    generated.push(...mc.els);
    if (i === 0) firstCoreRect = mc.rect;
    generated.push(...makeCurvedArrow({
      key: `ca:${i}`, lane: 'arch', srcEl: rootShape.node, dstEl: mc.rect,
      color: PAL.violet.stroke, strokeWidth: 1.5, startArrowhead: 'bar', endArrowhead: 'triangle',
      label: i === 0 ? 'runtime' : '',
    }));
  });

  metaList.forEach((m, i) => {
    const mc = makeRichCard({
      key: `meta:${safeSlug(m.name, 16)}:${i}`, lane: 'arch',
      x: metaColX, y: F3_Y + 66 + i * 80, w: modW, h: 64,
      title: m.name, meta: `${m.fileCount} item · ${shortTitle(m.detail, 18)}`,
      scheme: PAL.cyan, fillStyle: 'solid', roughness: 0, link: m.url || null, shadow: true,
    });
    generated.push(...mc.els);
    if (firstCoreRect && i < 2) {
      generated.push(...makeCurvedArrow({
        key: `ma:${i}`, lane: 'arch', srcEl: firstCoreRect, dstEl: mc.rect,
        color: PAL.cyan.stroke, strokeWidth: 1.3, endArrowhead: 'arrow',
      }));
    }
  });

  // ---------------- Frame 4: 实时 Session 监控与存储条形图 ----------------
  const ROW2_Y = F1_Y + F1_H + GAP;
  const F4_H = 310;
  generated.push(makeFrame({
    key: 'frame_04_sessions', lane: 'sessions', x: 0, y: ROW2_Y, w: F1_W, h: F4_H,
    name: `04 · 实时 Session 监控与存储条形图 · Telemetry (${nowStr})`,
  }));

  generated.push(makeText({
    key: 'bar_hdr', lane: 'sessions', x: 26, y: ROW2_Y + 38, w: 480, h: 18,
    text: 'LIVE .DB / .DB-WAL STORAGE FOOTPRINT (MB)', color: PAL.cyan.stroke, fontSize: 11, fontFamily: 3,
  }));
  const maxMB = Math.max(10, ...monitor.sessions.map((s) => s.sizeMB));
  monitor.sessions.forEach((s, i) => {
    const by = ROW2_Y + 66 + i * 38;
    const sch = s.isWal ? PAL.green : PAL.blue;
    const fillW = Math.max(18, Math.round((s.sizeMB / maxMB) * 320));
    generated.push(makeText({
      key: `slbl:${i}`, lane: 'sessions', x: 26, y: by + 4, w: 132, h: 18,
      text: s.label, color: PAL.ink, fontSize: 11.5, fontFamily: 3,
    }));
    generated.push(makeBaseEl({
      id: `asc_bt_${shortHash(`bt:${i}`, 8)}`,
      type: 'rectangle', x: 162, y: by + 2, width: 320, height: 22,
      strokeColor: PAL.line, backgroundColor: '#f1f5f9', fillStyle: 'solid', strokeWidth: 1, roughness: 0, link: s.url,
      customData: { managedBy: MANAGED_BY, key: `bt:${i}`, lane: 'sessions', kind: 'bar-track' },
    }));
    generated.push(makeBaseEl({
      id: `asc_bf_${shortHash(`bf:${i}`, 8)}`,
      type: 'rectangle', x: 162, y: by + 2, width: fillW, height: 22,
      strokeColor: sch.stroke, backgroundColor: sch.accent,
      fillStyle: s.isWal ? 'cross-hatch' : 'hachure', strokeWidth: 1.3, roughness: 0,
      customData: { managedBy: MANAGED_BY, key: `bf:${i}`, lane: 'sessions', kind: 'bar-fill', parentKey: `bt:${i}` },
    }));
    generated.push(makeText({
      key: `sval:${i}`, lane: 'sessions', x: 492, y: by + 5, w: 120, h: 16,
      text: s.sizeText, color: PAL.muted, fontSize: 10.5, fontFamily: 3,
    }));
  });

  // Terminal live event stream panel (uses light-native palette so Excalidraw Dark Mode renders a crisp true dark terminal!)
  const termX = 626; const termY = ROW2_Y + 42; const termW = F1_W - termX - 24; const termH = 240;
  generated.push(makeShadowRect({ key: 'term_sh', lane: 'sessions', parentKey: 'term_box', x: termX, y: termY, w: termW, h: termH, dx: 4, dy: 4, color: PAL.shadow }));
  generated.push(makeBaseEl({
    id: `asc_tm_${shortHash('term_box', 8)}`,
    type: 'rectangle', x: termX, y: termY, width: termW, height: termH,
    strokeColor: PAL.cyan.stroke, backgroundColor: '#ffffff',
    fillStyle: 'solid', strokeWidth: 1.8, roughness: 0,
    customData: { managedBy: MANAGED_BY, key: 'term_box', lane: 'sessions', kind: 'card', cardTitle: 'Live Transcript Tail' },
  }));
  // macOS-style traffic light dots inside terminal header
  [PAL.rose.accent, PAL.amber.accent, PAL.green.accent].forEach((col, i) => {
    generated.push(makeBaseEl({
      id: `asc_td_${i}`, type: 'ellipse', x: termX + 14 + i * 16, y: termY + 12, width: 9, height: 9,
      strokeColor: col, backgroundColor: col, fillStyle: 'solid', strokeWidth: 0, roughness: 0,
      customData: { managedBy: MANAGED_BY, key: `term_dot:${i}`, lane: 'sessions', kind: 'status-dot', parentKey: 'term_box' },
    }));
  });
  generated.push(makeText({
    key: 'term_title', lane: 'sessions', parentKey: 'term_box',
    x: termX + 68, y: termY + 9, w: termW - 84, h: 16,
    text: `transcript.jsonl · live tail (${nowStr})`, color: PAL.subtle, fontSize: 10.5, fontFamily: 3, kind: 'card-text',
  }));
  const termLines = monitor.tailEvents.length
    ? monitor.tailEvents.slice(0, 5)
    : ['> watcher active · listening 5 sources', '> waiting for next session event...'];
  termLines.forEach((ln, i) => {
    generated.push(makeText({
      key: `term_ln:${i}`, lane: 'sessions', parentKey: 'term_box',
      x: termX + 14, y: termY + 42 + i * 36, w: termW - 28, h: 28,
      text: ln, color: i === 0 ? PAL.green.stroke : PAL.blue.stroke, fontSize: 10.5, fontFamily: 3, kind: 'card-text',
    }));
  });

  // ---------------- Frame 5: 双向指令指挥台 -> Antigravity 对话框 ----------------
  const F5_X = F1_W + GAP; const F5_W = TOTAL_W - F5_X; const F5_H = F4_H;
  generated.push(makeFrame({
    key: 'frame_05_inbox', lane: 'inbox', x: F5_X, y: ROW2_Y, w: F5_W, h: F5_H,
    name: '05 · 双向指令指挥台 -> Antigravity 对话框',
  }));

  const inboxW = Math.floor((F5_W - 140) * 0.56);
  const inboxZone = makeBaseEl({
    id: `asc_iz_${shortHash('inbox_zone', 10)}`,
    type: 'rectangle',
    x: F5_X + 24, y: ROW2_Y + 44, width: inboxW, height: F5_H - 68,
    strokeColor: PAL.blue.stroke, backgroundColor: PAL.blue.bg,
    fillStyle: 'hachure', strokeWidth: 2.5, strokeStyle: 'dashed', roughness: 1,
    customData: { managedBy: MANAGED_BY, key: 'inbox_zone', lane: 'inbox', kind: 'inbox-zone' },
  });
  generated.push(inboxZone);
  generated.push(makeText({
    key: 'inbox_title', lane: 'inbox', parentKey: 'inbox_zone',
    x: F5_X + 42, y: ROW2_Y + 58, w: inboxW - 36, h: 26,
    text: '在此虚线区直接输入指令并保存 ↓', color: PAL.blue.stroke, fontSize: 17, fontFamily: 1, kind: 'label',
  }));

  // 3 colored syntax pills at bottom of inbox
  const pills = [
    { txt: '>> 填入对话框', sch: PAL.blue },
    { txt: '>>! 立即发送', sch: PAL.green },
    { txt: '@new! 新建会话', sch: PAL.violet },
  ];
  const pillW = Math.floor((inboxW - 56) / 3);
  pills.forEach((p, i) => {
    const px = F5_X + 40 + i * (pillW + 10);
    const py = ROW2_Y + F5_H - 68;
    generated.push(makeBaseEl({
      id: `asc_pl_${i}`, type: 'rectangle', x: px, y: py, width: pillW, height: 28,
      strokeColor: p.sch.stroke, backgroundColor: PAL.cardBg, fillStyle: 'solid', strokeWidth: 1.4, roughness: 0,
      customData: { managedBy: MANAGED_BY, key: `pill:${i}`, lane: 'inbox', kind: 'accent-bar', parentKey: 'inbox_zone' },
    }));
    generated.push(makeText({
      key: `pill_t:${i}`, lane: 'inbox', parentKey: 'inbox_zone',
      x: px + 6, y: py + 6, w: pillW - 12, h: 16,
      text: p.txt, color: p.sch.stroke, fontSize: 10.5, fontFamily: 3, align: 'center', kind: 'label',
    }));
  });

  // Receipts panel
  const recX = F5_X + inboxW + 114;
  const recW = F5_W - (recX - F5_X) - 24;
  const recPanel = makeBaseEl({
    id: `asc_rp_${shortHash('receipt_panel', 8)}`,
    type: 'rectangle', x: recX, y: ROW2_Y + 44, width: recW, height: F5_H - 68,
    strokeColor: PAL.slate.stroke, backgroundColor: PAL.cardBg, fillStyle: 'solid', strokeWidth: 1.5, roughness: 0,
    customData: { managedBy: MANAGED_BY, key: 'receipt_panel', lane: 'inbox', kind: 'card', cardTitle: 'Sync Receipts' },
  });
  generated.push(makeShadowRect({ key: 'rp_sh', lane: 'inbox', parentKey: 'receipt_panel', x: recX, y: ROW2_Y + 44, w: recW, h: F5_H - 68, dx: 4, dy: 4 }));
  generated.push(recPanel);
  generated.push(makeText({
    key: 'rec_hdr', lane: 'inbox', parentKey: 'receipt_panel',
    x: recX + 16, y: ROW2_Y + 56, w: recW - 32, h: 20,
    text: `SYNC RECEIPTS  (${commandQueue.length} total)`, color: PAL.ink, fontSize: 12, fontFamily: 3, kind: 'card-text',
  }));

  generated.push(...makeCurvedArrow({
    key: 'inbox_to_rec', lane: 'inbox', srcEl: inboxZone, dstEl: recPanel,
    color: PAL.blue.stroke, strokeWidth: 2.8, startArrowhead: 'dot', endArrowhead: 'triangle',
    label: '900ms',
  }));

  const recentCmds = (Array.isArray(commandQueue) ? commandQueue : []).slice(0, 4);
  if (recentCmds.length === 0) {
    generated.push(makeText({
      key: 'rec_empty', lane: 'inbox', parentKey: 'receipt_panel',
      x: recX + 16, y: ROW2_Y + 110, w: recW - 32, h: 48,
      text: '暂无同步指令\n在左侧虚线框写字即可自动回传\n到 Antigravity 对话框提示词',
      color: PAL.subtle, fontSize: 12, fontFamily: 1, align: 'center', kind: 'card-text',
    }));
  } else {
    recentCmds.forEach((cmd, i) => {
      const info = receiptStatusInfo(cmd.status);
      const ry = ROW2_Y + 86 + i * 44;
      generated.push(makeBaseEl({
        id: `asc_rl_${i}`, type: 'ellipse', x: recX + 16, y: ry + 11, width: 10, height: 10,
        strokeColor: info.scheme.stroke, backgroundColor: info.scheme.accent, fillStyle: 'solid', strokeWidth: 1, roughness: 0,
        customData: { managedBy: MANAGED_BY, key: `rl:${i}`, lane: 'inbox', kind: 'status-dot', parentKey: 'receipt_panel' },
      }));
      generated.push(makeText({
        key: `rt:${i}`, lane: 'inbox', parentKey: 'receipt_panel',
        x: recX + 34, y: ry + 5, w: recW - 48, h: 24,
        text: `${info.label} ${shortTitle(cmd.prompt, 24)}`,
        color: PAL.ink, fontSize: 11.5, fontFamily: 3, kind: 'card-text',
      }));
    });
  }

  // Merge non-destructively with any existing document
  const existingEls = parsedExisting?.elements || [];
  const merged = mergeElementsNonDestructively(existingEls, generated);

  const doc = {
    type: 'excalidraw',
    version: 2,
    source: 'https://github.com/wangsiyi7/Antigravity-Swarm-Canvas',
    elements: merged.elements,
    appState: {
      ...(parsedExisting?.appState || {}),
      viewBackgroundColor: PAL.bg,
      gridSize: 20,
      theme: 'light',
    },
    files: parsedExisting?.files || {},
  };

  const fileName = buildOutputFileName(scope, scoped.label, scoped.seed);
  const title = `Swarm Canvas War Room · ${scoped.label}`;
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
      progressPct: progress.pct,
      hasTaskMd: progress.total > 0,
      gitCommitCount: ws.gitCommits.length,
      gitDirtyCount: ws.gitStatus.length,
      moduleCount: ws.coreModules.length + ws.metaModules.length,
      monitoredSessionCount: monitor.sessions.length,
    },
  };
}
