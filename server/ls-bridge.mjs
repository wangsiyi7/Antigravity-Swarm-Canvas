#!/usr/bin/env node
// Official auditable CLI bridge for Antigravity Swarm Canvas.
// Designed to run inside an Antigravity Agent terminal where ANTIGRAVITY_LS_ADDRESS
// and ANTIGRAVITY_CSRF_TOKEN are officially injected. Always prints JSON to stdout.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createStateStore,
  buildGraphPayload,
  hideSidebarConversations,
  restoreSidebarConversations,
  spawnConversationFromNodes,
  getLsConfig,
} from './graph-engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        flags[a.slice(2)] = true;
      }
    } else {
      positionals.push(a);
    }
  }
  return { cmd: positionals[0] || 'status', flags };
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const dataDir = typeof flags['data-dir'] === 'string' && flags['data-dir'].trim()
    ? path.resolve(flags['data-dir'].trim())
    : (process.env.PLUGIN_DATA ? path.resolve(process.env.PLUGIN_DATA) : path.join(PLUGIN_ROOT, '.data'));
  const store = createStateStore(dataDir);
  const dryRun = Boolean(flags['dry-run']);

  let out;
  if (cmd === 'status') {
    const graph = await buildGraphPayload(store, { forceRefresh: true });
    out = {
      ok: true,
      lsConfigured: Boolean(getLsConfig()),
      lsAvailable: graph.lsAvailable,
      ...(graph.lsError ? { lsError: graph.lsError } : {}),
      dataSource: graph.dataSource,
      activeCount: graph.stats.activeCount,
      archivedCount: graph.stats.archivedCount,
      nodeCount: graph.stats.nodeCount,
      hasRestoreSnapshot: graph.sidebarStatus.hasRestoreSnapshot,
      snapshotCount: graph.sidebarStatus.snapshotCount,
      dataDir,
    };
  } else if (cmd === 'hide-sidebar') {
    const keepPinned = flags['no-keep-pinned'] ? false : true;
    out = await hideSidebarConversations(store, { keepPinned, dryRun });
  } else if (cmd === 'restore-sidebar') {
    out = await restoreSidebarConversations(store, { dryRun });
  } else if (cmd === 'create-session') {
    const x = flags.x !== undefined ? Number(flags.x) : NaN;
    const y = flags.y !== undefined ? Number(flags.y) : NaN;
    const position = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    out = await spawnConversationFromNodes(store, {
      sourceIds: typeof flags.sources === 'string' && flags.sources ? flags.sources.split(',').map((s) => s.trim()).filter(Boolean) : [],
      title: typeof flags.title === 'string' ? flags.title : '',
      projectId: typeof flags.project === 'string' ? flags.project : '',
      model: typeof flags.model === 'string' ? flags.model : 'flash',
      tier: typeof flags.tier === 'string' ? flags.tier : '',
      domain: typeof flags.domain === 'string' ? flags.domain : '',
      prompt: typeof flags.prompt === 'string' ? flags.prompt : '',
      pinned: Boolean(flags.pinned),
      allowBlank: Boolean(flags['allow-blank']),
      allowAgyFallback: false,
      position,
      dryRun,
    });
  } else {
    out = { ok: false, error: `Unknown command: ${cmd}. Supported: status, hide-sidebar, restore-sidebar, create-session` };
  }

  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  if (!out?.ok) process.exitCode = 1;
}

main().catch((err) => {
  process.stdout.write(`${JSON.stringify({ ok: false, error: err?.message || String(err) })}\n`);
  process.exit(1);
});
