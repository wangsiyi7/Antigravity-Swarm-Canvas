import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as swarmReader from './swarm-reader.mjs';
import { loadCanvasConfig, DEFAULT_TIERS, DEFAULT_DOMAINS, DEFAULT_KEYWORDS } from './config-loader.mjs';

const __engineDir = path.dirname(fileURLToPath(import.meta.url));
export const BRIDGE_SCRIPT_PATH = path.resolve(__engineDir, 'ls-bridge.mjs');
const ACTIVE_CONFIG = loadCanvasConfig();

const execFileAsync = promisify(execFile);

const HOME = os.homedir();
const AG_DIR = path.join(HOME, '.gemini', 'antigravity');
const PROJECTS_DIR = path.join(HOME, '.gemini', 'config', 'projects');
const ANNOTATIONS_DIR = path.join(AG_DIR, 'annotations');
const SUMMARIES_DB_PATH = path.join(AG_DIR, 'conversation_summaries.db');
const CONVERSATIONS_DIR = path.join(AG_DIR, 'conversations');
const BRAIN_DIR = path.join(AG_DIR, 'brain');
const LEDGER_SYNC_META_PATH = path.join(AG_DIR, 'ag_ledger_sync_meta.json');
const LEDGER_EDGE_LOG_PATH = path.join(AG_DIR, 'ag_ledger_edge_snapshots.jsonl');

const LIVE_INDEX_PATH = ACTIVE_CONFIG.paths.liveIndexPath || '';
const CATALOG_FALLBACK_PATH = ACTIVE_CONFIG.paths.catalogFallbackPath || '';
const SIDEBAR_BACKUP_PATH = ACTIVE_CONFIG.paths.sidebarBackupPath || path.join(AG_DIR, 'swarm_canvas_sidebar_snapshot.json');

export const TIERS = ACTIVE_CONFIG.tiers || DEFAULT_TIERS;
export const DOMAINS = ACTIVE_CONFIG.domains || DEFAULT_DOMAINS;

export const EDGE_TYPES = [
  { key: 'feeds_context', label: '上下文引用', color: '#38bdf8', dash: '' },
  { key: 'spawns', label: '派生产出', color: '#34d399', dash: '' },
  { key: 'depends_on', label: '前置依赖', color: '#fbbf24', dash: '6 4' },
  { key: 'a2a_route', label: '蜂群路由', color: '#a78bfa', dash: '4 3' },
  { key: 'parent_child', label: '父子血缘', color: '#2dd4bf', dash: '' },
  { key: 'uuid_ref', label: '显式引用', color: '#60a5fa', dash: '5 3' },
  { key: 'semantic_ref', label: '语义关联', color: '#64748b', dash: '3 5' },
];

const VALID_LAYOUT_MODES = new Set(['project_zones', 'domain_zones', 'tier_lanes', 'a2a_topology', 'exec_space', 'hive_cells', 'mentions_graph']);
const VALID_SKY_SKINS = new Set(['nebulapkm_void', 'obsidian_nebula', 'aurora_jade', 'solar_amber', 'pulsar_violet']);
const VALID_SKY_FLOWS = new Set(['calm', 'normal', 'meteor', 'off']);
const VALID_STAR_INTENSITIES = new Set(['subtle', 'rich', 'cinematic']);
const VALID_GALAXY_MODES = new Set(['spiral', 'horizon', 'deepfield']);
const VALID_NOTE_COLORS = new Set(['amber', 'sky', 'mint', 'violet', 'slate']);
const TIER_MAP = new Map(TIERS.map((t) => [t.key, t]));
const DOMAIN_MAP = new Map(DOMAINS.map((d) => [d.key, d]));
const DOMAIN_SHORT_MAP = new Map(DOMAINS.map((d) => [d.short, d]));
const VALID_TIER_KEYS = new Set(TIERS.map((t) => t.key));
const VALID_DOMAIN_KEYS = new Set(DOMAINS.map((d) => d.key));
const MANUAL_EDGE_TYPES = new Set(['feeds_context', 'spawns', 'depends_on', 'a2a_route']);

const OLD_CAT_TO_DOMAIN = {
  影视: '影视创作',
  知识: '知识飞轮',
  桥接: '跨云桥接',
  生态: '平台治理',
  可视: '商业与可视',
  架构: '架构与逆向',
  排障: '排障与整理',
};

const KNOWN_REPOS = ACTIVE_CONFIG.knownKeywords || DEFAULT_KEYWORDS;

const DEFAULT_CANVAS_STATE = {
  version: 2,
  nodePositions: {},
  zonePositions: {},
  collapsedZones: {},
  zoneOverrides: {},
  manualEdges: [],
  suppressedAutoEdges: [],
  nodeOverrides: {},
  layoutMode: 'project_zones',
  skySkin: 'nebulapkm_void',
  skyFlow: 'normal',
  starIntensity: 'rich',
  galaxyMode: 'spiral',
  followHostLight: false,
  heatmapMode: false,
  stickyNotes: [],
  stewardRuns: [],
  cachedQuota: null,
  sidebarHideSnapshot: null,
  updatedAt: null,
};

const AUTO_EDGE_TTL_MS = 60 * 1000;
const TRANSCRIPT_TAIL_MAX_BYTES = 96 * 1024;
const ARTIFACT_FILE_RE = /\.(md|html|json|png|jpg|jpeg|svg|pdf|csv)$/i;
let autoEdgeCache = { builtAt: 0, nodeHash: '', edges: [] };

let lastBuiltGraphCache = {
  storePath: '',
  etag: '',
  graph: null,
  byId: new Map(),
  builtAt: 0,
};

export function invalidateGraphCache() {
  lastBuiltGraphCache = {
    storePath: '',
    etag: '',
    graph: null,
    byId: new Map(),
    builtAt: 0,
  };
}

function getDirMtime(dirPath) {
  try {
    return fs.statSync(dirPath).mtimeMs;
  } catch {
    return 0;
  }
}

function statSignature(filePath) {
  try {
    const st = fs.statSync(filePath);
    return `${st.ino}:${st.mtimeMs}:${st.size}`;
  } catch {
    return '';
  }
}

function safeReadJson(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8' });
  fs.renameSync(tmpPath, filePath);
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_CANVAS_STATE);
  const manualEdges = Array.isArray(raw.manualEdges)
    ? raw.manualEdges
      .filter((e) => e && typeof e.source === 'string' && typeof e.target === 'string' && e.source !== e.target)
      .map((e) => ({
        id: typeof e.id === 'string' && e.id.trim() ? e.id.trim() : `m_${e.source.slice(0, 8)}_${e.target.slice(0, 8)}_${e.type || 'feeds_context'}`,
        source: e.source.trim(),
        target: e.target.trim(),
        type: MANUAL_EDGE_TYPES.has(e.type) ? e.type : 'feeds_context',
        label: typeof e.label === 'string' ? e.label.trim().slice(0, 80) : '',
        origin: 'manual',
        createdAt: typeof e.createdAt === 'string' ? e.createdAt : new Date().toISOString(),
      }))
    : [];
  const suppressedAutoEdges = Array.isArray(raw.suppressedAutoEdges)
    ? Array.from(new Set(raw.suppressedAutoEdges.filter((x) => typeof x === 'string' && x.trim())))
    : [];
  const stewardRuns = Array.isArray(raw.stewardRuns)
    ? raw.stewardRuns
      .filter((r) => r && typeof r.conversationId === 'string')
      .slice(0, 15)
    : [];
  const stickyNotes = Array.isArray(raw.stickyNotes)
    ? raw.stickyNotes
      .filter((n) => n && typeof n.id === 'string' && n.id.trim() && Number.isFinite(Number(n.x)) && Number.isFinite(Number(n.y)))
      .slice(0, 60)
      .map((n) => ({
        id: n.id.trim(),
        x: Math.round(Number(n.x)),
        y: Math.round(Number(n.y)),
        w: Number.isFinite(Number(n.w)) ? Math.max(160, Math.min(420, Math.round(Number(n.w)))) : 210,
        h: Number.isFinite(Number(n.h)) ? Math.max(110, Math.min(360, Math.round(Number(n.h)))) : 148,
        text: typeof n.text === 'string' ? n.text.slice(0, 600) : '',
        color: VALID_NOTE_COLORS.has(n.color) ? n.color : 'amber',
        createdAt: typeof n.createdAt === 'string' ? n.createdAt : new Date().toISOString(),
        updatedAt: typeof n.updatedAt === 'string' ? n.updatedAt : new Date().toISOString(),
      }))
    : [];
  return {
    version: 2,
    nodePositions: raw.nodePositions && typeof raw.nodePositions === 'object' && !Array.isArray(raw.nodePositions) ? raw.nodePositions : {},
    zonePositions: raw.zonePositions && typeof raw.zonePositions === 'object' && !Array.isArray(raw.zonePositions) ? raw.zonePositions : {},
    collapsedZones: raw.collapsedZones && typeof raw.collapsedZones === 'object' && !Array.isArray(raw.collapsedZones) ? raw.collapsedZones : {},
    zoneOverrides: raw.zoneOverrides && typeof raw.zoneOverrides === 'object' && !Array.isArray(raw.zoneOverrides) ? raw.zoneOverrides : {},
    manualEdges,
    suppressedAutoEdges,
    nodeOverrides: raw.nodeOverrides && typeof raw.nodeOverrides === 'object' && !Array.isArray(raw.nodeOverrides) ? raw.nodeOverrides : {},
    layoutMode: VALID_LAYOUT_MODES.has(raw.layoutMode) ? raw.layoutMode : 'project_zones',
    skySkin: VALID_SKY_SKINS.has(raw.skySkin) ? raw.skySkin : 'nebulapkm_void',
    skyFlow: VALID_SKY_FLOWS.has(raw.skyFlow) ? raw.skyFlow : 'normal',
    starIntensity: VALID_STAR_INTENSITIES.has(raw.starIntensity) ? raw.starIntensity : 'rich',
    galaxyMode: VALID_GALAXY_MODES.has(raw.galaxyMode) ? raw.galaxyMode : 'spiral',
    followHostLight: Boolean(raw.followHostLight),
    heatmapMode: Boolean(raw.heatmapMode),
    stickyNotes,
    stewardRuns,
    cachedQuota: raw.cachedQuota && typeof raw.cachedQuota === 'object' ? raw.cachedQuota : null,
    sidebarHideSnapshot: raw.sidebarHideSnapshot && typeof raw.sidebarHideSnapshot === 'object' ? raw.sidebarHideSnapshot : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  };
}

export function createStateStore(dataDir) {
  const statePath = path.join(dataDir, 'canvas_state.json');
  const stateCache = { mtimeMs: -1, size: -1, gen: 0, data: null };
  return {
    dataDir,
    statePath,
    load() {
      let st = null;
      try { st = fs.statSync(statePath); } catch { st = null; }
      const mtimeMs = st ? st.mtimeMs : -2;
      const size = st ? st.size : 0;
      if (stateCache.data && stateCache.mtimeMs === mtimeMs && stateCache.size === size) {
        return structuredClone(stateCache.data);
      }
      const data = normalizeState(st ? safeReadJson(statePath) : null);
      stateCache.mtimeMs = mtimeMs;
      stateCache.size = size;
      stateCache.data = data;
      return structuredClone(data);
    },
    save(state) {
      const next = normalizeState({ ...state, updatedAt: new Date().toISOString() });
      atomicWriteJson(statePath, next);
      stateCache.gen += 1;
      try {
        const st = fs.statSync(statePath);
        stateCache.mtimeMs = st.mtimeMs;
        stateCache.size = st.size;
      } catch {
        stateCache.mtimeMs = -1;
        stateCache.size = -1;
      }
      stateCache.data = structuredClone(next);
      invalidateGraphCache();
      return next;
    },
    getSignature() {
      let mtimeMs = 0;
      let size = 0;
      try {
        const st = fs.statSync(statePath);
        mtimeMs = st.mtimeMs;
        size = st.size;
      } catch {
        mtimeMs = 0;
        size = 0;
      }
      return `${statePath}:${mtimeMs}:${size}:${stateCache.gen}`;
    },
  };
}

export function getLsConfig() {
  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr) return null;
  let baseUrl = addr.startsWith('http://') || addr.startsWith('https://') ? addr : `http://${addr}`;
  baseUrl = baseUrl.replace('//localhost:', '//127.0.0.1:').replace('//localhost/', '//127.0.0.1/').replace(/\/+$/, '');
  return { baseUrl, csrf: csrf || '' };
}

async function callLsRpc(method, body, timeoutMs = 4500) {
  const cfg = getLsConfig();
  if (!cfg) return { ok: false, error: 'ANTIGRAVITY_LS_ADDRESS not set' };
  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
  };
  if (cfg.csrf) headers['x-antigravity-csrf-token'] = cfg.csrf;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const resp = await fetch(`${cfg.baseUrl}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return { ok: false, status: resp.status, error: `LS HTTP ${resp.status}: ${txt.slice(0, 180)}` };
    }
    const text = await resp.text();
    if (!text.trim().startsWith('{')) {
      return { ok: false, error: 'LS returned non-JSON response' };
    }
    return { ok: true, data: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: err?.name === 'AbortError' ? `LS timeout (${timeoutMs}ms)` : (err?.message || String(err)) };
  } finally {
    clearTimeout(timer);
  }
}

const lsCache = {
  ok: false,
  conversations: [],
  updatedAt: 0,
  failUntil: 0,
  epoch: 0,
  error: '',
  inflight: null,
};

async function doFetchLs(timeoutMs = 7000) {
  const all = [];
  let pageToken;
  for (let page = 0; page < 15; page++) {
    const body = { pageSize: 100, includeArchived: true };
    if (pageToken) body.pageToken = pageToken;
    const res = await callLsRpc('ListConversations', body, timeoutMs);
    if (!res.ok) {
      const now = Date.now();
      lsCache.failUntil = now + 25000;
      lsCache.error = res.error || 'LS request failed';
      if (!lsCache.conversations.length || (now - lsCache.updatedAt) > 60000) {
        lsCache.ok = false;
      }
      return { ok: false, conversations: [], error: lsCache.error };
    }
    if (Array.isArray(res.data?.conversations)) all.push(...res.data.conversations);
    if (!res.data?.nextPageToken) break;
    pageToken = res.data.nextPageToken;
  }
  lsCache.ok = true;
  lsCache.conversations = all;
  lsCache.updatedAt = Date.now();
  lsCache.failUntil = 0;
  lsCache.error = '';
  lsCache.epoch += 1;
  invalidateGraphCache();
  return { ok: true, conversations: all };
}

function triggerBackgroundLsRefreshIfStale() {
  if (!getLsConfig()) return;
  const now = Date.now();
  if (lsCache.inflight || now < lsCache.failUntil) return;
  if (lsCache.updatedAt === 0 || (now - lsCache.updatedAt) >= 15000) {
    lsCache.inflight = doFetchLs(7000).finally(() => { lsCache.inflight = null; });
  }
}

export async function fetchLsConversations({ forceRefresh = false } = {}) {
  if (!getLsConfig()) {
    return { ok: false, conversations: [], error: 'ANTIGRAVITY_LS_ADDRESS not set' };
  }
  if (forceRefresh === true) {
    return doFetchLs(9000);
  }
  const now = Date.now();
  if (lsCache.ok && lsCache.conversations.length > 0) {
    if (now - lsCache.updatedAt < 15000) {
      return { ok: true, conversations: lsCache.conversations, cached: true };
    }
    if (!lsCache.inflight && now >= lsCache.failUntil) {
      lsCache.inflight = doFetchLs(7000).finally(() => { lsCache.inflight = null; });
    }
    return { ok: true, conversations: lsCache.conversations, stale: true };
  }
  if (lsCache.ok && lsCache.updatedAt > 0 && (now - lsCache.updatedAt) < 15000) {
    return { ok: true, conversations: lsCache.conversations, cached: true };
  }
  if (now < lsCache.failUntil) {
    return { ok: false, conversations: [], error: lsCache.error || 'LS cooldown' };
  }
  const p = lsCache.inflight || (lsCache.inflight = doFetchLs(7000).finally(() => { lsCache.inflight = null; }));
  if (fs.existsSync(SUMMARIES_DB_PATH)) {
    let t;
    const race = Promise.race([
      p,
      new Promise((r) => {
        t = setTimeout(() => r({ ok: false, conversations: [], error: 'LS cold SWR warming' }), 200);
        t.unref?.();
      }),
    ]);
    const res = await race;
    clearTimeout(t);
    return res;
  }
  return p;
}

let projectsMetaCache = { dirMtime: -1, map: new Map() };

export function readProjectsMeta() {
  const dirMtime = getDirMtime(PROJECTS_DIR);
  if (dirMtime === projectsMetaCache.dirMtime) {
    return projectsMetaCache.map;
  }
  const map = new Map();
  if (dirMtime > 0) {
    try {
      for (const file of fs.readdirSync(PROJECTS_DIR)) {
        if (!file.endsWith('.json')) continue;
        const obj = safeReadJson(path.join(PROJECTS_DIR, file));
        if (!obj || !obj.id) continue;
        map.set(obj.id, {
          id: obj.id,
          name: obj.name || obj.displayName || obj.id.slice(0, 8),
          sidecar: Boolean(obj.sidecar || /^(android-cli-plugin|structural-biology|scientific-literature|swarm\/)/.test(String(obj.name || ''))),
          isSystem: obj.id === 'outside-of-project' || obj.id === 'default-cli-project',
        });
      }
    } catch {
      // ignore
    }
  }
  projectsMetaCache = { dirMtime, map };
  return map;
}

let annotationsCache = { dirMtime: -1, fileMeta: new Map(), map: new Map() };

function readAnnotationsMap() {
  const dirMtime = getDirMtime(ANNOTATIONS_DIR);
  if (dirMtime === annotationsCache.dirMtime) {
    return annotationsCache.map;
  }
  const nextMap = new Map();
  const nextFileMeta = new Map();
  if (dirMtime > 0) {
    try {
      for (const file of fs.readdirSync(ANNOTATIONS_DIR)) {
        if (!file.endsWith('.pbtxt')) continue;
        const id = file.slice(0, -'.pbtxt'.length);
        const fp = path.join(ANNOTATIONS_DIR, file);
        try {
          const st = fs.statSync(fp);
          const prev = annotationsCache.fileMeta.get(file);
          if (prev && prev.mtimeMs === st.mtimeMs) {
            nextFileMeta.set(file, prev);
            if (prev.iso) nextMap.set(id, prev.iso);
            continue;
          }
          const content = fs.readFileSync(fp, 'utf8');
          const secMatch = content.match(/seconds:\s*(\d+)/);
          const iso = secMatch ? new Date(Number(secMatch[1]) * 1000).toISOString() : '';
          nextFileMeta.set(file, { mtimeMs: st.mtimeMs, iso });
          if (iso) nextMap.set(id, iso);
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }
  annotationsCache = { dirMtime, fileMeta: nextFileMeta, map: nextMap };
  return nextMap;
}

let catalogFallbackCache = { fp: '', mtimeMs: -1, size: -1, result: null };

function readCatalogFallback() {
  for (const fp of [LIVE_INDEX_PATH, CATALOG_FALLBACK_PATH]) {
    if (!fp) continue;
    let st = null;
    try { st = fs.statSync(fp); } catch { st = null; }
    if (!st) continue;
    if (catalogFallbackCache.fp === fp && catalogFallbackCache.mtimeMs === st.mtimeMs && catalogFallbackCache.size === st.size) {
      return catalogFallbackCache.result;
    }
    const data = safeReadJson(fp);
    if (!data) continue;
    const items = Array.isArray(data)
      ? data
      : Array.isArray(data.sessions)
        ? data.sessions
        : Array.isArray(data.conversations)
          ? data.conversations
          : [];
    if (!items.length) continue;
    const byId = new Map();
    for (const item of items) {
      const id = item.id || item.conversationId;
      if (id) byId.set(id, item);
    }
    const result = { path: fp, items, byId };
    catalogFallbackCache = { fp, mtimeMs: st.mtimeMs, size: st.size, result };
    return result;
  }
  return null;
}

let sqliteModulePromise = null;
let sharedSummariesDb = null;
let sharedSummariesDbIno = -1;
let stmtAllSummaries = null;
let stmtFtsOne = null;
let stmtFtsBulk = null;
let stmtChildByParent = null;
let stmtFtsDetail = null;
let sqlGraphCache = { sig: '', data: null };
const ftsEntryCache = new Map();

function closeSharedSummariesDb() {
  try { sharedSummariesDb?.close(); } catch { /* ignore */ }
  sharedSummariesDb = null;
  sharedSummariesDbIno = -1;
  stmtAllSummaries = null;
  stmtFtsOne = null;
  stmtFtsBulk = null;
  stmtChildByParent = null;
  stmtFtsDetail = null;
}

function getDbSignature() {
  const mainSig = statSignature(SUMMARIES_DB_PATH);
  if (!mainSig) return '';
  const walSig = statSignature(`${SUMMARIES_DB_PATH}-wal`);
  return `${mainSig}|${walSig}`;
}

async function getSharedSummariesDb() {
  let st = null;
  try { st = fs.statSync(SUMMARIES_DB_PATH); } catch { st = null; }
  if (!st) {
    closeSharedSummariesDb();
    return null;
  }
  if (sharedSummariesDb && sharedSummariesDbIno === st.ino) {
    return sharedSummariesDb;
  }
  closeSharedSummariesDb();
  if (!sqliteModulePromise) sqliteModulePromise = import('node:sqlite');
  const sqlite = await sqliteModulePromise;
  const db = new sqlite.DatabaseSync(SUMMARIES_DB_PATH, { readOnly: true });
  sharedSummariesDb = db;
  sharedSummariesDbIno = st.ino;
  stmtAllSummaries = db.prepare(`
    SELECT conversation_id, title, preview, project_id, last_modified_time,
           step_count, nesting_depth, status, parent_conversation_id, group_id, not_fully_idle
    FROM conversation_summaries
  `);
  stmtChildByParent = db.prepare(`
    SELECT conversation_id, title, preview, agent_name, step_count, last_modified_time, status
    FROM conversation_summaries
    WHERE parent_conversation_id = ?
    ORDER BY last_modified_time DESC
    LIMIT 24
  `);
  try {
    stmtFtsOne = db.prepare(`
      SELECT title, project,
             substr(user_body, 1, 1400) AS u_head,
             substr(agent_body, 1, 1800) AS a_head
      FROM conversations_fts
      WHERE conversation_id = ?
      ORDER BY chunk_index ASC
      LIMIT 3
    `);
    stmtFtsBulk = db.prepare(`
      SELECT conversation_id, title, project,
             substr(user_body, 1, 1400) AS u_head,
             substr(agent_body, 1, 1800) AS a_head
      FROM conversations_fts
      ORDER BY conversation_id, chunk_index ASC
    `);
    stmtFtsDetail = db.prepare(`
      SELECT chunk_index, substr(user_body, 1, 700) AS u, substr(agent_body, 1, 900) AS a
      FROM conversations_fts
      WHERE conversation_id = ?
      ORDER BY chunk_index ASC
      LIMIT 6
    `);
  } catch {
    stmtFtsOne = null;
    stmtFtsBulk = null;
    stmtFtsDetail = null;
  }
  return sharedSummariesDb;
}

async function readSqliteGraphData() {
  const sig = getDbSignature();
  if (sig && sig === sqlGraphCache.sig && sqlGraphCache.data) {
    return sqlGraphCache.data;
  }
  const emptyOut = {
    ok: false,
    dbTotal: 0,
    dbTopLevel: 0,
    rows: new Map(),
    childCountByParent: new Map(),
    parentById: new Map(),
    ftsByConv: new Map(),
  };
  if (!sig) {
    closeSharedSummariesDb();
    sqlGraphCache = { sig: '', data: null };
    return emptyOut;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = await getSharedSummariesDb();
      if (!db || !stmtAllSummaries) return emptyOut;
      const rows = stmtAllSummaries.all();
      const out = {
        ok: true,
        dbTotal: rows.length,
        dbTopLevel: 0,
        rows: new Map(),
        childCountByParent: new Map(),
        parentById: new Map(),
        ftsByConv: new Map(),
      };
      const activeTopIds = new Set();
      const dirtyTopModTimes = new Map();

      for (const r of rows) {
        const id = r.conversation_id;
        if (r.parent_conversation_id) {
          out.parentById.set(id, r.parent_conversation_id);
          out.childCountByParent.set(
            r.parent_conversation_id,
            (out.childCountByParent.get(r.parent_conversation_id) || 0) + 1
          );
        }
        if (Number(r.nesting_depth || 0) === 0) {
          out.dbTopLevel += 1;
          activeTopIds.add(id);
          const modTime = String(r.last_modified_time || '');
          out.rows.set(id, {
            id,
            title: r.title || '',
            preview: r.preview || '',
            projectId: r.project_id || '',
            lastModifiedTime: modTime,
            stepCount: Number(r.step_count || 0),
            status: r.status || '',
            parentConversationId: r.parent_conversation_id || '',
            groupId: r.group_id || '',
            notFullyIdle: Boolean(r.not_fully_idle),
          });
          const cachedFts = ftsEntryCache.get(id);
          if (cachedFts && cachedFts.modTime === modTime) {
            if (cachedFts.data) out.ftsByConv.set(id, cachedFts.data);
          } else {
            dirtyTopModTimes.set(id, modTime);
          }
        }
      }

      if (dirtyTopModTimes.size > 3 && stmtFtsBulk) {
        const bulkAgg = new Map();
        for (const fr of stmtFtsBulk.all()) {
          const cid = fr.conversation_id;
          if (!dirtyTopModTimes.has(cid)) continue;
          const prev = bulkAgg.get(cid);
          if (!prev) {
            bulkAgg.set(cid, {
              title: fr.title || '',
              project: fr.project || '',
              uHead: fr.u_head || '',
              aHead: fr.a_head || '',
              chunks: 1,
            });
          } else if (prev.chunks < 3) {
            prev.uHead = `${prev.uHead}\n${(fr.u_head || '').slice(0, 600)}`.slice(0, 2600);
            prev.aHead = `${prev.aHead}\n${(fr.a_head || '').slice(0, 700)}`.slice(0, 3200);
            prev.chunks += 1;
          }
        }
        for (const [cid, modTime] of dirtyTopModTimes.entries()) {
          const agg = bulkAgg.get(cid) || null;
          ftsEntryCache.set(cid, { modTime, data: agg });
          if (agg) out.ftsByConv.set(cid, agg);
        }
      } else if (dirtyTopModTimes.size > 0 && stmtFtsOne) {
        for (const [cid, modTime] of dirtyTopModTimes.entries()) {
          const ftsRows = stmtFtsOne.all(cid);
          let agg = null;
          for (const fr of ftsRows) {
            if (!agg) {
              agg = {
                title: fr.title || '',
                project: fr.project || '',
                uHead: fr.u_head || '',
                aHead: fr.a_head || '',
                chunks: 1,
              };
            } else if (agg.chunks < 3) {
              agg.uHead = `${agg.uHead}\n${(fr.u_head || '').slice(0, 600)}`.slice(0, 2600);
              agg.aHead = `${agg.aHead}\n${(fr.a_head || '').slice(0, 700)}`.slice(0, 3200);
              agg.chunks += 1;
            }
          }
          ftsEntryCache.set(cid, { modTime, data: agg });
          if (agg) out.ftsByConv.set(cid, agg);
        }
      }

      if (ftsEntryCache.size > activeTopIds.size + 64) {
        for (const key of ftsEntryCache.keys()) {
          if (!activeTopIds.has(key)) ftsEntryCache.delete(key);
        }
      }

      sqlGraphCache = { sig, data: out };
      return out;
    } catch {
      closeSharedSummariesDb();
      if (attempt === 1) return emptyOut;
    }
  }
  return emptyOut;
}

const diskCache = {
  convDirMtime: -1,
  brainDirMtime: -1,
  checkedAt: 0,
  stats: { conversationFiles: 0, totalDiskMB: 0, brainDirs: 0 },
  sizeKBById: new Map(),
};

function readDiskStats() {
  const now = Date.now();
  const convDirMtime = getDirMtime(CONVERSATIONS_DIR);
  const brainDirMtime = getDirMtime(BRAIN_DIR);
  const convNeedsScan =
    convDirMtime !== diskCache.convDirMtime ||
    (now - diskCache.checkedAt) > 10000;
  const brainNeedsScan =
    brainDirMtime !== diskCache.brainDirMtime ||
    (now - diskCache.checkedAt) > 10000;

  if (!convNeedsScan && !brainNeedsScan) {
    return diskCache.stats;
  }

  if (convNeedsScan) {
    let conversationFiles = 0;
    let totalBytes = 0;
    const sizeKBById = new Map();
    if (convDirMtime > 0) {
      try {
        for (const n of fs.readdirSync(CONVERSATIONS_DIR)) {
          const m = n.match(/\.(db|pb|json|jsonl)$/i);
          if (!m) continue;
          conversationFiles += 1;
          try {
            const sz = fs.statSync(path.join(CONVERSATIONS_DIR, n)).size;
            totalBytes += sz;
            const id = n.slice(0, -m[0].length);
            const kb = Math.round(sz / 1024);
            const prev = sizeKBById.get(id) || 0;
            if (kb >= prev) sizeKBById.set(id, kb);
          } catch { /* ignore */ }
        }
      } catch { /* ignore */ }
    }
    diskCache.convDirMtime = convDirMtime;
    diskCache.sizeKBById = sizeKBById;
    diskCache.stats.conversationFiles = conversationFiles;
    diskCache.stats.totalDiskMB = Number((totalBytes / 1048576).toFixed(2));
  }

  if (brainNeedsScan) {
    let brainDirs = 0;
    if (brainDirMtime > 0) {
      try {
        brainDirs = fs.readdirSync(BRAIN_DIR).length;
      } catch { /* ignore */ }
    }
    diskCache.brainDirMtime = brainDirMtime;
    diskCache.stats.brainDirs = brainDirs;
  }

  diskCache.checkedAt = now;
  return diskCache.stats;
}

function getConversationFileSizeKB(conversationId) {
  if (diskCache.checkedAt === 0) readDiskStats();
  return diskCache.sizeKBById.get(conversationId) || 0;
}

const artifactCountCache = new Map();

function countArtifacts(conversationId) {
  const now = Date.now();
  const cached = artifactCountCache.get(conversationId);
  if (cached && (now - cached.checkedAt) < 15000) {
    return cached.count;
  }
  const dir = path.join(BRAIN_DIR, conversationId);
  const brainMtimeMs = getDirMtime(dir);
  if (cached && cached.brainMtimeMs === brainMtimeMs) {
    cached.checkedAt = now;
    return cached.count;
  }
  let count = 0;
  if (brainMtimeMs > 0) {
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        if (ARTIFACT_FILE_RE.test(ent.name)) count += 1;
      }
    } catch {
      count = 0;
    }
  }
  artifactCountCache.set(conversationId, { brainMtimeMs, count, checkedAt: now });
  return count;
}

function readCachedLiveWatermark(state) {
  if (state?.cachedQuota?.capturedAt) return state.cachedQuota;
  try {
    if (fs.existsSync(LEDGER_EDGE_LOG_PATH)) {
      const lines = fs.readFileSync(LEDGER_EDGE_LOG_PATH, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      if (lines.length) {
        const last = JSON.parse(lines[lines.length - 1]);
        return {
          source: 'ag-family-quota-ledger',
          capturedAt: last.ts || last.capturedAt || last.timestamp || new Date().toISOString(),
          summary: last.summary || (last.pools ? Object.entries(last.pools).map(([k, v]) => `${k}: ${v?.remainingPct ?? v?.remaining ?? '-'}%`).join(' · ') : '已读取账本最新边界快照'),
          pools: last.pools || null,
          raw: null,
        };
      }
    }
  } catch { /* ignore */ }
  const meta = safeReadJson(LEDGER_SYNC_META_PATH);
  if (meta) {
    return {
      source: 'ag_ledger_sync_meta',
      capturedAt: meta.last_sync_at || meta.syncedAt || meta.updatedAt || null,
      summary: meta.last_summary || '家庭组配额账本已连接（点右上角实时刷新）',
      pools: meta.pools || null,
      raw: null,
    };
  }
  return null;
}

function parseUsageOutput(text) {
  const clean = String(text || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  const pools = [];
  const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const pctMatch = line.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
    if (pctMatch) {
      pools.push({ label: line.slice(0, 68), pct: Number(pctMatch[1]) });
    }
  }
  return {
    source: 'agy-usage-cli',
    capturedAt: new Date().toISOString(),
    summary: pools.length
      ? pools.slice(0, 3).map((p) => p.label).join(' · ')
      : (clean.slice(0, 140) || '已执行 /usage 探测'),
    pools: pools.slice(0, 8),
    raw: clean.slice(0, 1200),
  };
}

export async function refreshQuotaWatermark(store) {
  const agyCandidates = [
    path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
    'agy',
  ];
  let lastErr = '';
  for (const bin of agyCandidates) {
    if (!bin || (bin.includes('\\') && !fs.existsSync(bin))) continue;
    try {
      const { stdout, stderr } = await execFileAsync(bin, ['-p', '/usage'], {
        timeout: 18000,
        windowsHide: true,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, PYTHONUTF8: '1' },
      });
      const combined = `${stdout || ''}\n${stderr || ''}`.trim();
      if (combined) {
        const watermark = parseUsageOutput(combined);
        const state = store.load();
        state.cachedQuota = watermark;
        store.save(state);
        return { ok: true, watermark };
      }
    } catch (err) {
      lastErr = err?.message || String(err);
    }
  }
  const fallback = readCachedLiveWatermark(store.load());
  return {
    ok: true,
    liveFailed: true,
    error: lastErr || '未检测到可用的 agy CLI',
    watermark: fallback || {
      source: 'local-estimate',
      capturedAt: new Date().toISOString(),
      summary: '离线模式：展示本地物理步数与轨迹体积估算',
      pools: [],
    },
  };
}

function normalizeTimestamp(ts) {
  if (!ts) return '';
  const d = new Date(String(ts).replace(' ', 'T'));
  if (!Number.isNaN(d.getTime())) return d.toISOString();
  return String(ts);
}

function truncateText(text, maxLen = 150) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function inferTierAndDomain({ title = '', originalTitle = '', tags = [], rawTier = '', rawDomain = '', archived = false }) {
  let tier = VALID_TIER_KEYS.has(rawTier) ? rawTier : '';
  let domain = VALID_DOMAIN_KEYS.has(rawDomain) ? rawDomain : '';

  for (const t of tags) {
    if (!tier && t.startsWith('tier:') && TIER_MAP.has(t.slice(5))) tier = t.slice(5);
    if (!domain && t.startsWith('domain:') && DOMAIN_MAP.has(t.slice(7))) domain = t.slice(7);
  }
  const v2m = String(title).match(/^\[(S[1-4])·([^\]]+)\]/);
  if (v2m) {
    if (!tier && TIER_MAP.has(v2m[1])) tier = v2m[1];
    if (!domain && DOMAIN_SHORT_MAP.has(v2m[2])) domain = DOMAIN_SHORT_MAP.get(v2m[2]).key;
  }
  if (!domain) {
    for (const t of tags) {
      if (t.startsWith('cat:')) {
        for (const [k, v] of Object.entries(OLD_CAT_TO_DOMAIN)) {
          if (t.includes(k)) { domain = v; break; }
        }
      }
      if (domain) break;
    }
  }
  if (!domain) {
    const om = String(title).match(/^【([^】]+)】/);
    if (om && OLD_CAT_TO_DOMAIN[om[1]]) domain = OLD_CAT_TO_DOMAIN[om[1]];
  }
  if (!domain) {
    const hay = `${title} ${originalTitle}`.toLowerCase();
    for (const d of DOMAINS) {
      if (Array.isArray(d.patterns) && d.patterns.some((p) => p && hay.includes(String(p).toLowerCase()))) {
        domain = d.key;
        break;
      }
    }
    if (!domain) {
      if (/codex|claude|cursor|协同/.test(hay)) domain = DOMAIN_MAP.has('多端协同') ? '多端协同' : DOMAINS[0].key;
      else if (/video|film|script|storyboard|影视|分镜|剪辑/.test(hay)) domain = DOMAIN_MAP.has('影视创作') ? '影视创作' : DOMAINS[0].key;
      else if (/notebooklm|obsidian|wiki|knowledge|知识库|笔记/.test(hay)) domain = DOMAIN_MAP.has('知识飞轮') ? '知识飞轮' : DOMAINS[0].key;
      else if (/mcp|drive|cloud|connector|extension|桥接|网盘/.test(hay)) domain = DOMAIN_MAP.has('跨云桥接') ? '跨云桥接' : DOMAINS[0].key;
      else if (/canvas|visual|html|3d|galaxy|可视化|交互网页|星系/.test(hay)) domain = DOMAIN_MAP.has('视觉与交互') ? '视觉与交互' : DOMAINS[0].key;
      else if (/debug|fix|cleanup|error|排障|清理|去重/.test(hay)) domain = DOMAIN_MAP.has('排障与整理') ? '排障与整理' : DOMAINS[0].key;
      else if (/architecture|design|spec|audit|架构|逆向/.test(hay)) domain = DOMAIN_MAP.has('架构与逆向') ? '架构与逆向' : DOMAINS[0].key;
      else domain = DOMAIN_MAP.has('平台治理') ? '平台治理' : DOMAINS[0].key;
    }
  }
  if (!tier) {
    if (archived || domain === '排障与整理') tier = 'S4';
    else if (domain === '影视创作' || domain === '知识飞轮' || domain === '跨云桥接') tier = 'S1';
    else if (domain === '平台治理' || domain === 'Codex协同') tier = 'S2';
    else tier = 'S3';
  }
  return { tier, domain };
}

function extractKeywords(text, title) {
  const hay = `${title || ''}\n${text || ''}`.toLowerCase();
  const hits = [];
  for (const repo of KNOWN_REPOS) {
    if (hay.includes(repo)) hits.push(repo);
  }
  const caseMatches = hay.match(/case-\d{2}/gi) || [];
  for (const cm of caseMatches) {
    const up = cm.toUpperCase();
    if (!hits.includes(up)) hits.push(up);
  }
  return hits.slice(0, 6);
}

function discoverAutoEdges(nodes, sqlRes, forceRefresh = false) {
  const nodeHash = nodes.map((n) => `${n.id}:${n.stepCount}`).sort().join('|');
  const now = Date.now();
  if (!forceRefresh && autoEdgeCache.nodeHash === nodeHash && (now - autoEdgeCache.builtAt) < AUTO_EDGE_TTL_MS) {
    return autoEdgeCache.edges;
  }

  const nodeIds = new Set(nodes.map((n) => n.id));
  const shortToFull = new Map();
  for (const n of nodes) {
    if (n.shortId.length >= 8) shortToFull.set(n.shortId.toLowerCase(), n.id);
  }

  const edgeMap = new Map();
  const addEdge = (source, target, type, label, weight = 1) => {
    if (!source || !target || source === target) return;
    if (!nodeIds.has(source) || !nodeIds.has(target)) return;
    const id = `a_${type}_${source.slice(0, 8)}_${target.slice(0, 8)}`;
    const existing = edgeMap.get(id);
    if (!existing || weight > existing.weight) {
      edgeMap.set(id, { id, source, target, type, label: label.slice(0, 48), origin: 'auto', weight });
    }
  };

  for (const [childId, parentId] of sqlRes.parentById.entries()) {
    if (nodeIds.has(childId) && nodeIds.has(parentId)) {
      addEdge(parentId, childId, 'parent_child', '衍生会话', 5);
    }
  }

  const tokenMap = new Map();
  for (const n of nodes) {
    const fts = sqlRes.ftsByConv.get(n.id);
    const body = `${fts?.uHead || ''}\n${fts?.aHead || ''}`;
    const bodyLower = body.toLowerCase();

    const convMatches = bodyLower.match(/conversation:\/\/([0-9a-f]{8}-[0-9a-f-]{27})/g) || [];
    for (const m of convMatches) {
      const refId = m.slice('conversation://'.length);
      if (refId !== n.id && nodeIds.has(refId)) {
        addEdge(refId, n.id, 'uuid_ref', '会话深链引用', 4);
      }
    }
    const hexTokens = new Set((bodyLower.match(/\b[0-9a-f]{8}\b/g) || []).filter((tok) => /[a-f]/.test(tok) && /[0-9]/.test(tok)));
    for (const tok of hexTokens) {
      const refId = shortToFull.get(tok);
      if (refId && refId !== n.id) {
        addEdge(refId, n.id, 'uuid_ref', `引用 ${tok}`, 3.2);
      }
    }

    const kw = new Set();
    for (const repo of KNOWN_REPOS) {
      if (bodyLower.includes(repo) || n.title.toLowerCase().includes(repo)) kw.add(repo);
    }
    for (const cm of (body.match(/CASE-\d{2}/gi) || [])) kw.add(cm.toUpperCase());
    tokenMap.set(n.id, kw);
  }

  const GENERIC_STOP_KEYWORDS = new Set([
    'antigravity', 'mcp', 'python', 'typescript', 'canvas', 'workflow',
    'sqlite', 'docker', 'codex', 'claude-code', 'obsidian', 'a2a', 'swarm',
  ]);
  const semanticCandidatesByNode = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const kwA = tokenMap.get(a.id);
    if (!kwA || kwA.size === 0) continue;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      const kwB = tokenMap.get(b.id);
      if (!kwB || kwB.size === 0) continue;

      const shared = [];
      for (const k of kwA) if (kwB.has(k)) shared.push(k);
      if (shared.length === 0) continue;

      const strongShared = shared.filter((s) => !GENERIC_STOP_KEYWORDS.has(s));
      const weakCount = shared.length - strongShared.length;
      const score = strongShared.length * 1.8 + weakCount * 0.35 + (a.domain === b.domain ? 0.4 : 0);
      if (strongShared.length < 2 && score < 3.2) continue;

      const [src, dst] = String(a.updateTime || '') <= String(b.updateTime || '') ? [a.id, b.id] : [b.id, a.id];
      const label = (strongShared.length ? strongShared : shared).slice(0, 2).join(' · ');
      for (const owner of [a.id, b.id]) {
        if (!semanticCandidatesByNode.has(owner)) semanticCandidatesByNode.set(owner, []);
        semanticCandidatesByNode.get(owner).push({ src, dst, label, score });
      }
    }
  }

  for (const [, list] of semanticCandidatesByNode.entries()) {
    list.sort((x, y) => y.score - x.score);
    for (const c of list.slice(0, 1)) {
      const directId1 = `a_uuid_ref_${c.src.slice(0, 8)}_${c.dst.slice(0, 8)}`;
      const directId2 = `a_uuid_ref_${c.dst.slice(0, 8)}_${c.src.slice(0, 8)}`;
      if (edgeMap.has(directId1) || edgeMap.has(directId2)) continue;
      addEdge(c.src, c.dst, 'semantic_ref', c.label, c.score);
    }
  }

  const allAuto = Array.from(edgeMap.values()).sort((x, y) => y.weight - x.weight);
  const structural = allAuto.filter((e) => e.type === 'parent_child' || e.type === 'uuid_ref');
  const semantic = allAuto.filter((e) => e.type === 'semantic_ref').slice(0, 28);
  const edges = [...structural, ...semantic].slice(0, 60);
  autoEdgeCache = { builtAt: now, nodeHash, edges };
  return edges;
}

function classifyCostTier(costScore) {
  if (costScore >= 1500) return 'XL';
  if (costScore >= 500) return 'H';
  if (costScore >= 120) return 'M';
  return 'L';
}

function classifyExecSpace({ runState, notFullyIdle, archived, updateTime }) {
  if (runState === 'RUN_STATE_RUNNING' || runState === 'CASCADE_RUN_STATUS_RUNNING') return 'running';
  if (archived) return 'archived';
  if (notFullyIdle) return 'attention';
  const t = new Date(updateTime || 0).getTime();
  if (Number.isFinite(t) && (Date.now() - t) < 24 * 3600 * 1000) return 'hot';
  return 'idle';
}

function computeGraphEtag(store) {
  const storeSig = typeof store?.getSignature === 'function' ? store.getSignature() : String(store?.statePath || '');
  const dbSig = getDbSignature();
  const annMtime = getDirMtime(ANNOTATIONS_DIR);
  const projMtime = getDirMtime(PROJECTS_DIR);
  const swarmSig = typeof swarmReader.getSwarmQuickSignature === 'function'
    ? swarmReader.getSwarmQuickSignature()
    : '';
  const raw = [storeSig, dbSig, annMtime, projMtime, lsCache.epoch, swarmSig].join('|');
  return `g7_${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 14)}`;
}

export async function buildGraphPayload(store, { forceRefresh = false, ifNoneMatch = '', etag = '' } = {}) {
  const clientEtag = String(ifNoneMatch || etag || '').trim();
  const currentEtag = computeGraphEtag(store);

  if (
    !forceRefresh &&
    lastBuiltGraphCache.graph &&
    lastBuiltGraphCache.storePath === store.statePath &&
    lastBuiltGraphCache.etag === currentEtag
  ) {
    triggerBackgroundLsRefreshIfStale();
    if (clientEtag && clientEtag === currentEtag) {
      return { ok: true, unchanged: true, etag: currentEtag, syncedAt: new Date().toISOString() };
    }
    return lastBuiltGraphCache.graph;
  }

  const state = store.load();
  const [lsRes, sqlRes] = await Promise.all([fetchLsConversations({ forceRefresh }), readSqliteGraphData()]);
  const projectsMeta = readProjectsMeta();
  const annotationsMap = readAnnotationsMap();
  const catalog = readCatalogFallback();
  const disk = readDiskStats();

  const rawById = new Map();
  let dataSource = 'empty';

  if (lsRes.ok && lsRes.conversations.length > 0) {
    dataSource = 'live-ls';
    for (const conv of lsRes.conversations) {
      if (!conv?.id) continue;
      const ann = conv.annotations || {};
      const meta = conv.metadata || {};
      const st = conv.state || {};
      const catItem = catalog?.byId?.get(conv.id);
      const sqlRow = sqlRes.rows.get(conv.id);
      const projectId = meta.projectId || sqlRow?.projectId || catItem?.projectId || 'outside-of-project';
      const title = ann.title || sqlRow?.title || sqlRow?.preview || catItem?.title || `会话 ${conv.id.slice(0, 8)}`;
      const tags = Array.isArray(ann.tags) ? ann.tags.filter((t) => typeof t === 'string') : [];
      rawById.set(conv.id, {
        id: conv.id,
        title,
        preview: sqlRow?.preview || catItem?.summary || st.summary || '',
        tags,
        projectId,
        projectNameFallback: catItem?.projectName || '',
        pinned: Boolean(ann.pinned),
        starred: Boolean(ann.starred),
        archived: Boolean(ann.archived),
        stepCount: Number(sqlRow?.stepCount || catItem?.stepCount || 0),
        updateTime: normalizeTimestamp(st.updateTime || sqlRow?.lastModifiedTime || annotationsMap.get(conv.id) || meta.createTime),
        runState: st.runState || (sqlRow?.notFullyIdle ? 'RUN_STATE_RUNNING' : 'RUN_STATE_IDLE'),
        notFullyIdle: Boolean(sqlRow?.notFullyIdle),
        rawTier: catItem?.tier || '',
        rawDomain: catItem?.domain || '',
      });
    }
  } else if ((catalog && catalog.items.length > 0) || (sqlRes.ok && sqlRes.rows.size > 0)) {
    dataSource = (catalog?.items?.length > 0 && sqlRes.ok && sqlRes.rows.size > 0)
      ? 'sqlite+catalog'
      : (sqlRes.ok && sqlRes.rows.size > 0 ? 'sqlite-fallback' : 'catalog-fallback');
    const seenIds = new Set();
    if (catalog && catalog.items.length > 0) {
      for (const item of catalog.items) {
        const id = item.id || item.conversationId;
        if (!id) continue;
        seenIds.add(id);
        const sqlRow = sqlRes.rows.get(id);
        rawById.set(id, {
          id,
          title: item.title || sqlRow?.title || sqlRow?.preview || `会话 ${id.slice(0, 8)}`,
          preview: item.summary || sqlRow?.preview || '',
          tags: Array.isArray(item.tags) ? item.tags.filter((t) => typeof t === 'string') : [],
          projectId: item.projectId || sqlRow?.projectId || 'outside-of-project',
          projectNameFallback: item.projectName || '',
          pinned: Boolean(item.pinned),
          starred: Boolean(item.starred),
          archived: Boolean(item.archived),
          stepCount: Math.max(Number(item.stepCount || 0), Number(sqlRow?.stepCount || 0)),
          updateTime: normalizeTimestamp(sqlRow?.lastModifiedTime || item.updateTime || annotationsMap.get(id)),
          runState: sqlRow?.notFullyIdle ? 'RUN_STATE_RUNNING' : (item.runState || 'RUN_STATE_IDLE'),
          notFullyIdle: Boolean(sqlRow?.notFullyIdle),
          rawTier: item.tier || '',
          rawDomain: item.domain || '',
        });
      }
    }
    if (sqlRes.ok && sqlRes.rows.size > 0) {
      for (const [id, row] of sqlRes.rows.entries()) {
        if (seenIds.has(id)) continue;
        rawById.set(id, {
          id,
          title: row.title || row.preview || `会话 ${id.slice(0, 8)}`,
          preview: row.preview || '',
          tags: [],
          projectId: row.projectId || 'outside-of-project',
          projectNameFallback: '',
          pinned: false,
          starred: false,
          archived: false,
          stepCount: row.stepCount || 0,
          updateTime: normalizeTimestamp(row.lastModifiedTime || annotationsMap.get(id)),
          runState: row.notFullyIdle ? 'RUN_STATE_RUNNING' : (row.status || 'RUN_STATE_IDLE'),
          notFullyIdle: Boolean(row.notFullyIdle),
          rawTier: '',
          rawDomain: '',
        });
      }
    }
  }

  const nativeSwarms = typeof swarmReader.listNativeSwarmSummaries === 'function'
    ? swarmReader.listNativeSwarmSummaries()
    : [];
  const swarmByCoordId = new Map(nativeSwarms.map((s) => [s.swarmId, s]));
  const stewardIdSet = new Set((state.stewardRuns || []).map((r) => r.conversationId));
  const nodes = [];
  const zoneCounts = new Map();
  const projectCostMap = new Map();
  const tierCostMap = { S1: 0, S2: 0, S3: 0, S4: 0 };
  const tierCountMap = { S1: 0, S2: 0, S3: 0, S4: 0 };
  const execCounts = { running: 0, attention: 0, hot: 0, idle: 0, archived: 0 };
  let activeCount = 0;
  let archivedCount = 0;
  let pinnedCount = 0;
  let starredCount = 0;
  let totalChildren = 0;
  let totalCostScore = 0;

  for (const r of rawById.values()) {
    const ov = state.nodeOverrides?.[r.id] || {};
    const title = typeof ov.title === 'string' && ov.title.trim() ? ov.title.trim() : r.title;
    const pinned = typeof ov.pinned === 'boolean' ? ov.pinned : r.pinned;
    const starred = typeof ov.starred === 'boolean' ? ov.starred : r.starred;
    const archived = typeof ov.archived === 'boolean' ? ov.archived : r.archived;

    const inferred = inferTierAndDomain({
      title,
      originalTitle: r.preview,
      tags: r.tags,
      rawTier: r.rawTier,
      rawDomain: r.rawDomain,
      archived,
    });
    const tier = typeof ov.tier === 'string' && VALID_TIER_KEYS.has(ov.tier) ? ov.tier : inferred.tier;
    const domain = typeof ov.domain === 'string' && VALID_DOMAIN_KEYS.has(ov.domain) ? ov.domain : inferred.domain;

    const overrideZone = state.zoneOverrides?.[r.id];
    const baseProjectId = r.projectId || 'outside-of-project';
    const zoneId = typeof overrideZone === 'string' && overrideZone.trim() ? overrideZone.trim() : baseProjectId;
    const pMeta = projectsMeta.get(zoneId) || projectsMeta.get(baseProjectId);
    const projectName = pMeta?.name || r.projectNameFallback || (zoneId === 'outside-of-project' ? '未归属项目' : zoneId.slice(0, 8));

    const fts = sqlRes.ftsByConv.get(r.id);
    const summaryText = r.preview && r.preview !== title ? r.preview : (fts?.uHead || '').slice(0, 180);
    const childCount = sqlRes.childCountByParent.get(r.id) || 0;
    const artifactCount = countArtifacts(r.id);
    const fileSizeKB = getConversationFileSizeKB(r.id);
    const costScore = Math.round((r.stepCount || 0) * 1.0 + fileSizeKB * 0.04 + childCount * 35);
    const costTier = classifyCostTier(costScore);
    const execSpace = classifyExecSpace({
      runState: r.runState,
      notFullyIdle: r.notFullyIdle,
      archived,
      updateTime: r.updateTime,
    });
    const isSteward = stewardIdSet.has(r.id) || (r.tags || []).includes('swarm-steward');
    const keywords = extractKeywords(fts?.uHead || summaryText, title);

    if (archived) archivedCount += 1;
    else activeCount += 1;
    if (pinned) pinnedCount += 1;
    if (starred) starredCount += 1;
    totalChildren += childCount;
    totalCostScore += costScore;
    execCounts[execSpace] = (execCounts[execSpace] || 0) + 1;
    tierCostMap[tier] = (tierCostMap[tier] || 0) + costScore;
    tierCountMap[tier] = (tierCountMap[tier] || 0) + 1;
    zoneCounts.set(zoneId, (zoneCounts.get(zoneId) || 0) + 1);
    const prevPC = projectCostMap.get(zoneId) || { id: zoneId, name: projectName, count: 0, costScore: 0, diskKB: 0 };
    prevPC.count += 1;
    prevPC.costScore += costScore;
    prevPC.diskKB += fileSizeKB;
    projectCostMap.set(zoneId, prevPC);

    const sw = swarmByCoordId.get(r.id);
    nodes.push({
      id: r.id,
      shortId: r.id.slice(0, 8),
      title: truncateText(title, 72),
      summary: truncateText(summaryText, 120),
      tier,
      domain,
      projectId: baseProjectId,
      zoneId,
      projectName,
      runState: r.runState || 'RUN_STATE_IDLE',
      execSpace,
      isSteward,
      nativeSwarm: sw ? {
        swarmId: sw.swarmId,
        title: sw.title,
        memberCount: sw.memberCount,
        postCount: sw.postCount,
        workingCount: sw.workingCount,
        attentionCount: Number(sw.attentionCount || 0),
        topAttentionKind: sw.topAttentionKind || '',
        headline: sw.headline || '',
        channelCount: Number(sw.channelCount || 1),
      } : null,
      stepCount: r.stepCount || 0,
      fileSizeKB,
      costScore,
      costTier,
      costSharePct: 0,
      childCount,
      artifactCount,
      updateTime: r.updateTime || '',
      pinned,
      starred,
      archived,
      deepLink: `conversation://${r.id}`,
      keywords,
    });
  }

  const denom = Math.max(1, totalCostScore);
  for (const n of nodes) {
    n.costSharePct = Number(((n.costScore / denom) * 100).toFixed(1));
  }

  nodes.sort((a, b) => {
    if (a.execSpace === 'running' && b.execSpace !== 'running') return -1;
    if (b.execSpace === 'running' && a.execSpace !== 'running') return 1;
    if (a.archived !== b.archived) return a.archived ? 1 : -1;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return String(b.updateTime || '').localeCompare(String(a.updateTime || ''));
  });

  const zoneIds = new Set(zoneCounts.keys());
  for (const [pid, meta] of projectsMeta.entries()) {
    if (!meta.sidecar && !meta.isSystem) zoneIds.add(pid);
  }
  const zones = Array.from(zoneIds)
    .map((id) => {
      const meta = projectsMeta.get(id);
      const count = zoneCounts.get(id) || 0;
      const pc = projectCostMap.get(id);
      return {
        id,
        name: meta?.name || (id === 'outside-of-project' ? '未归属项目' : id.slice(0, 8)),
        count,
        costScore: pc?.costScore || 0,
        costSharePct: Number((((pc?.costScore || 0) / denom) * 100).toFixed(1)),
        isSystem: Boolean(meta?.isSystem),
      };
    })
    .filter((z) => z.count > 0 || !z.isSystem)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));

  const suppressedSet = new Set(state.suppressedAutoEdges || []);
  const autoEdges = discoverAutoEdges(nodes, sqlRes, forceRefresh).filter((e) => !suppressedSet.has(e.id));
  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const manualEdges = (state.manualEdges || [])
    .filter((e) => nodeIdSet.has(e.source) && nodeIdSet.has(e.target))
    .map((e) => ({ ...e, origin: 'manual', weight: 10 }));
  const edges = [...manualEdges, ...autoEdges];

  const topCostNodes = [...nodes]
    .sort((a, b) => b.costScore - a.costScore)
    .slice(0, 10)
    .map((n) => ({
      id: n.id,
      shortId: n.shortId,
      title: n.title,
      projectName: n.projectName,
      tier: n.tier,
      archived: n.archived,
      stepCount: n.stepCount,
      fileSizeKB: n.fileSizeKB,
      childCount: n.childCount,
      costScore: n.costScore,
      costTier: n.costTier,
      costSharePct: n.costSharePct,
    }));

  const projectCosts = Array.from(projectCostMap.values())
    .sort((a, b) => b.costScore - a.costScore)
    .slice(0, 10)
    .map((pc) => ({ ...pc, sharePct: Number(((pc.costScore / denom) * 100).toFixed(1)) }));

  const stewardRuns = (state.stewardRuns || []).map((r) => {
    const live = nodes.find((n) => n.id === r.conversationId);
    return {
      ...r,
      status: live ? (live.execSpace === 'running' ? 'running' : 'done') : 'unknown',
      stepCount: live?.stepCount || 0,
      updateTime: live?.updateTime || r.createdAt,
    };
  });

  const snapshot = state.sidebarHideSnapshot || safeReadJson(SIDEBAR_BACKUP_PATH);
  const finalEtag = computeGraphEtag(store);

  const payload = {
    schemaVersion: 'a2a-canvas/2.0',
    etag: finalEtag,
    dataSource,
    lsAvailable: lsRes.ok,
    lsError: lsRes.ok ? undefined : lsRes.error,
    syncedAt: new Date().toISOString(),
    stats: {
      nodeCount: nodes.length,
      activeCount,
      archivedCount,
      pinnedCount,
      starredCount,
      zoneCount: zones.length,
      edgeCount: edges.length,
      manualEdgeCount: manualEdges.length,
      autoEdgeCount: autoEdges.length,
      suppressedAutoCount: suppressedSet.size,
      totalSubAgents: totalChildren,
      dbTotal: sqlRes.dbTotal,
      dbTopLevel: sqlRes.dbTopLevel,
      diskFiles: disk.conversationFiles,
      totalDiskMB: disk.totalDiskMB,
      brainDirs: disk.brainDirs,
    },
    quotaOverview: {
      formula: 'costScore = steps×1.0 + sizeKB×0.04 + subAgents×35（物理体量估算）',
      totalDiskMB: disk.totalDiskMB,
      totalCostScore,
      tierCostBreakdown: TIERS.map((t) => ({
        tier: t.key,
        label: t.short,
        color: t.color,
        count: tierCountMap[t.key] || 0,
        costScore: tierCostMap[t.key] || 0,
        sharePct: Number((((tierCostMap[t.key] || 0) / denom) * 100).toFixed(1)),
      })),
      execCounts,
      topCostNodes,
      projectCosts,
      liveWatermark: readCachedLiveWatermark(state),
    },
    stewardRuns,
    stickyNotes: state.stickyNotes || [],
    bridgeScriptPath: BRIDGE_SCRIPT_PATH,
    nativeSwarms,
    tiers: TIERS,
    domains: DOMAINS,
    edgeTypes: EDGE_TYPES,
    zones,
    nodes,
    edges,
    layout: {
      mode: state.layoutMode,
      skySkin: state.skySkin,
      skyFlow: state.skyFlow,
      starIntensity: state.starIntensity,
      galaxyMode: state.galaxyMode,
      followHostLight: state.followHostLight,
      heatmapMode: state.heatmapMode,
      stickyNotes: state.stickyNotes || [],
      nodePositions: state.nodePositions || {},
      zonePositions: state.zonePositions || {},
      collapsedZones: state.collapsedZones || {},
    },
    sidebarStatus: {
      activeInSidebar: activeCount,
      archivedInSidebar: archivedCount,
      hasRestoreSnapshot: Boolean(snapshot?.activeIdsBeforeHide?.length),
      snapshotAt: snapshot?.createdAt || null,
      snapshotCount: snapshot?.activeIdsBeforeHide?.length || 0,
    },
  };

  lastBuiltGraphCache = {
    storePath: store.statePath,
    etag: finalEtag,
    graph: payload,
    byId: new Map(nodes.map((n) => [n.id, n])),
    builtAt: Date.now(),
  };

  return payload;
}

function readTranscriptEntries(conversationId, maxEntries = 20) {
  const out = [];
  const tp = path.join(BRAIN_DIR, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  let fd = null;
  try {
    fd = fs.openSync(tp, 'r');
    const st = fs.fstatSync(fd);
    const totalSize = st.size;
    if (totalSize <= 0) return out;

    const readLen = Math.min(totalSize, TRANSCRIPT_TAIL_MAX_BYTES);
    const offset = totalSize - readLen;
    const buf = Buffer.allocUnsafe(readLen);
    let totalRead = 0;
    while (totalRead < readLen) {
      const n = fs.readSync(fd, buf, totalRead, readLen - totalRead, offset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    let slice = buf.subarray(0, totalRead);
    if (offset > 0) {
      const nlIdx = slice.indexOf(0x0a);
      if (nlIdx === -1) return out;
      slice = slice.subarray(nlIdx + 1);
    }
    const raw = slice.toString('utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const tail = lines.slice(-Math.min(lines.length, 160));
    for (const line of tail) {
      try {
        const obj = JSON.parse(line);
        const roleRaw = String(obj.role || obj.type || obj.sender || '').toLowerCase();
        const role = roleRaw.includes('user') ? 'user' : (roleRaw.includes('assistant') || roleRaw.includes('model') || roleRaw.includes('agent')) ? 'assistant' : '';
        if (!role) continue;
        let text = '';
        if (typeof obj.content === 'string') text = obj.content;
        else if (typeof obj.text === 'string') text = obj.text;
        else if (Array.isArray(obj.content)) {
          text = obj.content.map((c) => (typeof c === 'string' ? c : (c?.text || ''))).join(' ');
        }
        text = text.replace(/<USER_REQUEST>|<\/USER_REQUEST>/g, '').trim();
        if (!text || text.startsWith('<SYSTEM_MESSAGE>')) continue;
        out.push({
          role,
          text: truncateText(text, 420),
          ts: obj.timestamp || obj.createdAt || '',
        });
      } catch {
        // skip malformed line
      }
    }
  } catch {
    // ignore
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
  return out.slice(-maxEntries);
}

export async function getNodeDetail(store, conversationId) {
  const useCached =
    lastBuiltGraphCache.graph &&
    lastBuiltGraphCache.storePath === store.statePath &&
    (Date.now() - lastBuiltGraphCache.builtAt) < 30000;
  const graph = useCached ? lastBuiltGraphCache.graph : await buildGraphPayload(store);
  const nodeById = (lastBuiltGraphCache.graph === graph && lastBuiltGraphCache.byId?.size)
    ? lastBuiltGraphCache.byId
    : new Map(graph.nodes.map((n) => [n.id, n]));
  const node = nodeById.get(conversationId) || graph.nodes.find((n) => n.id.startsWith(conversationId));
  if (!node) return { ok: false, error: `Conversation not found: ${conversationId}` };

  const excerpts = [];
  const children = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const db = await getSharedSummariesDb();
      if (!db) break;
      if (stmtFtsDetail) {
        const ftsRows = stmtFtsDetail.all(node.id);
        for (const r of ftsRows) {
          excerpts.push({
            chunkIndex: Number(r.chunk_index || 0),
            user: truncateText(r.u || '', 360),
            agent: truncateText(r.a || '', 480),
          });
        }
      }
      if (stmtChildByParent) {
        const childRows = stmtChildByParent.all(node.id);
        for (const c of childRows) {
          children.push({
            id: c.conversation_id,
            shortId: c.conversation_id.slice(0, 8),
            title: truncateText(c.title || c.preview || c.agent_name || 'Sub-agent', 64),
            agentName: c.agent_name || 'subagent',
            stepCount: Number(c.step_count || 0),
            updateTime: normalizeTimestamp(c.last_modified_time),
            status: c.status || '',
          });
        }
      }
      break;
    } catch {
      excerpts.length = 0;
      children.length = 0;
      closeSharedSummariesDb();
    }
  }

  let transcript = readTranscriptEntries(node.id, 18);
  if (transcript.length === 0 && excerpts.length > 0) {
    transcript = [];
    for (const ex of excerpts) {
      if (ex.user) transcript.push({ role: 'user', text: ex.user, ts: '' });
      if (ex.agent) transcript.push({ role: 'assistant', text: ex.agent, ts: '' });
    }
  }

  const artifacts = [];
  const brainDir = path.join(BRAIN_DIR, node.id);
  try {
    if (fs.existsSync(brainDir)) {
      for (const ent of fs.readdirSync(brainDir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        if (!ARTIFACT_FILE_RE.test(ent.name)) continue;
        const fullPath = path.join(brainDir, ent.name);
        const st = fs.statSync(fullPath);
        artifacts.push({
          name: ent.name,
          uri: pathToFileURL(fullPath).href,
          sizeBytes: st.size,
          modifiedAt: st.mtime.toISOString(),
        });
      }
      artifacts.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    }
  } catch {
    // ignore
  }

  const incoming = [];
  const outgoing = [];
  for (const e of graph.edges) {
    if (e.target === node.id) {
      const peer = nodeById.get(e.source);
      if (peer) incoming.push({ edge: e, peer: { id: peer.id, shortId: peer.shortId, title: peer.title, tier: peer.tier, projectName: peer.projectName } });
    } else if (e.source === node.id) {
      const peer = nodeById.get(e.target);
      if (peer) outgoing.push({ edge: e, peer: { id: peer.id, shortId: peer.shortId, title: peer.title, tier: peer.tier, projectName: peer.projectName } });
    }
  }

  return {
    ok: true,
    agentCard: {
      ...node,
      protocol: 'a2a-canvas/2.0',
      capabilities: ['context_bundle', 'neighbor_query', 'spawn_child', 'transcript_stream'],
    },
    transcript,
    excerpts,
    children,
    artifacts: artifacts.slice(0, 20),
    incoming,
    outgoing,
  };
}

export async function buildContextBundle(store, nodeIds) {
  const uniqueIds = Array.from(new Set((Array.isArray(nodeIds) ? nodeIds : []).filter((x) => typeof x === 'string' && x.trim())));
  if (uniqueIds.length === 0) return { ok: false, error: '未选择任何节点' };

  const selected = uniqueIds.slice(0, 12);
  const cards = [];
  const mdLines = [
    '# A2A 跨对话上下文引用包（Antigravity Swarm Canvas）',
    '',
    `> 共引用 ${selected.length} 个对话节点 · 生成时间：${new Date().toISOString()}`,
    '',
  ];

  for (const id of selected) {
    const det = await getNodeDetail(store, id);
    if (!det.ok) continue;
    const c = det.agentCard;
    cards.push({
      id: c.id,
      title: c.title,
      tier: c.tier,
      domain: c.domain,
      projectName: c.projectName,
      deepLink: c.deepLink,
      summary: c.summary,
      costTier: c.costTier,
      costScore: c.costScore,
      artifactCount: det.artifacts.length,
    });
    mdLines.push(`## [${c.tier}·${c.domain}] ${c.title} (\`${c.shortId}\`)`);
    mdLines.push(`- 星域：${c.projectName} · 步数：${c.stepCount} · 体积：${c.fileSizeKB}KB · 估算档位：${c.costTier} (${c.costScore}) · 深链：${c.deepLink}`);
    if (c.summary) mdLines.push(`- 摘要：${c.summary}`);
    if (det.excerpts.length > 0) {
      const first = det.excerpts[0];
      if (first.user) mdLines.push(`- 关键需求摘录：${first.user}`);
      if (first.agent) mdLines.push(`- 关键产出摘录：${first.agent}`);
    }
    if (det.artifacts.length > 0) {
      mdLines.push(`- 产物文件：${det.artifacts.slice(0, 5).map((a) => `\`${a.name}\` (${a.uri})`).join(', ')}`);
    }
    mdLines.push('');
  }

  return {
    ok: true,
    count: cards.length,
    cards,
    markdown: mdLines.join('\n').slice(0, 24000),
  };
}

function findAgyBinary() {
  const candidates = [
    ACTIVE_CONFIG.paths.agyBin,
    process.env.SWARM_CANVAS_AGY_BIN,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe') : '',
    path.join(HOME, 'AppData', 'Local', 'agy', 'bin', 'agy.exe'),
    path.join(HOME, '.local', 'bin', 'agy'),
    '/usr/local/bin/agy',
    'agy',
  ].filter(Boolean);
  for (const bin of candidates) {
    try {
      if (bin === 'agy') continue;
      if (fs.existsSync(bin)) return bin;
    } catch { /* ignore */ }
  }
  return null;
}

function launchViaAgyCli({ prompt, projectId, model = 'flash', title = '' }) {
  const bin = findAgyBinary();
  if (!bin) return { ok: false, error: '未检测到本地 agy.exe CLI' };
  const args = ['-p', prompt];
  if (model && ['flash_lite', 'flash', 'pro'].includes(model)) args.push('--model', model);
  if (projectId && projectId !== 'outside-of-project' && projectId !== 'default-cli-project') {
    args.push('--project', projectId);
  }
  try {
    const child = spawn(bin, args, {
      detached: true,
      windowsHide: true,
      stdio: 'ignore',
      env: { ...process.env, PYTHONUTF8: '1' },
    });
    child.unref();
    return {
      ok: true,
      dryRun: false,
      launchedVia: 'agy-cli',
      asyncLaunch: true,
      title: title || truncateText(prompt, 36),
      projectId: projectId || 'outside-of-project',
    };
  } catch (err) {
    return { ok: false, error: `启动 agy CLI 失败：${err?.message || err}` };
  }
}

export async function spawnConversationFromNodes(store, {
  sourceIds = [],
  prompt = '',
  title = '',
  projectId = '',
  model = 'flash',
  tier = '',
  domain = '',
  pinned = false,
  position = null,
  allowBlank = false,
  allowAgyFallback = true,
  dryRun = false,
}) {
  const cleanPrompt = String(prompt || '').trim();
  if (!cleanPrompt && !allowBlank) return { ok: false, error: '请输入新对话的任务提示词，或切换到「空白对话」模式' };

  const bundle = (sourceIds.length > 0 && cleanPrompt)
    ? await buildContextBundle(store, sourceIds)
    : (sourceIds.length > 0 && dryRun ? { ok: true, markdown: '(dryRun context bundle)', cards: [] } : { ok: true, markdown: '', cards: [] });
  const fullPrompt = cleanPrompt
    ? (bundle.markdown ? `${bundle.markdown}\n---\n## 派生任务指令\n${cleanPrompt}` : cleanPrompt)
    : '';

  const tags = ['a2a-canvas'];
  if (sourceIds.length > 0) tags.push('a2a-spawn');
  if (!fullPrompt) tags.push('blank-session');
  if (tier && VALID_TIER_KEYS.has(tier)) tags.push(`tier:${tier}`);
  if (domain && VALID_DOMAIN_KEYS.has(domain)) tags.push(`domain:${domain}`);

  const cleanTitle = String(title || '').trim() || (fullPrompt ? truncateText(cleanPrompt, 36) : '新建空白对话');
  const validModel = ['flash_lite', 'flash', 'pro'].includes(model) ? model : 'flash';
  const body = {
    title: cleanTitle,
    model: validModel,
    tags,
  };
  if (fullPrompt) body.prompt = [{ text: fullPrompt }];
  if (projectId && projectId !== 'outside-of-project' && projectId !== 'default-cli-project') {
    body.projectId = projectId;
  }

  const normalizedPos = (position && Number.isFinite(Number(position.x)) && Number.isFinite(Number(position.y)))
    ? { x: Math.round(Number(position.x)), y: Math.round(Number(position.y)) }
    : null;

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      blank: !fullPrompt,
      requestPreview: {
        title: body.title,
        model: body.model,
        projectId: body.projectId || 'outside-of-project',
        tags: body.tags,
        hasPrompt: Boolean(body.prompt),
      },
      tier: tier && VALID_TIER_KEYS.has(tier) ? tier : '',
      domain: domain && VALID_DOMAIN_KEYS.has(domain) ? domain : '',
      pinned: Boolean(pinned),
      position: normalizedPos,
      sourceCount: sourceIds.length,
    };
  }

  if (!getLsConfig()) {
    if (allowAgyFallback && fullPrompt && findAgyBinary()) {
      const cliRes = launchViaAgyCli({ prompt: fullPrompt, projectId, model: validModel, title: cleanTitle });
      if (cliRes.ok) {
        return {
          ...cliRes,
          blank: false,
          position: normalizedPos,
          sourceCount: sourceIds.length,
        };
      }
    }
    return {
      ok: false,
      needsHostBridge: true,
      blank: !fullPrompt,
      error: '当前 MCP 进程未注入 ANTIGRAVITY_LS_ADDRESS，已自动切换至宿主联动 / 桥接命令模式。',
      fullPrompt,
      requestPreview: {
        title: body.title,
        model: body.model,
        projectId: body.projectId || 'outside-of-project',
        tags: body.tags,
        hasPrompt: Boolean(body.prompt),
      },
      position: normalizedPos,
      bridgeScriptPath: BRIDGE_SCRIPT_PATH,
    };
  }

  const res = await callLsRpc('CreateConversation', body, 8000);
  if (!res.ok) return { ok: false, error: `创建对话失败（${res.error}）` };

  const newId = res.data?.conversation?.id;
  if (!newId) return { ok: false, error: 'LS 未返回新对话 ID' };

  const state = store.load();
  const createdEdges = [];
  const srcCoords = [];
  for (const sid of sourceIds) {
    if (!sid || sid === newId) continue;
    const edgeId = `m_spawns_${sid.slice(0, 8)}_${newId.slice(0, 8)}`;
    const edge = {
      id: edgeId,
      source: sid,
      target: newId,
      type: 'spawns',
      label: 'A2A 孵化',
      origin: 'manual',
      createdAt: new Date().toISOString(),
    };
    state.manualEdges = [...state.manualEdges.filter((e) => e.id !== edgeId), edge];
    createdEdges.push(edge);
    if (state.nodePositions[sid]) srcCoords.push(state.nodePositions[sid]);
  }
  if (normalizedPos) {
    state.nodePositions[newId] = normalizedPos;
  } else if (srcCoords.length > 0) {
    const cx = srcCoords.reduce((acc, p) => acc + Number(p.x || 0), 0) / srcCoords.length;
    const cy = srcCoords.reduce((acc, p) => acc + Number(p.y || 0), 0) / srcCoords.length;
    state.nodePositions[newId] = { x: Math.round(cx + 300), y: Math.round(cy + 20) };
  }
  if (projectId && projectId !== 'default-cli-project') {
    state.zoneOverrides[newId] = projectId;
  }
  if (pinned || (tier && VALID_TIER_KEYS.has(tier)) || (domain && VALID_DOMAIN_KEYS.has(domain))) {
    const prevOv = state.nodeOverrides[newId] && typeof state.nodeOverrides[newId] === 'object' ? { ...state.nodeOverrides[newId] } : {};
    if (pinned) prevOv.pinned = true;
    if (tier && VALID_TIER_KEYS.has(tier)) prevOv.tier = tier;
    if (domain && VALID_DOMAIN_KEYS.has(domain)) prevOv.domain = domain;
    prevOv.updatedAt = new Date().toISOString();
    state.nodeOverrides[newId] = prevOv;
  }
  store.save(state);

  if (pinned) {
    await callLsRpc('UpdateConversation', { conversationId: newId, annotations: { title: cleanTitle, pinned: true, tags } }, 4500).catch(() => {});
  }
  if (!lsCache.inflight && getLsConfig()) {
    lsCache.inflight = doFetchLs(2200).finally(() => { lsCache.inflight = null; });
  }

  return {
    ok: true,
    dryRun: false,
    conversationId: newId,
    title: body.title,
    blank: !fullPrompt,
    projectId: projectId || 'outside-of-project',
    position: state.nodePositions[newId] || null,
    deepLink: `conversation://${newId}`,
    edges: createdEdges,
  };
}

export async function dispatchSwarmSteward(store, { taskType = 'auto_wire', model = 'flash', customInstruction = '', scopeZoneId = '', dryRun = false } = {}) {
  const graph = await buildGraphPayload(store);
  const validTask = ['auto_wire', 'organize_zones', 'quota_audit', 'custom'].includes(taskType) ? taskType : 'auto_wire';
  const validModel = ['flash', 'flash_lite', 'pro'].includes(model) ? model : 'flash';

  const deg = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const e of graph.edges) {
    deg.set(e.source, (deg.get(e.source) || 0) + 1);
    deg.set(e.target, (deg.get(e.target) || 0) + 1);
  }
  const scopedNodes = scopeZoneId
    ? graph.nodes.filter((n) => n.zoneId === scopeZoneId)
    : graph.nodes;

  let taskTitle = '';
  let instruction = '';
  let targetNodes = [];

  if (validTask === 'auto_wire') {
    targetNodes = scopedNodes.filter((n) => !n.archived && (deg.get(n.id) || 0) <= 1).slice(0, 24);
    taskTitle = '[蜂群管家] 自动织网与孤岛连线';
    instruction = [
      '你是运行在 Antigravity 原生模型上的「A2A 蜂群画布管家」。',
      '请调用 MCP 工具 `canvas_graph_read(action="full_graph")` 和按需 `node_card` 核查以下孤岛或低连通对话节点，找出真实存在上下游继承、代码复用或同主题演进关系的节点对。',
      '然后调用 `canvas_a2a_dispatch(action="upsert_edge", source=..., target=..., edgeType="feeds_context"|"depends_on"|"a2a_route", label=...)` 创建高置信度引用连线（严禁乱连无关系节点，严禁删除任何对话）。',
      '完成后输出一份简洁的连线清单与理由。',
      '',
      '待检节点：',
      ...targetNodes.map((n) => `- ${n.shortId} | ${n.tier}·${n.domain} | 星域:${n.projectName} | ${n.title}`),
    ].join('\n');
  } else if (validTask === 'organize_zones') {
    targetNodes = scopedNodes.filter((n) => !n.archived && (n.projectId === 'outside-of-project' || !n.title.startsWith('['))).slice(0, 24);
    taskTitle = '[蜂群管家] 星域归位与 S1-S4 分层整理';
    instruction = [
      '你是运行在 Antigravity 原生模型上的「A2A 蜂群画布管家」。',
      `现有星域列表：${graph.zones.map((z) => `${z.name}(${z.id})`).join(', ')}`,
      '请基于节点内容与所属业务域，调用 `canvas_a2a_dispatch(action="reassign_zone")` 或 `canvas_a2a_dispatch(action="update_node_meta")` 为零散节点补齐准确的 S1-S4 tier 与 domain。',
      '红线：严禁删除对话，严禁把未核实节点强行归档。完成后汇总改动清单。',
      '',
      '待整理节点：',
      ...targetNodes.map((n) => `- ${n.shortId} | 当前:${n.projectName} | ${n.title}`),
    ].join('\n');
  } else if (validTask === 'quota_audit') {
    targetNodes = [...scopedNodes].sort((a, b) => b.costScore - a.costScore).slice(0, 15);
    taskTitle = '[蜂群管家] 额度大户巡检与减噪建议';
    instruction = [
      '你是运行在 Antigravity 原生模型上的「A2A 蜂群画布管家」。',
      `当前轨迹总磁盘体量：${graph.stats.totalDiskMB} MB，估算总权重：${graph.quotaOverview.totalCostScore}。`,
      '请调用 `canvas_graph_read` 深入检查以下 Top 消耗对话，分析哪些属于活跃高价值主线（应保留）、哪些属于已完结大体积历史对话（建议用户手动确认无损归档减噪），输出结构化 Markdown 巡检报告（零删除、未经确认不得归档）。',
      '',
      'Top 体量节点：',
      ...targetNodes.map((n) => `- ${n.shortId} | ${n.costTier} (${n.costScore}, ${n.costSharePct}%) | ${n.stepCount}步 / ${n.fileSizeKB}KB | ${n.archived ? '已归档' : '活跃'} | ${n.title}`),
    ].join('\n');
  } else {
    targetNodes = scopedNodes.slice(0, 20);
    taskTitle = `[蜂群管家] ${truncateText(customInstruction || '自定义画布治理', 28)}`;
    instruction = [
      '你是运行在 Antigravity 原生模型上的「A2A 蜂群画布管家」。',
      `画布规模：${graph.stats.zoneCount} 个星域，${graph.stats.nodeCount} 个节点（${graph.stats.activeCount} 活跃 / ${graph.stats.archivedCount} 已归档），${graph.stats.edgeCount} 条边。`,
      '可使用 MCP 工具：`canvas_graph_read` 与 `canvas_a2a_dispatch`（严禁删除对话）。',
      '',
      `用户指令：${String(customInstruction || '').trim() || '巡检当前画布并提出优化建议'}`,
    ].join('\n');
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      taskType: validTask,
      model: validModel,
      title: taskTitle,
      targetNodeCount: targetNodes.length,
      promptPreview: instruction.slice(0, 1200),
    };
  }

  const res = await callLsRpc('CreateConversation', {
    title: taskTitle,
    model: validModel,
    tags: ['swarm-steward', 'a2a-canvas'],
    prompt: [{ text: instruction }],
  }, 8000);

  if (!res.ok) return { ok: false, error: `启动蜂群管家失败（${res.error}）` };
  const newId = res.data?.conversation?.id;
  if (!newId) return { ok: false, error: 'LS 未返回管家对话 ID' };

  const state = store.load();
  const run = {
    conversationId: newId,
    title: taskTitle,
    taskType: validTask,
    model: validModel,
    createdAt: new Date().toISOString(),
  };
  state.stewardRuns = [run, ...(state.stewardRuns || []).filter((r) => r.conversationId !== newId)].slice(0, 15);
  store.save(state);
  if (!lsCache.inflight && getLsConfig()) {
    lsCache.inflight = doFetchLs(2200).finally(() => { lsCache.inflight = null; });
  }

  return {
    ok: true,
    dryRun: false,
    conversationId: newId,
    title: taskTitle,
    taskType: validTask,
    model: validModel,
    deepLink: `conversation://${newId}`,
  };
}

export async function updateLsNodeMeta(store, conversationId, patch) {
  const state = store.load();
  const prev = state.nodeOverrides[conversationId] && typeof state.nodeOverrides[conversationId] === 'object'
    ? { ...state.nodeOverrides[conversationId] }
    : {};

  if (typeof patch.title === 'string' && patch.title.trim()) prev.title = patch.title.trim();
  if (typeof patch.tier === 'string' && VALID_TIER_KEYS.has(patch.tier)) prev.tier = patch.tier;
  if (typeof patch.domain === 'string' && VALID_DOMAIN_KEYS.has(patch.domain)) prev.domain = patch.domain;
  if (typeof patch.pinned === 'boolean') prev.pinned = patch.pinned;
  if (typeof patch.starred === 'boolean') prev.starred = patch.starred;
  if (typeof patch.archived === 'boolean') prev.archived = patch.archived;
  prev.updatedAt = new Date().toISOString();
  state.nodeOverrides[conversationId] = prev;
  store.save(state);

  const lsRes = await fetchLsConversations();
  if (!lsRes.ok) return { ok: true, lsSynced: false, error: lsRes.error, override: prev };
  const found = lsRes.conversations.find((c) => c.id === conversationId);
  const existingAnn = found?.annotations && typeof found.annotations === 'object' ? { ...found.annotations } : {};
  const nextAnn = { ...existingAnn };
  if (typeof patch.title === 'string' && patch.title.trim()) nextAnn.title = patch.title.trim();
  if (typeof patch.pinned === 'boolean') nextAnn.pinned = patch.pinned;
  if (typeof patch.starred === 'boolean') nextAnn.starred = patch.starred;
  if (typeof patch.archived === 'boolean') nextAnn.archived = patch.archived;
  if (patch.tier || patch.domain) {
    const keepTags = (Array.isArray(existingAnn.tags) ? existingAnn.tags : [])
      .filter((t) => typeof t === 'string' && !t.startsWith('tier:') && !t.startsWith('domain:'));
    if (patch.tier) keepTags.push(`tier:${patch.tier}`);
    if (patch.domain) keepTags.push(`domain:${patch.domain}`);
    nextAnn.tags = keepTags;
  }
  const upd = await callLsRpc('UpdateConversation', { conversationId, annotations: nextAnn }, 4500);
  if (!upd.ok) return { ok: true, lsSynced: false, error: upd.error, override: prev };
  if (found) {
    found.annotations = nextAnn;
    lsCache.epoch += 1;
    invalidateGraphCache();
  }
  return { ok: true, lsSynced: true, override: prev };
}

export async function hideSidebarConversations(store, { keepPinned = true, dryRun = false } = {}) {
  const lsRes = await fetchLsConversations();
  if (!lsRes.ok) {
    if (dryRun) {
      const graph = await buildGraphPayload(store);
      const targets = graph.nodes.filter((n) => !n.archived && !(keepPinned && n.pinned));
      return {
        ok: true,
        dryRun: true,
        lsAvailable: false,
        lsError: lsRes.error,
        keepPinned,
        wouldArchiveCount: targets.length,
        keptPinnedCount: keepPinned ? graph.nodes.filter((n) => !n.archived && n.pinned).length : 0,
        alreadyArchivedCount: graph.nodes.filter((n) => n.archived).length,
        sampleTitles: targets.slice(0, 6).map((n) => n.title),
      };
    }
    const bridgeCmd = `node "${BRIDGE_SCRIPT_PATH}" hide-sidebar ${keepPinned ? '--keep-pinned' : '--no-keep-pinned'}`;
    return {
      ok: false,
      needsHostBridge: true,
      bridgeCommand: bridgeCmd,
      error: '当前 MCP 进程未注入 ANTIGRAVITY_LS_ADDRESS，请通过侧边栏宿主联动或桥接命令执行。',
    };
  }

  const unarchived = lsRes.conversations.filter((c) => !c.annotations?.archived);
  const targets = unarchived.filter((c) => !(keepPinned && c.annotations?.pinned));
  const keptPinned = keepPinned ? unarchived.filter((c) => c.annotations?.pinned) : [];
  const alreadyArchived = lsRes.conversations.filter((c) => c.annotations?.archived);

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      lsAvailable: true,
      keepPinned,
      wouldArchiveCount: targets.length,
      keptPinnedCount: keptPinned.length,
      alreadyArchivedCount: alreadyArchived.length,
      sampleTitles: targets.slice(0, 6).map((c) => c.annotations?.title || c.state?.summary || c.id.slice(0, 8)),
    };
  }

  const snapshot = {
    createdAt: new Date().toISOString(),
    keepPinned,
    activeIdsBeforeHide: targets.map((c) => c.id),
    keptPinnedIds: keptPinned.map((c) => c.id),
    totalBefore: lsRes.conversations.length,
  };
  const state = store.load();
  state.sidebarHideSnapshot = snapshot;
  store.save(state);
  try { atomicWriteJson(SIDEBAR_BACKUP_PATH, snapshot); } catch { /* ignore */ }

  let archivedOk = 0;
  const failures = [];
  for (const conv of targets) {
    const ann = { ...(conv.annotations || {}), archived: true };
    const upd = await callLsRpc('UpdateConversation', { conversationId: conv.id, annotations: ann }, 4500);
    if (upd.ok) {
      conv.annotations = ann;
      archivedOk += 1;
    } else {
      failures.push({ id: conv.id.slice(0, 8), error: upd.error });
    }
  }
  if (archivedOk > 0) {
    lsCache.epoch += 1;
    invalidateGraphCache();
  }
  return {
    ok: failures.length === 0,
    dryRun: false,
    archivedCount: archivedOk,
    keptPinnedCount: keptPinned.length,
    failureCount: failures.length,
    failures: failures.slice(0, 5),
    snapshotAt: snapshot.createdAt,
    backupPath: SIDEBAR_BACKUP_PATH,
  };
}

export async function restoreSidebarConversations(store, { dryRun = false } = {}) {
  const state = store.load();
  const snapshot = state.sidebarHideSnapshot || safeReadJson(SIDEBAR_BACKUP_PATH);
  const targetIds = Array.isArray(snapshot?.activeIdsBeforeHide) ? snapshot.activeIdsBeforeHide : [];

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      hasSnapshot: targetIds.length > 0,
      wouldRestoreCount: targetIds.length,
      snapshotAt: snapshot?.createdAt || null,
    };
  }
  if (targetIds.length === 0) return { ok: false, error: '未找到可用的隐藏前快照，无法自动还原。' };

  const lsRes = await fetchLsConversations();
  if (!lsRes.ok) {
    const bridgeCmd = `node "${BRIDGE_SCRIPT_PATH}" restore-sidebar`;
    return {
      ok: false,
      needsHostBridge: true,
      bridgeCommand: bridgeCmd,
      error: '当前 MCP 进程未注入 ANTIGRAVITY_LS_ADDRESS，请通过侧边栏宿主联动或桥接命令执行。',
    };
  }
  const byId = new Map(lsRes.conversations.map((c) => [c.id, c]));

  let restoredOk = 0;
  const failures = [];
  for (const id of targetIds) {
    const conv = byId.get(id);
    if (!conv) continue;
    const ann = { ...(conv.annotations || {}), archived: false };
    const upd = await callLsRpc('UpdateConversation', { conversationId: id, annotations: ann }, 4500);
    if (upd.ok) {
      conv.annotations = ann;
      restoredOk += 1;
    } else {
      failures.push({ id: id.slice(0, 8), error: upd.error });
    }
  }
  if (restoredOk > 0) {
    lsCache.epoch += 1;
    invalidateGraphCache();
  }
  return {
    ok: failures.length === 0,
    dryRun: false,
    restoredCount: restoredOk,
    failureCount: failures.length,
    failures: failures.slice(0, 5),
    snapshotAt: snapshot?.createdAt || null,
  };
}
