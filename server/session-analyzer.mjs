// Zero-dependency Antigravity session long-chain semantic analyzer (v7.0)
// Parses ~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl safely
// to extract real multi-turn conversation chains, file dependency clusters,
// error->fix causal loops, model/token/tool telemetry, and automatic narrative archetype.
// v7.0: File-fingerprint LRU cache (cap 64) keyed on transcript (ino:size:mtimeMs) & brain mtimeMs.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getNativeSwarmDetail } from './swarm-reader.mjs';

const HOME = os.homedir();
const BRAIN_DIR = path.join(HOME, '.gemini', 'antigravity', 'brain');
const MAX_FULL_READ_BYTES = 4 * 1024 * 1024;
const HEAD_SLICE_BYTES = 1.5 * 1024 * 1024;
const TAIL_SLICE_BYTES = 2.0 * 1024 * 1024;
const SESSION_ANALYSIS_CACHE_MAX = 64;
const sessionAnalysisCache = new Map();

function statTranscriptFingerprint(fp) {
  if (!fp) return '0';
  try {
    const st = fs.statSync(fp);
    return `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return '0';
  }
}

function statDirMtime(fp) {
  if (!fp) return '0';
  try {
    return String(fs.statSync(fp).mtimeMs);
  } catch {
    return '0';
  }
}

function statSwarmFingerprint(fullId) {
  const swarmDir = path.join(BRAIN_DIR, fullId, '.system_generated', 'swarm');
  const dirMtime = statDirMtime(swarmDir);
  if (dirMtime === '0') return '0';
  return [
    dirMtime,
    statTranscriptFingerprint(path.join(swarmDir, 'board.jsonl')),
    statDirMtime(path.join(swarmDir, 'members.json')),
    statDirMtime(path.join(swarmDir, 'plan.json')),
    statDirMtime(path.join(swarmDir, 'view.json')),
  ].join(':');
}

function serializeAnalysisOpts(opts) {
  if (!opts || typeof opts !== 'object') return '{}';
  if (!Object.prototype.hasOwnProperty.call(opts, 'graph')) {
    return JSON.stringify(opts);
  }
  const scalarOpts = {};
  for (const [k, v] of Object.entries(opts)) {
    if (k !== 'graph') scalarOpts[k] = v;
  }
  return JSON.stringify(scalarOpts);
}

function setSessionAnalysisCache(slotKey, fingerprint, value) {
  sessionAnalysisCache.delete(slotKey);
  sessionAnalysisCache.set(slotKey, { key: fingerprint, value });
  if (sessionAnalysisCache.size > SESSION_ANALYSIS_CACHE_MAX) {
    const oldest = sessionAnalysisCache.keys().next().value;
    if (oldest !== undefined) sessionAnalysisCache.delete(oldest);
  }
}

function cleanUserText(raw) {
  let s = String(raw || '');
  const reqMatch = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch) s = reqMatch[1];
  s = s.replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, '')
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s;
}

function unquoteArg(v) {
  if (typeof v !== 'string') return '';
  let s = v.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    try { s = JSON.parse(s); } catch { s = s.slice(1, -1); }
  }
  return s;
}

function extractFilePathFromToolCall(tc) {
  const name = String(tc?.name || '');
  const args = tc?.args || {};
  if (!['read_file', 'edit_file', 'write_file', 'view_file', 'multi_replace_file_content'].includes(name)) return null;
  const rawPath = unquoteArg(args.Path || args.path || args.TargetFile || '');
  if (!rawPath || rawPath.length < 3) return null;
  return {
    name,
    path: rawPath.replace(/\\/g, '/'),
    isWrite: name === 'edit_file' || name === 'write_file' || name === 'multi_replace_file_content',
  };
}

function shortFileBase(fp) {
  const parts = String(fp || '').split('/').filter(Boolean);
  return parts[parts.length - 1] || fp;
}

function dirClusterName(fp) {
  const parts = String(fp || '').split('/').filter(Boolean);
  if (parts.length <= 1) return 'root';
  const parent = parts[parts.length - 2];
  const grand = parts.length >= 3 ? parts[parts.length - 3] : '';
  if (['server', 'web', 'scripts', 'docs', 'src', 'app', 'lib', 'components', 'adapters', 'assets'].includes(parent)) {
    return `${parent}/`;
  }
  if (grand && parent.length <= 18) return `${grand}/${parent}/`;
  return `${parent}/`;
}

function readTranscriptLinesBounded(fp) {
  if (!fp || !fs.existsSync(fp)) return { lines: [], truncated: false, totalBytes: 0 };
  const st = fs.statSync(fp);
  const totalBytes = st.size;
  if (totalBytes <= MAX_FULL_READ_BYTES) {
    const raw = fs.readFileSync(fp, 'utf8');
    return { lines: raw.split(/\r?\n/).filter(Boolean), truncated: false, totalBytes };
  }
  // Bounded head + tail read for huge 4000+ step logs (< 50ms, zero OOM)
  const fd = fs.openSync(fp, 'r');
  try {
    const headBuf = Buffer.alloc(HEAD_SLICE_BYTES);
    const tailBuf = Buffer.alloc(TAIL_SLICE_BYTES);
    fs.readSync(fd, headBuf, 0, HEAD_SLICE_BYTES, 0);
    fs.readSync(fd, tailBuf, 0, TAIL_SLICE_BYTES, Math.max(0, totalBytes - TAIL_SLICE_BYTES));
    const headLines = headBuf.toString('utf8').split(/\r?\n/).slice(0, -1).filter(Boolean);
    const tailLines = tailBuf.toString('utf8').split(/\r?\n/).slice(1).filter(Boolean);
    return { lines: [...headLines, ...tailLines], truncated: true, totalBytes };
  } finally {
    fs.closeSync(fd);
  }
}

export function findTranscriptFile(conversationId) {
  if (!conversationId) return '';
  const fp = path.join(BRAIN_DIR, conversationId, '.system_generated', 'logs', 'transcript.jsonl');
  return fs.existsSync(fp) ? fp : '';
}

export function findBestStoryConversation(graph, preferredConvId = '', workspaceDir = '') {
  if (preferredConvId && findTranscriptFile(preferredConvId)) return preferredConvId;
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const wsName = workspaceDir ? path.basename(workspaceDir).toLowerCase() : '';

  // Prefer node matching workspace or currently running with a real transcript
  const candidates = [...nodes]
    .filter((n) => findTranscriptFile(n.id))
    .sort((a, b) => {
      const score = (x) => (x.execSpace === 'running' ? 120 : 0)
        + (wsName && String(x.projectName || x.title || '').toLowerCase().includes(wsName) ? 60 : 0)
        + Math.min(40, (x.stepCount || 0) / 25)
        + (x.nativeSwarm ? 35 : 0);
      return score(b) - score(a);
    });
  if (candidates[0]) return candidates[0].id;

  // Fallback: newest transcript on disk
  let best = { id: '', mtime: 0 };
  try {
    if (fs.existsSync(BRAIN_DIR)) {
      for (const name of fs.readdirSync(BRAIN_DIR)) {
        if (!/^[0-9a-f-]{8,}$/i.test(name)) continue;
        const fp = findTranscriptFile(name);
        if (!fp) continue;
        try {
          const mt = fs.statSync(fp).mtimeMs;
          if (mt > best.mtime) best = { id: name, mtime: mt };
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }
  return best.id;
}

export function analyzeSessionTranscript(conversationId, opts = {}) {
  const { graph = null, maxTurns = 12 } = opts || {};
  const empty = {
    ok: false,
    conversationId: conversationId || '',
    shortId: String(conversationId || '').slice(0, 8),
    title: '',
    archetype: 'architecture_research',
    turns: [],
    totalTurns: 0,
    totalSteps: 0,
    fileGraph: { files: [], clusters: [], coEditEdges: [] },
    errorLoops: [],
    artifacts: [],
    checkpoints: [],
    telemetry: { totalInTokens: 0, totalOutTokens: 0, totalCacheTokens: 0, models: [], tools: [], turnTokenSeries: [] },
    dependencies: { swarm: null, linkedNodes: [] },
    truncated: false,
    transcriptBytes: 0,
  };
  if (!conversationId) return empty;

  const nodeMeta = (graph?.nodes || []).find((n) => n.id === conversationId || n.id.startsWith(conversationId)) || null;
  const fullId = nodeMeta?.id || conversationId;
  const brainDir = path.join(BRAIN_DIR, fullId);
  const transcriptPath = path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl');
  const trSig = statTranscriptFingerprint(transcriptPath);
  const brainMtime = statDirMtime(brainDir);
  const swarmSig = statSwarmFingerprint(fullId);

  // Linked conversations from graph edges (lightweight in-memory scan)
  const linkedNodes = [];
  if (graph?.edges && graph?.nodes) {
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    for (const e of graph.edges) {
      if (e.source === fullId || e.target === fullId) {
        const isOut = e.source === fullId;
        const peer = byId.get(isOut ? e.target : e.source);
        if (peer) {
          linkedNodes.push({
            id: peer.id,
            shortId: peer.shortId,
            title: peer.title,
            direction: isOut ? 'out' : 'in',
            edgeType: e.type,
            label: e.label || e.type,
          });
        }
      }
    }
  }

  const optsKey = serializeAnalysisOpts(opts);
  const graphSig = graph
    ? `${nodeMeta?.title || ''}|${nodeMeta?.childCount || 0}|${linkedNodes.slice(0, 8).map((l) => `${l.id}:${l.direction}:${l.edgeType}`).join(',')}`
    : '';
  const fingerprint = `${conversationId}|${trSig}|${brainMtime}|${optsKey}|${swarmSig}|${graphSig}`;
  const slotKey = `${fullId}|${optsKey}`;
  const cached = sessionAnalysisCache.get(slotKey);
  if (cached && cached.key === fingerprint) {
    sessionAnalysisCache.delete(slotKey);
    sessionAnalysisCache.set(slotKey, cached);
    return cached.value;
  }

  const fp = trSig !== '0' ? transcriptPath : '';
  const swarmRes = getNativeSwarmDetail(fullId);
  const swarm = swarmRes?.ok ? swarmRes : null;

  // Artifacts in brain/<id>
  const artifacts = [];
  try {
    if (brainMtime !== '0') {
      for (const name of ['task.md', 'implementation_plan.md', 'walkthrough.md', 'BRIEFING.md']) {
        const af = path.join(brainDir, name);
        if (fs.existsSync(af)) artifacts.push({ name, path: af });
      }
    }
  } catch { /* ignore */ }

  if (!fp) {
    const noTranscriptRes = {
      ...empty,
      ok: Boolean(nodeMeta || swarm),
      conversationId: fullId,
      shortId: fullId.slice(0, 8),
      title: nodeMeta?.title || swarm?.title || fullId.slice(0, 8),
      archetype: swarm ? 'swarm_orchestration' : 'architecture_research',
      artifacts,
      dependencies: { swarm, linkedNodes: linkedNodes.slice(0, 8) },
    };
    setSessionAnalysisCache(slotKey, fingerprint, noTranscriptRes);
    return noTranscriptRes;
  }

  const { lines, truncated, totalBytes } = readTranscriptLinesBounded(fp);
  const allTurns = [];
  let curTurn = null;
  const fileStats = new Map();
  const coEditCounts = new Map();
  const modelMap = new Map();
  const toolMap = new Map();
  const errorLoops = [];
  const checkpoints = [];
  let pendingError = null;
  let totalInTokens = 0;
  let totalOutTokens = 0;
  let totalCacheTokens = 0;
  let totalSteps = 0;
  let totalWrites = 0;
  let totalReads = 0;
  let totalCmds = 0;

  const ensureTurn = (stepIdx, createdAt, userText = '') => {
    if (curTurn) {
      // Compute co-edit edges within finished turn
      const written = Array.from(curTurn.writtenFilesSet);
      for (let i = 0; i < written.length; i++) {
        for (let j = i + 1; j < written.length; j++) {
          const [a, b] = written[i] < written[j] ? [written[i], written[j]] : [written[j], written[i]];
          const ek = `${a}||${b}`;
          coEditCounts.set(ek, (coEditCounts.get(ek) || 0) + 1);
        }
      }
      curTurn.writtenFiles = written.map(shortFileBase);
      curTurn.readFiles = Array.from(curTurn.readFilesSet).map(shortFileBase);
      delete curTurn.writtenFilesSet;
      delete curTurn.readFilesSet;
    }
    curTurn = {
      index: allTurns.length + 1,
      stepStart: stepIdx,
      stepEnd: stepIdx,
      createdAt: createdAt || '',
      userPrompt: cleanUserText(userText) || '(系统续接 / 自动化轮次)',
      summary: '',
      stepCount: 0,
      inTokens: 0,
      outTokens: 0,
      cacheTokens: 0,
      model: '',
      toolCounts: {},
      errorCount: 0,
      hasCheckpoint: false,
      writtenFilesSet: new Set(),
      readFilesSet: new Set(),
    };
    allTurns.push(curTurn);
  };

  for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    totalSteps += 1;
    const stepIdx = Number(obj.step_index || totalSteps);
    const type = String(obj.type || '');
    const createdAt = String(obj.created_at || '');

    if (type === 'USER_INPUT') {
      ensureTurn(stepIdx, createdAt, obj.content || '');
      continue;
    }
    if (!curTurn) ensureTurn(stepIdx, createdAt, '会话起始上下文');

    curTurn.stepEnd = Math.max(curTurn.stepEnd, stepIdx);
    curTurn.stepCount += 1;

    if (type === 'CHECKPOINT') {
      curTurn.hasCheckpoint = true;
      checkpoints.push({ step: stepIdx, turnIndex: curTurn.index, time: createdAt });
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      const mName = String(obj.model || '').trim();
      const inT = Number(obj.input_tokens || 0);
      const outT = Number(obj.output_tokens || 0);
      const cacheT = Number(obj.cache_read_tokens || 0);
      totalInTokens += inT;
      totalOutTokens += outT;
      totalCacheTokens += cacheT;
      curTurn.inTokens += inT;
      curTurn.outTokens += outT;
      curTurn.cacheTokens += cacheT;
      if (mName) {
        curTurn.model = mName;
        const prev = modelMap.get(mName) || { name: mName, calls: 0, tokens: 0 };
        prev.calls += 1;
        prev.tokens += inT + outT;
        modelMap.set(mName, prev);
      }
      if (typeof obj.content === 'string' && obj.content.trim()) {
        const clean = obj.content.replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim();
        if (clean.length > 10) curTurn.summary = clean.slice(0, 72);
      }
      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          const tn = String(tc?.name || 'tool');
          toolMap.set(tn, (toolMap.get(tn) || 0) + 1);
          curTurn.toolCounts[tn] = (curTurn.toolCounts[tn] || 0) + 1;
          if (tn === 'run_command') totalCmds += 1;
          const fi = extractFilePathFromToolCall(tc);
          if (fi) {
            const key = fi.path.toLowerCase();
            const entry = fileStats.get(key) || {
              path: fi.path,
              base: shortFileBase(fi.path),
              cluster: dirClusterName(fi.path),
              reads: 0,
              writes: 0,
            };
            if (fi.isWrite) {
              entry.writes += 1;
              totalWrites += 1;
              curTurn.writtenFilesSet.add(fi.path);
            } else {
              entry.reads += 1;
              totalReads += 1;
              curTurn.readFilesSet.add(fi.path);
            }
            fileStats.set(key, entry);
          }
          // Close pending error loop if model edited/ran a subsequent fix
          if (pendingError && (fi?.isWrite || tn === 'run_command')) {
            pendingError.fixAction = `${tn}${fi ? `: ${shortFileBase(fi.path)}` : ''}`;
            pendingError.fixStep = stepIdx;
            pendingError.resolved = false;
          }
        }
      }
      continue;
    }

    const isErr = (type === 'GENERIC' && Number.isFinite(obj.exit_code) && obj.exit_code !== 0) || type === 'ERROR_MESSAGE';
    if (isErr) {
      curTurn.errorCount += 1;
      const snippet = String(obj.content || '').replace(/\s+/g, ' ').trim();
      const errMatch = snippet.match(/(error|failed|exception|ASSERTION FAILED)[^\n]{0,58}/i);
      const errItem = {
        step: stepIdx,
        turnIndex: curTurn.index,
        exitCode: obj.exit_code ?? null,
        summary: (errMatch ? errMatch[0] : snippet).slice(0, 62) || '命令返回非零退出码',
        fixAction: '',
        fixStep: null,
        resolved: false,
      };
      pendingError = errItem;
      if (errorLoops.length < 6) errorLoops.push(errItem);
    } else if (pendingError && type === 'GENERIC' && (obj.exit_code === 0 || String(obj.content || '').includes('Made 1 replacement') || String(obj.content || '').includes('Created file'))) {
      pendingError.resolved = true;
      if (!pendingError.fixAction) pendingError.fixAction = `step ${stepIdx} 验证通过`;
      pendingError = null;
    }
  }

  // Finalize last turn
  if (curTurn) {
    const written = Array.from(curTurn.writtenFilesSet || []);
    for (let i = 0; i < written.length; i++) {
      for (let j = i + 1; j < written.length; j++) {
        const [a, b] = written[i] < written[j] ? [written[i], written[j]] : [written[j], written[i]];
        const ek = `${a}||${b}`;
        coEditCounts.set(ek, (coEditCounts.get(ek) || 0) + 1);
      }
    }
    curTurn.writtenFiles = written.map(shortFileBase);
    curTurn.readFiles = Array.from(curTurn.readFilesSet || []).map(shortFileBase);
    delete curTurn.writtenFilesSet;
    delete curTurn.readFilesSet;
  }

  // Keep up to maxTurns representative turns (first 2 + evenly sampled / latest)
  let sampledTurns = allTurns;
  if (allTurns.length > maxTurns) {
    const keepHead = allTurns.slice(0, 2);
    const keepTail = allTurns.slice(-(maxTurns - 4));
    const middle = allTurns.slice(2, allTurns.length - (maxTurns - 4));
    const pickedMid = [];
    for (let i = 0; i < 2 && middle.length; i++) {
      const idx = Math.floor((i + 0.5) * (middle.length / 2));
      if (middle[idx]) pickedMid.push(middle[idx]);
    }
    sampledTurns = [...keepHead, ...pickedMid, ...keepTail];
  }

  // Build file dependency graph & clusters
  const rankedFiles = Array.from(fileStats.values())
    .sort((a, b) => (b.writes * 3 + b.reads) - (a.writes * 3 + a.reads))
    .slice(0, 18);
  const clusterMap = new Map();
  for (const f of rankedFiles) {
    if (!clusterMap.has(f.cluster)) clusterMap.set(f.cluster, []);
    clusterMap.get(f.cluster).push(f);
  }
  const clusters = Array.from(clusterMap.entries())
    .map(([name, files]) => ({
      name,
      files: files.slice(0, 6),
      totalWrites: files.reduce((s, x) => s + x.writes, 0),
      totalReads: files.reduce((s, x) => s + x.reads, 0),
    }))
    .sort((a, b) => (b.totalWrites * 2 + b.totalReads) - (a.totalWrites * 2 + a.totalReads))
    .slice(0, 5);

  const coEditEdges = Array.from(coEditCounts.entries())
    .map(([k, weight]) => {
      const [a, b] = k.split('||');
      return { src: shortFileBase(a), dst: shortFileBase(b), srcPath: a, dstPath: b, weight };
    })
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 10);

  // Automatic archetype classification (no rigid one-size-fits-all template!)
  const subAgentCount = nodeMeta?.childCount || 0;
  let archetype = 'long_chain_engineering';
  if (swarm || subAgentCount >= 3) archetype = 'swarm_orchestration';
  else if (totalWrites >= 3 || totalCmds >= 4) archetype = 'long_chain_engineering';
  else if (allTurns.length <= 2 || totalReads > totalWrites * 3) archetype = 'architecture_research';

  const models = Array.from(modelMap.values()).sort((a, b) => b.tokens - a.tokens).slice(0, 5);
  const tools = Array.from(toolMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
  const turnTokenSeries = allTurns.slice(-16).map((t) => ({
    label: `T${t.index}`,
    tokens: t.inTokens + t.outTokens,
    steps: t.stepCount,
    errors: t.errorCount,
  }));

  const result = {
    ok: true,
    conversationId: fullId,
    shortId: fullId.slice(0, 8),
    title: nodeMeta?.title || allTurns[0]?.userPrompt?.slice(0, 42) || fullId.slice(0, 8),
    archetype,
    turns: sampledTurns,
    totalTurns: allTurns.length,
    totalSteps,
    totalWrites,
    totalReads,
    totalCmds,
    fileGraph: { files: rankedFiles, clusters, coEditEdges },
    errorLoops,
    artifacts,
    checkpoints,
    telemetry: {
      totalInTokens,
      totalOutTokens,
      totalCacheTokens,
      models,
      tools,
      turnTokenSeries,
    },
    dependencies: {
      swarm,
      linkedNodes: linkedNodes.slice(0, 8),
    },
    truncated,
    transcriptBytes: totalBytes,
  };
  setSessionAnalysisCache(slotKey, fingerprint, result);
  return result;
}

export const analyzeSession = analyzeSessionTranscript;
