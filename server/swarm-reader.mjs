import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const ROLE_SYSTEM_RE = /^(narrator|monitor)(-\d+)?$/i;
const NARRATOR_NAME_RE = /^narrator(-\d+)?$/i;
const ANCHOR_CHECK_BYTES = 64;
const FILE_CACHE_LRU_CAP = 256;
const TRANSCRIPT_TAIL_BYTES = 64 * 1024;
const VIEW_JSON_MAX_BYTES = 64 * 1024;
const STUCK_THRESHOLD_MS = 10 * 60 * 1000;
const QUICK_SIG_DIR_TTL_MS = 1500;

const CHANNEL_VALID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const NAME_RUNE_RE = /[\p{L}\p{Nd}_-]/u;
const ASCII_WORD_OR_PREFIX_RE = /[a-zA-Z0-9_@#/-]/;
const ASCII_IDENT_RE = /[a-zA-Z0-9_-]/;
const DONE_TAG_RE = /^\s*(?:@[#@a-zA-Z0-9_-]+\s+)*(?:\*\*|\*|`|_)?\[done\](?:\*\*|\*|`|_)?/i;
const QUOTA_RE = /RESOURCE_EXHAUSTED|HTTP\s*429|429\s+Too\s+Many\s+Requests|quota\s+exceeded/i;
const FATAL_TEXT_RE = /(?:^|\b)(?:fatal\s+error|unhandled\s+exception|traceback|failed|exception|error)(?:\b|:)/i;

const ATTENTION_KINDS = new Set([
  'decision',
  'failure',
  'review',
  'stuck',
  'quota',
  'error',
  'fyi',
  'needs_you',
  'warning',
  'info',
]);

const SYSTEM_ATTENTION_RANK = {
  needs_you: 1,
  quota: 2,
  error: 3,
  stuck: 4,
};

let nextBoardEpoch = 0;
const boardFileCache = new Map();
const transcriptTailCache = new Map();
let quickDirCache = {
  checkedAt: 0,
  brainMtimeMs: -1,
  swarmIds: [],
};

// ---------------------------------------------------------------------------
// Low-level file helpers & LRU caches
// ---------------------------------------------------------------------------

function statOf(fp) {
  try {
    const s = fs.statSync(fp);
    return { mtimeMs: s.mtimeMs, size: s.size, ino: s.ino, isDirectory: s.isDirectory() };
  } catch {
    return { mtimeMs: 0, size: -1, ino: 0, isDirectory: false };
  }
}

function touchLru(cache, key, entry) {
  cache.delete(key);
  cache.set(key, entry);
  return entry;
}

function putLru(cache, key, entry, limit = FILE_CACHE_LRU_CAP) {
  touchLru(cache, key, entry);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
  return entry;
}

function readExact(fd, length, position) {
  if (length <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(length);
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buf, total, length - total, position + total);
    if (n <= 0) return null;
    total += n;
  }
  return buf;
}

function safeReadJson(fp, maxBytes = 4 * 1024 * 1024) {
  try {
    const st = statOf(fp);
    if (st.size < 0 || st.size > maxBytes) return null;
    const raw = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parsePositiveInt(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return 0;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}

function resolveConversationDir(conversationId) {
  const raw = String(conversationId || '').trim();
  if (!raw || raw.includes('\0') || raw.includes('\\')) return null;
  const segments = raw.split('/').filter(Boolean);
  if (!segments.length) return null;
  for (const seg of segments) {
    if (seg === '.' || seg === '..') return null;
  }
  const base = path.resolve(BRAIN_DIR);
  const target = path.resolve(base, ...segments);
  if (target !== base && !target.startsWith(`${base}${path.sep}`)) return null;
  return target;
}

// ---------------------------------------------------------------------------
// 1. O(delta) 64-Byte Head/Tail Anchor Byte-Offset Tailing (board.jsonl)
// ---------------------------------------------------------------------------

function parseBoardChunk(text) {
  const out = [];
  if (!text) return out;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = i === 0 ? lines[i].replace(/^\uFEFF/, '').trim() : lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) out.push(obj);
    } catch {
      // Torn or malformed JSONL line is skipped; complete lines still parse cleanly.
    }
  }
  return out;
}

function nextTailAnchor(prevAnchor, slice, completeLen) {
  if (completeLen >= ANCHOR_CHECK_BYTES) {
    return Buffer.from(slice.subarray(completeLen - ANCHOR_CHECK_BYTES, completeLen));
  }
  const combined = Buffer.concat([prevAnchor, slice.subarray(0, completeLen)]);
  return Buffer.from(combined.subarray(Math.max(0, combined.length - ANCHOR_CHECK_BYTES)));
}

function nextHeadAnchor(prevHead, slice, completeLen) {
  if (prevHead.length >= ANCHOR_CHECK_BYTES || completeLen <= 0) return prevHead;
  const combined = Buffer.concat([prevHead, slice.subarray(0, completeLen)]);
  return Buffer.from(combined.subarray(0, Math.min(ANCHOR_CHECK_BYTES, combined.length)));
}

function readAppendedBoardTail(fp, hit) {
  let fd = -1;
  try {
    fd = fs.openSync(fp, 'r');
    const st = fs.fstatSync(fd);
    if (st.ino !== hit.ino || st.size < hit.size || hit.readOffset > st.size) return null;
    if (hit.headAnchor.length > 0) {
      const head = readExact(fd, hit.headAnchor.length, 0);
      if (!head || !head.equals(hit.headAnchor)) return null;
    }
    if (hit.tailAnchor.length > 0) {
      const tail = readExact(fd, hit.tailAnchor.length, hit.readOffset - hit.tailAnchor.length);
      if (!tail || !tail.equals(hit.tailAnchor)) return null;
    }
    const slice = readExact(fd, st.size - hit.readOffset, hit.readOffset);
    if (!slice) return null;
    if (hit.rem.length > 0 && (slice.length < hit.rem.length || !slice.subarray(0, hit.rem.length).equals(hit.rem))) {
      return null;
    }
    const lastNl = slice.lastIndexOf(0x0a);
    let readOffset = hit.readOffset;
    let tailAnchor = hit.tailAnchor;
    let headAnchor = hit.headAnchor;
    let completeBuf = null;
    if (lastNl >= 0) {
      const completeLen = lastNl + 1;
      completeBuf = slice.subarray(0, completeLen);
      readOffset = hit.readOffset + completeLen;
      tailAnchor = nextTailAnchor(hit.tailAnchor, slice, completeLen);
      headAnchor = nextHeadAnchor(hit.headAnchor, slice, completeLen);
    }
    const remBuf = Buffer.from(slice.subarray(lastNl + 1));
    return {
      ino: st.ino,
      size: st.size,
      mtimeMs: st.mtimeMs,
      readOffset,
      headAnchor,
      tailAnchor,
      completeBuf,
      remBuf,
    };
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

function readFullBoardFile(fp) {
  let fd = -1;
  try {
    fd = fs.openSync(fp, 'r');
    const st = fs.fstatSync(fd);
    const buf = readExact(fd, st.size, 0);
    if (!buf) return null;
    const lastNl = buf.lastIndexOf(0x0a);
    const readOffset = lastNl >= 0 ? lastNl + 1 : 0;
    return {
      ino: st.ino,
      size: st.size,
      mtimeMs: st.mtimeMs,
      readOffset,
      headAnchor: Buffer.from(buf.subarray(0, Math.min(ANCHOR_CHECK_BYTES, readOffset))),
      tailAnchor: Buffer.from(buf.subarray(Math.max(0, readOffset - ANCHOR_CHECK_BYTES), readOffset)),
      completeBuf: lastNl >= 0 ? buf.subarray(0, readOffset) : null,
      remBuf: Buffer.from(buf.subarray(lastNl + 1)),
    };
  } catch {
    return null;
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

export function readBoardCached(fp) {
  const s = statOf(fp);
  if (s.size < 0) {
    boardFileCache.delete(fp);
    return {
      entries: [],
      completeEntries: [],
      epoch: 0,
      ino: 0,
      size: 0,
      mtimeMs: 0,
      readOffset: 0,
      status: 'missing',
    };
  }

  const hit = boardFileCache.get(fp);
  if (hit && hit.ino === s.ino && hit.size === s.size && hit.mtimeMs === s.mtimeMs) {
    touchLru(boardFileCache, fp, hit);
    return {
      entries: hit.entries,
      completeEntries: hit.completeEntries,
      epoch: hit.epoch,
      ino: hit.ino,
      size: hit.size,
      mtimeMs: hit.mtimeMs,
      readOffset: hit.readOffset,
      status: 'hit',
    };
  }

  let isAppend = false;
  let chunk = null;
  if (hit && hit.readOffset > 0 && s.ino === hit.ino && s.size >= hit.size) {
    chunk = readAppendedBoardTail(fp, hit);
    if (chunk) isAppend = true;
  }

  if (!chunk) {
    chunk = readFullBoardFile(fp);
    if (!chunk) {
      boardFileCache.delete(fp);
      return {
        entries: [],
        completeEntries: [],
        epoch: 0,
        ino: s.ino,
        size: s.size,
        mtimeMs: s.mtimeMs,
        readOffset: 0,
        status: 'missing',
      };
    }
  }

  const added = chunk.completeBuf ? parseBoardChunk(chunk.completeBuf.toString('utf8')) : [];
  const baseComplete = isAppend ? hit.completeEntries : [];
  const completeEntries = added.length ? baseComplete.concat(added) : baseComplete;
  const remEntries = chunk.remBuf.length ? parseBoardChunk(chunk.remBuf.toString('utf8')) : [];
  const entries = remEntries.length ? completeEntries.concat(remEntries) : completeEntries;
  const epoch = isAppend && hit.entries.length === hit.completeEntries.length
    ? hit.epoch
    : ++nextBoardEpoch;

  const cacheEntry = {
    ino: chunk.ino,
    size: chunk.size,
    mtimeMs: chunk.mtimeMs,
    readOffset: chunk.readOffset,
    headAnchor: chunk.headAnchor,
    tailAnchor: chunk.tailAnchor,
    rem: chunk.remBuf,
    completeEntries,
    entries,
    epoch,
  };
  putLru(boardFileCache, fp, cacheEntry, FILE_CACHE_LRU_CAP);

  return {
    entries,
    completeEntries,
    epoch,
    ino: chunk.ino,
    size: chunk.size,
    mtimeMs: chunk.mtimeMs,
    readOffset: chunk.readOffset,
    status: isAppend ? 'append' : 'full',
  };
}

// ---------------------------------------------------------------------------
// 2. Multi-Channel (#channel) & Sharded Worker Prefix-Mention Engine
// ---------------------------------------------------------------------------

export function normalizeChannel(raw) {
  const cleaned = String(raw ?? '').trim().replace(/^#/, '').toLowerCase();
  return CHANNEL_VALID_RE.test(cleaned) ? cleaned : 'general';
}

function prevRuneAt(str, idx) {
  if (idx <= 0) return '';
  return [...str.slice(Math.max(0, idx - 2), idx)].pop() || '';
}

function nextRuneAt(str, idx) {
  if (idx >= str.length) return '';
  const cp = str.codePointAt(idx);
  return cp === undefined ? '' : String.fromCodePoint(cp);
}

function lookupChannelSubscribers(channelSubscribers, channel) {
  if (!channelSubscribers) return null;
  if (channelSubscribers instanceof Map) {
    const direct = channelSubscribers.get(channel);
    if (direct) return direct;
    for (const [k, v] of channelSubscribers.entries()) {
      if (normalizeChannel(k) === channel) return v;
    }
    return null;
  }
  if (typeof channelSubscribers === 'object') {
    if (Object.prototype.hasOwnProperty.call(channelSubscribers, channel)) {
      return channelSubscribers[channel];
    }
    for (const [k, v] of Object.entries(channelSubscribers)) {
      if (normalizeChannel(k) === channel) return v;
    }
  }
  return null;
}

export function parseSwarmMentions(text, memberNames = [], channelSubscribers = new Map()) {
  const src = String(text ?? '');
  const mentionsSet = new Set();
  const channelMentions = [];
  const channelMentionsSet = new Set();
  const refSet = new Set();
  let hasAll = false;

  const knownLower = new Map();
  const prefixGroups = new Map();
  for (const rawName of Array.isArray(memberNames) ? memberNames : []) {
    const canonical = String(rawName || '').trim();
    if (!canonical) continue;
    const lower = canonical.toLowerCase();
    if (!knownLower.has(lower)) knownLower.set(lower, canonical);
    const shardMatch = canonical.match(/^(.+)-\d+$/);
    if (shardMatch) {
      const prefix = shardMatch[1].toLowerCase();
      let list = prefixGroups.get(prefix);
      if (!list) {
        list = [];
        prefixGroups.set(prefix, list);
      }
      list.push(canonical);
    }
  }

  // Scan @name, @all, and @#channel tokens with Unicode-safe rune boundaries.
  for (let i = src.indexOf('@'); i >= 0; i = src.indexOf('@', i + 1)) {
    if (i > 0 && NAME_RUNE_RE.test(prevRuneAt(src, i))) continue;

    if (src[i + 1] === '#') {
      let j = i + 2;
      while (j < src.length) {
        const r = nextRuneAt(src, j);
        if (!NAME_RUNE_RE.test(r)) break;
        j += r.length;
      }
      const rawChan = src.slice(i + 2, j).toLowerCase();
      if (CHANNEL_VALID_RE.test(rawChan)) {
        if (!channelMentionsSet.has(rawChan)) {
          channelMentionsSet.add(rawChan);
          channelMentions.push(rawChan);
        }
        const subs = lookupChannelSubscribers(channelSubscribers, rawChan);
        if (subs && typeof subs[Symbol.iterator] === 'function') {
          for (const sub of subs) {
            const subStr = String(sub || '').trim();
            if (!subStr) continue;
            const canonical = knownLower.get(subStr.toLowerCase()) || subStr;
            mentionsSet.add(canonical);
          }
        }
      }
      continue;
    }

    let j = i + 1;
    while (j < src.length) {
      const r = nextRuneAt(src, j);
      if (!NAME_RUNE_RE.test(r)) break;
      j += r.length;
    }
    if (j <= i + 1) continue;
    const tok = src.slice(i + 1, j).toLowerCase();
    if (tok === 'all') {
      hasAll = true;
      continue;
    }
    if (knownLower.has(tok)) {
      mentionsSet.add(knownLower.get(tok));
    }
    const sharded = prefixGroups.get(tok);
    if (sharded) {
      for (const name of sharded) mentionsSet.add(name);
    }
  }

  // Extract #(\d+) post citations while ignoring #channel names and hex colors (#ff00aa, #000000).
  for (let i = src.indexOf('#'); i >= 0; i = src.indexOf('#', i + 1)) {
    if (i > 0) {
      const prev = prevRuneAt(src, i);
      if (ASCII_WORD_OR_PREFIX_RE.test(prev)) continue;
    }
    const first = src.charCodeAt(i + 1);
    if (first < 0x31 || first > 0x39) continue; // Must start with [1-9]
    let j = i + 2;
    while (j < src.length) {
      const code = src.charCodeAt(j);
      if (code < 0x30 || code > 0x39) break;
      j++;
    }
    if (j < src.length) {
      const after = nextRuneAt(src, j);
      if (ASCII_IDENT_RE.test(after)) continue;
    }
    const num = Number(src.slice(i + 1, j));
    if (Number.isSafeInteger(num) && num > 0) refSet.add(num);
  }

  return {
    mentions: Array.from(mentionsSet),
    hasAll,
    channelMentions,
    refs: Array.from(refSet).sort((a, b) => a - b),
  };
}

function controlOf(entry) {
  return entry?.control && typeof entry.control === 'object' && !Array.isArray(entry.control)
    ? entry.control
    : null;
}

function extractControlChannels(control) {
  const out = [];
  let hasWildcard = false;
  if (typeof control.channel === 'string' && control.channel.trim()) {
    if (control.channel.trim() === '*') hasWildcard = true;
    else out.push(normalizeChannel(control.channel));
  }
  if (Array.isArray(control.channels)) {
    for (const ch of control.channels) {
      const s = String(ch ?? '').trim();
      if (!s) continue;
      if (s === '*') hasWildcard = true;
      else {
        const norm = normalizeChannel(s);
        if (!out.includes(norm)) out.push(norm);
      }
    }
  }
  return { channels: out, hasWildcard };
}

function buildChannelSubscribersMap(knownChannels, memberChannels, wildcardMembers) {
  const map = new Map();
  for (const ch of knownChannels) {
    const subs = new Set();
    for (const [name, set] of memberChannels.entries()) {
      if (set.has(ch) || wildcardMembers.has(name)) subs.add(name);
    }
    map.set(ch, subs);
  }
  return map;
}

function processBoardEntries(rawEntries, memberNames, rawMembers) {
  const knownLower = new Map(memberNames.map((n) => [n.toLowerCase(), n]));
  const knownChannels = new Set(['general']);
  const memberChannels = new Map();
  const wildcardMembers = new Set();

  // Check if official channels.mjs `control.prev` provides initial state before board log.
  const initialPrev = new Map();
  for (const entry of rawEntries) {
    const ctrl = controlOf(entry);
    if (!ctrl || (ctrl.op !== 'subscribe' && ctrl.op !== 'unsubscribe')) continue;
    if (ctrl.prev && typeof ctrl.prev === 'object') {
      const targets = Array.isArray(ctrl.members) ? ctrl.members : [];
      for (const rawTarget of targets) {
        const canonical = knownLower.get(String(rawTarget || '').toLowerCase()) || String(rawTarget || '');
        if (!canonical || initialPrev.has(canonical)) continue;
        if (Object.prototype.hasOwnProperty.call(ctrl.prev, rawTarget)) {
          initialPrev.set(canonical, ctrl.prev[rawTarget]);
        }
      }
    }
  }

  for (const name of memberNames) {
    const set = new Set(['general']);
    const stored = initialPrev.has(name) ? initialPrev.get(name) : rawMembers[name]?.channels;
    if (Array.isArray(stored)) {
      for (const rawCh of stored) {
        const s = String(rawCh ?? '').trim();
        if (!s) continue;
        if (s === '*') {
          wildcardMembers.add(name);
        } else {
          const ch = normalizeChannel(s);
          set.add(ch);
          knownChannels.add(ch);
        }
      }
    }
    memberChannels.set(name, set);
  }

  const channelPostCounts = new Map([['general', 0]]);
  const allPosts = [];
  let headSeq = 0;
  let nonControlCount = 0;

  for (let i = 0; i < rawEntries.length; i++) {
    const obj = rawEntries[i];
    const seq = parsePositiveInt(obj.seq) || (i + 1);
    if (seq > headSeq) headSeq = seq;
    const rawAgent = String(obj.agent || 'unknown');
    const agent = knownLower.get(rawAgent.toLowerCase()) || rawAgent;
    const time = obj.time || obj.timestamp || '';
    const fullText = String(obj.text || '');
    const control = controlOf(obj);
    const isControl = Boolean(control);

    if (isControl) {
      const op = String(control.op || '').toLowerCase();
      const { channels: ctrlChans, hasWildcard } = extractControlChannels(control);
      for (const ch of ctrlChans) {
        knownChannels.add(ch);
        if (!channelPostCounts.has(ch)) channelPostCounts.set(ch, 0);
      }

      if (op === 'subscribe' || op === 'unsubscribe') {
        const targetNames = [];
        if (Array.isArray(control.members) && control.members.length > 0) {
          for (const tm of control.members) {
            const resolved = knownLower.get(String(tm || '').toLowerCase()) || String(tm || '').trim();
            if (resolved) targetNames.push(resolved);
          }
        } else if (typeof control.member === 'string' && control.member.trim()) {
          const resolved = knownLower.get(control.member.trim().toLowerCase()) || control.member.trim();
          targetNames.push(resolved);
        } else if (agent && agent !== 'unknown') {
          targetNames.push(agent);
        }

        for (const tm of targetNames) {
          if (!memberChannels.has(tm)) memberChannels.set(tm, new Set(['general']));
          const set = memberChannels.get(tm);
          const nextMap = control.next && typeof control.next === 'object' ? control.next : null;
          if (nextMap && Object.prototype.hasOwnProperty.call(nextMap, tm)) {
            const nxt = nextMap[tm];
            set.clear();
            set.add('general');
            wildcardMembers.delete(tm);
            if (Array.isArray(nxt)) {
              for (const rawCh of nxt) {
                const s = String(rawCh ?? '').trim();
                if (!s) continue;
                if (s === '*') {
                  wildcardMembers.add(tm);
                } else {
                  const ch = normalizeChannel(s);
                  set.add(ch);
                  knownChannels.add(ch);
                  if (!channelPostCounts.has(ch)) channelPostCounts.set(ch, 0);
                }
              }
            }
          } else if (op === 'subscribe') {
            if (hasWildcard) wildcardMembers.add(tm);
            for (const ch of ctrlChans) set.add(ch);
          } else if (op === 'unsubscribe') {
            if (hasWildcard) wildcardMembers.delete(tm);
            for (const ch of ctrlChans) set.delete(ch);
          }
        }
      } else if (op === 'create' && Array.isArray(control.members)) {
        for (const tm of control.members) {
          const resolved = knownLower.get(String(tm || '').toLowerCase()) || String(tm || '').trim();
          if (!resolved) continue;
          if (!memberChannels.has(resolved)) memberChannels.set(resolved, new Set(['general']));
          for (const ch of ctrlChans) memberChannels.get(resolved).add(ch);
        }
      }

      const channel = normalizeChannel(obj.channel || control.channel);
      knownChannels.add(channel);
      if (!channelPostCounts.has(channel)) channelPostCounts.set(channel, 0);

      allPosts.push({
        seq,
        agent,
        time,
        text: fullText.length > 520 ? `${fullText.slice(0, 519)}…` : fullText,
        fullText,
        mentions: [],
        hasAll: false,
        isDone: false,
        channel,
        refs: [],
        channelMentions: [],
        isControl: true,
      });
      continue;
    }

    const channel = normalizeChannel(obj.channel);
    knownChannels.add(channel);
    channelPostCounts.set(channel, (channelPostCounts.get(channel) || 0) + 1);
    nonControlCount += 1;

    const currentSubs = buildChannelSubscribersMap(knownChannels, memberChannels, wildcardMembers);
    const parsed = parseSwarmMentions(fullText, memberNames, currentSubs);
    for (const cm of parsed.channelMentions) {
      knownChannels.add(cm);
      if (!channelPostCounts.has(cm)) channelPostCounts.set(cm, 0);
    }

    const isDone = DONE_TAG_RE.test(fullText);
    allPosts.push({
      seq,
      agent,
      time,
      text: fullText.length > 520 ? `${fullText.slice(0, 519)}…` : fullText,
      fullText,
      mentions: parsed.mentions,
      hasAll: parsed.hasAll,
      isDone,
      channel,
      refs: parsed.refs,
      channelMentions: parsed.channelMentions,
      isControl: false,
    });
  }

  const finalSubs = buildChannelSubscribersMap(knownChannels, memberChannels, wildcardMembers);
  const channels = Array.from(knownChannels).map((name) => ({
    name,
    postCount: channelPostCounts.get(name) || 0,
    subscribers: Array.from(finalSubs.get(name) || []).sort((a, b) => a.localeCompare(b)),
  }));
  channels.sort((a, b) => {
    if (a.name === 'general' && b.name !== 'general') return -1;
    if (b.name === 'general' && a.name !== 'general') return 1;
    if (b.postCount !== a.postCount) return b.postCount - a.postCount;
    return a.name.localeCompare(b.name);
  });

  // Compute finalized per-member channel lists (sorted with 'general' first).
  const memberChannelLists = new Map();
  for (const name of memberNames) {
    const chSet = new Set(memberChannels.get(name) || ['general']);
    if (wildcardMembers.has(name)) {
      for (const ch of knownChannels) chSet.add(ch);
    }
    const list = Array.from(chSet).sort((a, b) => {
      if (a === 'general' && b !== 'general') return -1;
      if (b === 'general' && a !== 'general') return 1;
      return a.localeCompare(b);
    });
    memberChannelLists.set(name, list);
  }

  return {
    allPosts,
    headSeq,
    nonControlCount,
    channels,
    memberChannelLists,
  };
}

// ---------------------------------------------------------------------------
// 3. Live Member transcript.jsonl Tail Telemetry & systemAttention Radar
// ---------------------------------------------------------------------------

function extractPlainText(val) {
  if (typeof val === 'string') return val;
  if (Array.isArray(val)) {
    const parts = [];
    for (const item of val) {
      if (typeof item === 'string') parts.push(item);
      else if (item && typeof item === 'object') {
        if (typeof item.text === 'string') parts.push(item.text);
        else if (typeof item.content === 'string') parts.push(item.content);
      }
    }
    return parts.join('\n');
  }
  return '';
}

function sanitizeLine(raw, maxLen = 88) {
  const cleaned = String(raw ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractHeadingOrBoldLine(text) {
  if (!text) return '';
  const lines = String(text).split(/\r?\n/);
  // Prefer newest markdown heading or bolded summary line.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    const hMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (hMatch) {
      const s = sanitizeLine(hMatch[1], 88);
      if (s) return s;
    }
    const boldMatches = [...line.matchAll(/\*\*([^*\n]{2,140})\*\*/g)];
    if (boldMatches.length) {
      const s = sanitizeLine(boldMatches[boldMatches.length - 1][1], 88);
      if (s) return s;
    }
  }
  // Fallback to newest non-empty prose line.
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = sanitizeLine(lines[i], 88);
    if (s.length >= 3) return s;
  }
  return '';
}

function getToolCalls(entry) {
  const calls = [];
  const pushList = (arr) => {
    if (!Array.isArray(arr)) return;
    for (const tc of arr) {
      if (tc && typeof tc === 'object') calls.push(tc);
    }
  };
  pushList(entry.tool_calls);
  pushList(entry.toolCalls);
  pushList(entry.plannerResponse?.toolCalls);
  pushList(entry.planner_response?.tool_calls);
  if (entry.tool_call && typeof entry.tool_call === 'object') calls.push(entry.tool_call);
  if (entry.toolCall && typeof entry.toolCall === 'object') calls.push(entry.toolCall);
  return calls;
}

function extractToolSummary(entry, toolCalls) {
  const direct = entry.toolSummary || entry.tool_summary || entry.args?.toolSummary || entry.arguments?.toolSummary;
  if (typeof direct === 'string' && direct.trim()) return direct;
  for (let i = toolCalls.length - 1; i >= 0; i--) {
    const tc = toolCalls[i];
    const s = tc.toolSummary || tc.tool_summary || tc.args?.toolSummary || tc.arguments?.toolSummary;
    if (typeof s === 'string' && s.trim()) return s;
  }
  return '';
}

function extractToolName(entry, toolCalls) {
  for (let i = toolCalls.length - 1; i >= 0; i--) {
    const tc = toolCalls[i];
    const nm = tc.tool_name || tc.toolName || tc.name || tc.function?.name;
    if (typeof nm === 'string' && nm.trim()) return nm;
  }
  const direct = entry.tool_name || entry.toolName;
  if (typeof direct === 'string' && direct.trim()) return direct;
  const kindStr = String(entry.type || entry.kind || '').toLowerCase();
  if ((kindStr.includes('tool') || entry.args || entry.arguments) && typeof entry.name === 'string' && entry.name.trim()) {
    return entry.name;
  }
  return '';
}

function extractThinkingText(entry) {
  const candidates = [
    entry.thinking,
    entry.thought,
    entry.thoughts,
    entry.plannerResponse?.thinking,
    entry.planner_response?.thinking,
  ];
  for (const c of candidates) {
    const t = extractPlainText(c);
    if (t.trim()) return t;
  }
  if (String(entry.type || entry.kind || '').toLowerCase().includes('think')) {
    const t = extractPlainText(entry.text || entry.content);
    if (t.trim()) return t;
  }
  return '';
}

function extractAssistantText(entry) {
  const role = String(entry.role || '').toLowerCase();
  const type = String(entry.type || entry.kind || '').toLowerCase();
  if (role === 'user' || type.includes('user_input') || type.includes('tool_result')) return '';
  const candidates = [
    entry.assistant_text,
    entry.assistantText,
    entry.response,
    entry.plannerResponse?.modifiedResponse,
    entry.plannerResponse?.response,
    entry.planner_response?.modified_response,
    entry.planner_response?.response,
  ];
  for (const c of candidates) {
    const t = extractPlainText(c);
    if (t.trim()) return t;
  }
  if (role === 'assistant' || role === 'model' || type.includes('assistant') || type.includes('planner') || type.includes('response')) {
    const t = extractPlainText(entry.text || entry.content || entry.message);
    if (t.trim()) return t;
  }
  return '';
}

function entryErrorCorpus(entry) {
  if (!entry || typeof entry !== 'object') return '';
  const parts = [];
  const add = (v) => {
    if (typeof v === 'string' && v.trim()) parts.push(v);
    else if (v && typeof v === 'object') {
      if (typeof v.message === 'string') parts.push(v.message);
      if (typeof v.code === 'string' || typeof v.code === 'number') parts.push(String(v.code));
      if (typeof v.status === 'string' || typeof v.status === 'number') parts.push(String(v.status));
      if (typeof v.detail === 'string') parts.push(v.detail);
    }
  };
  add(entry.error);
  add(entry.error_message);
  add(entry.errorMessage);
  add(entry.exception);
  add(entry.stderr);
  add(entry.status);
  add(entry.type);
  add(entry.message);
  add(extractPlainText(entry.text));
  add(extractPlainText(entry.output));
  add(extractPlainText(entry.result));
  return parts.join(' | ');
}

function endsWithQuestion(text) {
  const cleaned = String(text ?? '')
    .trim()
    .replace(/[*_`"'»”」』)\]]+$/g, '')
    .trim();
  return cleaned.endsWith('?') || cleaned.endsWith('？');
}

function extractActivity(entries) {
  const floor = Math.max(0, entries.length - 12);
  for (let i = entries.length - 1; i >= floor; i--) {
    const e = entries[i];
    if (!e || typeof e !== 'object') continue;
    const toolCalls = getToolCalls(e);

    const summary = extractToolSummary(e, toolCalls);
    if (summary) {
      const text = sanitizeLine(summary, 88);
      if (text) return { text, kind: 'tool' };
    }

    const toolName = extractToolName(e, toolCalls);
    if (toolName) {
      const text = sanitizeLine(toolName, 88);
      if (text) return { text, kind: 'tool' };
    }

    const focus = e.focus || e.status_text || e.statusText;
    if (typeof focus === 'string' && focus.trim()) {
      const text = sanitizeLine(focus, 88);
      if (text) return { text, kind: 'status' };
    }

    const thinking = extractThinkingText(e);
    if (thinking) {
      const text = extractHeadingOrBoldLine(thinking);
      if (text) return { text, kind: 'thinking' };
    }

    const assistant = extractAssistantText(e);
    if (assistant) {
      const text = extractHeadingOrBoldLine(assistant);
      if (text) return { text, kind: 'status' };
    }
  }
  return null;
}

function detectTranscriptTrouble(entries) {
  if (!entries.length) return { trouble: null, detail: '' };

  // Check newest 4 entries for quota / rate-limit signals.
  const recent = entries.slice(-4);
  for (let i = recent.length - 1; i >= 0; i--) {
    const corpus = entryErrorCorpus(recent[i]);
    if (corpus && QUOTA_RE.test(corpus)) {
      return {
        trouble: 'quota',
        detail: sanitizeLine(corpus, 140),
      };
    }
  }

  // Check newest entry for fatal / unrecovered error.
  const last = entries[entries.length - 1];
  if (!last || typeof last !== 'object') return { trouble: null, detail: '' };

  const statusUpper = String(last.status || '').toUpperCase();
  const typeUpper = String(last.type || last.kind || '').toUpperCase();
  const levelUpper = String(last.level || last.severity || '').toUpperCase();
  const roleLower = String(last.role || '').toLowerCase();

  const hasExplicitErrorField = Boolean(
    (typeof last.error === 'string' && last.error.trim()) ||
    (last.error && typeof last.error === 'object') ||
    (typeof last.error_message === 'string' && last.error_message.trim()) ||
    (typeof last.errorMessage === 'string' && last.errorMessage.trim()) ||
    Boolean(last.exception) ||
    last.is_error === true ||
    last.isError === true
  );

  const hasErrorStatus = statusUpper === 'FAILED' || statusUpper === 'ERROR' || statusUpper === 'FATAL' || statusUpper === 'CRASHED';
  const hasErrorType = /ERROR|FAILED|EXCEPTION|FATAL|CRASH/.test(typeUpper) || levelUpper === 'ERROR' || levelUpper === 'FATAL';

  if (hasExplicitErrorField || hasErrorStatus || hasErrorType) {
    const detail = sanitizeLine(
      typeof last.error === 'string'
        ? last.error
        : (last.error?.message || last.error_message || last.errorMessage || last.message || extractPlainText(last.text) || statusUpper || typeUpper),
      140
    );
    return { trouble: 'error', detail: detail || 'Unrecovered transcript error' };
  }

  // Non-conversational trailing entry containing fatal error/exception text without OK/DONE recovery.
  const isRecovered = statusUpper === 'DONE' || statusUpper === 'OK' || statusUpper === 'SUCCESS' || last.ok === true;
  if (!isRecovered && roleLower !== 'assistant' && roleLower !== 'model' && roleLower !== 'user') {
    const text = extractPlainText(last.text || last.message || last.output || last.result || last.stderr);
    if (text && FATAL_TEXT_RE.test(text)) {
      return { trouble: 'error', detail: sanitizeLine(text, 140) };
    }
  }

  return { trouble: null, detail: '' };
}

function detectAsksUser(entries) {
  let lastAssistantText = '';
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (!e || typeof e !== 'object') continue;
    const toolCalls = getToolCalls(e);
    for (const tc of toolCalls) {
      const nm = String(tc.tool_name || tc.toolName || tc.name || tc.function?.name || '').toLowerCase();
      if (nm.includes('ask_question')) {
        const q = tc.args?.question || tc.arguments?.question || tc.toolSummary || '';
        return { asksUser: true, lastAssistantText: sanitizeLine(q || 'Waiting for user answer', 160) };
      }
    }
    const directTool = String(e.tool_name || e.toolName || '').toLowerCase();
    if (directTool.includes('ask_question')) {
      return { asksUser: true, lastAssistantText: sanitizeLine(e.toolSummary || 'Waiting for user answer', 160) };
    }
    const txt = extractAssistantText(e);
    if (txt) {
      lastAssistantText = txt;
      const asks = endsWithQuestion(txt) || /ask_question/i.test(txt);
      return { asksUser: asks, lastAssistantText: sanitizeLine(txt, 160) };
    }
  }
  return { asksUser: false, lastAssistantText };
}

const EMPTY_TRANSCRIPT_TAIL = Object.freeze({
  key: '-',
  exists: false,
  mtimeMs: 0,
  steps: 0,
  activity: null,
  trouble: null,
  troubleDetail: '',
  asksUser: false,
  lastAssistantText: '',
});

export function readMemberTranscriptTail(conversationId) {
  const convDir = resolveConversationDir(conversationId);
  if (!convDir) return EMPTY_TRANSCRIPT_TAIL;

  const fp = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
  const s = statOf(fp);
  if (s.size < 0) {
    transcriptTailCache.delete(fp);
    return EMPTY_TRANSCRIPT_TAIL;
  }

  const hit = transcriptTailCache.get(fp);
  if (hit && hit.ino === s.ino && hit.size === s.size && hit.mtimeMs === s.mtimeMs) {
    touchLru(transcriptTailCache, fp, hit);
    return hit.data;
  }

  let fd = -1;
  let buf = null;
  let st = null;
  let offset = 0;
  try {
    fd = fs.openSync(fp, 'r');
    st = fs.fstatSync(fd);
    const readLen = Math.min(st.size, TRANSCRIPT_TAIL_BYTES);
    offset = st.size - readLen;
    buf = readExact(fd, readLen, offset);
  } catch {
    transcriptTailCache.delete(fp);
    return EMPTY_TRANSCRIPT_TAIL;
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }

  if (!buf || !st) {
    transcriptTailCache.delete(fp);
    return EMPTY_TRANSCRIPT_TAIL;
  }

  let slice = buf;
  if (offset > 0) {
    const firstNl = buf.indexOf(0x0a);
    slice = firstNl >= 0 ? buf.subarray(firstNl + 1) : Buffer.alloc(0);
  }

  const entries = parseBoardChunk(slice.toString('utf8'));
  let steps = entries.length;
  for (let i = entries.length - 1; i >= 0; i--) {
    const idx = entries[i]?.step_index;
    if (Number.isFinite(idx) && idx >= 0) {
      steps = Math.floor(idx) + 1 + (entries.length - 1 - i);
      break;
    }
  }

  const activity = extractActivity(entries);
  const { trouble, detail: troubleDetail } = detectTranscriptTrouble(entries);
  const { asksUser, lastAssistantText } = detectAsksUser(entries);

  const data = {
    key: `${st.ino}:${st.size}:${st.mtimeMs}`,
    exists: true,
    mtimeMs: st.mtimeMs,
    steps,
    activity,
    trouble,
    troubleDetail,
    asksUser,
    lastAssistantText,
  };
  putLru(
    transcriptTailCache,
    fp,
    { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, data },
    FILE_CACHE_LRU_CAP
  );
  return data;
}

function countUndeliveredMessages(conversationId) {
  const convDir = resolveConversationDir(conversationId);
  if (!convDir) return 0;
  const undeliveredDir = path.join(convDir, '.system_generated', 'messages', 'undelivered');
  try {
    const entries = fs.readdirSync(undeliveredDir);
    let count = 0;
    for (const name of entries) {
      if (name && !name.startsWith('.')) count++;
    }
    return count;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// 4. Narrator view.json Sanitized Structured Overview (sanitizeView)
// ---------------------------------------------------------------------------

function clampText(raw, maxLen = 240) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

function normalizeWorkstreamState(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'active' || s === 'working' || s === 'running' || s === 'in_progress' || s === 'in-progress') return 'active';
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'finished' || s === 'resolved') return 'done';
  if (s === 'blocked' || s === 'stuck' || s === 'waiting' || s === 'paused') return 'blocked';
  if (s === 'review' || s === 'verifying' || s === 'testing' || s === 'audit') return 'review';
  if (s === 'failed' || s === 'error' || s === 'aborted' || s === 'cancelled') return 'failed';
  return 'queued';
}

function normalizeMilestoneState(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'done' || s === 'completed' || s === 'complete' || s === 'achieved') return 'done';
  if (s === 'active' || s === 'working' || s === 'in_progress' || s === 'in-progress') return 'active';
  if (s === 'blocked' || s === 'delayed') return 'blocked';
  if (s === 'failed' || s === 'missed') return 'failed';
  return 'pending';
}

function normalizeRiskSeverity(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'high' || s === 'critical' || s === 'severe') return 'high';
  if (s === 'low' || s === 'minor') return 'low';
  return 'med';
}

export function sanitizeView(raw, headSeq = 0) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const headline = clampText(raw.headline || raw.title || '', 240);
  const runningSummary = clampText(raw.runningSummary ?? raw.running_summary ?? raw.summary ?? '', 600);

  let phase = null;
  if (raw.phase && typeof raw.phase === 'object' && !Array.isArray(raw.phase)) {
    const label = clampText(raw.phase.label || raw.phase.name || '', 80);
    const index = Number.isFinite(Number(raw.phase.index)) ? Math.max(0, Math.floor(Number(raw.phase.index))) : 0;
    const total = Number.isFinite(Number(raw.phase.total)) ? Math.max(0, Math.floor(Number(raw.phase.total))) : 0;
    if (label) phase = { label, index, total };
  } else if (typeof raw.phase === 'string' && raw.phase.trim()) {
    phase = { label: clampText(raw.phase, 80), index: 0, total: 0 };
  }

  const attention = [];
  if (Array.isArray(raw.attention)) {
    for (const item of raw.attention.slice(0, 24)) {
      if (!item || typeof item !== 'object') continue;
      const rawKind = String(item.kind || '').trim().toLowerCase();
      const kind = ATTENTION_KINDS.has(rawKind) ? rawKind : 'fyi';
      const title = clampText(item.title || '', 160);
      const why = clampText(item.why || '', 220);
      const directText = clampText(item.text || '', 300);
      const text = directText || (title && why ? `${title} — ${why}` : (title || why));
      if (!text) continue;
      const refMember = Array.isArray(item.refs) ? item.refs.find((r) => r && typeof r.member === 'string')?.member : '';
      const owner = clampText(item.owner || item.member || refMember || '', 64);
      attention.push(owner ? { kind, text, owner } : { kind, text });
    }
  }

  const workstreams = [];
  if (Array.isArray(raw.workstreams)) {
    for (let i = 0; i < Math.min(raw.workstreams.length, 32); i++) {
      const ws = raw.workstreams[i];
      if (!ws || typeof ws !== 'object') continue;
      const id = clampText(String(ws.id || `ws-${i + 1}`), 64) || `ws-${i + 1}`;
      const title = clampText(ws.title || ws.name || id, 160) || id;
      const rawState = clampText(String(ws.rawState ?? ws.raw_state ?? ws.state ?? ws.status ?? 'queued'), 40) || 'queued';
      const state = normalizeWorkstreamState(rawState);
      const owners = Array.isArray(ws.owners)
        ? ws.owners.map((o) => clampText(String(o || ''), 64)).filter(Boolean).slice(0, 12)
        : (typeof ws.owner === 'string' && ws.owner.trim() ? [clampText(ws.owner, 64)] : []);
      const note = clampText(ws.note || ws.summary || '', 300);

      let progress = null;
      if (ws.progress && typeof ws.progress === 'object' && !Array.isArray(ws.progress)) {
        const done = Number.isFinite(Number(ws.progress.done)) ? Math.max(0, Math.floor(Number(ws.progress.done))) : 0;
        const total = Number.isFinite(Number(ws.progress.total)) ? Math.max(0, Math.floor(Number(ws.progress.total))) : 0;
        const label = clampText(ws.progress.label || (total > 0 ? `${done}/${total}` : ''), 48);
        if (total > 0 || done > 0 || label) progress = { done, total, label };
      }

      const refSeq = Array.isArray(ws.refs)
        ? parsePositiveInt(ws.refs.find((r) => r && parsePositiveInt(r.seq) > 0)?.seq)
        : 0;
      const seq = parsePositiveInt(ws.seq ?? ws.as_of_seq ?? ws.updated_at_seq ?? refSeq);

      workstreams.push({ id, title, state, rawState, owners, note, progress, seq });
    }
  }

  const milestones = [];
  if (Array.isArray(raw.milestones)) {
    for (const m of raw.milestones.slice(0, 32)) {
      if (typeof m === 'string') {
        const title = clampText(m, 180);
        if (title) milestones.push({ title, state: 'done' });
        continue;
      }
      if (!m || typeof m !== 'object') continue;
      const title = clampText(m.title || m.text || m.name || '', 180);
      if (!title) continue;
      const state = normalizeMilestoneState(m.state || m.status || (m.done ? 'done' : 'pending'));
      milestones.push({ title, state });
    }
  }

  const risks = [];
  if (Array.isArray(raw.risks)) {
    for (const r of raw.risks.slice(0, 24)) {
      if (typeof r === 'string') {
        const title = clampText(r, 200);
        if (title) risks.push({ title, severity: 'med' });
        continue;
      }
      if (!r || typeof r !== 'object') continue;
      const title = clampText(r.title || r.text || r.description || '', 200);
      if (!title) continue;
      const severity = normalizeRiskSeverity(r.severity || r.level || 'med');
      risks.push({ title, severity });
    }
  }

  let feedbackAck = '';
  if (typeof raw.feedbackAck === 'string') feedbackAck = clampText(raw.feedbackAck, 280);
  else if (typeof raw.feedback_ack === 'string') feedbackAck = clampText(raw.feedback_ack, 280);
  else if (raw.feedbackAck && typeof raw.feedbackAck === 'object') feedbackAck = clampText(raw.feedbackAck.text || '', 280);
  else if (raw.feedback_ack && typeof raw.feedback_ack === 'object') feedbackAck = clampText(raw.feedback_ack.text || '', 280);

  const updatedAtSeq = parsePositiveInt(raw.updatedAtSeq ?? raw.updated_at_seq ?? raw.as_of_seq ?? raw.asOfSeq ?? 0);
  const stale = updatedAtSeq > 0 && headSeq - updatedAtSeq > 6;

  return {
    headline,
    runningSummary,
    phase,
    attention,
    workstreams,
    milestones,
    risks,
    feedbackAck,
    updatedAtSeq,
    stale,
  };
}

function readNarratorView(dir, members, headSeq) {
  let viewPath = path.join(dir, 'view.json');
  let viewStat = statOf(viewPath);

  if (viewStat.size < 0) {
    const narrator = members.find((m) => !m.killed && (m.role === 'narrator' || NARRATOR_NAME_RE.test(m.name)));
    if (narrator?.conversationId) {
      const convDir = resolveConversationDir(narrator.conversationId);
      if (convDir) {
        const altPath = path.join(convDir, 'swarm_view', 'view.json');
        const altStat = statOf(altPath);
        if (altStat.size >= 0) {
          viewPath = altPath;
          viewStat = altStat;
        }
      }
    }
  }

  if (viewStat.size < 0) return { view: null, viewStat };
  const raw = safeReadJson(viewPath, VIEW_JSON_MAX_BYTES);
  if (!raw) return { view: null, viewStat };
  return { view: sanitizeView(raw, headSeq), viewStat };
}

function resolveNarratorState(members) {
  const narrators = members.filter((m) => m.name.toLowerCase() === 'narrator' || m.role === 'narrator' || NARRATOR_NAME_RE.test(m.name));
  if (!narrators.length) return 'absent';
  const active = narrators.find((m) => !m.killed && m.state === 'working')
    || narrators.find((m) => !m.killed && m.state === 'waiting')
    || narrators.find((m) => m.name.toLowerCase() === 'narrator')
    || narrators[0];
  if (!active || active.killed || active.state === 'killed' || active.state === 'stopped') return 'absent';
  return active.state === 'working' ? 'working' : 'waiting';
}

// ---------------------------------------------------------------------------
// 5. Swarm Assembly, Deterministic ETag & Fast Quick Signature
// ---------------------------------------------------------------------------

function resolveMemberState(m, headSeq) {
  if (m?.killed) return 'killed';
  const phase = String(m?.phase || '').toUpperCase();
  const desired = String(m?.desired_state || '').toUpperCase();
  if (phase === 'STOPPED' || desired === 'STOPPED') return 'stopped';
  const waitSince = Number(m?.wait_since || 0);
  if (waitSince >= headSeq && headSeq > 0 && phase === 'RUNNING') return 'waiting';
  if (phase === 'RUNNING') return 'working';
  return 'waiting';
}

function readSwarmDir(swarmId) {
  const dir = path.join(BRAIN_DIR, swarmId, '.system_generated', 'swarm');
  if (!fs.existsSync(dir)) return null;

  const swarmJsonPath = path.join(dir, 'swarm.json');
  const membersJsonPath = path.join(dir, 'members.json');
  const planJsonPath = path.join(dir, 'plan.json');
  const boardPath = path.join(dir, 'board.jsonl');

  const swarmStat = statOf(swarmJsonPath);
  const membersStat = statOf(membersJsonPath);
  const planStat = statOf(planJsonPath);

  const meta = safeReadJson(swarmJsonPath) || {};
  const membersDoc = safeReadJson(membersJsonPath) || {};
  const plan = safeReadJson(planJsonPath) || null;
  const rawMembers = membersDoc.members && typeof membersDoc.members === 'object' ? membersDoc.members : {};

  const memberNames = Object.keys(rawMembers);
  const boardCached = readBoardCached(boardPath);
  const {
    allPosts,
    headSeq,
    nonControlCount,
    channels,
    memberChannelLists,
  } = processBoardEntries(boardCached.entries, memberNames, rawMembers);

  const now = Date.now();
  const transcriptKeys = [];

  const enrichedMembers = memberNames.map((name) => {
    const m = rawMembers[name] || {};
    const role = String(m.role || (name === 'coordinator' ? 'coordinator' : 'worker'));
    const isSystem = (role !== 'worker' && role !== 'coordinator') || ROLE_SYSTEM_RE.test(name);
    const conversationId = String(m.conversation_id || '');
    const undeliveredCount = conversationId ? countUndeliveredMessages(conversationId) : 0;
    let state = resolveMemberState(m, headSeq);
    if (undeliveredCount > 0 && state !== 'killed' && state !== 'stopped') {
      state = 'working';
    }

    const transcript = conversationId ? readMemberTranscriptTail(conversationId) : EMPTY_TRANSCRIPT_TAIL;
    let trouble = transcript.trouble;
    let troubleDetail = transcript.troubleDetail;
    if (state === 'working' && !m.killed && transcript.mtimeMs > 0 && (now - transcript.mtimeMs) > STUCK_THRESHOLD_MS) {
      if (!trouble) {
        trouble = 'stuck';
        const mins = Math.max(10, Math.round((now - transcript.mtimeMs) / 60000));
        troubleDetail = `${name} has had no transcript progress for ${mins}m`;
      }
    }

    const unread = Math.max(0, headSeq - Number(m.last_read_seq || 0));
    transcriptKeys.push(`${name}:${transcript.key}:${undeliveredCount}:${trouble || ''}`);

    return {
      name,
      conversationId,
      role,
      model: String(m.applied_model || m.model || m.desired_model || ''),
      state,
      wakeMode: String(m.wake_mode || 'mentions'),
      unread,
      killed: Boolean(m.killed),
      isSystem,
      lastReadSeq: Number(m.last_read_seq || 0),
      steps: transcript.steps,
      activity: transcript.activity,
      trouble,
      channels: memberChannelLists.get(name) || ['general'],
      undeliveredCount,
      _asksUser: transcript.asksUser,
      _lastAssistantText: transcript.lastAssistantText,
      _troubleDetail: troubleDetail,
    };
  });

  // Sort: coordinator first, then working -> waiting -> stopped -> killed
  const rank = { working: 1, waiting: 2, stopped: 3, killed: 4 };
  enrichedMembers.sort((a, b) => {
    if (a.name === 'coordinator' && b.name !== 'coordinator') return -1;
    if (b.name === 'coordinator' && a.name !== 'coordinator') return 1;
    const ra = rank[a.state] || 9;
    const rb = rank[b.state] || 9;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });

  const workingCount = enrichedMembers.filter((m) => m.state === 'working' && !m.isSystem).length;
  const waitingCount = enrichedMembers.filter((m) => m.state === 'waiting' && !m.isSystem).length;
  const killedCount = enrichedMembers.filter((m) => m.state === 'killed').length;

  // Build systemAttention radar
  const systemAttention = [];
  for (const m of enrichedMembers) {
    if (!m.killed && m.trouble) {
      let text = m._troubleDetail;
      if (!text) {
        if (m.trouble === 'quota') text = `${m.name} hit API quota / HTTP 429`;
        else if (m.trouble === 'error') text = `${m.name} hit an unrecovered error`;
        else text = `${m.name} appears stuck with no transcript activity`;
      }
      systemAttention.push({ kind: m.trouble, member: m.name, text });
    }
  }

  const coordinator = enrichedMembers.find((m) => m.name === 'coordinator' || m.role === 'coordinator');
  if (coordinator && coordinator.state === 'waiting' && workingCount === 0) {
    let lastCoordPost = null;
    for (let i = allPosts.length - 1; i >= 0; i--) {
      if (!allPosts[i].isControl && allPosts[i].agent === coordinator.name) {
        lastCoordPost = allPosts[i];
        break;
      }
    }
    const postAsks = Boolean(lastCoordPost && endsWithQuestion(lastCoordPost.fullText));
    if (coordinator._asksUser || postAsks) {
      if (postAsks && lastCoordPost) {
        systemAttention.push({
          kind: 'needs_you',
          member: coordinator.name,
          text: sanitizeLine(lastCoordPost.fullText, 160),
          seq: lastCoordPost.seq,
        });
      } else {
        systemAttention.push({
          kind: 'needs_you',
          member: coordinator.name,
          text: sanitizeLine(coordinator._lastAssistantText || 'Coordinator is waiting for your input.', 160),
        });
      }
    }
  }

  systemAttention.sort((a, b) => {
    const ra = SYSTEM_ATTENTION_RANK[a.kind] || 9;
    const rb = SYSTEM_ATTENTION_RANK[b.kind] || 9;
    if (ra !== rb) return ra - rb;
    return a.member.localeCompare(b.member);
  });

  // Strip internal scratch properties before returning members.
  const members = enrichedMembers.map(({ _asksUser, _lastAssistantText, _troubleDetail, ...clean }) => clean);

  // Pairwise mention edges across recent posts (non-control).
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
  for (const p of allPosts) {
    if (p.isControl) continue;
    for (const tgt of p.mentions) addMention(p.agent, tgt, false);
    if (p.hasAll) {
      for (const nm of nonSystemNames) {
        if (nm !== p.agent && !p.mentions.includes(nm)) addMention(p.agent, nm, true);
      }
    }
  }

  const posts = allPosts.slice(-150).map(({ fullText, ...pub }) => pub);
  const { view, viewStat } = readNarratorView(dir, members, headSeq);
  const narratorState = resolveNarratorState(members);

  transcriptKeys.sort();
  const etagPayload = [
    `sw:${swarmStat.mtimeMs}:${swarmStat.size}`,
    `mb:${membersStat.mtimeMs}:${membersStat.size}`,
    `pl:${planStat.mtimeMs}:${planStat.size}`,
    `vw:${viewStat.mtimeMs}:${viewStat.size}`,
    `bd:${boardCached.epoch}:${boardCached.size}:${boardCached.mtimeMs}`,
    `tr:${transcriptKeys.join(',')}`,
  ].join('|');
  const etag = createHash('sha256').update(etagPayload).digest('hex').slice(0, 20);

  return {
    swarmId,
    etag,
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
    channels,
    mentionEdges: Array.from(edgeMap.values()).sort((a, b) => b.count - a.count),
    systemAttention,
    view,
    narratorState,
    counts: {
      memberCount: members.length,
      workerCount: members.filter((m) => !m.isSystem).length,
      workingCount,
      waitingCount,
      killedCount,
      postCount: nonControlCount,
      threadCount: Array.isArray(plan?.threads) ? plan.threads.length : 0,
    },
  };
}

function getKnownSwarmIds(forceRefresh = false) {
  const brainStat = statOf(BRAIN_DIR);
  if (brainStat.size < 0 || !brainStat.isDirectory) {
    quickDirCache = { checkedAt: Date.now(), brainMtimeMs: -1, swarmIds: [] };
    return { brainMtimeMs: -1, swarmIds: [] };
  }

  const now = Date.now();
  const needsScan = forceRefresh
    || brainStat.mtimeMs !== quickDirCache.brainMtimeMs
    || (now - quickDirCache.checkedAt) > QUICK_SIG_DIR_TTL_MS;

  if (needsScan) {
    const ids = [];
    try {
      for (const ent of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const swarmDir = path.join(BRAIN_DIR, ent.name, '.system_generated', 'swarm');
        const st = statOf(swarmDir);
        if (st.size >= 0 && st.isDirectory) ids.push(ent.name);
      }
    } catch {
      // ignore read errors on brain dir
    }
    ids.sort();
    quickDirCache = { checkedAt: now, brainMtimeMs: brainStat.mtimeMs, swarmIds: ids };
  }

  return { brainMtimeMs: brainStat.mtimeMs, swarmIds: quickDirCache.swarmIds };
}

export function getSwarmQuickSignature() {
  const { brainMtimeMs, swarmIds } = getKnownSwarmIds(false);
  if (brainMtimeMs < 0) return 'noswarm';
  if (!swarmIds.length) return `0:${Math.trunc(brainMtimeMs)}`;

  const parts = [];
  for (const id of swarmIds) {
    const dir = path.join(BRAIN_DIR, id, '.system_generated', 'swarm');
    const b = statOf(path.join(dir, 'board.jsonl'));
    const m = statOf(path.join(dir, 'members.json'));
    const v = statOf(path.join(dir, 'view.json'));
    parts.push(`${id}|${b.mtimeMs}:${b.size}|${m.mtimeMs}:${m.size}|${v.mtimeMs}:${v.size}`);
  }
  const digest = createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);
  return `${swarmIds.length}:${digest}`;
}

const swarmDetailCache = new Map();
const SWARM_DETAIL_CACHE_MAX = 64;

function computeSwarmDirQuickKey(swarmId, memberConvIds = []) {
  const dir = path.join(BRAIN_DIR, swarmId, '.system_generated', 'swarm');
  const dSt = statOf(dir);
  if (dSt.size < 0 || !dSt.isDirectory) return '';
  const sw = statOf(path.join(dir, 'swarm.json'));
  const mb = statOf(path.join(dir, 'members.json'));
  const pl = statOf(path.join(dir, 'plan.json'));
  const vw = statOf(path.join(dir, 'view.json'));
  const bd = statOf(path.join(dir, 'board.jsonl'));
  const parts = [
    `sw:${sw.mtimeMs}:${sw.size}`,
    `mb:${mb.mtimeMs}:${mb.size}`,
    `pl:${pl.mtimeMs}:${pl.size}`,
    `vw:${vw.mtimeMs}:${vw.size}`,
    `bd:${bd.ino}:${bd.mtimeMs}:${bd.size}`,
  ];
  for (const cid of memberConvIds) {
    if (!cid) continue;
    const tSt = statOf(path.join(BRAIN_DIR, cid, '.system_generated', 'logs', 'transcript.jsonl'));
    const uSt = statOf(path.join(BRAIN_DIR, cid, '.system_generated', 'messages', 'undelivered'));
    parts.push(`m:${cid}:${tSt.ino}:${tSt.mtimeMs}:${tSt.size}:${uSt.mtimeMs}`);
  }
  return parts.join('|');
}

function getCachedOrReadSwarmDir(swarmId) {
  const cached = swarmDetailCache.get(swarmId);
  if (cached) {
    const liveKey = computeSwarmDirQuickKey(swarmId, cached.memberConvIds);
    if (liveKey && liveKey === cached.quickKey) {
      swarmDetailCache.delete(swarmId);
      swarmDetailCache.set(swarmId, cached);
      return cached.data;
    }
  }
  const data = readSwarmDir(swarmId);
  if (!data) {
    swarmDetailCache.delete(swarmId);
    return null;
  }
  const memberConvIds = data.members.map((m) => m.conversationId).filter(Boolean).sort();
  const quickKey = computeSwarmDirQuickKey(swarmId, memberConvIds);
  swarmDetailCache.delete(swarmId);
  swarmDetailCache.set(swarmId, { quickKey, memberConvIds, data });
  if (swarmDetailCache.size > SWARM_DETAIL_CACHE_MAX) {
    const oldest = swarmDetailCache.keys().next().value;
    if (oldest !== undefined) swarmDetailCache.delete(oldest);
  }
  return data;
}

export function scanNativeSwarms() {
  const results = [];
  const { swarmIds } = getKnownSwarmIds(true);
  for (const id of swarmIds) {
    const parsed = getCachedOrReadSwarmDir(id);
    if (parsed) results.push(parsed);
  }
  results.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return results;
}

export function listNativeSwarmSummaries() {
  return scanNativeSwarms().map((s) => ({
    swarmId: s.swarmId,
    etag: s.etag,
    title: s.title,
    headline: s.view?.headline || s.plan?.goal?.title || s.title,
    goalTitle: s.plan?.goal?.title || s.title,
    goalLine: s.plan?.goal?.line || '',
    createdAt: s.createdAt,
    memberCount: s.counts.memberCount,
    workingCount: s.counts.workingCount,
    waitingCount: s.counts.waitingCount,
    killedCount: s.counts.killedCount,
    postCount: s.counts.postCount,
    threadCount: s.counts.threadCount,
    attentionCount: s.systemAttention.length,
    topAttentionKind: s.systemAttention[0]?.kind || '',
    channelCount: s.channels.length,
    memberConvIds: s.members.map((m) => m.conversationId).filter(Boolean),
  }));
}

export function getNativeSwarmDetail(swarmId, opts = {}) {
  if (!swarmId) return { ok: false, error: '缺少 swarmId' };
  const safeId = String(swarmId).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeId) return { ok: false, error: '无效 swarmId' };
  const data = getCachedOrReadSwarmDir(safeId);
  if (!data) return { ok: false, error: `未找到原生蜂群：${safeId}` };
  const clientEtag = opts && typeof opts === 'object' ? String(opts.etag || '') : '';
  if (clientEtag && data.etag === clientEtag) {
    return { ok: true, unchanged: true, swarmId: safeId, etag: data.etag };
  }
  return { ok: true, ...data };
}
