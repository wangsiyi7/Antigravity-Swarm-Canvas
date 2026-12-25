// Decoupled Obsidian Excalidraw mirror manager & independent fs.watch daemon (v5.0)
// Runs completely out-of-process from the Swarm Canvas UI & MCP server so neither can lag the other.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStateStore, buildGraphPayload } from './graph-engine.mjs';
import {
  detectObsidianVaults,
  compileExcalidrawDocument,
  atomicWriteFile,
  buildOutputFileName,
} from './excalidraw-compiler.mjs';

const __filename = fileURLToPath(import.meta.url);
const HOME = os.homedir();
const BRAIN_DIR = path.join(HOME, '.gemini', 'antigravity', 'brain');

function getRegistryPath(dataDir) {
  return path.join(dataDir, 'excalidraw_watchers.json');
}

function readRegistry(dataDir) {
  try {
    const fp = getRegistryPath(dataDir);
    if (!fs.existsSync(fp)) return [];
    const data = JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function writeRegistry(dataDir, list) {
  atomicWriteFile(getRegistryPath(dataDir), JSON.stringify(list, null, 2));
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function resolveTargetDir(targetDir) {
  if (targetDir && String(targetDir).trim()) return path.resolve(String(targetDir).trim());
  const vaults = detectObsidianVaults();
  if (vaults.length > 0) return vaults[0].suggestedDir;
  return path.join(os.homedir(), 'SwarmCanvas-Excalidraw');
}

export async function exportToExcalidraw(store, opts = {}) {
  const scope = ['global', 'project', 'conversation'].includes(opts.scope) ? opts.scope : 'global';
  const conversationId = String(opts.conversationId || '').trim();
  const projectId = String(opts.projectId || '').trim();
  const workspaceDir = String(opts.workspaceDir || '').trim();
  const alsoRawJson = Boolean(opts.alsoRawJson);
  const targetDir = resolveTargetDir(opts.targetDir);

  fs.mkdirSync(targetDir, { recursive: true });
  const graph = await buildGraphPayload(store, { forceRefresh: false });

  // Probe existing file name deterministically before compiling so we can perform non-destructive merge
  let label = 'global';
  let seed = 'global';
  if (scope === 'conversation' && conversationId) {
    const focus = graph.nodes.find((n) => n.id === conversationId || n.id.startsWith(conversationId));
    label = focus?.shortId || conversationId.slice(0, 8);
    seed = focus?.id || conversationId;
  } else if (scope === 'project' && projectId) {
    const zone = (graph.zones || []).find((z) => z.id === projectId);
    label = zone?.name || projectId;
    seed = projectId;
  }

  const fileName = buildOutputFileName(scope, label, seed);
  const outputFile = path.join(targetDir, fileName);
  const existingMarkdown = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8') : '';

  const compiled = compileExcalidrawDocument({
    graph,
    scope,
    conversationId,
    projectId,
    workspaceDir,
    existingMarkdown,
  });

  if (!compiled.ok) return compiled;

  atomicWriteFile(outputFile, compiled.markdown);
  let rawJsonFile = null;
  if (alsoRawJson) {
    rawJsonFile = outputFile.replace(/\.excalidraw\.md$/i, '.excalidraw');
    atomicWriteFile(rawJsonFile, compiled.rawJson);
  }

  return {
    ok: true,
    outputFile,
    rawJsonFile,
    targetDir,
    scope,
    stats: compiled.stats,
  };
}

export function listExcalidrawWatchers(store) {
  const list = readRegistry(store.dataDir);
  const enriched = list.map((w) => ({
    ...w,
    alive: w.status === 'running' && isPidAlive(w.pid),
  }));
  return {
    ok: true,
    watchers: enriched,
    detectedVaults: detectObsidianVaults(),
  };
}

export async function startExcalidrawWatcher(store, opts = {}) {
  const scope = ['global', 'project', 'conversation'].includes(opts.scope) ? opts.scope : 'global';
  const conversationId = String(opts.conversationId || '').trim();
  const projectId = String(opts.projectId || '').trim();
  const workspaceDir = String(opts.workspaceDir || '').trim();
  const alsoRawJson = Boolean(opts.alsoRawJson);
  const targetDir = resolveTargetDir(opts.targetDir);

  // Perform immediate initial export so the file exists right away
  const initial = await exportToExcalidraw(store, {
    targetDir, scope, conversationId, projectId, workspaceDir, alsoRawJson,
  });
  if (!initial.ok) return initial;

  const watchId = `xw_${crypto.randomBytes(4).toString('hex')}`;
  const args = [
    __filename,
    'watch',
    `--watch-id=${watchId}`,
    `--data-dir=${store.dataDir}`,
    `--target-dir=${targetDir}`,
    `--scope=${scope}`,
  ];
  if (conversationId) args.push(`--conversation-id=${conversationId}`);
  if (projectId) args.push(`--project-id=${projectId}`);
  if (workspaceDir) args.push(`--workspace-dir=${workspaceDir}`);
  if (alsoRawJson) args.push('--also-raw-json');

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env },
  });
  child.unref();

  const entry = {
    watchId,
    pid: child.pid,
    scope,
    conversationId,
    projectId,
    workspaceDir,
    targetDir,
    outputFile: initial.outputFile,
    rawJsonFile: initial.rawJsonFile,
    alsoRawJson,
    status: 'running',
    syncCount: 1,
    startedAt: new Date().toISOString(),
    lastSyncAt: new Date().toISOString(),
  };

  const list = readRegistry(store.dataDir).filter((w) => w.outputFile !== initial.outputFile || isPidAlive(w.pid));
  list.unshift(entry);
  writeRegistry(store.dataDir, list.slice(0, 20));

  return {
    ok: true,
    watcher: { ...entry, alive: true },
    initialStats: initial.stats,
  };
}

export function stopExcalidrawWatcher(store, watchId) {
  const list = readRegistry(store.dataDir);
  const idx = list.findIndex((w) => w.watchId === watchId);
  if (idx === -1) return { ok: false, error: `未找到监控任务：${watchId}` };

  const entry = list[idx];
  let signaled = false;
  if (isPidAlive(entry.pid)) {
    try {
      process.kill(entry.pid, 'SIGTERM');
      signaled = true;
    } catch {
      try { process.kill(entry.pid); signaled = true; } catch { /* ignore */ }
    }
  }

  list[idx] = {
    ...entry,
    status: 'stopped',
    stoppedAt: new Date().toISOString(),
  };
  writeRegistry(store.dataDir, list);

  return { ok: true, watchId, pid: entry.pid, signaled, alive: isPidAlive(entry.pid) };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) opts[a.slice(2, eq)] = a.slice(eq + 1);
      else opts[a.slice(2)] = true;
    }
  }
  return opts;
}

function updateWatcherRecord(dataDir, watchId, patch) {
  const list = readRegistry(dataDir);
  const idx = list.findIndex((w) => w.watchId === watchId);
  if (idx === -1) return;
  list[idx] = { ...list[idx], ...patch };
  writeRegistry(dataDir, list);
}

async function runWatcherDaemon(opts) {
  const dataDir = path.resolve(opts['data-dir'] || path.join(os.homedir(), '.gemini', 'antigravity'));
  const watchId = String(opts['watch-id'] || `xw_${process.pid}`);
  const store = createStateStore(dataDir);
  const exportOpts = {
    targetDir: opts['target-dir'] || '',
    scope: opts.scope || 'global',
    conversationId: opts['conversation-id'] || '',
    projectId: opts['project-id'] || '',
    workspaceDir: opts['workspace-dir'] || '',
    alsoRawJson: Boolean(opts['also-raw-json']),
  };

  let syncCount = 1;
  let debounceTimer = null;
  let syncing = false;
  let stopped = false;
  const watchers = [];

  const shutdown = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(debounceTimer);
    for (const w of watchers) {
      try { w.close(); } catch { /* ignore */ }
    }
    try { updateWatcherRecord(dataDir, watchId, { status: 'stopped', stoppedAt: new Date().toISOString() }); } catch { /* ignore */ }
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  const scheduleSync = () => {
    if (stopped) return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      if (stopped || syncing) return;
      syncing = true;
      try {
        const res = await exportToExcalidraw(store, exportOpts);
        if (res.ok) {
          syncCount += 1;
          updateWatcherRecord(dataDir, watchId, {
            syncCount,
            lastSyncAt: new Date().toISOString(),
            outputFile: res.outputFile,
            lastError: null,
          });
        } else {
          updateWatcherRecord(dataDir, watchId, { lastError: res.error || 'sync failed' });
        }
      } catch (err) {
        updateWatcherRecord(dataDir, watchId, { lastError: err?.message || String(err) });
      } finally {
        syncing = false;
      }
    }, 2000);
  };

  const tryWatch = (target, recursive = false) => {
    try {
      if (!target || !fs.existsSync(target)) return;
      const w = fs.watch(target, { recursive }, () => scheduleSync());
      w.on('error', () => { /* ignore transient fs errors */ });
      watchers.push(w);
    } catch { /* ignore unsupported watch target */ }
  };

  tryWatch(dataDir, false);
  if (exportOpts.conversationId) {
    tryWatch(path.join(BRAIN_DIR, exportOpts.conversationId), false);
  } else {
    tryWatch(BRAIN_DIR, false);
  }
  if (exportOpts.workspaceDir) {
    tryWatch(exportOpts.workspaceDir, false);
    const gitHeadLog = path.join(exportOpts.workspaceDir, '.git', 'logs', 'HEAD');
    if (fs.existsSync(gitHeadLog)) tryWatch(gitHeadLog, false);
  }

  // Keep alive cleanly until SIGTERM/SIGINT
  const keepAlive = setInterval(() => {
    if (stopped) clearInterval(keepAlive);
  }, 60000);
}

async function runCli() {
  const sub = process.argv[2];
  const opts = parseCliArgs(process.argv.slice(3));
  if (sub === 'detect-vaults') {
    console.log(JSON.stringify({ ok: true, vaults: detectObsidianVaults() }, null, 2));
    return;
  }
  if (sub === 'export') {
    const dataDir = path.resolve(opts['data-dir'] || path.join(os.homedir(), '.gemini', 'antigravity'));
    const store = createStateStore(dataDir);
    const res = await exportToExcalidraw(store, {
      targetDir: opts['target-dir'] || '',
      scope: opts.scope || 'global',
      conversationId: opts['conversation-id'] || '',
      projectId: opts['project-id'] || '',
      workspaceDir: opts['workspace-dir'] || '',
      alsoRawJson: Boolean(opts['also-raw-json']),
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  if (sub === 'watch') {
    await runWatcherDaemon(opts);
    return;
  }
  console.log(JSON.stringify({ ok: false, error: 'Usage: excalidraw-mirror.mjs <detect-vaults|export|watch> [options]' }));
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  runCli().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    process.exit(1);
  });
}
