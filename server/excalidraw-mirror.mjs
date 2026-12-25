// Decoupled Obsidian Excalidraw mirror manager & bidirectional fs.watch daemon (v6.0)
// Watches 5 live sources out-of-process with 3.5s self-write cooldown + EBUSY retry:
//   1. <dataDir> (canvas_state.json)
//   2. ~/.gemini/antigravity/conversations (.db / .db-wal session activity)
//   3. ~/.gemini/antigravity/brain (task.md, artifacts & transcript logs)
//   4. workspaceDir + .git/logs/HEAD
//   5. outputFile itself (inbound commands from Obsidian Excalidraw -> Antigravity Composer)
// New in v6.0: animateExcalidrawDraw() beat-by-beat live draw + installObsidianLiveDrawScript()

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
  buildBeatFrames,
  extractUserCommandsFromMarkdown,
  atomicWriteFile,
  buildOutputFileName,
} from './excalidraw-compiler.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const HOME = os.homedir();
const AG_DIR = path.join(HOME, '.gemini', 'antigravity');
const BRAIN_DIR = path.join(AG_DIR, 'brain');
const CONVERSATIONS_DIR = path.join(AG_DIR, 'conversations');
const LIVE_DRAW_TEMPLATE = path.join(__dirname, 'excalidraw-scripts', 'antigravity-live-draw.md');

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

function readRegistry(dataDir) { return readJsonArray(getRegistryPath(dataDir)); }
function writeRegistry(dataDir, list) { atomicWriteFile(getRegistryPath(dataDir), JSON.stringify(list, null, 2)); }
function readCommandQueue(dataDir) { return readJsonArray(getQueuePath(dataDir)); }
function writeCommandQueue(dataDir, list) { atomicWriteFile(getQueuePath(dataDir), JSON.stringify(list.slice(0, 50), null, 2)); }

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

function resolveTargetDir(targetDir) {
  if (targetDir && String(targetDir).trim()) return path.resolve(String(targetDir).trim());
  const vaults = detectObsidianVaults();
  if (vaults.length > 0) return vaults[0].suggestedDir;
  return path.join(os.homedir(), 'SwarmCanvas-Excalidraw');
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Obsidian ExcalidrawAutomate Live Draw Script Installer
// ---------------------------------------------------------------------------

export function installObsidianLiveDrawScript(vaultPath = '') {
  const vaults = detectObsidianVaults();
  const targetVault = vaultPath ? path.resolve(vaultPath) : (vaults[0]?.path || '');
  if (!targetVault || !fs.existsSync(targetVault)) {
    return { ok: false, error: '未检测到有效的 Obsidian Vault 目录' };
  }
  let scriptFolder = 'Excalidraw/Scripts';
  try {
    const dataJsonPath = path.join(targetVault, '.obsidian', 'plugins', 'obsidian-excalidraw-plugin', 'data.json');
    if (fs.existsSync(dataJsonPath)) {
      const cfg = JSON.parse(fs.readFileSync(dataJsonPath, 'utf8').replace(/^\uFEFF/, ''));
      if (cfg?.scriptFolderPath && typeof cfg.scriptFolderPath === 'string') {
        scriptFolder = cfg.scriptFolderPath.trim();
      }
    }
  } catch { /* use default */ }

  if (!fs.existsSync(LIVE_DRAW_TEMPLATE)) {
    return { ok: false, error: `缺少脚本模板：${LIVE_DRAW_TEMPLATE}` };
  }
  const destDir = path.join(targetVault, scriptFolder);
  fs.mkdirSync(destDir, { recursive: true });
  const destFile = path.join(destDir, 'Antigravity Live Draw.md');
  atomicWriteFile(destFile, fs.readFileSync(LIVE_DRAW_TEMPLATE, 'utf8'));
  return { ok: true, vaultPath: targetVault, scriptFolder, scriptFile: destFile };
}

// ---------------------------------------------------------------------------
// Bidirectional Command Queue (Excalidraw -> Antigravity Composer)
// ---------------------------------------------------------------------------

export function syncExcalidrawInbound(store, filePath) {
  if (!filePath || !fs.existsSync(filePath)) return { ok: true, added: 0, commands: [] };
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
  if (newlyAdded.length > 0) writeCommandQueue(store.dataDir, [...newlyAdded, ...queue]);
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
  return { ok: true, added, pending: queue.filter((q) => q.status === 'pending'), recent: queue.slice(0, 15) };
}

export async function ackExcalidrawCommand(store, { commandId, status = 'synced_composer', receipt = '' } = {}) {
  if (!commandId) return { ok: false, error: '缺少 commandId' };
  const valid = new Set(['pending', 'synced_composer', 'dispatched', 'dismissed']);
  const nextStatus = valid.has(status) ? status : 'synced_composer';
  const queue = readCommandQueue(store.dataDir);
  const idx = queue.findIndex((q) => q.commandId === commandId);
  if (idx === -1) return { ok: false, error: `未找到指令：${commandId}` };

  queue[idx] = { ...queue[idx], status: nextStatus, receipt: String(receipt || '').slice(0, 180), updatedAt: new Date().toISOString() };
  writeCommandQueue(store.dataDir, queue);

  const sourceFile = queue[idx].sourceFile;
  const watcher = readRegistry(store.dataDir).find((w) => w.outputFile === sourceFile);
  if (sourceFile && fs.existsSync(sourceFile) && watcher) {
    try {
      await exportToExcalidraw(store, {
        targetDir: watcher.targetDir, scope: watcher.scope,
        conversationId: watcher.conversationId, projectId: watcher.projectId,
        workspaceDir: watcher.workspaceDir, alsoRawJson: Boolean(watcher.alsoRawJson),
      });
    } catch { /* non-fatal */ }
  }
  return { ok: true, command: queue[idx] };
}

// ---------------------------------------------------------------------------
// Outbound Export, Live Beat-by-Beat Animation & Watcher Lifecycle
// ---------------------------------------------------------------------------

async function compileForExport(store, opts = {}) {
  const scope = ['global', 'project', 'conversation'].includes(opts.scope) ? opts.scope : 'global';
  const conversationId = String(opts.conversationId || '').trim();
  const projectId = String(opts.projectId || '').trim();
  const workspaceDir = String(opts.workspaceDir || '').trim();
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

  let inboundAdded = 0;
  let existingMarkdown = '';
  if (fs.existsSync(outputFile)) {
    existingMarkdown = fs.readFileSync(outputFile, 'utf8');
    const inb = syncExcalidrawInbound(store, outputFile);
    if (inb.ok) inboundAdded = inb.added;
  }

  const commandQueue = readCommandQueue(store.dataDir);
  const compiled = compileExcalidrawDocument({
    graph, scope, conversationId, projectId, workspaceDir, existingMarkdown, commandQueue,
  });
  return { compiled, outputFile, targetDir, scope, inboundAdded };
}

export async function exportToExcalidraw(store, opts = {}) {
  const { compiled, outputFile, targetDir, scope, inboundAdded } = await compileForExport(store, opts);
  if (!compiled.ok) return compiled;

  atomicWriteFile(outputFile, compiled.markdown);
  const contentHash = sha1(compiled.markdown);
  let rawJsonFile = null;
  if (opts.alsoRawJson) {
    rawJsonFile = outputFile.replace(/\.excalidraw\.md$/i, '.excalidraw');
    atomicWriteFile(rawJsonFile, compiled.rawJson);
  }
  return {
    ok: true, outputFile, rawJsonFile, targetDir, scope,
    archetype: compiled.archetype, contentHash, inboundAdded, stats: compiled.stats,
  };
}

export async function animateExcalidrawDraw(store, opts = {}) {
  const beatDelayMs = Math.max(20, Math.min(2000, Number(opts.beatDelayMs || 450)));
  const { compiled, outputFile, targetDir, scope } = await compileForExport(store, opts);
  if (!compiled.ok) return compiled;

  const frames = buildBeatFrames(compiled);
  for (let i = 0; i < frames.length; i++) {
    atomicWriteFile(outputFile, frames[i].markdown);
    if (i < frames.length - 1) await delay(beatDelayMs);
  }
  // Final authoritative full write with latest raw JSON optional
  atomicWriteFile(outputFile, compiled.markdown);
  let rawJsonFile = null;
  if (opts.alsoRawJson) {
    rawJsonFile = outputFile.replace(/\.excalidraw\.md$/i, '.excalidraw');
    atomicWriteFile(rawJsonFile, compiled.rawJson);
  }
  return {
    ok: true, outputFile, rawJsonFile, targetDir, scope,
    archetype: compiled.archetype, beatCount: frames.length, beatDelayMs, stats: compiled.stats,
  };
}

export function listExcalidrawWatchers(store) {
  const list = readRegistry(store.dataDir);
  const enriched = list.map((w) => ({ ...w, alive: w.status === 'running' && isPidAlive(w.pid) }));
  return {
    ok: true, watchers: enriched, detectedVaults: detectObsidianVaults(),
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

  const initial = await exportToExcalidraw(store, { targetDir, scope, conversationId, projectId, workspaceDir, alsoRawJson });
  if (!initial.ok) return initial;

  // Cleanly stop any prior watcher on the same outputFile
  const existing = readRegistry(store.dataDir);
  for (const w of existing) {
    if (w.outputFile === initial.outputFile && w.status === 'running' && isPidAlive(w.pid)) {
      try { process.kill(w.pid, 'SIGTERM'); } catch { /* ignore */ }
    }
  }

  const watchId = `xw_${crypto.randomBytes(4).toString('hex')}`;
  const args = [
    __filename, 'watch',
    `--watch-id=${watchId}`, `--data-dir=${store.dataDir}`,
    `--target-dir=${targetDir}`, `--scope=${scope}`, `--output-file=${initial.outputFile}`,
  ];
  if (conversationId) args.push(`--conversation-id=${conversationId}`);
  if (projectId) args.push(`--project-id=${projectId}`);
  if (workspaceDir) args.push(`--workspace-dir=${workspaceDir}`);
  if (alsoRawJson) args.push('--also-raw-json');
  if (autoDispatchCli) args.push('--auto-dispatch-cli');

  const child = spawn(process.execPath, args, {
    detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env },
  });
  child.unref();

  const entry = {
    watchId, pid: child.pid, scope, archetype: initial.archetype,
    conversationId, projectId, workspaceDir, targetDir,
    outputFile: initial.outputFile, rawJsonFile: initial.rawJsonFile,
    alsoRawJson, autoDispatchCli, status: 'running', syncCount: 1,
    inboundCount: initial.inboundAdded || 0,
    startedAt: new Date().toISOString(), lastSyncAt: new Date().toISOString(),
  };

  const list = readRegistry(store.dataDir).filter((w) => w.outputFile !== initial.outputFile);
  list.unshift(entry);
  writeRegistry(store.dataDir, list.slice(0, 20));
  return { ok: true, watcher: { ...entry, alive: true }, initialStats: initial.stats };
}

export function stopExcalidrawWatcher(store, watchId) {
  const list = readRegistry(store.dataDir);
  const idx = list.findIndex((w) => w.watchId === watchId);
  if (idx === -1) return { ok: false, error: `未找到监控任务：${watchId}` };
  const entry = list[idx];
  let signaled = false;
  if (isPidAlive(entry.pid)) {
    try { process.kill(entry.pid, 'SIGTERM'); signaled = true; }
    catch { try { process.kill(entry.pid); signaled = true; } catch { /* ignore */ } }
  }
  list[idx] = { ...entry, status: 'stopped', stoppedAt: new Date().toISOString() };
  writeRegistry(store.dataDir, list);
  return { ok: true, watchId, pid: entry.pid, signaled, alive: isPidAlive(entry.pid) };
}

function parseCliArgs(argv) {
  const opts = {};
  for (const a of argv) {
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
  const agyCandidates = [path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe'), 'agy'];
  const bin = agyCandidates.find((p) => p && (!p.includes('\\') || fs.existsSync(p)));
  if (!bin) return { ok: false, error: 'agy CLI not found' };
  const promptText = cmd.nearestContext ? `[Excalidraw 指令 · 上下文: ${cmd.nearestContext}]\n${cmd.prompt}` : cmd.prompt;
  try {
    const child = spawn(bin, ['-p', promptText], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, PYTHONUTF8: '1' } });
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
  let lastSelfWriteAt = Date.now();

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
    for (const w of watchers) { try { w.close(); } catch { /* ignore */ } }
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
          lastSelfWriteAt = Date.now();
          updateWatcherRecord(dataDir, watchId, {
            syncCount, inboundCount, archetype: res.archetype,
            lastSyncAt: new Date().toISOString(), outputFile, lastError: null,
          });
        } else {
          updateWatcherRecord(dataDir, watchId, { lastError: res.error || 'sync failed' });
        }
      } catch (err) {
        updateWatcherRecord(dataDir, watchId, { lastError: err?.message || String(err) });
      } finally {
        syncing = false;
      }
    }, 2400);
  };

  const scheduleInbound = () => {
    if (stopped || !outputFile) return;
    clearTimeout(inboundTimer);
    inboundTimer = setTimeout(async () => {
      if (stopped || syncing || !fs.existsSync(outputFile)) return;
      if (Date.now() - lastSelfWriteAt < 3500) return; // 3.5s self-write cooldown
      try {
        const raw = fs.readFileSync(outputFile, 'utf8');
        if (sha1(raw) === lastSelfWriteHash) return;
        const inb = syncExcalidrawInbound(store, outputFile);
        if (inb.ok && inb.added > 0) {
          inboundCount += inb.added;
          if (autoDispatchCli) {
            for (const cmd of inb.commands) {
              if (cmd.mode === 'send_now' || cmd.mode === 'new_conversation') {
                const disp = tryDispatchViaAgyCli(cmd);
                if (disp.ok) await ackExcalidrawCommand(store, { commandId: cmd.commandId, status: 'dispatched', receipt: `agy CLI PID ${disp.pid}` });
              }
            }
          }
          scheduleOutbound();
        }
      } catch { /* ignore transient save lock */ }
    }, 900);
  };

  const tryWatch = (target, onChange = scheduleOutbound) => {
    try {
      if (!target || !fs.existsSync(target)) return;
      const w = fs.watch(target, { recursive: false }, () => onChange());
      w.on('error', () => {});
      watchers.push(w);
    } catch { /* ignore */ }
  };

  tryWatch(dataDir, scheduleOutbound);
  tryWatch(CONVERSATIONS_DIR, scheduleOutbound);
  if (exportOpts.conversationId) {
    tryWatch(path.join(BRAIN_DIR, exportOpts.conversationId), scheduleOutbound);
    tryWatch(path.join(BRAIN_DIR, exportOpts.conversationId, '.system_generated', 'logs'), scheduleOutbound);
  } else {
    tryWatch(BRAIN_DIR, scheduleOutbound);
  }
  if (exportOpts.workspaceDir) {
    tryWatch(exportOpts.workspaceDir, scheduleOutbound);
    const gitHeadLog = path.join(exportOpts.workspaceDir, '.git', 'logs', 'HEAD');
    if (fs.existsSync(gitHeadLog)) tryWatch(gitHeadLog, scheduleOutbound);
  }
  if (outputFile) {
    const outDir = path.dirname(outputFile);
    const outBase = path.basename(outputFile);
    try {
      if (fs.existsSync(outDir)) {
        const fw = fs.watch(outDir, (_evt, fname) => { if (!fname || String(fname) === outBase) scheduleInbound(); });
        fw.on('error', () => {});
        watchers.push(fw);
      }
    } catch { /* ignore */ }
  }

  const keepAlive = setInterval(() => { if (stopped) clearInterval(keepAlive); }, 60000);
  void keepAlive;
}

async function runCli() {
  const sub = process.argv[2];
  const opts = parseCliArgs(process.argv.slice(3));
  const dataDir = path.resolve(opts['data-dir'] || AG_DIR);
  const store = createStateStore(dataDir);
  if (sub === 'detect-vaults') {
    console.log(JSON.stringify({ ok: true, vaults: detectObsidianVaults() }, null, 2));
    return;
  }
  if (sub === 'install-script') {
    const res = installObsidianLiveDrawScript(opts['vault-path'] || '');
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  if (sub === 'export') {
    const res = await exportToExcalidraw(store, {
      targetDir: opts['target-dir'] || '', scope: opts.scope || 'global',
      conversationId: opts['conversation-id'] || '', projectId: opts['project-id'] || '',
      workspaceDir: opts['workspace-dir'] || '', alsoRawJson: Boolean(opts['also-raw-json']),
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  if (sub === 'animate-draw') {
    const res = await animateExcalidrawDraw(store, {
      targetDir: opts['target-dir'] || '', scope: opts.scope || 'global',
      conversationId: opts['conversation-id'] || '', projectId: opts['project-id'] || '',
      workspaceDir: opts['workspace-dir'] || '', alsoRawJson: Boolean(opts['also-raw-json']),
      beatDelayMs: opts['beat-delay-ms'] || 450,
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  if (sub === 'start-watch') {
    const res = await startExcalidrawWatcher(store, {
      targetDir: opts['target-dir'] || '', scope: opts.scope || 'global',
      conversationId: opts['conversation-id'] || '', projectId: opts['project-id'] || '',
      workspaceDir: opts['workspace-dir'] || '', alsoRawJson: Boolean(opts['also-raw-json']),
      autoDispatchCli: Boolean(opts['auto-dispatch-cli']),
    });
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.ok ? 0 : 1);
  }
  if (sub === 'watch') {
    await runWatcherDaemon(opts);
    return;
  }
  console.log(JSON.stringify({ ok: false, error: 'Usage: excalidraw-mirror.mjs <detect-vaults|install-script|export|animate-draw|start-watch|watch> [options]' }));
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  runCli().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    process.exit(1);
  });
}
