// OpenAI Codex CLI Session Adapter (read-only scaffold)
// Expected storage layout:
//   ~/.codex/sessions/YYYY/MM/DD/rollout-<timestamp>-<session_id>.jsonl
//
// Each line is JSON with `type`:
//   - "session_meta"  -> payload: { id, cwd, originator, cli_version, timestamp }
//   - "response_item" -> payload: { type: "message", role, content: [...] }
//   - "event_msg"     -> payload: { type: "token_count" | "user_message" | ... }

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createCanonicalSession } from './types.mjs';

export function getCodexSessionsDir() {
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  return path.join(codexHome, 'sessions');
}

function walkJsonlFiles(dir, out = [], limit = 200) {
  if (out.length >= limit || !fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= limit) break;
    const fp = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsonlFiles(fp, out, limit);
    else if (ent.isFile() && ent.name.endsWith('.jsonl')) out.push(fp);
  }
  return out;
}

export function listCodexSessions({ limit = 60 } = {}) {
  const root = getCodexSessionsDir();
  if (!fs.existsSync(root)) return { ok: true, available: false, root, sessions: [] };

  const files = walkJsonlFiles(root, [], limit);
  const sessions = [];
  for (const fp of files) {
    try {
      const st = fs.statSync(fp);
      const raw = fs.readFileSync(fp, 'utf8');
      const lines = raw.split(/\r?\n/).filter(Boolean);
      let meta = {};
      let firstUser = '';
      let msgCount = 0;

      for (const line of lines.slice(0, 120)) {
        try {
          const obj = JSON.parse(line);
          if (obj.type === 'session_meta' && obj.payload) meta = obj.payload;
          if (obj.type === 'response_item' && obj.payload?.role === 'user') {
            msgCount += 1;
            if (!firstUser) {
              const parts = obj.payload.content;
              if (Array.isArray(parts)) {
                firstUser = parts.map((p) => p?.text || '').join(' ').trim();
              } else if (typeof parts === 'string') {
                firstUser = parts.trim();
              }
            }
          } else if (obj.type === 'response_item' && obj.payload?.role === 'assistant') {
            msgCount += 1;
          }
        } catch {
          // ignore malformed lines
        }
      }

      const rawId = meta.id || path.basename(fp, '.jsonl');
      sessions.push(createCanonicalSession({
        sourceTool: 'codex',
        id: `codex:${rawId}`,
        title: firstUser ? firstUser.slice(0, 72) : `Codex ${rawId.slice(0, 8)}`,
        summary: firstUser.slice(0, 140),
        cwd: meta.cwd || '',
        stepCount: Math.max(msgCount, lines.length),
        fileSizeKB: Math.round(st.size / 1024),
        updateTime: st.mtime.toISOString(),
        tags: ['source:codex'],
      }));
    } catch {
      // skip unreadable rollout files
    }
  }
  return { ok: true, available: true, root, sessions };
}
