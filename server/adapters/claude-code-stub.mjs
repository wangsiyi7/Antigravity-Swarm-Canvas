// Anthropic Claude Code Session Adapter (read-only scaffold)
// Expected storage layout:
//   ~/.claude/projects/<encoded-cwd>/<session-uuid>.jsonl
//
// Each line is JSON with branching pointers (`uuid`, `parentUuid`):
//   - type: "user" | "assistant" | "summary"
//   - cwd, sessionId, timestamp
//   - message: { role, content, usage: { input_tokens, output_tokens, cache_read_input_tokens } }

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createCanonicalSession } from './types.mjs';

export function getClaudeProjectsDir() {
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  return path.join(claudeHome, 'projects');
}

export function listClaudeCodeSessions({ limit = 60 } = {}) {
  const root = getClaudeProjectsDir();
  if (!fs.existsSync(root)) return { ok: true, available: false, root, sessions: [] };

  const sessions = [];
  const projectDirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
  for (const pd of projectDirs) {
    if (sessions.length >= limit) break;
    const pDir = path.join(root, pd.name);
    const files = fs.readdirSync(pDir).filter((f) => f.endsWith('.jsonl'));
    for (const f of files) {
      if (sessions.length >= limit) break;
      const fp = path.join(pDir, f);
      try {
        const st = fs.statSync(fp);
        const raw = fs.readFileSync(fp, 'utf8');
        const lines = raw.split(/\r?\n/).filter(Boolean);
        let cwd = '';
        let summaryTitle = '';
        let firstUser = '';
        let inputTokens = 0;
        let outputTokens = 0;
        let cachedTokens = 0;
        let turns = 0;

        for (const line of lines) {
          try {
            const obj = JSON.parse(line);
            if (!cwd && obj.cwd) cwd = obj.cwd;
            if (obj.type === 'summary' && obj.summary) summaryTitle = String(obj.summary);
            if (obj.type === 'user' || obj.type === 'assistant') turns += 1;
            if (obj.type === 'user' && !firstUser) {
              const c = obj.message?.content;
              if (typeof c === 'string') firstUser = c.trim();
              else if (Array.isArray(c)) firstUser = c.map((x) => (typeof x === 'string' ? x : (x?.text || ''))).join(' ').trim();
            }
            const u = obj.message?.usage;
            if (u) {
              inputTokens += Number(u.input_tokens || 0);
              outputTokens += Number(u.output_tokens || 0);
              cachedTokens += Number(u.cache_read_input_tokens || 0);
            }
          } catch {
            // ignore malformed lines
          }
        }

        const rawId = path.basename(f, '.jsonl');
        sessions.push(createCanonicalSession({
          sourceTool: 'claude_code',
          id: `claude:${rawId}`,
          title: (summaryTitle || firstUser || `Claude ${rawId.slice(0, 8)}`).slice(0, 72),
          summary: firstUser.slice(0, 140),
          cwd,
          projectName: cwd ? path.basename(cwd) : pd.name,
          stepCount: turns,
          fileSizeKB: Math.round(st.size / 1024),
          updateTime: st.mtime.toISOString(),
          tags: ['source:claude-code'],
          tokenUsage: { inputTokens, outputTokens, cachedTokens },
        }));
      } catch {
        // skip unreadable session logs
      }
    }
  }
  return { ok: true, available: true, root, sessions };
}
