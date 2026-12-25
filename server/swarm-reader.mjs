import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const ROLE_SYSTEM_RE = /^(narrator|monitor)(-\d+)?$/i;

function safeReadJson(fp) {
  try {
    if (!fs.existsSync(fp)) return null;
    const raw = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseMentions(text, knownNamesLower) {
  const found = new Set();
  let hasAll = false;
  const src = String(text || '');
  const re = /(^|[^a-zA-Z0-9_-])@([a-zA-Z0-9_-]+)/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    const tok = m[2].toLowerCase();
    if (tok === 'all') {
      hasAll = true;
    } else if (knownNamesLower.has(tok)) {
      found.add(knownNamesLower.get(tok));
    }
  }
  return { mentions: Array.from(found), hasAll };
}

function readBoardJsonl(fp, knownNamesLower, maxPosts = 150) {
  const posts = [];
  if (!fs.existsSync(fp)) return posts;
  try {
    const raw = fs.readFileSync(fp, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        const seq = Number(obj.seq || posts.length + 1);
        const agent = String(obj.agent || 'unknown');
        const fullText = String(obj.text || '');
        const { mentions, hasAll } = parseMentions(fullText, knownNamesLower);
        const isDone = /^\s*(?:@[a-zA-Z0-9_-]+\s+)*(?:\*\*|\*|`|_)?\[done\](?:\*\*|\*|`|_)?/i.test(fullText);
        posts.push({
          seq,
          agent,
          time: obj.time || obj.timestamp || '',
          text: fullText.length > 520 ? `${fullText.slice(0, 519)}…` : fullText,
          mentions,
          hasAll,
          isDone,
        });
      } catch {
        // skip malformed line
      }
    }
  } catch {
    // ignore
  }
  return posts.slice(-maxPosts);
}

function resolveMemberState(m, headSeq) {
  if (m?.killed) return 'killed';
  const phase = String(m?.phase || '').toUpperCase();
  const desired = String(m?.desired_state || '').toUpperCase();
  if (phase === 'STOPPED' || desired === 'STOPPED') return 'stopped';
  // Heuristic aligned with Antigravity native board.StateOf when transcript isn't tail-scanned
  const waitSince = Number(m?.wait_since || 0);
  if (waitSince >= headSeq && headSeq > 0 && phase === 'RUNNING') return 'waiting';
  if (phase === 'RUNNING') return 'working';
  return 'waiting';
}

function readSwarmDir(swarmId) {
  const dir = path.join(BRAIN_DIR, swarmId, '.system_generated', 'swarm');
  if (!fs.existsSync(dir)) return null;
  const meta = safeReadJson(path.join(dir, 'swarm.json')) || {};
  const membersDoc = safeReadJson(path.join(dir, 'members.json')) || {};
  const plan = safeReadJson(path.join(dir, 'plan.json')) || null;
  const rawMembers = membersDoc.members && typeof membersDoc.members === 'object' ? membersDoc.members : {};

  const memberNames = Object.keys(rawMembers);
  const knownLower = new Map(memberNames.map((n) => [n.toLowerCase(), n]));
  const posts = readBoardJsonl(path.join(dir, 'board.jsonl'), knownLower, 150);
  const headSeq = posts.length ? posts[posts.length - 1].seq : 0;

  const members = memberNames.map((name) => {
    const m = rawMembers[name] || {};
    const role = String(m.role || (name === 'coordinator' ? 'coordinator' : 'worker'));
    const isSystem = (role !== 'worker' && role !== 'coordinator') || ROLE_SYSTEM_RE.test(name);
    const state = resolveMemberState(m, headSeq);
    const unread = Math.max(0, headSeq - Number(m.last_read_seq || 0));
    return {
      name,
      conversationId: String(m.conversation_id || ''),
      role,
      model: String(m.applied_model || m.model || m.desired_model || ''),
      state,
      wakeMode: String(m.wake_mode || 'mentions'),
      unread,
      killed: Boolean(m.killed),
      isSystem,
      lastReadSeq: Number(m.last_read_seq || 0),
    };
  });

  // Sort: coordinator first, then working -> waiting -> stopped -> killed
  const rank = { working: 1, waiting: 2, stopped: 3, killed: 4 };
  members.sort((a, b) => {
    if (a.name === 'coordinator' && b.name !== 'coordinator') return -1;
    if (b.name === 'coordinator' && a.name !== 'coordinator') return 1;
    const ra = rank[a.state] || 9;
    const rb = rank[b.state] || 9;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });

  // Pairwise mention edges
  const edgeMap = new Map();
  const nonSystemNames = members.filter((m) => !m.isSystem).map((m) => m.name);
  const addMention = (source, target, viaAll = false) => {
    if (!source || !target || source === target) return;
    const key = `${source}->${target}`;
    const prev = edgeMap.get(key) || { source, target, count: 0, viaAll: false };
    prev.count += 1;
    if (viaAll) prev.viaAll = true;
    edgeMap.set(key, prev);
  };
  for (const p of posts) {
    for (const tgt of p.mentions) addMention(p.agent, tgt, false);
    if (p.hasAll) {
      for (const nm of nonSystemNames) {
        if (nm !== p.agent && !p.mentions.includes(nm)) addMention(p.agent, nm, true);
      }
    }
  }

  const workingCount = members.filter((m) => m.state === 'working' && !m.isSystem).length;
  const waitingCount = members.filter((m) => m.state === 'waiting' && !m.isSystem).length;
  const killedCount = members.filter((m) => m.state === 'killed').length;

  return {
    swarmId,
    title: String(membersDoc.title || plan?.goal?.title || `Swarm ${swarmId.slice(0, 8)}`),
    createdAt: meta.created_at || '',
    plan: plan ? {
      goal: plan.goal || null,
      tasks: plan.tasks || {},
      threads: Array.isArray(plan.threads) ? plan.threads : [],
    } : null,
    headSeq,
    members,
    posts,
    mentionEdges: Array.from(edgeMap.values()).sort((a, b) => b.count - a.count),
    counts: {
      memberCount: members.length,
      workerCount: members.filter((m) => !m.isSystem).length,
      workingCount,
      waitingCount,
      killedCount,
      postCount: posts.length,
      threadCount: Array.isArray(plan?.threads) ? plan.threads.length : 0,
    },
  };
}

export function scanNativeSwarms() {
  const results = [];
  if (!fs.existsSync(BRAIN_DIR)) return results;
  try {
    for (const ent of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const swarmPath = path.join(BRAIN_DIR, ent.name, '.system_generated', 'swarm');
      if (!fs.existsSync(swarmPath)) continue;
      const parsed = readSwarmDir(ent.name);
      if (parsed) results.push(parsed);
    }
  } catch {
    // ignore
  }
  results.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return results;
}

export function listNativeSwarmSummaries() {
  return scanNativeSwarms().map((s) => ({
    swarmId: s.swarmId,
    title: s.title,
    goalTitle: s.plan?.goal?.title || s.title,
    goalLine: s.plan?.goal?.line || '',
    createdAt: s.createdAt,
    memberCount: s.counts.memberCount,
    workingCount: s.counts.workingCount,
    waitingCount: s.counts.waitingCount,
    killedCount: s.counts.killedCount,
    postCount: s.counts.postCount,
    threadCount: s.counts.threadCount,
    memberConvIds: s.members.map((m) => m.conversationId).filter(Boolean),
  }));
}

export function getNativeSwarmDetail(swarmId) {
  if (!swarmId) return { ok: false, error: '缺少 swarmId' };
  const safeId = String(swarmId).replace(/[^a-zA-Z0-9_-]/g, '');
  const data = readSwarmDir(safeId);
  if (!data) return { ok: false, error: `未找到原生蜂群：${safeId}` };
  return { ok: true, ...data };
}
