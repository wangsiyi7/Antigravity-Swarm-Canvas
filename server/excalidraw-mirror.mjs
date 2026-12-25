// Decoupled Obsidian Excalidraw mirror manager & bidirectional fs.watch daemon (v5.1)
// Watches 5 live sources out-of-process:
//   1. <dataDir> (canvas_state.json)
//   2. ~/.gemini/antigravity/conversations (.db / .db-wal session activity)
//   3. ~/.gemini/antigravity/brain (task.md, artifacts & transcript logs)
//   4. workspaceDir + .git/logs/HEAD
//   5. outputFile itself (inbound commands from Obsidian Excalidraw -> Antigravity Composer)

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
  extractUserCommandsFromMarkdown,
  atomicWriteFile,
  buildOutputFileName,
} from './excalidraw-compiler.mjs';

const __filename = fileURLToPath(import.meta.url);
const HOME = os.homedir();
const AG_DIR = path.join(HOME, '.gemini', 'antigravity');
const BRAIN_DIR = path.join(AG_DIR, 'brain');
const CONVERSATIONS_DIR = path.join(AG_DIR, 'conversations');

function sha1(content) {
  return crypto.createHash('sha1').update(String(content || '')).digest('hex');
}

function getRegistryPath(dataDir) {
  return path.join(dataDir, 'excalidraw_watchers.json');
}

function getQueuePath(dataDir) {
  return path.join(dataDir, 'excalidraw_command_queue.json');
}

function readJsonArray(fp) {
  try {
    if (!fs.existsSync(fp)) return [];
    const data = JSON.parse(fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, ''));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function readRegistry(dataDir) {
  return readJsonArray(getRegistryPath(dataDir));
}

function writeRegistry(dataDir, list) {
  atomicWriteFile(getRegistryPath(dataDir), JSON.stringify(list, null, 2));
}

function readCommandQueue(dataDir) {
  return readJsonArray(getQueuePath(dataDir));
}

function writeCommandQueue(dataDir, list) {
  atomicWriteFile(getQueuePath(dataDir), JSON.stringify(list.slice(0, 50), null, 2));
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

// ---------------------------------------------------------------------------
// Bidirectional Command Queue (Excalidraw -> Antigravity Composer)
// ---------------------------------------------------------------------------

export function syncExcalidrawInbound(store, filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: true, added: 0, commands: [] };
  }
  const md = fs.readFileSync(filePath, 'utf8');
  const extracted = extractUserCommandsFromMarkdown(md);
  if (!extracted.ok) return { ok: false, error: extracted.error, added: 0, commands: [] };

  const queue = readCommandQueue(store.dataDir);
  const existingHashes = new Set(queue.map((q) => q.cmdHash));
  const newlyAdded = [];

  for (const cmd of extracted.commands) {
    if (existingHashes.has(cmd.cmdHash)) continue;
    const item = {
      commandId: `cmd_${crypto.randomBytes(4).toString('hex')}`,
      cmdHash: cmd.cmdHash,
      elementId: cmd.elementId,
      prompt: cmd.prompt,
      rawText: cmd.rawText,
      mode: cmd.mode,
      inInbox: cmd.inInbox,
      nearestContext: cmd.nearestContext || '',
      sourceFile: filePath,
      status: 'pending',
      receipt: '',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    newlyAdded.push(item);
    existingHashes.add(cmd.cmdHash);
  }

  if (newlyAdded.length > 0) {
    writeCommandQueue(store.dataDir, [...newlyAdded, ...queue]);
  }
  return { ok: true, added: newlyAdded.length, commands: newlyAdded };
}

export function pollExcalidrawCommands(store) {
  const watchers = readRegistry(store.dataDir);
  const scanned = new Set();
  let added = 0;

  for (const w of watchers) {
    const fp = w?.outputFile;
    if (!fp || scanned.has(fp)) continue;
    if (w.status === 'running' || fs.existsSync(fp)) {
      scanned.add(fp);
      const res = syncExcalidrawInbound(store, fp);
      if (res.ok) added += res.added;
    }
  }

  const queue = readCommandQueue(store.dataDir);
  const pending = queue.filter((q) => q.status === 'pending');
  return {
    ok: true,
    added,
    pending,
    recent: queue.slice(0, 15),
  };
}

export async function ackExcalidrawCommand(store, { commandId, status = 'synced_composer', receipt = '' } = {}) {
  if (!commandId) return { ok: false, error: '缺少 commandId' };
  const valid = new Set(['pending', 'synced_composer', 'dispatched', 'dismissed']);
  const nextStatus = valid.has(status) ? status : 'synced_composer';

  const queue = readCommandQueue(store.dataDir);
  const idx = queue.findIndex((q) => q.commandId === commandId);
  if (idx === -1) return { ok: false, error: `未找到指令：${commandId}` };

  queue[idx] = {
    ...queue[idx],
    status: nextStatus,
    receipt: String(receipt || '').slice(0, 180),
    updatedAt: new Date().toISOString(),
  };
  writeCommandQueue(store.dataDir, queue);

  // Refresh affected board receipts silently without touching user hand-drawn text
  const sourceFile = queue[idx].sourceFile;
  const watcher = readRegistry(store.dataDir).find((w) => w.outputFile === sourceFile);
  if (sourceFile && fs.existsSync(sourceFile) && watcher) {
    try {
      await exportToExcalidraw(store, {
        targetDir: watcher.targetDir,
        scope: watcher.scope,
        conversationId: watcher.conversationId,
        projectId: watcher.projectId,
        workspaceDir: watcher.workspaceDir,
        alsoRawJson: Boolean(watcher.alsoRawJson),
      });
    } catch { /* non-fatal receipt refresh */ }
  }

  return { ok: true, command: queue[idx] };
}

// ---------------------------------------------------------------------------
// Outbound Export & Watcher Lifecycle
// ---------------------------------------------------------------------------

export async function exportToExcalidraw(store, opts = {}) {
  const scope = ['global', 'project', 'conversation'].includes(opts.scope) ? opts.scope : 'global';
  const conversationId = String(opts.conversationId || '').trim();
  const projectId = String(opts.projectId || '').trim();
  const workspaceDir = String(opts.workspaceDir || '').trim();
  const alsoRawJson = Boolean(opts.alsoRawJson);
  const targetDir = resolveTargetDir(opts.targetDir);

  fs.mkdirSync(targetDir, { recursive: true });
  const graph = await buildGraphPayload(store, { forceRefresh: false });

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

  // Pull any new inbound commands before rewriting receipts
  let inboundAdded = 0;
  let existingMarkdown = '';
  if (fs.existsSync(outputFile)) {
    existingMarkdown = fs.readFileSync(outputFile, 'utf8');
    const inb = syncExcalidrawInbound(store, outputFile);
    if (inb.ok) inboundAdded = inb.added;
  }

  const commandQueue = readCommandQueue(store.dataDir);
  const compiled = compileExcalidrawDocument({
    graph,
    scope,
    conversationId,
    projectId,
    workspaceDir,
    existingMarkdown,
    commandQueue,
  });

  if (!compiled.ok) return compiled;

  atomicWriteFile(outputFile, compiled.markdown);
  const contentHash = sha1(compiled.markdown);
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
    contentHash,
    inboundAdded,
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
    pendingCommands: readCommandQueue(store.dataDir).filter((q) => q.status === 'pending').length,
  };
}

export async function startExcalidrawWatcher(store, opts = {}) {
  const scope = ['global', 'project', 'conversation'].includes(opts.scope) ? opts.scope : 'global';
  const conversationId = String(opts.conversationId || '').trim();
  const projectId = String(opts.projectId || '').trim();
  const workspaceDir = String(opts.workspaceDir || '').trim();
  const alsoRawJson = Boolean(opts.alsoRawJson);
  const autoDispatchCli = Boolean(opts.autoDispatchCli);
  const targetDir = resolveTargetDir(opts.targetDir);

  const initial = await exportToExcalidraw(store, {
    targetDir, scope, conversationId, projectId, workspaceDir, alsoRawJson,
  });
  if (!initial.ok) return initial;

  // Stop any stale watcher writing to the exact same outputFile before starting a fresh one
  const existing = readRegistry(store.dataDir);
  for (const w of existing) {
    if (w.outputFile === initial.outputFile && w.status === 'running' && isPidAlive(w.pid)) {
      try { process.kill(w.pid, 'SIGTERM'); } catch { /* ignore */ }
    }
  }

  const watchId = `xw_${crypto.randomBytes(4).toString('hex')}`;
  const args = [
    __filename,
    'watch',
    `--watch-id=${watchId}`,
    `--data-dir=${store.dataDir}`,
    `--target-dir=${targetDir}`,
    `--scope=${scope}`,
    `--output-file=${initial.outputFile}`,
  ];
  if (conversationId) args.push(`--conversation-id=${conversationId}`);
  if (projectId) args.push(`--project-id=${projectId}`);
  if (workspaceDir) args.push(`--workspace-dir=${workspaceDir}`);
  if (alsoRawJson) args.push('--also-raw-json');
  if (autoDispatchCli) args.push('--auto-dispatch-cli');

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
    autoDispatchCli,
    status: 'running',
    syncCount: 1,
    inboundCount: initial.inboundAdded || 0,
    startedAt: new Date().toISOString(),
    lastSyncAt: new Date().toISOString(),
  };

  const list = readRegistry(store.dataDir).filter((w) => w.outputFile !== initial.outputFile);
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

function tryDispatchViaAgyCli(cmd) {
  const agyCandidates = [
    path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'),
    'agy',
  ];
  const bin = agyCandidates.find((p) => p && (!p.includes('\\') || fs.existsSync(p)));
  if (!bin) return { ok: false, error: 'agy CLI not found' };
  const promptText = cmd.nearestContext
    ? `[Excalidraw 指令 · 上下文: ${cmd.nearestContext}]\n${cmd.prompt}`
    : cmd.prompt;
  try {
    const child = spawn(bin, ['-p', promptText], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1' },
    });
    child.unref();
    return { ok: true, pid: child.pid };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

async function runWatcherDaemon(opts) {
  const dataDir = path.resolve(opts['data-dir'] || AG_DIR);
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
  const autoDispatchCli = Boolean(opts['auto-dispatch-cli']);
  let outputFile = opts['output-file'] || '';
  let lastSelfWriteHash = outputFile && fs.existsSync(outputFile) ? sha1(fs.readFileSync(outputFile, 'utf8')) : '';

  let syncCount = 1;
  let inboundCount = 0;
  let outboundTimer = null;
  let inboundTimer = null;
  let syncing = false;
  let stopped = false;
  const watchers = [];

  const shutdown = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(outboundTimer);
    clearTimeout(inboundTimer);
    for (const w of watchers) {
      try { w.close(); } catch { /* ignore */ }
    }
    try { updateWatcherRecord(dataDir, watchId, { status: 'stopped', stoppedAt: new Date().toISOString() }); } catch { /* ignore */ }
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  const scheduleOutbound = () => {
    if (stopped) return;
    clearTimeout(outboundTimer);
    outboundTimer = setTimeout(async () => {
      if (stopped || syncing) return;
      syncing = true;
      try {
        const res = await exportToExcalidraw(store, exportOpts);
        if (res.ok) {
          syncCount += 1;
          inboundCount += res.inboundAdded || 0;
          outputFile = res.outputFile;
          lastSelfWriteHash = res.contentHash || '';
          updateWatcherRecord(dataDir, watchId, {
            syncCount,
            inboundCount,
            lastSyncAt: new Date().toISOString(),
            outputFile,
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

  const scheduleInbound = () => {
    if (stopped || !outputFile) return;
    clearTimeout(inboundTimer);
    inboundTimer = setTimeout(async () => {
      if (stopped || syncing || !fs.existsSync(outputFile)) return;
      try {
        const raw = fs.readFileSync(outputFile, 'utf8');
        const h = sha1(raw);
        if (h === lastSelfWriteHash) return; // Self-write suppression
        const inb = syncExcalidrawInbound(store, outputFile);
        if (inb.ok && inb.added > 0) {
          inboundCount += inb.added;
          if (autoDispatchCli) {
            for (const cmd of inb.commands) {
              if (cmd.mode === 'send_now' || cmd.mode === 'new_conversation') {
                const disp = tryDispatchViaAgyCli(cmd);
                if (disp.ok) {
                  await ackExcalidrawCommand(store, {
                    commandId: cmd.commandId,
                    status: 'dispatched',
                    receipt: `agy CLI PID ${disp.pid}`,
                  });
                }
              }
            }
          }
          scheduleOutbound();
        }
      } catch { /* ignore transient read while Obsidian saves */ }
    }, 900);
  };

  const tryWatch = (target, recursive = false, onChange = scheduleOutbound) => {
    try {
      if (!target || !fs.existsSync(target)) return;
      const w = fs.watch(target, { recursive }, () => onChange());
      w.on('error', () => { /* ignore transient fs errors */ });
      watchers.push(w);
    } catch { /* ignore unsupported watch target */ }
  };

  // 1. Swarm canvas state dir
  tryWatch(dataDir, false, scheduleOutbound);
  // 2. Antigravity conversations (.db / .db-wal real-time session monitor)
  tryWatch(CONVERSATIONS_DIR, false, scheduleOutbound);
  // 3. Antigravity brain dir / task.md / transcript logs
  if (exportOpts.conversationId) {
    tryWatch(path.join(BRAIN_DIR, exportOpts.conversationId), false, scheduleOutbound);
    tryWatch(path.join(BRAIN_DIR, exportOpts.conversationId, '.system_generated', 'logs'), false, scheduleOutbound);
  } else {
    tryWatch(BRAIN_DIR, false, scheduleOutbound);
  }
  // 4. Workspace & git HEAD log
  if (exportOpts.workspaceDir) {
    tryWatch(exportOpts.workspaceDir, false, scheduleOutbound);
    const gitHeadLog = path.join(exportOpts.workspaceDir, '.git', 'logs', 'HEAD');
    if (fs.existsSync(gitHeadLog)) tryWatch(gitHeadLog, false, scheduleOutbound);
  }
  // 5. Inbound Obsidian Excalidraw file (fast 900ms watch with self-write suppression)
  if (outputFile) {
    const outDir = path.dirname(outputFile);
    const outBase = path.basename(outputFile);
    try {
      if (fs.existsSync(outDir)) {
        const fw = fs.watch(outDir, (_evt, fname) => {
          if (!fname || String(fname) === outBase) scheduleInbound();
        });
        fw.on('error', () => { /* ignore transient fs errors */ });
        watchers.push(fw);
      }
    } catch { /* ignore */ }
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
    const dataDir = path.resolve(opts['data-dir'] || AG_DIR);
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
  if (sub === 'start-watch') {
    const dataDir = path.resolve(opts['data-dir'] || AG_DIR);
    const store = createStateStore(dataDir);
    const res = await startExcalidrawWatcher(store, {
      targetDir: opts['target-dir'] || '',
      scope: opts.scope || 'global',
      conversationId: opts['conversation-id'] || '',
      projectId: opts['project-id'] || '',
      workspaceDir: opts['workspace-dir'] || '',
      alsoRawJson: Boolean(opts['also-raw-json']),
      autoDispatchCli: Boolean(opts['auto-dispatch-cli']),
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  if (sub === 'watch') {
    await runWatcherDaemon(opts);
    return;
  }
  console.log(JSON.stringify({ ok: false, error: 'Usage: excalidraw-mirror.mjs <detect-vaults|export|start-watch|watch> [options]' }));
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  runCli().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    process.exit(1);
  });
}
