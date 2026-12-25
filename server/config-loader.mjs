// DIY Configuration Loader for Antigravity Swarm Canvas
// Resolution order:
//   1. process.env.SWARM_CANVAS_CONFIG
//   2. <dataDir>/canvas.config.json
//   3. <pluginRoot>/canvas.config.json
//   4. Built-in open-source defaults

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const HOME = os.homedir();
const AG_DIR = path.join(HOME, '.gemini', 'antigravity');

export const DEFAULT_TIERS = [
  { key: 'S1', label: 'S1 一级活跃主线', short: 'S1 主线', desc: 'Core active engineering & creative mainlines', color: '#38bdf8' },
  { key: 'S2', label: 'S2 完结可复用基建', short: 'S2 基建', desc: 'Production tools, MCP bridges, rules & infrastructure', color: '#34d399' },
  { key: 'S3', label: 'S3 独立原型与课件', short: 'S3 原型', desc: 'Standalone prototypes, visualizations & deep dives', color: '#a78bfa' },
  { key: 'S4', label: 'S4 一次性整理与排障', short: 'S4 归档', desc: 'Maintenance, troubleshooting & archived sessions', color: '#94a3b8' },
];

export const DEFAULT_DOMAINS = [
  { key: '工程主线', short: '工程', label: '工程主线', color: '#38bdf8', patterns: ['feature', 'refactor', 'api', 'backend', 'frontend', 'cli', 'build'] },
  { key: '知识飞轮', short: '知识', label: '知识飞轮', color: '#2dd4bf', patterns: ['notebook', 'knowledge', 'wiki', 'obsidian', 'note', 'docs', '研究', '知识库'] },
  { key: '跨云桥接', short: '桥接', label: '跨云桥接', color: '#60a5fa', patterns: ['mcp', 'bridge', 'drive', 'cloud', 'connector', 'extension', '桥接', '网盘'] },
  { key: '平台治理', short: '治理', label: '平台治理', color: '#fbbf24', patterns: ['agent', 'governance', 'quota', 'ledger', 'workflow', 'skill', '治理', '规则'] },
  { key: '多端协同', short: '协同', label: '多端协同', color: '#818cf8', patterns: ['codex', 'claude', 'cursor', 'gemini', 'swarm', 'a2a', '协同'] },
  { key: '视觉与交互', short: '可视', label: '视觉与交互', color: '#f472b6', patterns: ['canvas', 'visual', 'html', 'ui', 'ux', '3d', 'galaxy', '可视化', '网页', '星系'] },
  { key: '架构与逆向', short: '架构', label: '架构与逆向', color: '#a78bfa', patterns: ['architecture', 'design', 'spec', 'protocol', 'audit', 'reverse', '架构', '逆向'] },
  { key: '影视创作', short: '创作', label: '影视创作', color: '#fb7185', patterns: ['video', 'film', 'script', 'storyboard', 'render', '影视', '分镜', '剪辑'] },
  { key: '排障与整理', short: '排障', label: '排障与整理', color: '#94a3b8', patterns: ['debug', 'fix', 'error', 'bug', 'cleanup', 'troubleshoot', '排障', '清理'] },
];

export const DEFAULT_KEYWORDS = [
  'mcp',
  'a2a',
  'swarm',
  'codex',
  'claude-code',
  'antigravity',
  'obsidian',
  'notebooklm',
  'canvas',
  'excalidraw',
  'sqlite',
  'workflow',
  'typescript',
  'python',
  'rust',
  'docker',
  'kubernetes',
  'github-actions',
  'casebook',
];

export const DEFAULT_CANVAS_CONFIG = {
  tiers: DEFAULT_TIERS,
  domains: DEFAULT_DOMAINS,
  knownKeywords: DEFAULT_KEYWORDS,
  defaults: {
    layoutMode: 'project_zones',
    skySkin: 'nebulapkm_void',
    skyFlow: 'normal',
    starIntensity: 'rich',
    galaxyMode: 'spiral',
    followHostLight: false,
    heatmapMode: false,
  },
  paths: {
    liveIndexPath: process.env.SWARM_CANVAS_LIVE_INDEX || '',
    catalogFallbackPath: process.env.SWARM_CANVAS_CATALOG_PATH || '',
    sidebarBackupPath: process.env.SWARM_CANVAS_BACKUP_PATH || path.join(AG_DIR, 'swarm_canvas_sidebar_snapshot.json'),
    agyBin: process.env.SWARM_CANVAS_AGY_BIN || '',
  },
  adapters: {
    antigravity: true,
    codex: false,
    claudeCode: false,
  },
};

function safeReadJson(fp) {
  try {
    if (!fp || !fs.existsSync(fp)) return null;
    const raw = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function loadCanvasConfig(dataDir = '') {
  const candidates = [
    process.env.SWARM_CANVAS_CONFIG,
    dataDir ? path.join(dataDir, 'canvas.config.json') : '',
    path.join(PLUGIN_ROOT, 'canvas.config.json'),
  ].filter(Boolean);

  let userCfg = null;
  let loadedFrom = null;
  for (const fp of candidates) {
    const parsed = safeReadJson(fp);
    if (parsed && typeof parsed === 'object') {
      userCfg = parsed;
      loadedFrom = fp;
      break;
    }
  }

  if (!userCfg) {
    return { ...structuredClone(DEFAULT_CANVAS_CONFIG), loadedFrom: null };
  }

  const tiers = Array.isArray(userCfg.tiers) && userCfg.tiers.length > 0 ? userCfg.tiers : DEFAULT_TIERS;
  const domains = Array.isArray(userCfg.domains) && userCfg.domains.length > 0 ? userCfg.domains : DEFAULT_DOMAINS;
  const extraKeywords = Array.isArray(userCfg.knownKeywords)
    ? userCfg.knownKeywords.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim().toLowerCase())
    : [];
  const knownKeywords = Array.from(new Set([...DEFAULT_KEYWORDS, ...extraKeywords]));

  return {
    tiers,
    domains,
    knownKeywords,
    defaults: { ...DEFAULT_CANVAS_CONFIG.defaults, ...(userCfg.defaults || {}) },
    paths: {
      liveIndexPath: userCfg.paths?.liveIndexPath || DEFAULT_CANVAS_CONFIG.paths.liveIndexPath,
      catalogFallbackPath: userCfg.paths?.catalogFallbackPath || DEFAULT_CANVAS_CONFIG.paths.catalogFallbackPath,
      sidebarBackupPath: userCfg.paths?.sidebarBackupPath || DEFAULT_CANVAS_CONFIG.paths.sidebarBackupPath,
      agyBin: userCfg.paths?.agyBin || DEFAULT_CANVAS_CONFIG.paths.agyBin,
    },
    adapters: { ...DEFAULT_CANVAS_CONFIG.adapters, ...(userCfg.adapters || {}) },
    loadedFrom,
  };
}
