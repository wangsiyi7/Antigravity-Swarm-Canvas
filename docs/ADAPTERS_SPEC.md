# Multi-CLI Session Adapter Specification

Antigravity Swarm Canvas normalizes heterogeneous AI coding-agent session logs into one unified graph model (`server/adapters/types.mjs`), allowing **Antigravity**, **OpenAI Codex CLI**, and **Anthropic Claude Code** to share the same spatial canvas, semantic edge discovery, Excalidraw tools, and cost observatory.

## 1. Storage & Schema Comparison

| Capability | Antigravity (Implemented) | OpenAI Codex CLI (Scaffold Ready) | Anthropic Claude Code (Scaffold Ready) |
| --- | --- | --- | --- |
| Default home | `~/.gemini/antigravity/` | `~/.codex/sessions/YYYY/MM/DD/` | `~/.claude/projects/<encoded-cwd>/` |
| File format | `conversation_summaries.db` (SQLite) + `brain/<id>/.../transcript.jsonl` + Connect RPC | `rollout-<ts>-<uuid>.jsonl` | `<session-uuid>.jsonl` |
| Branching / Swarm | `parent_conversation_id`, `nesting_depth`, `.system_generated/swarm/` (`board.jsonl`, `members.json`) | Linear rollout items (`session_meta`, `response_item`, `event_msg`) | DAG branching via `uuid` + `parentUuid` |
| Project / Zone mapping | `metadata.projectId` + `~/.gemini/config/projects/*.json` | `session_meta.payload.cwd` -> `cwd:<basename>` | `entry.cwd` (or encoded directory name) |
| Token / Cost signals | `step_count`, disk size KB, sub-agent count, `agy -p /usage` | `event_msg` (`token_count`) | `message.usage` (`input_tokens`, `output_tokens`, `cache_read_input_tokens`) |
| Write-back / Spawn | `ConversationService` RPC + `app.sendMessage(target: "new")` + `agy -p` | Future: `codex exec resume <id>` / new rollout | Future: `claude --resume <id>` |

## 2. Canonical Session Schema

Defined in `server/adapters/types.mjs`:

```json
{
  "sourceTool": "codex",
  "id": "codex:0195xxxx-...",
  "shortId": "1234abcd",
  "title": "Refactor auth token refresh",
  "summary": "Investigated OAuth expiry handling...",
  "projectId": "cwd:my-app",
  "projectName": "my-app",
  "cwd": "/path/to/my-app",
  "stepCount": 42,
  "fileSizeKB": 318,
  "updateTime": "2026-12-25T03:00:00.000Z",
  "pinned": false,
  "archived": false,
  "parentSessionId": "",
  "tags": ["source:codex"],
  "tokenUsage": { "inputTokens": 12000, "outputTokens": 3400, "cachedTokens": 8000 }
}
```

## 3. Enabling Adapters (Roadmap / AI Implementation Checklist)

1. Implement full message extraction and branch-edge mapping inside:
   - `server/adapters/codex-stub.mjs` (`listCodexSessions`)
   - `server/adapters/claude-code-stub.mjs` (`listClaudeCodeSessions`)
2. Merge enabled adapter results inside `buildGraphPayload()` in `server/graph-engine.mjs` based on `ACTIVE_CONFIG.adapters`.
3. Map `parentUuid` (Claude Code) and spawned sub-sessions to `parent_child` edges so branching trees visualize automatically on the canvas.
4. Add unit/smoke tests covering synthetic sample JSONL files for both formats (never commit real user transcripts).
