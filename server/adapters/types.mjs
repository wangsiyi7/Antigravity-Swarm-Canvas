// Unified Canonical Session Schema for Multi-CLI Adapters
// Allows Antigravity, OpenAI Codex CLI, and Anthropic Claude Code sessions
// to share one spatial canvas graph, edge inference, and inspector format.

/**
 * @typedef {Object} CanonicalMessage
 * @property {'user'|'assistant'|'system'|'tool'} role
 * @property {string} text
 * @property {string} ts ISO-8601 timestamp
 * @property {string} [parentId] Optional branching parent UUID (e.g., Claude Code trees)
 */

/**
 * @typedef {Object} CanonicalSession
 * @property {'antigravity'|'codex'|'claude_code'|string} sourceTool
 * @property {string} id Globally unique id (e.g. "codex:<uuid>" or Antigravity UUID)
 * @property {string} shortId
 * @property {string} title
 * @property {string} summary
 * @property {string} projectId Normalized workspace/cwd key
 * @property {string} projectName Display name of project zone
 * @property {string} cwd Original working directory if recorded
 * @property {number} stepCount
 * @property {number} fileSizeKB
 * @property {string} updateTime ISO-8601 timestamp
 * @property {boolean} pinned
 * @property {boolean} archived
 * @property {string} [parentSessionId]
 * @property {string[]} tags
 * @property {{ inputTokens?: number, outputTokens?: number, cachedTokens?: number }} [tokenUsage]
 */

export function normalizeProjectIdFromCwd(cwd) {
  if (!cwd || typeof cwd !== 'string') return 'outside-of-project';
  const base = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || 'workspace';
  return `cwd:${base.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}`;
}

export function createCanonicalSession(partial) {
  const id = String(partial.id || '');
  return {
    sourceTool: partial.sourceTool || 'antigravity',
    id,
    shortId: id.slice(-8),
    title: String(partial.title || `Session ${id.slice(0, 8)}`).slice(0, 120),
    summary: String(partial.summary || '').slice(0, 240),
    projectId: partial.projectId || normalizeProjectIdFromCwd(partial.cwd),
    projectName: partial.projectName || (partial.cwd ? partial.cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : 'General'),
    cwd: partial.cwd || '',
    stepCount: Number(partial.stepCount || 0),
    fileSizeKB: Number(partial.fileSizeKB || 0),
    updateTime: partial.updateTime || '',
    pinned: Boolean(partial.pinned),
    archived: Boolean(partial.archived),
    parentSessionId: partial.parentSessionId || '',
    tags: Array.isArray(partial.tags) ? partial.tags : [],
    tokenUsage: partial.tokenUsage || undefined,
  };
}
