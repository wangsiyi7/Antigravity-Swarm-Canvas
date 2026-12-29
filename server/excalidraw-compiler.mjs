// Zero-dependency Obsidian Excalidraw v7.0 semantic compiler & non-destructive merger
// Features:
//   - EBUSY/EPERM retry atomicWriteFile (safe while Obsidian has file open)
//   - schemaVer: 6 in-place upgrade (never delete user's open .excalidraw.md!)
//   - .git mtime-gated workspaceSnapshotCache (LRU cap 16, 30s safety TTL)
//   - Native /swarm War-Room Telemetry Card projection (headline, members, #channels, systemAttention)
//   - groupIds on composite widgets so dragging never scatters elements
//   - Embedded offline SVG data charts (type: "image", data:image/svg+xml;base64,...)
//   - De-templated Session Long-Chain layouts driven by server/session-analyzer.mjs:
//       * long_chain_engineering (Serpentine Turn River + File Islands + Error->Fix Loops)
//       * swarm_orchestration (+ Radial Hex Swarm Constellation & @mention arrows)
//       * architecture_research (Central Thesis Mind-Map + Tradeoff Diamonds)
//       * global_atlas (5 native frames + spotlight session + embedded SVG charts)
//   - beat & monotonic drawOrder metadata + buildBeatFrames() for live animated drawing
//   - LZ-String compressed-json & plain json bidirectional compatibility

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { analyzeSession, findBestStoryConversation } from './session-analyzer.mjs';
import * as swarmReader from './swarm-reader.mjs';

const HOME = os.homedir();
const AG_DIR = path.join(HOME, '.gemini', 'antigravity');
const BRAIN_DIR = path.join(AG_DIR, 'brain');
const CONVERSATIONS_DIR = path.join(AG_DIR, 'conversations');
const MANAGED_BY = 'antigravity-swarm-canvas';
const SCHEMA_VER = 6;
const WORKSPACE_SNAPSHOT_CACHE_MAX = 16;
const WORKSPACE_SNAPSHOT_TTL_MS = 30000;
const workspaceSnapshotCache = new Map();
const B64_KEY = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
const B64_REV = Object.create(null);
for (let i = 0; i < B64_KEY.length; i++) B64_REV[B64_KEY.charAt(i)] = i;

const IGNORE_DIRS = new Set([
  'node_modules', '.git', '.hg', '.svn', 'dist', 'build', 'out', '.next',
  '.data', '__pycache__', '.venv', 'venv', 'target', '.obsidian', 'coverage',
]);

// Open Color Studio high-contrast palette (light native, cleanly inverts in Dark Mode)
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

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toFileUrl(absPath) {
  if (!absPath) return null;
  const norm = String(absPath).replace(/\\/g, '/');
  if (/^[a-zA-Z]:\//.test(norm)) return `file:///${encodeURI(norm)}`;
  return `file://${encodeURI(norm.startsWith('/') ? norm : `/${norm}`)}`;
}

function shortTitle(text, max = 22) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function fmtTok(n) {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}K`;
  return String(v);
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
    if (dictionary[cc] !== undefined) entry = dictionary[cc];
    else if (cc === dictSize) entry = w + w.charAt(0);
    else return null;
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
    } else contextDataPosition++;
  };
  const writeBits = (n, v) => {
    let cur = v;
    for (let k = 0; k < n; k++) { writeBit(cur & 1); cur >>= 1; }
  };
  const emitToken = (token) => {
    if (Object.prototype.hasOwnProperty.call(contextDictToCreate, token)) {
      if (token.charCodeAt(0) < 256) { writeBits(contextNumBits, 0); writeBits(8, token.charCodeAt(0)); }
      else { writeBits(contextNumBits, 1); writeBits(16, token.charCodeAt(0)); }
      contextEnlargeIn--;
      if (contextEnlargeIn === 0) { contextEnlargeIn = 1 << contextNumBits; contextNumBits++; }
      delete contextDictToCreate[token];
    } else writeBits(contextNumBits, contextDict[token]);
    contextEnlargeIn--;
    if (contextEnlargeIn === 0) { contextEnlargeIn = 1 << contextNumBits; contextNumBits++; }
  };

  for (let ii = 0; ii < uncompressed.length; ii++) {
    contextC = uncompressed.charAt(ii);
    if (!Object.prototype.hasOwnProperty.call(contextDict, contextC)) {
      contextDict[contextC] = contextDictSize++;
      contextDictToCreate[contextC] = true;
    }
    contextWC = contextW + contextC;
    if (Object.prototype.hasOwnProperty.call(contextDict, contextWC)) contextW = contextWC;
    else { emitToken(contextW); contextDict[contextWC] = contextDictSize++; contextW = String(contextC); }
  }
  if (contextW !== '') emitToken(contextW);
  writeBits(contextNumBits, 2);
  while (true) {
    contextDataVal <<= 1;
    if (contextDataPosition === bitsPerChar - 1) { contextData.push(getCharFromInt(contextDataVal)); break; }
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
// File naming, resilient atomic write (EBUSY/EPERM backoff) & vault discovery
// ---------------------------------------------------------------------------

export function buildOutputFileName(scope, label, seed) {
  const slug = safeSlug(`swarm-${scope}-${label || 'global'}`, 32);
  const hash = shortHash(`${scope}:${seed || label || 'global'}`, 8);
  return `${slug}_${hash}.excalidraw.md`;
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

export function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8' });
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code === 'EBUSY' || err?.code === 'EPERM' || err?.code === 'EACCES') {
        sleepSync(60 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  try {
    // Last-resort direct write keeps file in-place without unlinking user's open tab
    fs.writeFileSync(filePath, content, { encoding: 'utf8' });
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
  } catch {
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw lastErr;
  }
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
      vaults.push({
        id,
        name: path.basename(vp) || vp,
        path: vp,
        exists,
        open: Boolean(info.open),
        excalidrawPluginInstalled: exists && fs.existsSync(excalPluginDir),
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
// Embedded Offline SVG Data Chart Generators
// ---------------------------------------------------------------------------

function makeSvgImageEntry(files, key, svgText, w, h, { lane, x, y, beat, drawOrder }) {
  const fileId = `svg_${shortHash(key, 12)}`;
  const b64 = Buffer.from(svgText, 'utf8').toString('base64');
  files[fileId] = {
    mimeType: 'image/svg+xml',
    id: fileId,
    dataURL: `data:image/svg+xml;base64,${b64}`,
    created: Date.now(),
    lastRetrieved: Date.now(),
  };
  return makeBaseEl({
    id: `asc_img_${shortHash(key, 10)}`,
    type: 'image',
    x, y, width: w, height: h,
    fileId,
    status: 'saved',
    scale: [1, 1],
    strokeColor: 'transparent',
    backgroundColor: 'transparent',
    roundness: null,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'image', beat, drawOrder },
  });
}

function buildTurnTokenAreaSvg(series = [], width = 440, height = 165) {
  const pts = series.length ? series : [{ label: 'T1', tokens: 1000, steps: 2, errors: 0 }];
  const maxTok = Math.max(1000, ...pts.map((p) => p.tokens || 0));
  const padL = 40; const padR = 16; const padT = 28; const padB = 26;
  const cw = width - padL - padR; const ch = height - padT - padB;
  const stepX = pts.length > 1 ? cw / (pts.length - 1) : 0;
  const coords = pts.map((p, i) => ({
    x: padL + (pts.length > 1 ? i * stepX : cw / 2),
    y: padT + ch - ((p.tokens || 0) / maxTok) * ch,
    ...p,
  }));
  const lineD = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${(padT + ch).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + ch).toFixed(1)} Z`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs><linearGradient id="ag" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#228be6" stop-opacity="0.34"/><stop offset="100%" stop-color="#228be6" stop-opacity="0.03"/></linearGradient></defs>
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="#ffffff" stroke="#cbd5e1"/>
    <text x="14" y="18" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#1971c2">TURN TOKEN WAVE · PEAK ${escXml(fmtTok(maxTok))}</text>
    <line x1="${padL}" y1="${padT}" x2="${padL + cw}" y2="${padT}" stroke="#e2e8f0" stroke-dasharray="3,3"/>
    <line x1="${padL}" y1="${padT + ch / 2}" x2="${padL + cw}" y2="${padT + ch / 2}" stroke="#e2e8f0" stroke-dasharray="3,3"/>
    <line x1="${padL}" y1="${padT + ch}" x2="${padL + cw}" y2="${padT + ch}" stroke="#cbd5e1"/>
    <path d="${areaD}" fill="url(#ag)"/>
    <path d="${lineD}" fill="none" stroke="#1971c2" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
    ${coords.map((c, i) => `
      <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${c.errors > 0 ? 4.2 : 2.8}" fill="${c.errors > 0 ? '#fa5252' : '#228be6'}" stroke="#fff" stroke-width="1"/>
      ${(i === 0 || i === coords.length - 1 || i % Math.max(1, Math.floor(coords.length / 4)) === 0) ? `<text x="${c.x.toFixed(1)}" y="${height - 8}" font-family="ui-monospace,Consolas,monospace" font-size="9.5" fill="#64748b" text-anchor="middle">${escXml(c.label)}</text>` : ''}
    `).join('')}
    <text x="${padL - 5}" y="${padT + 4}" font-family="ui-monospace,Consolas,monospace" font-size="9" fill="#64748b" text-anchor="end">${escXml(fmtTok(maxTok))}</text>
    <text x="${padL - 5}" y="${padT + ch}" font-family="ui-monospace,Consolas,monospace" font-size="9" fill="#64748b" text-anchor="end">0</text>
  </svg>`;
}

function buildToolMixBarSvg(tools = [], models = [], width = 440, height = 165) {
  const topTools = (tools.length ? tools : [{ name: 'read_file', count: 1 }]).slice(0, 5);
  const maxC = Math.max(1, ...topTools.map((t) => t.count));
  const palette = ['#228be6', '#40c057', '#7950f2', '#fab005', '#15aabf'];
  const leadModel = models[0] ? `${models[0].name.slice(0, 18)} (${fmtTok(models[0].tokens)})` : 'auto';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="#ffffff" stroke="#cbd5e1"/>
    <text x="14" y="18" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#6741d9">TOOL MIX · LEAD ${escXml(leadModel)}</text>
    ${topTools.map((t, i) => {
      const y = 32 + i * 25;
      const bw = Math.max(10, Math.round((t.count / maxC) * 238));
      const col = palette[i % palette.length];
      return `
        <text x="14" y="${y + 13}" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#334155">${escXml(t.name.slice(0, 15))}</text>
        <rect x="144" y="${y + 2}" width="238" height="14" rx="4" fill="#f1f5f9"/>
        <rect x="144" y="${y + 2}" width="${bw}" height="14" rx="4" fill="${col}" opacity="0.88"/>
        <text x="392" y="${y + 13}" font-family="ui-monospace,Consolas,monospace" font-size="10.5" font-weight="600" fill="#475569">${t.count}</text>
      `;
    }).join('')}
  </svg>`;
}

function buildFileHotspotSvg(files = [], width = 440, height = 165) {
  const list = (files.length ? files : [{ base: '(no edits)', writes: 0, reads: 1 }]).slice(0, 5);
  const maxScore = Math.max(1, ...list.map((f) => f.writes * 2 + f.reads));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="#ffffff" stroke="#cbd5e1"/>
    <text x="14" y="18" font-family="ui-monospace,Consolas,monospace" font-size="11" font-weight="700" fill="#0c8599">HOT FILES (W=EDIT · R=READ)</text>
    ${list.map((f, i) => {
      const y = 32 + i * 25;
      const rw = Math.max(6, Math.round((f.reads / maxScore) * 200));
      const ww = Math.round(((f.writes * 2) / maxScore) * 200);
      return `
        <text x="14" y="${y + 13}" font-family="ui-monospace,Consolas,monospace" font-size="10.5" fill="#334155">${escXml(shortTitle(f.base, 18))}</text>
        <rect x="166" y="${y + 2}" width="${rw}" height="13" rx="3" fill="#15aabf" opacity="0.65"/>
        ${ww > 0 ? `<rect x="${166 + rw + 2}" y="${y + 2}" width="${ww}" height="13" rx="3" fill="#e67700" opacity="0.9"/>` : ''}
        <text x="380" y="${y + 13}" font-family="ui-monospace,Consolas,monospace" font-size="10" fill="#475569">W${f.writes}/R${f.reads}</text>
      `;
    }).join('')}
  </svg>`;
}

// ---------------------------------------------------------------------------
// Live Data Readers (workspace, git, .db-wal, task.md)
// ---------------------------------------------------------------------------

function statSig(fp) {
  try {
    const st = fs.statSync(fp);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return '0';
  }
}

function readWorkspaceSnapshot(workspaceDir) {
  const result = { coreModules: [], metaModules: [], gitCommits: [], gitStatus: [], valid: false, rootName: '' };
  if (!workspaceDir) return result;
  const normDir = path.resolve(workspaceDir);
  const dirSig = statSig(normDir);
  if (dirSig === '0') return result;

  const gitDir = path.join(normDir, '.git');
  const key = [
    dirSig,
    statSig(path.join(gitDir, 'HEAD')),
    statSig(path.join(gitDir, 'logs', 'HEAD')),
    statSig(path.join(gitDir, 'index')),
  ].join('|');
  const now = Date.now();
  const hit = workspaceSnapshotCache.get(normDir);
  if (hit && hit.key === key && (now - hit.cachedAt) < WORKSPACE_SNAPSHOT_TTL_MS) {
    workspaceSnapshotCache.delete(normDir);
    workspaceSnapshotCache.set(normDir, hit);
    return hit.snapshot;
  }

  result.valid = true;
  result.rootName = path.basename(normDir) || normDir;
  const coreNames = new Set(['server', 'web', 'src', 'app', 'lib', 'packages', 'api', 'core', 'components']);
  const allMods = [];
  try {
    for (const ent of fs.readdirSync(normDir, { withFileTypes: true })) {
      if (allMods.length >= 16) break;
      if (ent.name.startsWith('.') || IGNORE_DIRS.has(ent.name)) continue;
      const fullPath = path.join(normDir, ent.name);
      if (ent.isDirectory()) {
        let children = [];
        try {
          children = fs.readdirSync(fullPath, { withFileTypes: true })
            .filter((c) => !c.name.startsWith('.') && !IGNORE_DIRS.has(c.name))
            .map((c) => (c.isDirectory() ? `${c.name}/` : c.name));
        } catch { /* ignore */ }
        allMods.push({ name: `${ent.name}/`, fileCount: children.length, detail: children.slice(0, 3).join(', ') || 'empty', url: toFileUrl(fullPath), kind: coreNames.has(ent.name.toLowerCase()) ? 'core' : 'meta' });
      } else if (ent.isFile() && /\.(mjs|js|ts|tsx|py|go|rs|json|md|html|css)$/i.test(ent.name) && ent.name !== 'package-lock.json') {
        let sizeKB = 1;
        try { sizeKB = Math.max(1, Math.round(fs.statSync(fullPath).size / 1024)); } catch { /* ignore */ }
        allMods.push({ name: ent.name, fileCount: 1, detail: `${sizeKB} KB`, url: toFileUrl(fullPath), kind: /\.(mjs|js|ts|py|go|rs)$/i.test(ent.name) ? 'core' : 'meta' });
      }
    }
  } catch { /* ignore */ }
  result.coreModules = allMods.filter((m) => m.kind === 'core').slice(0, 5);
  result.metaModules = allMods.filter((m) => m.kind !== 'core').slice(0, 6);
  if (!result.coreModules.length && result.metaModules.length) {
    result.coreModules = result.metaModules.slice(0, 3);
    result.metaModules = result.metaModules.slice(3, 8);
  }
  try {
    const out = execFileSync('git', ['log', '-n', '5', '--oneline'], { cwd: normDir, encoding: 'utf8', timeout: 2500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) result.gitCommits = out.split(/\r?\n/).slice(0, 5).map((l) => l.slice(0, 46));
  } catch { /* ignore */ }
  try {
    const out = execFileSync('git', ['status', '--short'], { cwd: normDir, encoding: 'utf8', timeout: 2500, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (out) result.gitStatus = out.split(/\r?\n/).slice(0, 12).map((l) => l.trim().slice(0, 48));
  } catch { /* ignore */ }

  workspaceSnapshotCache.delete(normDir);
  workspaceSnapshotCache.set(normDir, { key, cachedAt: now, snapshot: result });
  if (workspaceSnapshotCache.size > WORKSPACE_SNAPSHOT_CACHE_MAX) {
    const oldestKey = workspaceSnapshotCache.keys().next().value;
    if (oldestKey !== undefined) workspaceSnapshotCache.delete(oldestKey);
  }
  return result;
}

let sessionMonitorCache = { dirMtimeMs: -1, checkedAt: 0, result: { sessions: [], totalSizeMB: 0 } };
const SESSION_MONITOR_TTL_MS = 5000;

function readSessionFileMonitors() {
  const now = Date.now();
  let dirMtimeMs = -1;
  try {
    dirMtimeMs = fs.statSync(CONVERSATIONS_DIR).mtimeMs;
  } catch {
    dirMtimeMs = -1;
  }
  if (
    dirMtimeMs === sessionMonitorCache.dirMtimeMs &&
    (now - sessionMonitorCache.checkedAt) < SESSION_MONITOR_TTL_MS
  ) {
    return sessionMonitorCache.result;
  }
  const sessions = [];
  let totalSizeMB = 0;
  try {
    if (dirMtimeMs >= 0) {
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
        sessions.push({ key: `sess:${e.name}`, label: `${id} [${kind}]`, sizeMB: e.sizeMB, sizeText: `${e.sizeMB.toFixed(1)} MB · ${t}`, isWal: kind === 'WAL', url: toFileUrl(e.path) });
      }
    }
  } catch { /* ignore */ }
  const result = { sessions, totalSizeMB: Number(totalSizeMB.toFixed(1)) };
  sessionMonitorCache = { dirMtimeMs, checkedAt: now, result };
  return result;
}

// ---------------------------------------------------------------------------
// Native Excalidraw v2 Element Factories (with groupIds + beat + drawOrder)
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

function createOrderCtx() {
  let seq = 1;
  return {
    stamp(el, beat = 1) {
      el.customData = { ...(el.customData || {}), managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, beat, drawOrder: seq++ };
      return el;
    },
    stampAll(els, beat = 1) {
      for (const el of els) this.stamp(el, beat);
      return els;
    },
  };
}

function makeText({ key, lane, parentKey = null, groupId = null, x, y, w = 220, h = 24, text, color = PAL.ink, fontSize = 13, fontFamily = 2, align = 'left', vAlign = 'top', kind = 'label', lineHeight = 1.28 }) {
  const lines = Math.max(1, String(text || '').split('\n').length);
  return makeBaseEl({
    id: `asc_t_${shortHash(key, 10)}`,
    type: 'text',
    x, y, width: w, height: Math.max(h, Math.round(lines * fontSize * lineHeight)),
    strokeColor: color, backgroundColor: 'transparent', roundness: null,
    groupIds: groupId ? [groupId] : [],
    text, fontSize, fontFamily, textAlign: align, verticalAlign: vAlign,
    containerId: null, originalText: text, lineHeight,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind, parentKey },
  });
}

function makeFrame({ key, lane, x, y, w, h, name }) {
  return makeBaseEl({
    id: `asc_f_${shortHash(key, 10)}`,
    type: 'frame', name, x, y, width: w, height: h,
    strokeColor: PAL.line, backgroundColor: 'transparent', roundness: null,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'frame' },
  });
}

function makeShadowRect({ key, lane, parentKey, groupId = null, x, y, w, h, dx = 4, dy = 4, color = PAL.shadow }) {
  return makeBaseEl({
    id: `asc_sh_${shortHash(key, 10)}`,
    type: 'rectangle', x: x + dx, y: y + dy, width: w, height: h,
    strokeColor: 'transparent', backgroundColor: color, fillStyle: 'solid',
    strokeWidth: 0, roughness: 0, opacity: 75,
    groupIds: groupId ? [groupId] : [],
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'shadow', parentKey },
  });
}

function makePolygon({ key, lane, parentKey = null, groupId = null, cx, cy, sides = 6, r = 13, stroke = PAL.amber.stroke, bg = PAL.amber.bg, fillStyle = 'solid', kind = 'hex', rot = -Math.PI / 6 }) {
  const pts = [];
  for (let i = 0; i <= sides; i++) {
    const ang = ((Math.PI * 2) / sides) * i + rot;
    pts.push([Math.round(Math.cos(ang) * r), Math.round(Math.sin(ang) * r)]);
  }
  return makeBaseEl({
    id: `asc_pg_${shortHash(key, 10)}`,
    type: 'line', x: cx, y: cy, width: r * 2, height: r * 2,
    strokeColor: stroke, backgroundColor: bg, fillStyle, strokeWidth: 1.6,
    roughness: 0, roundness: null,
    groupIds: groupId ? [groupId] : [],
    points: pts, lastCommittedPoint: null, startArrowhead: null, endArrowhead: null,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind, parentKey },
  });
}

function makeLine({ key, lane, parentKey = null, groupId = null, x, y, points, stroke = PAL.line, strokeWidth = 1.6, strokeStyle = 'solid', roughness = 0 }) {
  const xs = points.map((p) => p[0]); const ys = points.map((p) => p[1]);
  return makeBaseEl({
    id: `asc_ln_${shortHash(key, 10)}`,
    type: 'line', x, y,
    width: Math.max(1, Math.max(...xs) - Math.min(...xs)),
    height: Math.max(1, Math.max(...ys) - Math.min(...ys)),
    strokeColor: stroke, strokeWidth, strokeStyle, roughness, roundness: null,
    groupIds: groupId ? [groupId] : [],
    points, lastCommittedPoint: null, startArrowhead: null, endArrowhead: null,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'line', parentKey },
  });
}

function makeFreedrawRing({ key, lane, x, y, w, h, color = PAL.amber.accent }) {
  const pts = [];
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const rx = (w / 2) * (1 + Math.sin(a * 3) * 0.03);
    const ry = (h / 2) * (1 + Math.cos(a * 2) * 0.04);
    pts.push([Math.round(w / 2 + Math.cos(a) * rx), Math.round(h / 2 + Math.sin(a) * ry)]);
  }
  return makeBaseEl({
    id: `asc_fdr_${shortHash(key, 10)}`,
    type: 'freedraw', x, y, width: w, height: h,
    strokeColor: color, backgroundColor: 'transparent', strokeWidth: 2.2,
    roughness: 1, opacity: 65, roundness: null,
    points: pts, pressures: pts.map(() => 0.6), simulatePressure: false, lastCommittedPoint: null,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'freedraw' },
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
    type: 'freedraw', x, y, width: w, height: 14,
    strokeColor: color, backgroundColor: 'transparent', strokeWidth: 3.2,
    roughness: 1, roundness: null,
    points: pts, pressures: pts.map((_, i) => 0.45 + 0.45 * Math.sin((i / steps) * Math.PI)),
    simulatePressure: false, lastCommittedPoint: null,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'freedraw' },
  });
}

function makeCurvedArrow({ key, lane, srcEl, dstEl, color = PAL.subtle, strokeWidth = 1.6, startArrowhead = null, endArrowhead = 'triangle', label = '', fromSide = 'right', toSide = 'left', curveBias = 0 }) {
  const sx = fromSide === 'bottom' ? srcEl.x + srcEl.width / 2 : fromSide === 'left' ? srcEl.x : srcEl.x + srcEl.width;
  const sy = fromSide === 'bottom' ? srcEl.y + srcEl.height : fromSide === 'top' ? srcEl.y : srcEl.y + srcEl.height / 2;
  const tx = toSide === 'top' ? dstEl.x + dstEl.width / 2 : toSide === 'right' ? dstEl.x + dstEl.width : dstEl.x;
  const ty = toSide === 'top' ? dstEl.y : toSide === 'bottom' ? dstEl.y + dstEl.height : dstEl.y + dstEl.height / 2;
  const dx = tx - sx; const dy = ty - sy;
  const midX = Math.round(dx * 0.5); const midY = Math.round(dy * 0.5 + curveBias);
  const els = [makeBaseEl({
    id: `asc_a_${shortHash(key, 10)}`,
    type: 'arrow', x: sx, y: sy,
    width: Math.max(1, Math.abs(dx)), height: Math.max(1, Math.abs(dy)),
    strokeColor: color, strokeWidth, roughness: 0, roundness: { type: 2 },
    points: [[0, 0], [midX, midY], [dx, dy]], lastCommittedPoint: null,
    startBinding: { elementId: srcEl.id, focus: 0, gap: 4 },
    endBinding: { elementId: dstEl.id, focus: 0, gap: 4 },
    startArrowhead, endArrowhead,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'arrow', srcKey: srcEl.customData.key, dstKey: dstEl.customData.key, fromSide, toSide, curveBias },
  })];
  if (label) {
    els.push(makeText({
      key: `${key}:lbl`, lane, parentKey: key,
      x: Math.round(sx + midX - Math.max(36, label.length * 4.5)),
      y: Math.round(sy + midY - 18),
      w: Math.max(72, label.length * 9.5), h: 16,
      text: label, color, fontSize: 10.5, fontFamily: 1, align: 'center', kind: 'arrow-label',
    }));
  }
  return els;
}

function makeRichCard({ key, lane, x, y, w = 296, h = 84, title, meta, scheme = PAL.blue, fillStyle = 'solid', roughness = 0, strokeWidth = 1.6, link = null, statusDot = false, hexBadge = false, shadow = true, titleFont = 2, metaFont = 3 }) {
  const grp = `grp_${shortHash(key, 8)}`;
  const els = [];
  if (shadow) els.push(makeShadowRect({ key: `${key}:sh`, lane, parentKey: key, groupId: grp, x, y, w, h, dx: 4, dy: 4 }));
  const rect = makeBaseEl({
    id: `asc_r_${shortHash(key, 10)}`,
    type: 'rectangle', x, y, width: w, height: h,
    strokeColor: scheme.stroke, backgroundColor: scheme.bg,
    fillStyle, strokeWidth, roughness, link,
    groupIds: [grp],
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'card', cardTitle: String(title || '').slice(0, 48) },
  });
  els.push(rect);
  els.push(makeBaseEl({
    id: `asc_ab_${shortHash(key, 10)}`,
    type: 'rectangle', x: x + 1, y: y + 7, width: 6, height: h - 14,
    strokeColor: 'transparent', backgroundColor: scheme.accent, fillStyle: 'solid',
    strokeWidth: 0, roughness: 0, roundness: { type: 2 }, groupIds: [grp],
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:bar`, lane, kind: 'accent-bar', parentKey: key },
  }));
  const rightPad = statusDot ? 28 : 14;
  els.push(makeText({
    key: `${key}:title`, lane, parentKey: key, groupId: grp,
    x: x + 16, y: y + 11, w: w - 16 - rightPad, h: 36,
    text: title, color: PAL.ink, fontSize: 13, fontFamily: titleFont, kind: 'card-text', lineHeight: 1.24,
  }));
  if (meta) {
    els.push(makeText({
      key: `${key}:meta`, lane, parentKey: key, groupId: grp,
      x: x + 16, y: y + h - 24, w: w - 28, h: 16,
      text: meta, color: PAL.muted, fontSize: 10.5, fontFamily: metaFont, kind: 'card-text', lineHeight: 1.15,
    }));
  }
  if (statusDot) {
    els.push(makeBaseEl({
      id: `asc_e_${shortHash(`${key}:dot`, 10)}`,
      type: 'ellipse', x: x + w - 19, y: y + 11, width: 10, height: 10,
      strokeColor: scheme.stroke, backgroundColor: scheme.accent, fillStyle: 'solid',
      strokeWidth: 1, roughness: 0, groupIds: [grp],
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:dot`, lane, kind: 'status-dot', parentKey: key },
    }));
  }
  if (hexBadge) {
    els.push(makePolygon({
      key: `${key}:hex`, lane, parentKey: key, groupId: grp,
      cx: x - 2, cy: y + h / 2, sides: 6, r: 10,
      stroke: PAL.amber.stroke, bg: PAL.amber.bg, kind: 'hex',
    }));
  }
  return { rect, els };
}

function makeKpiCard({ key, lane, x, y, w = 240, h = 92, label, value, sub, scheme = PAL.blue }) {
  const grp = `grp_${shortHash(key, 8)}`;
  return [
    makeShadowRect({ key: `${key}:sh`, lane, parentKey: key, groupId: grp, x, y, w, h, dx: 4, dy: 4 }),
    makeBaseEl({
      id: `asc_kpi_${shortHash(key, 10)}`,
      type: 'rectangle', x, y, width: w, height: h,
      strokeColor: scheme.stroke, backgroundColor: PAL.cardBg,
      fillStyle: 'solid', strokeWidth: 1.6, roughness: 0, groupIds: [grp],
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: 'card', cardTitle: label },
    }),
    makeBaseEl({
      id: `asc_kt_${shortHash(key, 10)}`,
      type: 'rectangle', x: x + 1, y: y + 1, width: w - 2, height: 10,
      strokeColor: 'transparent', backgroundColor: scheme.accent, fillStyle: 'hachure',
      strokeWidth: 0, roughness: 0, roundness: null, groupIds: [grp],
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:top`, lane, kind: 'accent-bar', parentKey: key },
    }),
    makeText({ key: `${key}:lbl`, lane, parentKey: key, groupId: grp, x: x + 14, y: y + 15, w: w - 28, h: 15, text: label, color: PAL.subtle, fontSize: 10.5, fontFamily: 2, kind: 'card-text' }),
    makeText({ key: `${key}:val`, lane, parentKey: key, groupId: grp, x: x + 14, y: y + 31, w: w - 28, h: 30, text: String(value), color: scheme.stroke, fontSize: 23, fontFamily: 3, kind: 'card-text' }),
    makeText({ key: `${key}:sub`, lane, parentKey: key, groupId: grp, x: x + 14, y: y + 63, w: w - 28, h: 16, text: sub, color: PAL.muted, fontSize: 10.5, fontFamily: 3, kind: 'card-text' }),
  ];
}

function makeShapeNode({ key, lane, type = 'ellipse', x, y, w, h, label, scheme = PAL.blue, fillStyle = 'solid', roughness = 1, fontFamily = 1, fontSize = 12, strokeWidth = 1.8 }) {
  const grp = `grp_${shortHash(key, 8)}`;
  const id = `asc_sn_${shortHash(key, 10)}`;
  const els = [makeBaseEl({
    id, type, x, y, width: w, height: h,
    strokeColor: scheme.stroke, backgroundColor: scheme.bg,
    fillStyle, strokeWidth, roughness, groupIds: [grp],
    roundness: type === 'diamond' ? null : { type: 2 },
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key, lane, kind: type === 'diamond' ? 'diamond' : 'ellipse' },
  })];
  if (label) {
    const lines = Math.max(1, String(label).split('\n').length);
    const th = Math.round(lines * fontSize * 1.28);
    els.push(makeText({
      key: `${key}:txt`, lane, parentKey: key, groupId: grp,
      x: x + 8, y: y + Math.round((h - th) / 2), w: w - 16, h: th,
      text: label, color: scheme.stroke, fontSize, fontFamily, align: 'center', vAlign: 'middle', kind: 'card-text', lineHeight: 1.2,
    }));
  }
  return { node: els[0], els };
}

// ---------------------------------------------------------------------------
// Native /swarm War-Room Telemetry Projection (v7.0)
// ---------------------------------------------------------------------------

function extractChannelCount(detail, summary) {
  const sources = [detail?.channels, summary?.channels];
  for (const ch of sources) {
    if (Array.isArray(ch)) return ch.length;
    if (typeof ch === 'number' && Number.isFinite(ch)) return ch;
    if (ch && typeof ch === 'object') return Object.keys(ch).length;
  }
  const countCandidates = [
    detail?.counts?.channelCount,
    detail?.channelCount,
    summary?.channelCount,
    detail?.counts?.threadCount,
    summary?.threadCount,
  ];
  for (const n of countCandidates) {
    if (n != null && Number.isFinite(Number(n)) && Number(n) >= 0) return Number(n);
  }
  return 0;
}

function formatTopAttention(attList, attCount) {
  const items = Array.isArray(attList) ? attList : [];
  const total = Math.max(items.length, Number(attCount || 0));
  if (total <= 0) return null;
  const top = items[0] || null;
  if (!top) {
    return { kind: 'attention', severity: 'amber', text: `ALERT · ${total} 项系统待关注` };
  }
  if (typeof top === 'string') {
    const lower = top.toLowerCase();
    const isCoral = /error|quota|fail|crash|fatal/.test(lower);
    return { kind: isCoral ? 'error' : 'needs_you', severity: isCoral ? 'coral' : 'amber', text: shortTitle(top, 36) };
  }
  const rawKind = String(top.kind || top.type || top.category || top.code || 'attention').toLowerCase();
  const kindLabel = rawKind === 'quota' ? 'QUOTA'
    : rawKind === 'error' ? 'ERROR'
    : rawKind === 'stuck' ? 'STUCK'
    : (rawKind === 'needs_you' || rawKind === 'needs-you' || rawKind === 'needsyou') ? 'NEEDS_YOU'
    : rawKind.toUpperCase().slice(0, 10);
  const who = top.agent || top.member || top.name || '';
  const msg = top.summary || top.message || top.title || top.text || top.reason || '';
  const detailPart = [who, msg].filter(Boolean).join(': ');
  const sevRaw = String(top.severity || top.level || '').toLowerCase();
  const isCoral = rawKind === 'error' || rawKind === 'quota' || sevRaw === 'error' || sevRaw === 'critical' || sevRaw === 'high';
  const suffix = total > 1 ? ` (+${total - 1})` : '';
  const text = detailPart
    ? `${kindLabel} · ${shortTitle(detailPart, 26)}${suffix}`
    : `${kindLabel} · ${total} 项待处理告警`;
  return { kind: rawKind, severity: isCoral ? 'coral' : 'amber', text };
}

function safeGetNativeSwarmDetail(id) {
  if (!id || typeof swarmReader.getNativeSwarmDetail !== 'function') return null;
  try {
    const res = swarmReader.getNativeSwarmDetail(id);
    return res && res.ok ? res : null;
  } catch {
    return null;
  }
}

function resolveNativeSwarmWarRoom({ scope, targetId, graph }) {
  const summaries = Array.isArray(graph?.nativeSwarms) ? graph.nativeSwarms : [];
  let detail = null;
  let summary = null;

  if (scope === 'conversation') {
    detail = safeGetNativeSwarmDetail(targetId);
    if (!detail && targetId && summaries.length) {
      summary = summaries.find((s) => s.swarmId === targetId || (Array.isArray(s.memberConvIds) && s.memberConvIds.includes(targetId))) || null;
      if (summary?.swarmId) detail = safeGetNativeSwarmDetail(summary.swarmId);
    } else if (detail && summaries.length) {
      summary = summaries.find((s) => s.swarmId === detail.swarmId) || null;
    }
    if (!detail && !summary) return null;
  } else {
    if (!summaries.length) return null;
    const ranked = [...summaries].sort((a, b) => {
      const attA = Number(a.attentionCount || (Array.isArray(a.systemAttention) ? a.systemAttention.length : 0));
      const attB = Number(b.attentionCount || (Array.isArray(b.systemAttention) ? b.systemAttention.length : 0));
      if (attB !== attA) return attB - attA;
      const wDiff = Number(b.workingCount || 0) - Number(a.workingCount || 0);
      if (wDiff !== 0) return wDiff;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    summary = ranked[0];
    detail = summary?.swarmId ? safeGetNativeSwarmDetail(summary.swarmId) : null;
  }

  const swarmId = detail?.swarmId || summary?.swarmId || targetId || '';
  const title = detail?.title || summary?.goalTitle || summary?.title || `Swarm ${String(swarmId).slice(0, 8)}`;
  const view = detail?.view || summary?.view || null;
  const headline = String(view?.headline || view?.title || view?.summary || summary?.headline || title).trim() || title;
  const goalLine = String(detail?.plan?.goal?.line || summary?.goalLine || '').trim();

  const workingCount = Number(detail?.counts?.workingCount ?? summary?.workingCount ?? 0);
  const waitingCount = Number(detail?.counts?.waitingCount ?? summary?.waitingCount ?? 0);
  const killedCount = Number(detail?.counts?.killedCount ?? summary?.killedCount ?? 0);
  const memberCount = Number(detail?.counts?.memberCount ?? summary?.memberCount ?? (workingCount + waitingCount + killedCount));
  const postCount = Number(detail?.counts?.postCount ?? summary?.postCount ?? 0);
  const channelCount = extractChannelCount(detail, summary);

  const systemAttention = Array.isArray(detail?.systemAttention)
    ? detail.systemAttention
    : (Array.isArray(summary?.systemAttention) ? summary.systemAttention : []);
  const attentionCount = Math.max(
    systemAttention.length,
    Number(detail?.attentionCount ?? detail?.counts?.attentionCount ?? summary?.attentionCount ?? 0),
  );
  const topAlert = formatTopAttention(systemAttention, attentionCount);

  return {
    swarmId,
    title,
    headline,
    goalLine,
    workingCount,
    waitingCount,
    killedCount,
    memberCount,
    channelCount,
    postCount,
    totalSwarms: scope === 'conversation' ? 1 : Math.max(1, summaries.length),
    attentionCount,
    systemAttention,
    topAlert,
  };
}

function makeNativeSwarmWarRoomCard({ key, lane, x, y, w = 520, h = 94, warRoom }) {
  const grp = `grp_${shortHash(key, 8)}`;
  const alert = warRoom.topAlert;
  const alertScheme = alert ? (alert.severity === 'coral' ? PAL.rose : PAL.amber) : null;
  const cardScheme = alertScheme || (warRoom.workingCount > 0 ? PAL.violet : PAL.blue);
  const swarmBadge = warRoom.totalSwarms > 1 ? ` (1/${warRoom.totalSwarms})` : '';
  const maxHeadChars = w >= 580 ? 36 : 25;
  const els = [];

  els.push(makeShadowRect({ key: `${key}:sh`, lane, parentKey: key, groupId: grp, x, y, w, h, dx: 4, dy: 4 }));
  const rect = makeBaseEl({
    id: `asc_swr_${shortHash(key, 10)}`,
    type: 'rectangle', x, y, width: w, height: h,
    strokeColor: cardScheme.stroke, backgroundColor: PAL.cardBg,
    fillStyle: 'solid', strokeWidth: alert ? 2 : 1.7, roughness: 0,
    link: warRoom.swarmId ? `conversation://${warRoom.swarmId}` : null,
    groupIds: [grp],
    customData: {
      managedBy: MANAGED_BY,
      schemaVer: SCHEMA_VER,
      key,
      lane,
      kind: 'card',
      cardTitle: `Native /swarm: ${shortTitle(warRoom.headline, 28)}`,
    },
  });
  els.push(rect);

  els.push(makeBaseEl({
    id: `asc_swb_${shortHash(key, 10)}`,
    type: 'rectangle', x: x + 1, y: y + 7, width: 6, height: h - 14,
    strokeColor: 'transparent', backgroundColor: cardScheme.accent, fillStyle: 'solid',
    strokeWidth: 0, roughness: 0, roundness: { type: 2 }, groupIds: [grp],
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:bar`, lane, kind: 'accent-bar', parentKey: key },
  }));

  els.push(makePolygon({
    key: `${key}:hex`, lane, parentKey: key, groupId: grp,
    cx: x - 2, cy: y + h / 2, sides: 6, r: 10,
    stroke: PAL.amber.stroke, bg: PAL.amber.bg, kind: 'hex',
  }));

  const dotScheme = alertScheme || (warRoom.workingCount > 0 ? PAL.green : PAL.slate);
  els.push(makeBaseEl({
    id: `asc_swd_${shortHash(key, 10)}`,
    type: 'ellipse', x: x + w - 19, y: y + 12, width: 10, height: 10,
    strokeColor: dotScheme.stroke, backgroundColor: dotScheme.accent, fillStyle: 'solid',
    strokeWidth: 1, roughness: 0, groupIds: [grp],
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:dot`, lane, kind: 'status-dot', parentKey: key },
  }));

  els.push(makeText({
    key: `${key}:title`, lane, parentKey: key, groupId: grp,
    x: x + 16, y: y + 9, w: w - 42, h: 20,
    text: `NATIVE /SWARM${swarmBadge} · ${shortTitle(warRoom.headline, maxHeadChars)}`,
    color: PAL.ink, fontSize: 12.5, fontFamily: 2, kind: 'card-text', lineHeight: 1.2,
  }));

  els.push(makeText({
    key: `${key}:stats`, lane, parentKey: key, groupId: grp,
    x: x + 16, y: y + 32, w: w - 32, h: 17,
    text: `working ${warRoom.workingCount} · waiting ${warRoom.waitingCount} · killed ${warRoom.killedCount}  |  #${warRoom.channelCount} ch · ${warRoom.postCount} posts`,
    color: PAL.muted, fontSize: 10.5, fontFamily: 3, kind: 'card-text', lineHeight: 1.15,
  }));

  const pillY = y + h - 36;
  const pillH = 26;
  if (alert && alertScheme) {
    els.push(makeBaseEl({
      id: `asc_swa_${shortHash(key, 10)}`,
      type: 'rectangle', x: x + 16, y: pillY, width: w - 32, height: pillH,
      strokeColor: alertScheme.stroke, backgroundColor: alertScheme.bg, fillStyle: 'solid',
      strokeWidth: 1.4, roughness: 0, roundness: { type: 3 }, groupIds: [grp],
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:alert_bg`, lane, kind: 'accent-bar', parentKey: key },
    }));
    els.push(makeBaseEl({
      id: `asc_swad_${shortHash(key, 10)}`,
      type: 'ellipse', x: x + 25, y: pillY + 8, width: 9, height: 9,
      strokeColor: alertScheme.stroke, backgroundColor: alertScheme.accent, fillStyle: 'solid',
      strokeWidth: 1, roughness: 0, groupIds: [grp],
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:alert_dot`, lane, kind: 'status-dot', parentKey: key },
    }));
    els.push(makeText({
      key: `${key}:alert_txt`, lane, parentKey: key, groupId: grp,
      x: x + 40, y: pillY + 5, w: w - 64, h: 16,
      text: `▲ ${alert.text}`,
      color: alertScheme.stroke, fontSize: 10.5, fontFamily: 3, kind: 'card-text', lineHeight: 1.15,
    }));
  } else {
    els.push(makeBaseEl({
      id: `asc_swn_${shortHash(key, 10)}`,
      type: 'rectangle', x: x + 16, y: pillY, width: w - 32, height: pillH,
      strokeColor: PAL.green.stroke, backgroundColor: PAL.green.bg, fillStyle: 'solid',
      strokeWidth: 1.1, roughness: 0, roundness: { type: 3 }, groupIds: [grp],
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `${key}:nom_bg`, lane, kind: 'accent-bar', parentKey: key },
    }));
    els.push(makeText({
      key: `${key}:nom_txt`, lane, parentKey: key, groupId: grp,
      x: x + 26, y: pillY + 5, w: w - 52, h: 16,
      text: `● WAR-ROOM NOMINAL · 0 alerts · ${shortTitle(warRoom.goalLine || warRoom.title, w >= 580 ? 34 : 24)}`,
      color: PAL.green.stroke, fontSize: 10.5, fontFamily: 3, kind: 'card-text', lineHeight: 1.15,
    }));
  }

  return { rect, els };
}

function makeInboxSection({ oc, x, y, w, h, commandQueue, beat }) {
  const out = [];
  const inboxW = Math.floor((w - 132) * 0.56);
  const inboxZone = makeBaseEl({
    id: `asc_iz_${shortHash('inbox_zone', 10)}`,
    type: 'rectangle', x: x + 24, y: y + 44, width: inboxW, height: h - 68,
    strokeColor: PAL.blue.stroke, backgroundColor: PAL.blue.bg,
    fillStyle: 'hachure', strokeWidth: 2.5, strokeStyle: 'dashed', roughness: 1,
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: 'inbox_zone', lane: 'inbox', kind: 'inbox-zone' },
  });
  out.push(oc.stamp(inboxZone, beat));
  out.push(oc.stamp(makeText({
    key: 'inbox_title', lane: 'inbox', parentKey: 'inbox_zone',
    x: x + 42, y: y + 58, w: inboxW - 36, h: 26,
    text: '在此虚线区直接输入指令并保存 ↓', color: PAL.blue.stroke, fontSize: 16.5, fontFamily: 1, kind: 'label',
  }), beat));

  const pills = [
    { txt: '>> 填入对话框', sch: PAL.blue },
    { txt: '>>! 立即发送', sch: PAL.green },
    { txt: '@new! 新建会话', sch: PAL.violet },
  ];
  const pillW = Math.floor((inboxW - 56) / 3);
  pills.forEach((p, i) => {
    const px = x + 40 + i * (pillW + 10);
    const py = y + h - 66;
    const grp = `grp_pill_${i}`;
    out.push(oc.stamp(makeBaseEl({
      id: `asc_pl_${i}`, type: 'rectangle', x: px, y: py, width: pillW, height: 28,
      strokeColor: p.sch.stroke, backgroundColor: PAL.cardBg, fillStyle: 'solid', strokeWidth: 1.4, roughness: 0, groupIds: [grp],
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `pill:${i}`, lane: 'inbox', kind: 'accent-bar', parentKey: 'inbox_zone' },
    }), beat));
    out.push(oc.stamp(makeText({
      key: `pill_t:${i}`, lane: 'inbox', parentKey: 'inbox_zone', groupId: grp,
      x: px + 4, y: py + 6, w: pillW - 8, h: 16,
      text: p.txt, color: p.sch.stroke, fontSize: 10.5, fontFamily: 3, align: 'center', kind: 'label',
    }), beat));
  });

  const recX = x + inboxW + 106;
  const recW = w - (recX - x) - 24;
  const recGrp = 'grp_rec_panel';
  const recPanel = makeBaseEl({
    id: `asc_rp_${shortHash('receipt_panel', 8)}`,
    type: 'rectangle', x: recX, y: y + 44, width: recW, height: h - 68,
    strokeColor: PAL.slate.stroke, backgroundColor: PAL.cardBg, fillStyle: 'solid', strokeWidth: 1.5, roughness: 0, groupIds: [recGrp],
    customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: 'receipt_panel', lane: 'inbox', kind: 'card', cardTitle: 'Sync Receipts' },
  });
  out.push(oc.stamp(makeShadowRect({ key: 'rp_sh', lane: 'inbox', parentKey: 'receipt_panel', groupId: recGrp, x: recX, y: y + 44, w: recW, h: h - 68, dx: 4, dy: 4 }), beat));
  out.push(oc.stamp(recPanel, beat));
  out.push(oc.stamp(makeText({
    key: 'rec_hdr', lane: 'inbox', parentKey: 'receipt_panel', groupId: recGrp,
    x: recX + 16, y: y + 56, w: recW - 32, h: 20,
    text: `SYNC RECEIPTS (${commandQueue.length})`, color: PAL.ink, fontSize: 12, fontFamily: 3, kind: 'card-text',
  }), beat));
  out.push(...oc.stampAll(makeCurvedArrow({
    key: 'inbox_to_rec', lane: 'inbox', srcEl: inboxZone, dstEl: recPanel,
    color: PAL.blue.stroke, strokeWidth: 2.6, startArrowhead: 'dot', endArrowhead: 'triangle', label: '900ms',
  }), beat));

  const recentCmds = (Array.isArray(commandQueue) ? commandQueue : []).slice(0, 4);
  if (!recentCmds.length) {
    out.push(oc.stamp(makeText({
      key: 'rec_empty', lane: 'inbox', parentKey: 'receipt_panel', groupId: recGrp,
      x: recX + 16, y: y + 108, w: recW - 32, h: 52,
      text: '暂无同步指令\n在左侧虚线框写字即可自动回传\n到 Antigravity 对话框提示词',
      color: PAL.subtle, fontSize: 12, fontFamily: 1, align: 'center', kind: 'card-text',
    }), beat));
  } else {
    recentCmds.forEach((cmd, i) => {
      const info = receiptStatusInfo(cmd.status);
      const ry = y + 86 + i * 42;
      out.push(oc.stamp(makeBaseEl({
        id: `asc_rl_${i}`, type: 'ellipse', x: recX + 16, y: ry + 10, width: 10, height: 10,
        strokeColor: info.scheme.stroke, backgroundColor: info.scheme.accent, fillStyle: 'solid', strokeWidth: 1, roughness: 0, groupIds: [recGrp],
        customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `rl:${i}`, lane: 'inbox', kind: 'status-dot', parentKey: 'receipt_panel' },
      }), beat));
      out.push(oc.stamp(makeText({
        key: `rt:${i}`, lane: 'inbox', parentKey: 'receipt_panel', groupId: recGrp,
        x: recX + 34, y: ry + 4, w: recW - 48, h: 24,
        text: `${info.label} ${shortTitle(cmd.prompt, 24)}`,
        color: PAL.ink, fontSize: 11, fontFamily: 3, kind: 'card-text',
      }), beat));
    });
  }
  return out;
}

function execScheme(execSpace) {
  if (execSpace === 'running') return PAL.green;
  if (execSpace === 'attention') return PAL.amber;
  if (execSpace === 'hot') return PAL.blue;
  if (execSpace === 'archived') return PAL.slate;
  return PAL.violet;
}

function receiptStatusInfo(status) {
  if (status === 'synced_composer') return { label: '[已填入对话框]', scheme: PAL.blue };
  if (status === 'dispatched') return { label: '[已派发执行]', scheme: PAL.green };
  if (status === 'dismissed') return { label: '[已忽略]', scheme: PAL.slate };
  return { label: '[待同步]', scheme: PAL.amber };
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
    if (projNodes.length) return { nodes: projNodes, label: zone?.name || projectId, seed: projectId, focusNode: null };
  }
  const ranked = [...all].sort((a, b) => {
    const score = (x) => (x.execSpace === 'running' ? 100 : 0) + (x.execSpace === 'attention' ? 60 : 0) + (x.execSpace === 'hot' ? 30 : 0) + (x.pinned ? 20 : 0);
    return (score(b) - score(a)) || String(b.updateTime || '').localeCompare(String(a.updateTime || ''));
  }).slice(0, 12);
  return { nodes: ranked, label: 'global', seed: 'global', focusNode: null };
}

// ---------------------------------------------------------------------------
// Parsing, Bidirectional Command Extraction & Beat Frame Builder
// ---------------------------------------------------------------------------

export function parseExistingExcalidrawMarkdown(markdown) {
  if (!markdown || typeof markdown !== 'string') return { ok: true, empty: true, doc: null };
  const rawJsonMatch = markdown.match(/##?\s+Drawing\s*\r?\n+```json\s*\r?\n([\s\S]*?)\r?\n```/i);
  if (rawJsonMatch) {
    try {
      const doc = JSON.parse(rawJsonMatch[1]);
      if (!doc || !Array.isArray(doc.elements)) return { ok: false, reason: 'existing Drawing JSON missing elements array' };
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
      if (!doc || !Array.isArray(doc.elements)) return { ok: false, reason: 'decompressed Drawing JSON missing elements array' };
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
  let best = null; let bestDist = 380;
  for (const c of contextCards) {
    const dist = Math.hypot(cx - ((Number(c.x) || 0) + (Number(c.width) || 0) / 2), cy - ((Number(c.y) || 0) + (Number(c.height) || 0) / 2));
    if (dist < bestDist) { bestDist = dist; best = c.customData?.cardTitle || c.customData?.key || ''; }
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
    if (el.type !== 'text' || el.customData?.managedBy === MANAGED_BY) continue;
    const rawText = String(el.text || el.originalText || '').trim();
    if (!rawText) continue;
    const cx = (Number(el.x) || 0) + (Number(el.width) || 0) / 2;
    const cy = (Number(el.y) || 0) + (Number(el.height) || 0) / 2;
    const inInbox = Boolean(inboxRect && pointInRect(cx, cy, inboxRect));
    const parsedCmd = parseCommandText(rawText, inInbox);
    if (!parsedCmd?.prompt) continue;
    commands.push({
      elementId: el.id, rawText, prompt: parsedCmd.prompt, mode: parsedCmd.mode,
      inInbox, nearestContext: findNearestContext(el, contextCards),
      cmdHash: shortHash(`${el.id}:${parsedCmd.mode}:${parsedCmd.prompt}`, 16),
      detectedAt: new Date().toISOString(),
    });
  }
  return { ok: true, commands };
}

function rectsOverlap(a, b, pad = 6) {
  return !(a.x + a.width + pad <= b.x || b.x + b.width + pad <= a.x || a.y + a.height + pad <= b.y || b.y + b.height + pad <= a.y);
}

function mergeElementsNonDestructively(existingElements, generatedElements) {
  const userElements = [];
  const prevManagedByKey = new Map();
  let schemaMismatch = false;

  for (const el of existingElements) {
    if (!el || el.isDeleted) continue;
    const cd = el.customData;
    if (cd && cd.managedBy === MANAGED_BY && typeof cd.key === 'string') {
      if (cd.schemaVer !== SCHEMA_VER) schemaMismatch = true;
      else prevManagedByKey.set(cd.key, el);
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
  const primaryKinds = new Set(['frame', 'card', 'inbox-zone', 'diamond', 'ellipse', 'bar-track', 'image']);

  for (const gen of generatedElements) {
    const kind = gen.customData?.kind;
    if (!primaryKinds.has(kind)) continue;
    const key = gen.customData.key;
    const prev = schemaMismatch ? null : prevManagedByKey.get(key);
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
          candidate.y += candidate.height + 16; tries += 1;
        }
        occupiedRects.push(candidate);
      }
      shiftByKey.set(key, { dx: candidate.x - gen.x, dy: candidate.y - gen.y, rect: candidate });
      mergedByKey.set(key, candidate);
      if (!prev) addedCount += 1;
    }
  }

  for (const gen of generatedElements) {
    if (gen.type !== 'arrow') continue;
    const srcRect = shiftByKey.get(gen.customData.srcKey)?.rect;
    const dstRect = shiftByKey.get(gen.customData.dstKey)?.rect;
    if (!srcRect || !dstRect) continue;
    const fsSide = gen.customData.fromSide || 'right';
    const tsSide = gen.customData.toSide || 'left';
    const sx = fsSide === 'bottom' ? srcRect.x + srcRect.width / 2 : fsSide === 'left' ? srcRect.x : srcRect.x + srcRect.width;
    const sy = fsSide === 'bottom' ? srcRect.y + srcRect.height : fsSide === 'top' ? srcRect.y : srcRect.y + srcRect.height / 2;
    const tx = tsSide === 'top' ? dstRect.x + dstRect.width / 2 : tsSide === 'right' ? dstRect.x + dstRect.width : dstElX(dstRect, tsSide);
    const ty = tsSide === 'top' ? dstRect.y : tsSide === 'bottom' ? dstRect.y + dstRect.height : dstRect.y + dstRect.height / 2;
    const dx = tx - sx; const dy = ty - sy;
    const bias = Number(gen.customData.curveBias) || 0;
    const midX = Math.round(dx * 0.5); const midY = Math.round(dy * 0.5 + bias);
    const prev = schemaMismatch ? null : prevManagedByKey.get(gen.customData.key);
    mergedByKey.set(gen.customData.key, {
      ...gen, x: sx, y: sy,
      width: Math.max(1, Math.abs(dx)), height: Math.max(1, Math.abs(dy)),
      points: [[0, 0], [midX, midY], [dx, dy]],
      version: prev ? (Number(prev.version) || 1) + 1 : 1,
      updated: Date.now(),
    });
    shiftByKey.set(gen.customData.key, { dx: sx - gen.x, dy: sy - gen.y, rect: { x: sx, y: sy } });
  }

  for (const gen of generatedElements) {
    const kind = gen.customData?.kind;
    if (primaryKinds.has(kind) || kind === 'arrow') continue;
    const key = gen.customData.key;
    const parentShift = gen.customData?.parentKey ? shiftByKey.get(gen.customData.parentKey) : null;
    const prev = schemaMismatch ? null : prevManagedByKey.get(key);
    mergedByKey.set(key, {
      ...gen,
      x: gen.x + (parentShift?.dx || 0),
      y: gen.y + (parentShift?.dy || 0),
      version: prev ? (Number(prev.version) || 1) + 1 : 1,
      updated: Date.now(),
    });
  }

  const buckets = { frame: [], shadow: [], zone: [], arrow: [], line: [], card: [], accent: [], badge: [], image: [], text: [] };
  for (const el of mergedByKey.values()) {
    const k = el.customData?.kind;
    if (k === 'frame') buckets.frame.push(el);
    else if (k === 'shadow') buckets.shadow.push(el);
    else if (k === 'inbox-zone' || k === 'bar-track') buckets.zone.push(el);
    else if (k === 'arrow') buckets.arrow.push(el);
    else if (k === 'line' || k === 'freedraw') buckets.line.push(el);
    else if (k === 'card' || k === 'diamond' || k === 'ellipse') buckets.card.push(el);
    else if (k === 'accent-bar' || k === 'bar-fill') buckets.accent.push(el);
    else if (k === 'status-dot' || k === 'hex' || k === 'octagon') buckets.badge.push(el);
    else if (k === 'image') buckets.image.push(el);
    else buckets.text.push(el);
  }

  const elements = [
    ...buckets.frame, ...buckets.shadow, ...buckets.zone, ...buckets.arrow, ...buckets.line,
    ...buckets.card, ...buckets.accent, ...buckets.badge, ...buckets.image, ...buckets.text, ...userElements,
  ];
  return {
    elements,
    stats: {
      preservedUserCount: userElements.length,
      preservedManagedPosCount,
      addedCount,
      frameCount: buckets.frame.length,
      imageCount: buckets.image.length,
      groupedCount: elements.filter((e) => Array.isArray(e.groupIds) && e.groupIds.length > 0).length,
      schemaUpgraded: schemaMismatch,
      totalElements: elements.length,
    },
  };
}

function dstElX(r) { return r.x; }

export function serializeExcalidrawMarkdown(doc, title) {
  const textLines = [];
  for (const el of doc.elements) {
    if (el.type === 'text' && el.text) textLines.push(`${String(el.text).replace(/\r?\n/g, ' ')} ^${el.id}`);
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
    '==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠==',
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

// Progressive beat frames for live animated drawing in Obsidian
export function buildBeatFrames(compiled) {
  const doc = compiled?.doc;
  if (!doc || !Array.isArray(doc.elements)) return [];
  const beats = Array.from(new Set(doc.elements.map((e) => Number(e.customData?.beat || 999)))).sort((a, b) => a - b);
  return beats.map((maxBeat) => {
    const partialEls = doc.elements.filter((e) => {
      const b = e.customData?.managedBy === MANAGED_BY ? Number(e.customData?.beat || 999) : 0;
      return b <= maxBeat;
    });
    const partialDoc = { ...doc, elements: partialEls };
    return {
      beat: maxBeat,
      elementCount: partialEls.length,
      markdown: serializeExcalidrawMarkdown(partialDoc, `${compiled.title} (Beat ${maxBeat})`),
    };
  });
}

// ---------------------------------------------------------------------------
// De-templated Session Long-Chain Storyboard Layout
// ---------------------------------------------------------------------------

function compileSessionStoryboard({ oc, files, session, ws, commandQueue, warRoomSwarm = null }) {
  const generated = [];
  const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const isSwarm = session.archetype === 'swarm_orchestration';
  const isResearch = session.archetype === 'architecture_research';
  const TOTAL_W = 1480;

  // Beat 1: Hero Banner + Real Session KPIs + Optional Native Swarm War-Room Card
  const archLabel = isSwarm ? 'SWARM ORCHESTRATION' : (isResearch ? 'ARCHITECTURE RESEARCH' : 'LONG-CHAIN ENGINEERING');
  generated.push(oc.stamp(makeText({
    key: 'story_hero_title', lane: 'hero', x: 10, y: -260, w: warRoomSwarm ? 930 : 1120, h: 46,
    text: `${shortTitle(session.title, warRoomSwarm ? 30 : 36)}`,
    color: PAL.ink, fontSize: 30, fontFamily: 1,
  }), 1));
  generated.push(oc.stamp(makeFreedrawSwoosh({
    key: 'story_swoosh', lane: 'hero', x: 12, y: -214, w: 680, color: isSwarm ? PAL.violet.accent : PAL.amber.accent,
  }), 1));
  generated.push(oc.stamp(makeText({
    key: 'story_hero_sub', lane: 'hero', x: 14, y: -196, w: warRoomSwarm ? 930 : 1320, h: 20,
    text: `archetype: ${archLabel}   |   session: ${session.shortId}   |   turns: ${session.totalTurns}   |   steps: ${session.totalSteps}   |   heartbeat: ${nowStr}`,
    color: PAL.subtle, fontSize: 11.5, fontFamily: 3,
  }), 1));
  if (warRoomSwarm) {
    const wr = makeNativeSwarmWarRoomCard({
      key: 'native_swarm_warroom', lane: 'hero', x: TOTAL_W - 514, y: -268, w: 514, h: 94, warRoom: warRoomSwarm,
    });
    generated.push(...oc.stampAll(wr.els, 1));
  }

  const kpiW = Math.floor((TOTAL_W - 24 * 4) / 5);
  const kpis = [
    { key: 'sk_turns', label: 'DIALOGUE TURNS', value: `${session.totalTurns}`, sub: `${session.totalSteps} steps · ${session.checkpoints.length} ckpt`, scheme: PAL.blue },
    { key: 'sk_tok', label: 'TOKEN FOOTPRINT', value: fmtTok(session.telemetry.totalInTokens + session.telemetry.totalOutTokens), sub: `cache ${fmtTok(session.telemetry.totalCacheTokens)}`, scheme: PAL.violet },
    { key: 'sk_files', label: 'FILES TOUCHED', value: `${session.fileGraph.files.length}`, sub: `W${session.totalWrites} / R${session.totalReads} · ${session.fileGraph.clusters.length} dir`, scheme: PAL.cyan },
    { key: 'sk_errs', label: 'ERROR -> FIX LOOPS', value: `${session.errorLoops.length}`, sub: `已闭合 ${session.errorLoops.filter((e) => e.resolved).length} · 命令 ${session.totalCmds}`, scheme: session.errorLoops.length ? PAL.rose : PAL.green },
    { key: 'sk_cmd', label: 'BIDIR INBOX', value: `${commandQueue.length}`, sub: `待同步 ${commandQueue.filter((q) => q.status === 'pending').length} · 900ms`, scheme: PAL.amber },
  ];
  kpis.forEach((k, i) => {
    generated.push(...oc.stampAll(makeKpiCard({
      key: k.key, lane: 'hero', x: i * (kpiW + 24), y: -162, w: kpiW, h: 90,
      label: k.label, value: k.value, sub: k.sub, scheme: k.scheme,
    }), 1));
  });

  // Embedded SVG Charts Row (Beat 2)
  const svgW = Math.floor((TOTAL_W - 40) / 3);
  generated.push(makeSvgImageEntry(files, 'svg_turn_wave', buildTurnTokenAreaSvg(session.telemetry.turnTokenSeries, svgW, 165), svgW, 165, { lane: 'telemetry', x: 0, y: -48, beat: 2, drawOrder: 200 }));
  generated.push(makeSvgImageEntry(files, 'svg_tool_mix', buildToolMixBarSvg(session.telemetry.tools, session.telemetry.models, svgW, 165), svgW, 165, { lane: 'telemetry', x: svgW + 20, y: -48, beat: 2, drawOrder: 201 }));
  generated.push(makeSvgImageEntry(files, 'svg_file_hot', buildFileHotspotSvg(session.fileGraph.files, svgW, 165), svgW, 165, { lane: 'telemetry', x: (svgW + 20) * 2, y: -48, beat: 2, drawOrder: 202 }));

  // Beat 3..5: Dynamic Topology by Archetype
  let cursorY = 152;
  const turns = session.turns.length ? session.turns : [{ index: 1, userPrompt: session.title || '会话起点', summary: '暂无 transcript 细节', stepCount: 0, inTokens: 0, outTokens: 0, writtenFiles: [], readFiles: [], errorCount: 0, hasCheckpoint: false, model: '' }];

  if (isResearch) {
    // Mind-map layout centered on thesis ellipse
    const fM = makeFrame({ key: 'frame_mindmap', lane: 'flow', x: 0, y: cursorY, w: TOTAL_W, h: 460, name: `01 · 研究与架构演进导图 · ${session.shortId}` });
    generated.push(oc.stamp(fM, 3));
    const center = makeShapeNode({
      key: 'mm_center', lane: 'flow', type: 'ellipse', x: TOTAL_W / 2 - 140, y: cursorY + 185, w: 280, h: 90,
      label: shortTitle(turns[0].userPrompt, 26), scheme: PAL.violet, fillStyle: 'cross-hatch', roughness: 1, fontFamily: 1, fontSize: 13,
    });
    generated.push(...oc.stampAll(center.els, 3));
    const branches = turns.slice(1, 7);
    branches.forEach((t, i) => {
      const ang = (i / Math.max(1, branches.length)) * Math.PI * 2 - Math.PI / 2;
      const bx = Math.round(TOTAL_W / 2 + Math.cos(ang) * 430 - 135);
      const by = Math.round(cursorY + 230 + Math.sin(ang) * 145 - 40);
      const c = makeRichCard({
        key: `mm_t:${t.index}`, lane: 'flow', x: bx, y: by, w: 270, h: 80,
        title: `T${t.index} · ${shortTitle(t.userPrompt, 20)}`,
        meta: `${t.stepCount}步 · ${fmtTok(t.inTokens + t.outTokens)} tok`,
        scheme: t.errorCount ? PAL.amber : PAL.cyan, fillStyle: 'hachure', roughness: 1,
      });
      generated.push(...oc.stampAll(c.els, 3 + Math.floor(i / 2)));
      generated.push(...oc.stampAll(makeCurvedArrow({
        key: `mm_a:${t.index}`, lane: 'flow', srcEl: center.node, dstEl: c.rect,
        color: PAL.violet.stroke, strokeWidth: 1.5, startArrowhead: 'dot', endArrowhead: 'triangle',
        fromSide: bx > TOTAL_W / 2 ? 'right' : 'left', toSide: bx > TOTAL_W / 2 ? 'left' : 'right',
      }), 3 + Math.floor(i / 2)));
    });
    cursorY += 500;
  } else {
    // Serpentine Turn River (S-curve real conversation long chain!)
    const cols = 4;
    const rows = Math.ceil(turns.length / cols);
    const tW = 326; const tH = 104; const cGap = 42; const rGap = 46;
    const riverH = 92 + rows * (tH + rGap);
    generated.push(oc.stamp(makeFrame({
      key: 'frame_turn_river', lane: 'flow', x: 0, y: cursorY, w: TOTAL_W, h: riverH,
      name: `01 · 对话长链演进河流 · Serpentine Turn River (${turns.length}/${session.totalTurns} 轮)`,
    }), 3));

    let prevCard = null;
    turns.forEach((t, idx) => {
      const row = Math.floor(idx / cols);
      const colInRow = idx % cols;
      const col = row % 2 === 0 ? colInRow : (cols - 1 - colInRow); // S-curve zig-zag!
      const tx = 28 + col * (tW + cGap);
      const ty = cursorY + 56 + row * (tH + rGap);
      const beat = Math.min(7, 3 + row);
      const sch = t.errorCount > 0 ? PAL.rose : (t.writtenFiles?.length ? PAL.green : (t.hasCheckpoint ? PAL.amber : PAL.blue));
      const fileBadge = t.writtenFiles?.length ? `✎${t.writtenFiles.length}` : (t.readFiles?.length ? `👁${t.readFiles.length}` : '');
      const card = makeRichCard({
        key: `turn:${t.index}`, lane: 'flow', x: tx, y: ty, w: tW, h: tH,
        title: `T${t.index} · ${shortTitle(t.userPrompt, 23)}\n${shortTitle(t.summary || (t.writtenFiles?.[0] ? `修改 ${t.writtenFiles.slice(0, 2).join(', ')}` : '分析与执行'), 28)}`,
        meta: `${t.stepCount}步 · ${fmtTok(t.inTokens + t.outTokens)} · ${shortTitle(t.model || 'model', 14)} ${fileBadge}`,
        scheme: sch, fillStyle: t.hasCheckpoint ? 'cross-hatch' : (t.writtenFiles?.length ? 'hachure' : 'solid'),
        roughness: t.hasCheckpoint ? 1 : 0, strokeWidth: t.errorCount ? 2.2 : 1.5, statusDot: true, hexBadge: Boolean(t.writtenFiles?.length >= 2),
      });
      generated.push(...oc.stampAll(card.els, beat));
      if (t.hasCheckpoint) {
        generated.push(oc.stamp(makeFreedrawRing({ key: `ckpt_ring:${t.index}`, lane: 'flow', x: tx - 8, y: ty - 8, w: tW + 16, h: tH + 16, color: PAL.amber.accent }), beat));
      }
      if (prevCard) {
        const sameRow = Math.floor((idx - 1) / cols) === row;
        const goingRight = row % 2 === 0;
        generated.push(...oc.stampAll(makeCurvedArrow({
          key: `t_arr:${t.index}`, lane: 'flow', srcEl: prevCard, dstEl: card.rect,
          color: t.errorCount ? PAL.rose.stroke : PAL.blue.stroke,
          strokeWidth: 1.8, startArrowhead: 'dot', endArrowhead: 'triangle',
          label: `${t.stepCount}步`,
          fromSide: sameRow ? (goingRight ? 'right' : 'left') : 'bottom',
          toSide: sameRow ? (goingRight ? 'left' : 'right') : 'top',
          curveBias: sameRow ? (row % 2 === 0 ? -8 : 8) : 0,
        }), beat));
      }
      prevCard = card.rect;
    });
    cursorY += riverH + 40;
  }

  // Optional native /swarm constellation when archetype === 'swarm_orchestration'
  if (session.dependencies.swarm) {
    const sw = session.dependencies.swarm;
    const swH = 330;
    generated.push(oc.stamp(makeFrame({
      key: 'frame_swarm_constellation', lane: 'swarm', x: 0, y: cursorY, w: TOTAL_W, h: swH,
      name: `02 · 原生 /swarm 蜂巢协作星座 · ${sw.title} (${sw.members.length} 成员 · ${sw.posts.length} 帖)`,
    }), 6));
    const members = sw.members.slice(0, 10);
    const mRects = new Map();
    const mCenterX = TOTAL_W / 2; const mCenterY = cursorY + 178;
    members.forEach((m, i) => {
      const isCoord = m.name === 'coordinator' || i === 0;
      const mx = isCoord ? mCenterX - 96 : Math.round(mCenterX + Math.cos(((i - 1) / Math.max(1, members.length - 1)) * Math.PI * 2) * 440 - 96);
      const my = isCoord ? mCenterY - 40 : Math.round(mCenterY + Math.sin(((i - 1) / Math.max(1, members.length - 1)) * Math.PI * 2) * 102 - 34);
      const sch = m.state === 'working' ? PAL.green : m.state === 'killed' ? PAL.slate : PAL.amber;
      const node = makeRichCard({
        key: `sw_m:${m.name}`, lane: 'swarm', x: mx, y: my, w: 192, h: 68,
        title: m.name, meta: `${m.state} · ${shortTitle(m.role, 12)}`,
        scheme: sch, fillStyle: isCoord ? 'cross-hatch' : 'solid', roughness: isCoord ? 1 : 0, hexBadge: true, statusDot: true,
      });
      generated.push(...oc.stampAll(node.els, 6));
      mRects.set(m.name, node.rect);
    });
    (sw.mentionEdges || []).slice(0, 10).forEach((me, i) => {
      const sEl = mRects.get(me.source || me.from); const dEl = mRects.get(me.target || me.to);
      if (sEl && dEl) {
        generated.push(...oc.stampAll(makeCurvedArrow({
          key: `sw_me:${i}`, lane: 'swarm', srcEl: sEl, dstEl: dEl,
          color: PAL.violet.stroke, strokeWidth: 1.5, endArrowhead: 'arrow', label: `@${me.count || me.weight || 1}`,
        }), 6));
      }
    });
    cursorY += swH + 40;
  }

  // File Dependency Archipelago (left) + Error->Fix Recovery Loops (right)
  const archW = 840; const errW = TOTAL_W - archW - 40; const midH = 380;
  generated.push(oc.stamp(makeFrame({
    key: 'frame_file_archipelago', lane: 'arch', x: 0, y: cursorY, w: archW, h: midH,
    name: `03 · 真实文件依赖群岛 · File Co-Edit Graph (${session.fileGraph.clusters.length} 目录)`,
  }), 7));

  const fileRectMap = new Map();
  const clusters = session.fileGraph.clusters.slice(0, 4);
  clusters.forEach((cl, ci) => {
    const cx = 24 + (ci % 2) * 404;
    const cy = cursorY + 46 + Math.floor(ci / 2) * 162;
    generated.push(oc.stamp(makeBaseEl({
      id: `asc_isl_${ci}`, type: 'rectangle', x: cx, y: cy, width: 382, height: 146,
      strokeColor: PAL.cyan.stroke, backgroundColor: '#ecfeff', fillStyle: 'hachure',
      strokeWidth: 1.4, strokeStyle: 'dashed', roughness: 1,
      customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `island:${ci}`, lane: 'arch', kind: 'inbox-skip' },
    }), 7));
    generated.push(oc.stamp(makeText({
      key: `isl_lbl:${ci}`, lane: 'arch', x: cx + 12, y: cy + 8, w: 340, h: 18,
      text: `${cl.name} (W${cl.totalWrites}/R${cl.totalReads})`, color: PAL.cyan.stroke, fontSize: 11.5, fontFamily: 3,
    }), 7));
    cl.files.slice(0, 4).forEach((f, fi) => {
      const fx = cx + 14 + (fi % 2) * 180;
      const fy = cy + 36 + Math.floor(fi / 2) * 50;
      const fc = makeRichCard({
        key: `file:${f.base}:${ci}:${fi}`, lane: 'arch', x: fx, y: fy, w: 170, h: 42,
        title: shortTitle(f.base, 17), meta: `W${f.writes}/R${f.reads}`,
        scheme: f.writes > 0 ? PAL.amber : PAL.cyan, fillStyle: 'solid', roughness: 0, link: toFileUrl(f.path), shadow: false,
      });
      generated.push(...oc.stampAll(fc.els, 7));
      fileRectMap.set(f.base, fc.rect);
    });
  });

  session.fileGraph.coEditEdges.slice(0, 6).forEach((ce, i) => {
    const sEl = fileRectMap.get(ce.src); const dEl = fileRectMap.get(ce.dst);
    if (sEl && dEl && sEl !== dEl) {
      generated.push(...oc.stampAll(makeCurvedArrow({
        key: `coedit:${i}`, lane: 'arch', srcEl: sEl, dstEl: dEl,
        color: PAL.amber.stroke, strokeWidth: Math.min(3, 1.2 + ce.weight * 0.5),
        startArrowhead: 'bar', endArrowhead: 'triangle', curveBias: i % 2 === 0 ? -12 : 12,
      }), 7));
    }
  });

  // Right: Real Error -> Fix Recovery Loops (Octagon alert gates!)
  const errX = archW + 40;
  generated.push(oc.stamp(makeFrame({
    key: 'frame_error_loops', lane: 'errors', x: errX, y: cursorY, w: errW, h: midH,
    name: `04 · 真实排障闭环 · Error -> Fix (${session.errorLoops.length})`,
  }), 8));

  const loops = session.errorLoops.slice(0, 4);
  if (!loops.length) {
    generated.push(oc.stamp(makeShapeNode({
      key: 'no_err_badge', lane: 'errors', type: 'ellipse', x: errX + errW / 2 - 110, y: cursorY + 145, w: 220, h: 86,
      label: '零异常闭环\n全程一次通过', scheme: PAL.green, fillStyle: 'hachure', roughness: 1, fontFamily: 1, fontSize: 15,
    }).els[0], 8));
    generated.push(oc.stamp(makeText({
      key: 'no_err_txt', lane: 'errors', x: errX + errW / 2 - 90, y: cursorY + 168, w: 180, h: 40,
      text: '零异常闭环\n全程一次通过', color: PAL.green.stroke, fontSize: 14, fontFamily: 1, align: 'center',
    }), 8));
  } else {
    loops.forEach((lp, i) => {
      const ly = cursorY + 52 + i * 78;
      generated.push(oc.stamp(makePolygon({
        key: `err_oct:${i}`, lane: 'errors', cx: errX + 34, cy: ly + 28, sides: 8, r: 16,
        stroke: PAL.rose.stroke, bg: PAL.rose.bg, fillStyle: 'hachure', kind: 'octagon', rot: Math.PI / 8,
      }), 8));
      const eCard = makeRichCard({
        key: `err_c:${i}`, lane: 'errors', x: errX + 64, y: ly, w: errW - 92, h: 58,
        title: `T${lp.turnIndex} · ${shortTitle(lp.summary, 28)}`,
        meta: lp.resolved ? `✓ 已修复: ${shortTitle(lp.fixAction, 26)}` : `◐ 待验证: ${shortTitle(lp.fixAction || '跟进中', 26)}`,
        scheme: lp.resolved ? PAL.green : PAL.rose, fillStyle: lp.resolved ? 'solid' : 'hachure', shadow: false,
      });
      generated.push(...oc.stampAll(eCard.els, 8));
    });
  }

  cursorY += midH + 40;

  // Bottom Row: Cross-Session Portals & Bidirectional Inbox
  const portW = 460; const boxH = 260;
  generated.push(oc.stamp(makeFrame({
    key: 'frame_portals', lane: 'portals', x: 0, y: cursorY, w: portW, h: boxH,
    name: `05 · 跨会话依赖与产物 (${session.dependencies.linkedNodes.length + session.artifacts.length})`,
  }), 9));
  const portals = [
    ...session.artifacts.slice(0, 3).map((a) => ({ title: `★ ${a.name}`, meta: '点击直达产物', link: toFileUrl(a.path), scheme: PAL.amber })),
    ...session.dependencies.linkedNodes.slice(0, 3).map((l) => ({ title: `${l.direction === 'out' ? '→' : '←'} ${shortTitle(l.title, 20)}`, meta: `${l.edgeType} · ${l.shortId}`, link: `conversation://${l.id}`, scheme: PAL.violet })),
  ].slice(0, 4);
  if (!portals.length) {
    generated.push(oc.stamp(makeText({ key: 'no_portals', lane: 'portals', x: 24, y: cursorY + 110, w: portW - 48, h: 40, text: '当前为独立长链会话（暂无外部关联边）', color: PAL.subtle, fontSize: 12.5, fontFamily: 1, align: 'center' }), 9));
  } else {
    portals.forEach((pt, i) => {
      const pc = makeRichCard({
        key: `pt:${i}`, lane: 'portals', x: 22 + (i % 2) * 214, y: cursorY + 56 + Math.floor(i / 2) * 86, w: 200, h: 72,
        title: pt.title, meta: pt.meta, scheme: pt.scheme, fillStyle: 'hachure', roughness: 1, link: pt.link, shadow: true, titleFont: 1,
      });
      generated.push(...oc.stampAll(pc.els, 9));
    });
  }

  const fInboxX = portW + 40;
  generated.push(oc.stamp(makeFrame({
    key: 'frame_05_inbox', lane: 'inbox', x: fInboxX, y: cursorY, w: TOTAL_W - fInboxX, h: boxH,
    name: '06 · 双向指令指挥台 -> Antigravity 对话框',
  }), 9));
  generated.push(...makeInboxSection({ oc, x: fInboxX, y: cursorY, w: TOTAL_W - fInboxX, h: boxH, commandQueue, beat: 9 }));

  return { generated, archetype: session.archetype, title: `Story · ${shortTitle(session.title, 30)}`, scopedNodeCount: 1 + session.dependencies.linkedNodes.length, flowEdgeCount: session.fileGraph.coEditEdges.length, moduleCount: session.fileGraph.clusters.length, progressPct: session.errorLoops.length ? Math.round((session.errorLoops.filter((e) => e.resolved).length / session.errorLoops.length) * 100) : 100, hasTaskMd: session.artifacts.some((a) => a.name === 'task.md'), monitoredSessionCount: session.totalTurns };
}

// ---------------------------------------------------------------------------
// Global Atlas Layout (keeps strictly 5 native frames + embedded SVG charts)
// ---------------------------------------------------------------------------

function compileGlobalAtlas({ oc, files, graph, scoped, ws, monitor, spotlight, commandQueue, warRoomSwarm = null }) {
  const generated = [];
  const ec = graph?.quotaOverview?.execCounts || {};
  const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const F1_W = 1020; const F2_W = 480; const F3_W = 680; const GAP = 44;
  const TOTAL_W = F1_W + GAP + F2_W + GAP + F3_W;

  // Beat 1: Hero + Optional Native Swarm War-Room Telemetry Card + 5 KPI Cards
  generated.push(oc.stamp(makeText({
    key: 'hero_title', lane: 'hero', x: 10, y: -236, w: 980, h: 46,
    text: 'ANTIGRAVITY SWARM  ·  LIVE DEV WAR ROOM', color: PAL.ink, fontSize: 32, fontFamily: 1,
  }), 1));
  generated.push(oc.stamp(makeFreedrawSwoosh({ key: 'hero_swoosh', lane: 'hero', x: 12, y: -188, w: 690, color: PAL.amber.accent }), 1));
  generated.push(oc.stamp(makeText({
    key: 'hero_sub', lane: 'hero', x: 14, y: -170, w: 1320, h: 20,
    text: `scope: ${scoped.label}   |   spotlight: ${spotlight.shortId} (${spotlight.totalTurns} turns)   |   workspace: ${ws.valid ? ws.rootName : 'global'}   |   heartbeat: ${nowStr}`,
    color: PAL.subtle, fontSize: 12, fontFamily: 3,
  }), 1));
  if (warRoomSwarm) {
    const wr = makeNativeSwarmWarRoomCard({
      key: 'native_swarm_warroom', lane: 'hero', x: TOTAL_W - 620, y: -244, w: 620, h: 96, warRoom: warRoomSwarm,
    });
    generated.push(...oc.stampAll(wr.els, 1));
  }

  const kpiGap = 24; const kpiW = Math.floor((TOTAL_W - kpiGap * 4) / 5);
  const kpis = [
    { key: 'kpi_nodes', label: 'ACTIVE SESSIONS', value: `${ec.running || 0} / ${graph?.stats?.nodeCount || scoped.nodes.length}`, sub: `活跃 ${ec.hot || 0} · 关注 ${ec.attention || 0}`, scheme: PAL.green },
    { key: 'kpi_spotlight', label: 'SPOTLIGHT CHAIN', value: `${spotlight.totalTurns} turns`, sub: `${spotlight.totalSteps}步 · ${fmtTok(spotlight.telemetry.totalInTokens + spotlight.telemetry.totalOutTokens)} tok`, scheme: PAL.blue },
    { key: 'kpi_arch', label: 'CODE & GIT', value: `${ws.coreModules.length + ws.metaModules.length} mods`, sub: ws.valid ? `Git 变更 ${ws.gitStatus.length} · 提交 ${ws.gitCommits.length}` : '领域分布视图', scheme: PAL.violet },
    { key: 'kpi_wal', label: 'SESSION STORAGE', value: `${monitor.totalSizeMB} MB`, sub: `监控 ${monitor.sessions.length} 个 .db / .wal`, scheme: PAL.cyan },
    { key: 'kpi_cmd', label: 'BIDIR INBOX', value: `${commandQueue.length}`, sub: `待同步 ${commandQueue.filter((q) => q.status === 'pending').length} · 900ms`, scheme: PAL.amber },
  ];
  kpis.forEach((k, i) => {
    generated.push(...oc.stampAll(makeKpiCard({
      key: k.key, lane: 'hero', x: i * (kpiW + kpiGap), y: -132, w: kpiW, h: 92,
      label: k.label, value: k.value, sub: k.sub, scheme: k.scheme,
    }), 1));
  });

  // Beat 2: Frame 1 Constellation
  const F1_X = 0; const F1_Y = 0; const F1_H = 588;
  generated.push(oc.stamp(makeFrame({
    key: 'frame_01_flow', lane: 'flow', x: F1_X, y: F1_Y, w: F1_W, h: F1_H,
    name: `01 · 会话与蜂群拓扑 · Constellation (${scoped.label} · ${scoped.nodes.length})`,
  }), 2));
  const coreOuter = makeShapeNode({
    key: 'swarm_core_outer', lane: 'flow', type: 'ellipse',
    x: F1_X + F1_W / 2 - 122, y: F1_Y + 26, w: 244, h: 72,
    label: 'Swarm Core\nOrchestrator Hub', scheme: PAL.violet,
    fillStyle: 'cross-hatch', roughness: 1, fontFamily: 1, fontSize: 12.5, strokeWidth: 2,
  });
  generated.push(...oc.stampAll(coreOuter.els, 2));
  generated.push(oc.stamp(makeText({
    key: 'swarm_core_hint', lane: 'flow', x: F1_X + F1_W - 250, y: F1_Y + 46, w: 220, h: 30,
    text: '六边形 = 含子代理/蜂群\n虚线斜纹 = 实时运行中', color: PAL.subtle, fontSize: 11, fontFamily: 1, align: 'right',
  }), 2));

  const cardW = 296; const cardH = 84; const colGap = 32; const rowGap = 24;
  const cardByNodeId = new Map();
  scoped.nodes.forEach((n, idx) => {
    const col = idx % 3; const row = Math.floor(idx / 3);
    const cx = F1_X + 34 + col * (cardW + colGap);
    const cy = F1_Y + 132 + row * (cardH + rowGap);
    const isRun = n.execSpace === 'running';
    const scheme = execScheme(n.execSpace);
    const tag = isRun ? '● RUN' : (n.archived ? 'ARCH' : n.tier || 'S1');
    const c = makeRichCard({
      key: `node:${n.id}`, lane: 'flow', x: cx, y: cy, w: cardW, h: cardH,
      title: shortTitle(n.title, 21),
      meta: `${tag} · ${shortTitle(n.projectName, 10)} · ${n.stepCount || 0}步 · ${n.costTier || 'L'}`,
      scheme, fillStyle: isRun ? 'hachure' : 'solid', roughness: isRun ? 1 : 0, strokeWidth: isRun ? 2.4 : 1.5,
      link: n.deepLink || `conversation://${n.id}`, statusDot: true, hexBadge: Boolean(n.nativeSwarm || n.childCount > 0),
    });
    generated.push(...oc.stampAll(c.els, 2));
    cardByNodeId.set(n.id, c.rect);
    if (row === 0 && (isRun || idx < 3)) {
      generated.push(...oc.stampAll(makeCurvedArrow({
        key: `core_edge:${n.id}`, lane: 'flow', srcEl: coreOuter.node, dstEl: c.rect,
        color: isRun ? PAL.green.stroke : PAL.violet.stroke, strokeWidth: isRun ? 2 : 1.3,
        startArrowhead: 'dot', endArrowhead: 'triangle', label: isRun ? 'live' : (idx === 1 ? 'sync' : ''),
        fromSide: 'bottom', toSide: 'top', curveBias: idx === 1 ? 0 : -10,
      }), 2));
    }
  });
  const scopedSet = new Set(scoped.nodes.map((n) => n.id));
  const flowEdges = (graph?.edges || []).filter((e) => scopedSet.has(e.source) && scopedSet.has(e.target)).slice(0, 12);
  for (const e of flowEdges) {
    const sEl = cardByNodeId.get(e.source); const dEl = cardByNodeId.get(e.target);
    if (sEl && dEl) generated.push(...oc.stampAll(makeCurvedArrow({ key: `edge:${e.id}`, lane: 'flow', srcEl: sEl, dstEl: dEl, color: e.origin === 'manual' ? PAL.blue.stroke : PAL.subtle }), 2));
  }

  // Beat 3: Frame 2 — Spotlight Session Real Mini-Chain + Git Timeline
  const F2_X = F1_X + F1_W + GAP; const F2_Y = 0; const F2_H = F1_H;
  generated.push(oc.stamp(makeFrame({
    key: 'frame_02_progress', lane: 'progress', x: F2_X, y: F2_Y, w: F2_W, h: F2_H,
    name: `02 · 头号活跃会话长链 · ${spotlight.shortId} (${spotlight.totalTurns}轮)`,
  }), 3));
  const recentTurns = spotlight.turns.slice(-4);
  let prevMini = null;
  recentTurns.forEach((t, i) => {
    const ty = F2_Y + 46 + i * 74;
    const mc = makeRichCard({
      key: `spot_t:${t.index}`, lane: 'progress', x: F2_X + 24, y: ty, w: F2_W - 48, h: 56,
      title: `T${t.index} · ${shortTitle(t.userPrompt, 26)}`,
      meta: `${t.stepCount}步 · ${fmtTok(t.inTokens + t.outTokens)} · ${t.writtenFiles?.length ? `✎${t.writtenFiles.length}` : `👁${t.readFiles?.length || 0}`}`,
      scheme: t.errorCount ? PAL.rose : (t.writtenFiles?.length ? PAL.green : PAL.blue),
      fillStyle: t.hasCheckpoint ? 'cross-hatch' : 'solid', shadow: false,
    });
    generated.push(...oc.stampAll(mc.els, 3));
    if (prevMini) generated.push(...oc.stampAll(makeCurvedArrow({ key: `sp_arr:${t.index}`, lane: 'progress', srcEl: prevMini, dstEl: mc.rect, color: PAL.blue.stroke, strokeWidth: 1.4, fromSide: 'bottom', toSide: 'top' }), 3));
    prevMini = mc.rect;
  });

  const gitTopY = F2_Y + 356;
  generated.push(oc.stamp(makeText({ key: 'git_head', lane: 'progress', x: F2_X + 24, y: gitTopY - 4, w: F2_W - 48, h: 18, text: `GIT TIMELINE · 脏工作区 ${ws.gitStatus.length} 项`, color: PAL.blue.stroke, fontSize: 11.5, fontFamily: 3 }), 3));
  const commits = ws.gitCommits.length ? ws.gitCommits : ['(非 Git 目录或暂无提交)'];
  generated.push(oc.stamp(makeLine({ key: 'git_spine', lane: 'progress', x: F2_X + 34, y: gitTopY + 26, points: [[0, 0], [0, Math.max(30, (commits.length - 1) * 38)]], stroke: PAL.blue.stroke, strokeWidth: 2 }), 3));
  commits.slice(0, 5).forEach((c, i) => {
    const cy = gitTopY + 22 + i * 38;
    generated.push(oc.stamp(makeBaseEl({ id: `asc_gd_${shortHash(`gd:${i}`, 8)}`, type: 'ellipse', x: F2_X + 28, y: cy + 2, width: 12, height: 12, strokeColor: PAL.blue.stroke, backgroundColor: i === 0 ? PAL.green.accent : PAL.blue.bg, fillStyle: 'solid', strokeWidth: 1.8, roughness: 0, customData: { managedBy: MANAGED_BY, schemaVer: SCHEMA_VER, key: `gd:${i}`, lane: 'progress', kind: 'status-dot' } }), 3));
    generated.push(oc.stamp(makeText({ key: `gc:${i}`, lane: 'progress', x: F2_X + 50, y: cy, w: F2_W - 76, h: 20, text: c, color: i === 0 ? PAL.ink : PAL.muted, fontSize: 11, fontFamily: 3 }), 3));
  });

  // Beat 4: Frame 3 — Layered Code Architecture
  const F3_X = F2_X + F2_W + GAP; const F3_Y = 0; const F3_H = F1_H;
  generated.push(oc.stamp(makeFrame({ key: 'frame_03_arch', lane: 'arch', x: F3_X, y: F3_Y, w: F3_W, h: F3_H, name: `03 · 代码架构全景 · ${ws.valid ? ws.rootName : 'Domains'}` }), 4));
  const rootShape = makeShapeNode({ key: 'arch_root', lane: 'arch', type: 'diamond', x: F3_X + 18, y: F3_Y + 228, w: 176, h: 116, label: ws.valid ? `${shortTitle(ws.rootName, 11)}\nEntry Hub` : 'Swarm\nRoot Hub', scheme: PAL.violet, fillStyle: 'cross-hatch', roughness: 1, fontFamily: 1, fontSize: 12, strokeWidth: 2 });
  generated.push(...oc.stampAll(rootShape.els, 4));
  const coreColX = F3_X + 228; const metaColX = F3_X + 456;
  generated.push(oc.stamp(makeText({ key: 'arch_col_core', lane: 'arch', x: coreColX, y: F3_Y + 36, w: 198, h: 18, text: 'CORE RUNTIME', color: PAL.violet.stroke, fontSize: 11, fontFamily: 3 }), 4));
  generated.push(oc.stamp(makeText({ key: 'arch_col_meta', lane: 'arch', x: metaColX, y: F3_Y + 36, w: 198, h: 18, text: 'SCRIPTS / DOCS / CFG', color: PAL.cyan.stroke, fontSize: 11, fontFamily: 3 }), 4));
  let firstCoreRect = null;
  (ws.valid ? ws.coreModules : []).forEach((m, i) => {
    const mc = makeRichCard({ key: `core:${safeSlug(m.name, 16)}:${i}`, lane: 'arch', x: coreColX, y: F3_Y + 66 + i * 94, w: 198, h: 68, title: m.name, meta: `${m.fileCount} item · ${shortTitle(m.detail, 18)}`, scheme: PAL.violet, fillStyle: 'hachure', roughness: 1, link: m.url || null });
    generated.push(...oc.stampAll(mc.els, 4));
    if (i === 0) firstCoreRect = mc.rect;
    generated.push(...oc.stampAll(makeCurvedArrow({ key: `ca:${i}`, lane: 'arch', srcEl: rootShape.node, dstEl: mc.rect, color: PAL.violet.stroke, strokeWidth: 1.5, startArrowhead: 'bar', endArrowhead: 'triangle', label: i === 0 ? 'runtime' : '' }), 4));
  });
  (ws.valid ? ws.metaModules : []).forEach((m, i) => {
    const mc = makeRichCard({ key: `meta:${safeSlug(m.name, 16)}:${i}`, lane: 'arch', x: metaColX, y: F3_Y + 66 + i * 80, w: 198, h: 64, title: m.name, meta: `${m.fileCount} item · ${shortTitle(m.detail, 18)}`, scheme: PAL.cyan, fillStyle: 'solid', roughness: 0, link: m.url || null });
    generated.push(...oc.stampAll(mc.els, 4));
    if (firstCoreRect && i < 2) generated.push(...oc.stampAll(makeCurvedArrow({ key: `ma:${i}`, lane: 'arch', srcEl: firstCoreRect, dstEl: mc.rect, color: PAL.cyan.stroke, strokeWidth: 1.3, endArrowhead: 'arrow' }), 4));
  });

  // Beat 5: Frame 4 — Telemetry with Embedded SVG Turn Wave + Tool Mix!
  const ROW2_Y = F1_Y + F1_H + GAP; const F4_H = 290;
  generated.push(oc.stamp(makeFrame({ key: 'frame_04_sessions', lane: 'sessions', x: 0, y: ROW2_Y, w: F1_W, h: F4_H, name: `04 · 实时 Telemetry 与内嵌 SVG 数据图 (${nowStr})` }), 5));
  generated.push(makeSvgImageEntry(files, 'gl_turn_wave', buildTurnTokenAreaSvg(spotlight.telemetry.turnTokenSeries, 480, 175), 480, 175, { lane: 'sessions', x: 24, y: ROW2_Y + 46, beat: 5, drawOrder: 500 }));
  generated.push(makeSvgImageEntry(files, 'gl_tool_mix', buildToolMixBarSvg(spotlight.telemetry.tools, spotlight.telemetry.models, 470, 175), 470, 175, { lane: 'sessions', x: 526, y: ROW2_Y + 46, beat: 5, drawOrder: 501 }));
  // Compact .db-wal status strip under SVG charts
  monitor.sessions.slice(0, 4).forEach((s, i) => {
    const sx = 24 + i * 246;
    generated.push(oc.stamp(makeText({ key: `sstrip:${i}`, lane: 'sessions', x: sx, y: ROW2_Y + 236, w: 236, h: 24, text: `${s.isWal ? '●' : '◆'} ${s.label}  ${s.sizeText.split(' · ')[0]}`, color: s.isWal ? PAL.green.stroke : PAL.blue.stroke, fontSize: 11, fontFamily: 3 }), 5));
  });

  // Beat 6: Frame 5 — Bidirectional Command Inbox
  const F5_X = F1_W + GAP; const F5_W = TOTAL_W - F5_X;
  generated.push(oc.stamp(makeFrame({ key: 'frame_05_inbox', lane: 'inbox', x: F5_X, y: ROW2_Y, w: F5_W, h: F4_H, name: '05 · 双向指令指挥台 -> Antigravity 对话框' }), 6));
  generated.push(...makeInboxSection({ oc, x: F5_X, y: ROW2_Y, w: F5_W, h: F4_H, commandQueue, beat: 6 }));

  return { generated, archetype: 'global_atlas', title: `Swarm Canvas War Room · ${scoped.label}`, scopedNodeCount: scoped.nodes.length, flowEdgeCount: flowEdges.length, moduleCount: ws.coreModules.length + ws.metaModules.length, progressPct: 100, hasTaskMd: spotlight.artifacts.some((a) => a.name === 'task.md'), monitoredSessionCount: monitor.sessions.length };
}

// ---------------------------------------------------------------------------
// Main Entrypoint
// ---------------------------------------------------------------------------

const compiledDocCache = new Map();
const COMPILED_DOC_CACHE_MAX = 8;

function buildCompiledDocKey({ graph, scope, conversationId, projectId, workspaceDir, existingMarkdown, commandQueue }) {
  const graphSig = graph?.etag || `${graph?.syncedAt || ''}:${graph?.nodes?.length || 0}:${graph?.edges?.length || 0}`;
  const swarmSig = typeof swarmReader.getSwarmQuickSignature === 'function' ? swarmReader.getSwarmQuickSignature() : '';
  const wsDir = workspaceDir ? path.resolve(workspaceDir) : '';
  const wsSig = wsDir
    ? [
        statSig(wsDir),
        statSig(path.join(wsDir, '.git', 'HEAD')),
        statSig(path.join(wsDir, '.git', 'logs', 'HEAD')),
        statSig(path.join(wsDir, '.git', 'index')),
      ].join(',')
    : 'nows';
  const existingSig = existingMarkdown ? `${existingMarkdown.length}:${shortHash(existingMarkdown, 12)}` : 'new';
  const cmdSig = Array.isArray(commandQueue) && commandQueue.length
    ? `${commandQueue.length}:${commandQueue.slice(0, 6).map((c) => `${c.commandId}:${c.status}`).join(',')}`
    : '0';
  let convDirMtime = 0;
  try { convDirMtime = fs.statSync(CONVERSATIONS_DIR).mtimeMs; } catch { convDirMtime = 0; }
  return `${scope}|${conversationId}|${projectId}|${wsDir}|${wsSig}|${graphSig}|${swarmSig}|${convDirMtime}|${existingSig}|${cmdSig}`;
}

export function compileExcalidrawDocument({
  graph,
  scope = 'global',
  conversationId = '',
  projectId = '',
  workspaceDir = '',
  existingMarkdown = '',
  commandQueue = [],
}) {
  const cacheKey = buildCompiledDocKey({ graph, scope, conversationId, projectId, workspaceDir, existingMarkdown, commandQueue });
  const cachedHit = compiledDocCache.get(cacheKey);
  if (cachedHit) {
    compiledDocCache.delete(cacheKey);
    compiledDocCache.set(cacheKey, cachedHit);
    return cachedHit;
  }

  let parsedExisting = null;
  if (existingMarkdown) {
    const parsed = parseExistingExcalidrawMarkdown(existingMarkdown);
    if (!parsed.ok) return { ok: false, error: parsed.reason };
    parsedExisting = parsed.doc;
  }

  const scoped = pickScopedNodes(graph, scope, conversationId, projectId);
  const ws = readWorkspaceSnapshot(workspaceDir);
  const monitor = readSessionFileMonitors();
  const oc = createOrderCtx();
  const files = { ...(parsedExisting?.files || {}) };

  let built;
  let warRoomSwarm = null;
  if (scope === 'conversation') {
    const targetId = findBestStoryConversation(graph, scoped.focusNode?.id || conversationId, workspaceDir);
    const session = analyzeSession(targetId, { graph, maxTurns: 12 });
    warRoomSwarm = resolveNativeSwarmWarRoom({ scope: 'conversation', targetId, graph });
    built = compileSessionStoryboard({ oc, files, session, ws, commandQueue, warRoomSwarm });
  } else {
    const spotlightId = findBestStoryConversation(graph, conversationId, workspaceDir);
    const spotlight = analyzeSession(spotlightId, { graph, maxTurns: 8 });
    warRoomSwarm = resolveNativeSwarmWarRoom({ scope, targetId: spotlightId, graph });
    built = compileGlobalAtlas({ oc, files, graph, scoped, ws, monitor, spotlight, commandQueue, warRoomSwarm });
  }

  const existingEls = parsedExisting?.elements || [];
  const merged = mergeElementsNonDestructively(existingEls, built.generated);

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
    files,
  };

  const fileName = buildOutputFileName(scope, scoped.label, scoped.seed);
  const compiledResult = {
    ok: true,
    fileName,
    title: built.title,
    archetype: built.archetype,
    doc,
    markdown: serializeExcalidrawMarkdown(doc, built.title),
    rawJson: JSON.stringify(doc, null, 2),
    stats: {
      ...merged.stats,
      archetype: built.archetype,
      scopedNodeCount: built.scopedNodeCount,
      flowEdgeCount: built.flowEdgeCount,
      progressPct: built.progressPct,
      hasTaskMd: built.hasTaskMd,
      gitCommitCount: ws.gitCommits.length,
      gitDirtyCount: ws.gitStatus.length,
      moduleCount: built.moduleCount,
      monitoredSessionCount: built.monitoredSessionCount,
      hasNativeSwarmWarRoom: Boolean(warRoomSwarm),
      swarmAttentionCount: warRoomSwarm?.attentionCount || 0,
    },
  };
  compiledDocCache.delete(cacheKey);
  compiledDocCache.set(cacheKey, compiledResult);
  if (compiledDocCache.size > COMPILED_DOC_CACHE_MAX) {
    const oldest = compiledDocCache.keys().next().value;
    if (oldest !== undefined) compiledDocCache.delete(oldest);
  }
  return compiledResult;
}
