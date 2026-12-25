// Zero-dependency Obsidian Excalidraw adaptive 5-frame dashboard compiler & bidirectional extractor (v5.1)
// Supports both uncompressed ```json and LZ-String ```compressed-json Drawing blocks.
// Native Excalidraw v2 elements: frame, rectangle, ellipse, diamond, arrow, text, file:/// links.
// 5 Frames:
//   01 · 会话与蜂群拓扑 (Conversation / Swarm Topology + status ellipses + hub diamonds)
//   02 · 开发进程与里程碑 (Native progress bar + task.md + artifacts + git status/log)
//   03 · 代码架构与文件树 (Entry diamond + arrow tree + 2-level modules with file links)
//   04 · 实时 Session 文件监控流 (.db / .db-wal sizes + transcript.jsonl tail events)
//   05 · 双向指令收件箱 -> Antigravity 对话框 (inbox-zone + sync receipts queue)
// Preserves 100% of user hand-drawn elements and user-moved managed coordinates.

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
    let maxpower = 1 << count;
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
  let i;
  let value;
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
// Live Data Readers (task.md, artifacts, workspace, git, .db-wal, transcript)
// ---------------------------------------------------------------------------

function findMostRecentBrainTask(preferredConvId = '') {
  const tryDir = (id) => {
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

  let best = null;
  try {
    if (!fs.existsSync(BRAIN_DIR)) return null;
    for (const name of fs.readdirSync(BRAIN_DIR)) {
      if (!/^[0-9a-f-]{8,}$/i.test(name)) continue;
      const taskPath = path.join(BRAIN_DIR, name, 'task.md');
      try {
        const st = fs.statSync(taskPath);
        if (!best || st.mtimeMs > best.mtime) {
          best = { convId: name, dir: path.join(BRAIN_DIR, name), taskPath, mtime: st.mtimeMs };
        }
      } catch { /* no task.md */ }
    }
  } catch { /* ignore */ }
  return best;
}

function readProgressSnapshot(conversationId = '') {
  const target = findMostRecentBrainTask(conversationId);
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
        const text = m[2].trim().slice(0, 72);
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
  return { convId: target?.convId || '', items: items.slice(0, 10), artifacts, done, doing, todo, total, pct };
}

function readWorkspaceSnapshot(workspaceDir) {
  const result = { modules: [], gitCommits: [], gitStatus: [], valid: false, rootName: '' };
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return result;
  result.valid = true;
  result.rootName = path.basename(workspaceDir) || workspaceDir;

  try {
    const entries = fs.readdirSync(workspaceDir, { withFileTypes: true });
    for (const ent of entries) {
      if (result.modules.length >= 12) break;
      if (ent.name.startsWith('.') || IGNORE_DIRS.has(ent.name)) continue;
      const fullPath = path.join(workspaceDir, ent.name);
      if (ent.isDirectory()) {
        let children = [];
        try {
          children = fs.readdirSync(fullPath, { withFileTypes: true })
            .filter((c) => !c.name.startsWith('.') && !IGNORE_DIRS.has(c.name))
            .map((c) => (c.isDirectory() ? `${c.name}/` : c.name));
        } catch { /* ignore */ }
        result.modules.push({
          name: `${ent.name}/`,
          fileCount: children.length,
          detail: children.length ? children.slice(0, 4).join(', ') : 'empty',
          path: fullPath,
          url: toFileUrl(fullPath),
          kind: 'dir',
        });
      } else if (ent.isFile() && /\.(mjs|js|ts|tsx|py|go|rs|json|md|html|css)$/i.test(ent.name)) {
        let sizeKB = 0;
        try { sizeKB = Math.max(1, Math.round(fs.statSync(fullPath).size / 1024)); } catch { /* ignore */ }
        result.modules.push({
          name: ent.name,
          fileCount: 1,
          detail: `${sizeKB} KB`,
          path: fullPath,
          url: toFileUrl(fullPath),
          kind: 'file',
        });
      }
    }
  } catch { /* ignore */ }

  try {
    const gitOut = execFileSync('git', ['log', '-n', '6', '--oneline'], {
      cwd: workspaceDir,
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (gitOut) result.gitCommits = gitOut.split(/\r?\n/).slice(0, 6).map((l) => l.slice(0, 72));
  } catch { /* ignore */ }

  try {
    const statusOut = execFileSync('git', ['status', '--short'], {
      cwd: workspaceDir,
      encoding: 'utf8',
      timeout: 2500,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (statusOut) result.gitStatus = statusOut.split(/\r?\n/).slice(0, 12).map((l) => l.trim().slice(0, 64));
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
    for (let i = lines.length - 1; i >= 0 && events.length < 4; i--) {
      try {
        const obj = JSON.parse(lines[i]);
        const role = String(obj.role || obj.type || 'evt');
        let txt = '';
        if (typeof obj.content === 'string') txt = obj.content;
        else if (typeof obj.text === 'string') txt = obj.text;
        else if (Array.isArray(obj.content)) txt = obj.content.map((p) => p?.text || p?.type || '').join(' ');
        else if (obj.tool_name || obj.name) txt = `[tool] ${obj.tool_name || obj.name}`;
        txt = String(txt || '').replace(/\s+/g, ' ').trim();
        if (txt) events.push(`${role.slice(0, 10)}: ${txt.slice(0, 56)}`);
      } catch { /* skip partial first line */ }
    }
  } catch { /* ignore */ }
  return events;
}

function readSessionFileMonitors(focusConvId = '') {
  const sessions = [];
  try {
    if (fs.existsSync(CONVERSATIONS_DIR)) {
      const entries = [];
      for (const name of fs.readdirSync(CONVERSATIONS_DIR)) {
        if (!name.endsWith('.db') && !name.endsWith('.db-wal')) continue;
        const fp = path.join(CONVERSATIONS_DIR, name);
        try {
          const st = fs.statSync(fp);
          entries.push({ name, path: fp, sizeMB: (st.size / 1048576).toFixed(2), mtimeMs: st.mtimeMs });
        } catch { /* ignore */ }
      }
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const e of entries.slice(0, 6)) {
        const t = new Date(e.mtimeMs).toLocaleTimeString('zh-CN', { hour12: false });
        const id = e.name.replace(/\.db(-wal)?$/i, '').slice(0, 8);
        const kind = e.name.endsWith('-wal') ? 'WAL' : 'DB';
        sessions.push({
          key: `sess:${e.name}`,
          label: `${id} [${kind}] ${e.sizeMB} MB`,
          sub: `更新 ${t}`,
          isWal: kind === 'WAL',
          url: toFileUrl(e.path),
        });
      }
    }
  } catch { /* ignore */ }

  const tailEvents = readTranscriptTail(focusConvId || '');
  return { sessions, tailEvents };
}

// ---------------------------------------------------------------------------
// Native Excalidraw v2 Element Factories
// ---------------------------------------------------------------------------

function estimateTextBox(text, fontSize = 14) {
  const lines = String(text || '').split('\n');
  const maxUnits = Math.max(4, ...lines.map((l) => {
    let u = 0;
    for (const ch of l) u += ch.charCodeAt(0) > 127 ? 1.85 : 1.0;
    return u;
  }));
  const width = Math.max(96, Math.min(340, Math.round(maxUnits * fontSize * 0.62)));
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

function makeFrame({ key, lane, x, y, w, h, name }) {
  return makeBaseEl({
    id: `asc_f_${shortHash(key, 10)}`,
    type: 'frame',
    name,
    x,
    y,
    width: w,
    height: h,
    strokeColor: '#64748b',
    backgroundColor: 'transparent',
    roundness: null,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'frame' },
  });
}

function makeCard({ key, lane, x, y, w = 248, h = 72, text, stroke, bg, textColor = '#f8fafc', fontSize = 13, link = null, kind = 'card', strokeStyle = 'solid', strokeWidth = 1.5 }) {
  const rectId = `asc_r_${shortHash(key, 10)}`;
  const textId = `asc_t_${shortHash(`${key}:txt`, 10)}`;
  const tb = estimateTextBox(text, fontSize);
  const ty = y + Math.max(8, Math.round((h - tb.height) / 2));

  const rect = makeBaseEl({
    id: rectId,
    type: 'rectangle',
    x,
    y,
    width: w,
    height: h,
    strokeColor: stroke,
    backgroundColor: bg,
    strokeWidth,
    strokeStyle,
    link,
    boundElements: [{ id: textId, type: 'text' }],
    customData: { managedBy: MANAGED_BY, key, lane, kind, cardTitle: String(text || '').split('\n')[0].slice(0, 48) },
  });

  const textEl = makeBaseEl({
    id: textId,
    type: 'text',
    x: x + 12,
    y: ty,
    width: Math.max(70, w - 24),
    height: Math.min(h - 10, tb.height),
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

function makeEllipseDot({ key, lane, parentKey, x, y, size = 12, color }) {
  return makeBaseEl({
    id: `asc_e_${shortHash(key, 10)}`,
    type: 'ellipse',
    x,
    y,
    width: size,
    height: size,
    strokeColor: color,
    backgroundColor: color,
    strokeWidth: 1,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'status-dot', parentKey },
  });
}

function makeDiamond({ key, lane, parentKey = null, x, y, w = 22, h = 22, stroke = '#fbbf24', bg = '#451a03', label = '' }) {
  const id = `asc_d_${shortHash(key, 10)}`;
  const els = [];
  const d = makeBaseEl({
    id,
    type: 'diamond',
    x,
    y,
    width: w,
    height: h,
    strokeColor: stroke,
    backgroundColor: bg,
    strokeWidth: 1.5,
    roundness: null,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'diamond', parentKey },
  });
  if (label) {
    const tid = `asc_dt_${shortHash(`${key}:txt`, 10)}`;
    d.boundElements = [{ id: tid, type: 'text' }];
    const tb = estimateTextBox(label, 12);
    els.push(d, makeBaseEl({
      id: tid,
      type: 'text',
      x: x + 12,
      y: y + Math.max(8, Math.round((h - tb.height) / 2)),
      width: Math.max(60, w - 24),
      height: Math.min(h - 10, tb.height),
      strokeColor: '#f8fafc',
      roundness: null,
      text: label,
      fontSize: 12,
      fontFamily: 2,
      textAlign: 'center',
      verticalAlign: 'middle',
      containerId: id,
      originalText: label,
      lineHeight: 1.2,
      customData: { managedBy: MANAGED_BY, key: `${key}:txt`, lane, kind: 'card-text', parentKey: key },
    }));
  } else {
    els.push(d);
  }
  return els;
}

function makeLabel({ key, lane, parentKey = null, x, y, w = 260, text, color = '#e2e8f0', fontSize = 13 }) {
  const lineCount = Math.max(1, String(text || '').split('\n').length);
  return makeBaseEl({
    id: `asc_lb_${shortHash(key, 10)}`,
    type: 'text',
    x,
    y,
    width: w,
    height: Math.round(lineCount * fontSize * 1.4),
    strokeColor: color,
    backgroundColor: 'transparent',
    roundness: null,
    text,
    fontSize,
    fontFamily: 2,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    originalText: text,
    lineHeight: 1.28,
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'label', parentKey },
  });
}

function makeArrow({ key, lane, srcEl, dstEl, color = '#64748b', fromBottom = false }) {
  const sx = fromBottom ? srcEl.x + srcEl.width / 2 : srcEl.x + srcEl.width;
  const sy = fromBottom ? srcEl.y + srcEl.height : srcEl.y + srcEl.height / 2;
  const tx = fromBottom ? dstEl.x : dstEl.x;
  const ty = fromBottom ? dstEl.y + dstEl.height / 2 : dstEl.y + dstEl.height / 2;
  const dx = tx - sx;
  const dy = ty - sy;
  return makeBaseEl({
    id: `asc_a_${shortHash(key, 10)}`,
    type: 'arrow',
    x: sx,
    y: sy,
    width: Math.max(1, Math.abs(dx)),
    height: Math.max(1, Math.abs(dy)),
    strokeColor: color,
    strokeWidth: 1.3,
    points: [[0, 0], [dx, dy]],
    lastCommittedPoint: null,
    startBinding: { elementId: srcEl.id, focus: 0, gap: 4 },
    endBinding: { elementId: dstEl.id, focus: 0, gap: 4 },
    startArrowhead: null,
    endArrowhead: 'arrow',
    customData: { managedBy: MANAGED_BY, key, lane, kind: 'arrow', srcKey: srcEl.customData.key, dstKey: dstEl.customData.key, fromBottom },
  });
}

function formatNodeCardText(n) {
  const stateTag = n.execSpace === 'running' ? 'RUN' : (n.archived ? 'ARCH' : n.tier || 'S1');
  const title = String(n.title || n.shortId || 'untitled').replace(/\s+/g, ' ').trim();
  const shortTitle = title.length > 22 ? `${title.slice(0, 21)}…` : title;
  return `[${stateTag}] ${shortTitle}\n${n.projectName || 'Global'} · ${n.stepCount || 0}步 · ${n.costTier || 'L'}`;
}

function statusColors(execSpace) {
  if (execSpace === 'running') return { stroke: '#34d399', bg: '#0b2b24', dot: '#34d399' };
  if (execSpace === 'attention') return { stroke: '#fbbf24', bg: '#2e220b', dot: '#fbbf24' };
  if (execSpace === 'hot') return { stroke: '#38bdf8', bg: '#0d2236', dot: '#38bdf8' };
  if (execSpace === 'archived') return { stroke: '#64748b', bg: '#161b22', dot: '#64748b' };
  return { stroke: '#818cf8', bg: '#171933', dot: '#a78bfa' };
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
      const picked = all.filter((n) => ids.has(n.id)).slice(0, 15);
      return { nodes: picked, label: focus.shortId || focus.id.slice(0, 8), seed: focus.id, focusNode: focus };
    }
  }
  if (scope === 'project' && projectId) {
    const projNodes = all.filter((n) => n.zoneId === projectId || n.projectId === projectId).slice(0, 18);
    const zone = (graph?.zones || []).find((z) => z.id === projectId);
    if (projNodes.length) {
      return { nodes: projNodes, label: zone?.name || projectId, seed: projectId, focusNode: null };
    }
  }
  const ranked = [...all].sort((a, b) => {
    const score = (x) => (x.execSpace === 'running' ? 100 : 0) + (x.execSpace === 'attention' ? 60 : 0) + (x.execSpace === 'hot' ? 30 : 0) + (x.pinned ? 20 : 0);
    return (score(b) - score(a)) || String(b.updateTime || '').localeCompare(String(a.updateTime || ''));
  }).slice(0, 18);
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
  let bestDist = 360;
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
// Non-Destructive Incremental Merge
// ---------------------------------------------------------------------------

function rectsOverlap(a, b, pad = 8) {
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
  const primaryKinds = new Set(['frame', 'card', 'inbox-zone', 'progress-track', 'progress-fill', 'diamond']);

  // Pass 1: primary containers/cards/frames
  for (const gen of generatedElements) {
    const kind = gen.customData?.kind;
    if (!primaryKinds.has(kind)) continue;
    const key = gen.customData.key;
    const prev = prevManagedByKey.get(key);
    if (prev && kind !== 'progress-fill') {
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
      if (kind === 'card') occupiedRects.push(next);
    } else {
      const candidate = { ...gen };
      if (kind === 'progress-fill' && gen.customData?.parentKey) {
        const ps = shiftByKey.get(gen.customData.parentKey);
        if (ps) { candidate.x += ps.dx; candidate.y += ps.dy; }
      } else if (kind === 'card') {
        let tries = 0;
        while (tries < 16 && occupiedRects.some((r) => rectsOverlap(candidate, r, 6))) {
          candidate.y += candidate.height + 14;
          tries += 1;
        }
        occupiedRects.push(candidate);
      }
      shiftByKey.set(key, { dx: candidate.x - gen.x, dy: candidate.y - gen.y, rect: candidate });
      mergedByKey.set(key, candidate);
      if (!prev) addedCount += 1;
    }
  }

  // Pass 2: dependent elements (texts, labels, status dots)
  for (const gen of generatedElements) {
    const kind = gen.customData?.kind;
    if (primaryKinds.has(kind) || kind === 'arrow') continue;
    const key = gen.customData.key;
    const parentShift = gen.customData?.parentKey ? shiftByKey.get(gen.customData.parentKey) : null;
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

  // Pass 3: arrows follow final positions
  for (const gen of generatedElements) {
    if (gen.type !== 'arrow') continue;
    const srcRect = shiftByKey.get(gen.customData.srcKey)?.rect;
    const dstRect = shiftByKey.get(gen.customData.dstKey)?.rect;
    if (!srcRect || !dstRect) continue;
    const fromBottom = Boolean(gen.customData.fromBottom);
    const sx = fromBottom ? srcRect.x + srcRect.width / 2 : srcRect.x + srcRect.width;
    const sy = fromBottom ? srcRect.y + srcRect.height : srcRect.y + srcRect.height / 2;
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

  const frames = [];
  const zones = [];
  const arrows = [];
  const cards = [];
  const badges = [];
  const texts = [];
  for (const el of mergedByKey.values()) {
    const kind = el.customData?.kind;
    if (kind === 'frame') frames.push(el);
    else if (kind === 'inbox-zone' || kind === 'progress-track' || kind === 'progress-fill') zones.push(el);
    else if (kind === 'arrow') arrows.push(el);
    else if (kind === 'card' || kind === 'diamond') cards.push(el);
    else if (kind === 'status-dot') badges.push(el);
    else texts.push(el);
  }

  const elements = [...frames, ...zones, ...arrows, ...cards, ...badges, ...texts, ...userElements];
  return {
    elements,
    stats: {
      preservedUserCount: userElements.length,
      preservedManagedPosCount,
      addedCount,
      frameCount: frames.length,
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

function receiptStatusLabel(status) {
  if (status === 'synced_composer') return '[已填入对话框]';
  if (status === 'dispatched') return '[已派发执行]';
  if (status === 'dismissed') return '[已忽略]';
  return '[待同步]';
}

// ---------------------------------------------------------------------------
// Main 5-Frame Compiler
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
  const progress = readProgressSnapshot(scoped.focusNode?.id || conversationId);
  const ws = readWorkspaceSnapshot(workspaceDir);
  const monitor = readSessionFileMonitors(scoped.focusNode?.id || conversationId || progress.convId);
  const generated = [];
  const cardByNodeId = new Map();

  // ---------------- Frame 1: 会话与蜂群拓扑 ----------------
  const f1X = 0; const f1Y = 0;
  const colW = 286; const rowH = 92;
  const flowCols = Math.min(3, Math.max(1, Math.ceil(scoped.nodes.length / 4)));
  const flowRows = Math.max(2, Math.ceil(scoped.nodes.length / flowCols));
  const f1W = Math.max(620, flowCols * colW + 44);
  const f1H = Math.max(360, flowRows * rowH + 80);
  generated.push(makeFrame({
    key: 'frame_01_flow', lane: 'flow', x: f1X, y: f1Y, w: f1W, h: f1H,
    name: `01 · 会话与蜂群拓扑 (${scoped.label} · ${scoped.nodes.length} 节点)`,
  }));

  scoped.nodes.forEach((n, idx) => {
    const col = idx % flowCols;
    const row = Math.floor(idx / flowCols);
    const colStyle = statusColors(n.execSpace);
    const cx = f1X + 24 + col * colW;
    const cy = f1Y + 54 + row * rowH;
    const card = makeCard({
      key: `node:${n.id}`, lane: 'flow', x: cx, y: cy, w: 250, h: 72,
      text: formatNodeCardText(n), stroke: colStyle.stroke, bg: colStyle.bg,
      link: n.deepLink || `conversation://${n.id}`,
    });
    generated.push(card.rect, card.textEl);
    generated.push(makeEllipseDot({
      key: `dot:${n.id}`, lane: 'flow', parentKey: `node:${n.id}`,
      x: cx + 230, y: cy + 10, size: 10, color: colStyle.dot,
    }));
    if (n.nativeSwarm || n.childCount > 0) {
      generated.push(...makeDiamond({
        key: `hub:${n.id}`, lane: 'flow', parentKey: `node:${n.id}`,
        x: cx - 10, y: cy + 25, w: 20, h: 20, stroke: '#fbbf24', bg: '#451a03',
      }));
    }
    cardByNodeId.set(n.id, card.rect);
  });

  const scopedSet = new Set(scoped.nodes.map((n) => n.id));
  const flowEdges = (graph?.edges || []).filter((e) => scopedSet.has(e.source) && scopedSet.has(e.target)).slice(0, 28);
  for (const e of flowEdges) {
    const srcEl = cardByNodeId.get(e.source);
    const dstEl = cardByNodeId.get(e.target);
    if (srcEl && dstEl) {
      generated.push(makeArrow({
        key: `edge:${e.id}`, lane: 'flow', srcEl, dstEl,
        color: e.origin === 'manual' ? '#38bdf8' : '#64748b',
      }));
    }
  }

  // ---------------- Frame 2: 开发进程与里程碑 ----------------
  const f2X = f1X + f1W + 48; const f2Y = 0; const f2W = 390;
  const ec = graph?.quotaOverview?.execCounts || {};
  const progCards = [
    ...progress.items.slice(0, 6).map((it, i) => ({
      key: `task:${i}:${shortHash(it.text, 6)}`,
      text: `${it.status === 'done' ? '[x]' : it.status === 'doing' ? '[/]' : '[ ]'} ${it.text}`,
      stroke: it.status === 'done' ? '#34d399' : it.status === 'doing' ? '#fbbf24' : '#64748b',
      bg: it.status === 'done' ? '#0b241d' : it.status === 'doing' ? '#2c220a' : '#161b22',
      link: progress.artifacts[0]?.url || null,
    })),
    ...progress.artifacts.map((a) => ({
      key: `art:${a.name}`,
      text: `产物: ${a.name}`,
      stroke: '#2dd4bf', bg: '#0b2323', link: a.url,
    })),
    ...(ws.valid ? [{
      key: 'git_status_summary',
      text: `Git 变更: ${ws.gitStatus.length} 项${ws.gitStatus.length ? ` (${ws.gitStatus.slice(0, 2).join(', ')})` : ' (工作区干净)'}`,
      stroke: ws.gitStatus.length ? '#fbbf24' : '#34d399', bg: '#151c24', link: toFileUrl(workspaceDir),
    }] : []),
    ...ws.gitCommits.slice(0, 4).map((c, i) => ({
      key: `git:${i}:${shortHash(c, 6)}`,
      text: `Git: ${c}`, stroke: '#38bdf8', bg: '#0d2030', link: null,
    })),
  ].slice(0, 12);
  const f2H = Math.max(f1H, 130 + progCards.length * 52);
  generated.push(makeFrame({
    key: 'frame_02_progress', lane: 'progress', x: f2X, y: f2Y, w: f2W, h: f2H,
    name: `02 · 开发进程与里程碑 (${progress.total ? `${progress.pct}%` : '实时统计'})`,
  }));

  // Native Excalidraw progress bar
  const barX = f2X + 20; const barY = f2Y + 46; const barW = f2W - 40; const barH = 20;
  generated.push(makeLabel({
    key: 'prog_label', lane: 'progress', parentKey: 'prog_track',
    x: barX, y: barY - 22, w: barW,
    text: progress.total
      ? `进度 ${progress.pct}% (${progress.done}完/${progress.doing}行/${progress.todo}待) · 运行${ec.running || 0}/热${ec.hot || 0}`
      : `运行 ${ec.running || 0} · 关注 ${ec.attention || 0} · 热 ${ec.hot || 0} · 空闲 ${ec.idle || 0}`,
    color: '#6ee7b7', fontSize: 12,
  }));
  generated.push(makeBaseEl({
    id: `asc_pt_${shortHash('prog_track', 10)}`,
    type: 'rectangle', x: barX, y: barY, width: barW, height: barH,
    strokeColor: '#34d399', backgroundColor: '#0c1f1a', strokeWidth: 1.2,
    customData: { managedBy: MANAGED_BY, key: 'prog_track', lane: 'progress', kind: 'progress-track' },
  }));
  const fillPct = progress.total ? Math.max(0.06, progress.pct / 100) : Math.min(1, Math.max(0.08, ((ec.running || 0) + (ec.hot || 0)) / Math.max(1, scoped.nodes.length)));
  generated.push(makeBaseEl({
    id: `asc_pf_${shortHash('prog_fill', 10)}`,
    type: 'rectangle', x: barX + 2, y: barY + 2, width: Math.max(8, Math.round((barW - 4) * fillPct)), height: barH - 4,
    strokeColor: '#34d399', backgroundColor: '#10b981', strokeWidth: 0,
    customData: { managedBy: MANAGED_BY, key: 'prog_fill', lane: 'progress', kind: 'progress-fill', parentKey: 'prog_track' },
  }));

  progCards.forEach((pc, i) => {
    const c = makeCard({
      key: pc.key, lane: 'progress', x: f2X + 20, y: f2Y + 82 + i * 50, w: f2W - 40, h: 42,
      text: pc.text.length > 42 ? `${pc.text.slice(0, 41)}…` : pc.text,
      stroke: pc.stroke, bg: pc.bg, fontSize: 12, link: pc.link,
    });
    generated.push(c.rect, c.textEl);
  });

  // ---------------- Frame 3: 代码架构与文件树 ----------------
  const f3X = f2X + f2W + 48; const f3Y = 0; const f3W = 430;
  const archItems = ws.valid && ws.modules.length > 0
    ? ws.modules
    : (graph?.domains || []).slice(0, 8).map((d) => ({
      name: d.label || d.key,
      fileCount: (graph?.nodes || []).filter((n) => n.domain === d.key).length,
      detail: '领域节点',
      url: null,
      kind: 'domain',
    })).filter((x) => x.fileCount > 0);
  const f3H = Math.max(f1H, f2H, 110 + archItems.length * 60);
  generated.push(makeFrame({
    key: 'frame_03_arch', lane: 'arch', x: f3X, y: f3Y, w: f3W, h: f3H,
    name: ws.valid ? `03 · 代码架构与文件树 (${ws.rootName})` : '03 · 领域架构分布',
  }));

  const rootLabel = ws.valid ? ws.rootName.slice(0, 14) : 'Swarm\nRoot';
  const [rootDiamond, rootText] = makeDiamond({
    key: 'arch_root', lane: 'arch', x: f3X + 18, y: f3Y + 130, w: 108, h: 72,
    stroke: '#a78bfa', bg: '#2e1065', label: rootLabel,
  });
  generated.push(rootDiamond);
  if (rootText) generated.push(rootText);

  archItems.forEach((it, i) => {
    const modKey = `arch:${safeSlug(it.name, 20)}:${i}`;
    const mc = makeCard({
      key: modKey, lane: 'arch', x: f3X + 160, y: f3Y + 48 + i * 58, w: 250, h: 48,
      text: `${it.name} (${it.fileCount})\n${String(it.detail || '').slice(0, 34)}`,
      stroke: it.kind === 'dir' ? '#a78bfa' : '#818cf8', bg: '#1c1534', fontSize: 12, link: it.url || null,
    });
    generated.push(mc.rect, mc.textEl);
    generated.push(makeArrow({
      key: `arch_edge:${modKey}`, lane: 'arch', srcEl: rootDiamond, dstEl: mc.rect, color: '#8b5cf6',
    }));
  });

  // ---------------- Frame 4: 实时 Session 文件监控流 ----------------
  const topBottom = Math.max(f1H, f2H, f3H) + 48;
  const totalW = f1W + 48 + f2W + 48 + f3W;
  const f4X = 0; const f4Y = topBottom; const f4W = Math.max(620, f1W);
  const f4Cards = [
    ...monitor.sessions.map((s) => ({
      key: s.key, text: `${s.label}\n${s.sub}`,
      stroke: s.isWal ? '#34d399' : '#38bdf8', bg: s.isWal ? '#0a261f' : '#0b1e2e', link: s.url,
    })),
    ...monitor.tailEvents.slice(0, 2).map((ev, i) => ({
      key: `tail:${i}`, text: `事件流 · ${ev}`,
      stroke: '#fbbf24', bg: '#261d0a', link: null,
    })),
  ].slice(0, 6);
  const f4H = 260;
  generated.push(makeFrame({
    key: 'frame_04_sessions', lane: 'sessions', x: f4X, y: f4Y, w: f4W, h: f4H,
    name: `04 · 实时 Session 文件监控流 (心跳 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })})`,
  }));
  const sCols = Math.min(3, Math.max(2, Math.ceil(f4Cards.length / 2)));
  const sW = Math.max(180, Math.floor((f4W - 44 - (sCols - 1) * 14) / sCols));
  f4Cards.forEach((sc, i) => {
    const c = makeCard({
      key: sc.key, lane: 'sessions',
      x: f4X + 20 + (i % sCols) * (sW + 14),
      y: f4Y + 50 + Math.floor(i / sCols) * 66,
      w: sW, h: 56, text: sc.text, stroke: sc.stroke, bg: sc.bg, fontSize: 12, link: sc.link,
    });
    generated.push(c.rect, c.textEl);
  });

  // ---------------- Frame 5: 双向指令收件箱 -> Antigravity 对话框 ----------------
  const f5X = f4X + f4W + 48; const f5Y = topBottom; const f5W = Math.max(580, totalW - f5X);
  const f5H = 260;
  generated.push(makeFrame({
    key: 'frame_05_inbox', lane: 'inbox', x: f5X, y: f5Y, w: f5W, h: f5H,
    name: '05 · 双向指令收件箱 -> Antigravity 对话框',
  }));

  const inboxW = Math.max(260, Math.floor((f5W - 56) * 0.54));
  const inboxZone = makeBaseEl({
    id: `asc_iz_${shortHash('inbox_zone', 10)}`,
    type: 'rectangle',
    x: f5X + 20, y: f5Y + 46, width: inboxW, height: f5H - 66,
    strokeColor: '#38bdf8', backgroundColor: '#061826', strokeWidth: 2, strokeStyle: 'dashed',
    customData: { managedBy: MANAGED_BY, key: 'inbox_zone', lane: 'inbox', kind: 'inbox-zone' },
  });
  generated.push(inboxZone);
  generated.push(makeLabel({
    key: 'inbox_help', lane: 'inbox', parentKey: 'inbox_zone',
    x: f5X + 34, y: f5Y + 56, w: inboxW - 28,
    text: '在此框内直接写文字 (或画布任意处加前缀):\n>> 指令 / @agy: 指令  → 自动填入对话框 Pill\n>>! 指令 / @agy! 指令 → 立即发送到当前对话\n@new! 指令           → 新建对话执行',
    color: '#7dd3fc', fontSize: 12,
  }));

  const recX = f5X + 36 + inboxW;
  const recW = f5W - (recX - f5X) - 20;
  generated.push(makeLabel({
    key: 'receipt_head', lane: 'inbox',
    x: recX, y: f5Y + 44, w: recW,
    text: `同步回执 (最近 ${Math.min(4, commandQueue.length)} / ${commandQueue.length} 条)`,
    color: '#fde68a', fontSize: 12,
  }));

  const recentCmds = (Array.isArray(commandQueue) ? commandQueue : []).slice(0, 4);
  if (recentCmds.length === 0) {
    const emptyRc = makeCard({
      key: 'receipt_empty', lane: 'inbox', x: recX, y: f5Y + 68, w: recW, h: 46,
      text: '暂无指令 · 在左侧虚线框内添加文本并保存即可同步',
      stroke: '#64748b', bg: '#161b22', fontSize: 11,
    });
    generated.push(emptyRc.rect, emptyRc.textEl);
  } else {
    recentCmds.forEach((cmd, i) => {
      const label = receiptStatusLabel(cmd.status);
      const col = cmd.status === 'dispatched' ? '#34d399' : cmd.status === 'synced_composer' ? '#38bdf8' : '#fbbf24';
      const rc = makeCard({
        key: `rc:${cmd.commandId || cmd.cmdHash}`, lane: 'inbox',
        x: recX, y: f5Y + 68 + i * 44, w: recW, h: 38,
        text: `${label} ${String(cmd.prompt || '').slice(0, 24)}`,
        stroke: col, bg: '#111827', fontSize: 11,
      });
      generated.push(rc.rect, rc.textEl);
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
      viewBackgroundColor: parsedExisting?.appState?.viewBackgroundColor || '#090d16',
      gridSize: parsedExisting?.appState?.gridSize ?? 20,
      theme: 'dark',
    },
    files: parsedExisting?.files || {},
  };

  const fileName = buildOutputFileName(scope, scoped.label, scoped.seed);
  const title = `Swarm Canvas Full Board · ${scoped.label}`;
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
      moduleCount: ws.modules.length,
      monitoredSessionCount: monitor.sessions.length,
    },
  };
}
