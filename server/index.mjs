import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  createStateStore,
  buildGraphPayload,
  getNodeDetail,
  buildContextBundle,
  spawnConversationFromNodes,
  dispatchSwarmSteward,
  refreshQuotaWatermark,
  updateLsNodeMeta,
  hideSidebarConversations,
  restoreSidebarConversations,
} from './graph-engine.mjs';
import { getNativeSwarmDetail } from './swarm-reader.mjs';
import {
  exportToExcalidraw,
  animateExcalidrawDraw,
  installObsidianLiveDrawScript,
  startExcalidrawWatcher,
  stopExcalidrawWatcher,
  listExcalidrawWatchers,
  pollExcalidrawCommands,
  ackExcalidrawCommand,
} from './excalidraw-mirror.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..');
const APP_RESOURCE_URI = 'ui://swarm-canvas/app.html';

const LAYOUT_ENUM = z.enum(['project_zones', 'domain_zones', 'tier_lanes', 'a2a_topology', 'exec_space', 'hive_cells', 'mentions_graph']);
const SKY_SKIN_ENUM = z.enum(['nebulapkm_void', 'obsidian_nebula', 'aurora_jade', 'solar_amber', 'pulsar_violet']);
const SKY_FLOW_ENUM = z.enum(['calm', 'normal', 'meteor', 'off']);
const STAR_INTENSITY_ENUM = z.enum(['subtle', 'rich', 'cinematic']);
const GALAXY_MODE_ENUM = z.enum(['spiral', 'horizon', 'deepfield']);

function parseDataDir() {
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg.startsWith('--data-dir=')) {
      const val = arg.slice('--data-dir='.length).trim();
      if (val) return path.resolve(val);
    } else if (arg === '--data-dir' && process.argv[i + 1]) {
      return path.resolve(process.argv[i + 1].trim());
    }
  }
  if (process.env.PLUGIN_DATA) return path.resolve(process.env.PLUGIN_DATA);
  return path.join(PLUGIN_ROOT, '.data');
}

const DATA_DIR = parseDataDir();
const store = createStateStore(DATA_DIR);

function readAppHtml() {
  const override = process.env.SWARM_CANVAS_HTML;
  const htmlPath = override ? path.resolve(override) : path.join(PLUGIN_ROOT, 'dist', 'app.html');
  return fs.readFileSync(htmlPath, 'utf8');
}

const server = new McpServer({
  name: 'antigravity-swarm-canvas',
  version: '2.0.0',
});

server.resource(
  'swarm-canvas-app',
  APP_RESOURCE_URI,
  {
    description: 'A2A 蜂群空间画布 v2：多星空流动皮肤 × 额度观测站 × 执行状态空间 × 原生蜂群管家',
    mimeType: 'text/html;profile=mcp-app',
    _meta: { ui: { prefersBorder: false } },
  },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'text/html;profile=mcp-app',
        text: readAppHtml(),
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  })
);

function setToolMeta(toolName, meta) {
  const reg = server._registeredTools?.[toolName];
  if (reg) reg._meta = meta;
}

function upsertEdgeInternal(edgeInput) {
  const { id, source, target, type = 'feeds_context', label = '' } = edgeInput;
  if (!source || !target || source === target) {
    return { ok: false, error: 'source 与 target 不能为空且不能相同' };
  }
  const state = store.load();
  const validType = ['feeds_context', 'spawns', 'depends_on', 'a2a_route'].includes(type) ? type : 'feeds_context';
  const edgeId = (typeof id === 'string' && id.trim())
    ? id.trim()
    : `m_${validType}_${source.slice(0, 8)}_${target.slice(0, 8)}`;

  const edge = {
    id: edgeId,
    source: source.trim(),
    target: target.trim(),
    type: validType,
    label: String(label || '').trim().slice(0, 80),
    origin: 'manual',
    createdAt: new Date().toISOString(),
  };

  state.manualEdges = [...state.manualEdges.filter((e) => e.id !== edgeId), edge];
  store.save(state);
  return { ok: true, edge, manualEdgeCount: state.manualEdges.length };
}

function deleteEdgeInternal({ edgeId, origin = 'manual' }) {
  if (!edgeId) return { ok: false, error: '缺少 edgeId' };
  const state = store.load();
  if (origin === 'auto' || edgeId.startsWith('a_')) {
    state.suppressedAutoEdges = Array.from(new Set([...state.suppressedAutoEdges, edgeId]));
    store.save(state);
    return { ok: true, suppressed: edgeId };
  }
  const before = state.manualEdges.length;
  state.manualEdges = state.manualEdges.filter((e) => e.id !== edgeId);
  store.save(state);
  return { ok: true, deleted: edgeId, changed: before !== state.manualEdges.length };
}

function saveLayoutInternal({ layoutMode, skySkin, skyFlow, starIntensity, galaxyMode, followHostLight, heatmapMode, nodePositions, zonePositions, collapsedZones, upsertNote, deleteNoteId, reset = false }) {
  const state = store.load();
  if (reset) {
    state.nodePositions = {};
    state.zonePositions = {};
    state.collapsedZones = {};
  }
  if (layoutMode) state.layoutMode = layoutMode;
  if (skySkin) state.skySkin = skySkin;
  if (skyFlow) state.skyFlow = skyFlow;
  if (starIntensity) state.starIntensity = starIntensity;
  if (galaxyMode) state.galaxyMode = galaxyMode;
  if (typeof followHostLight === 'boolean') state.followHostLight = followHostLight;
  if (typeof heatmapMode === 'boolean') state.heatmapMode = heatmapMode;

  let savedNote = null;
  if (upsertNote && typeof upsertNote === 'object' && Number.isFinite(upsertNote.x) && Number.isFinite(upsertNote.y)) {
    const now = new Date().toISOString();
    const id = (typeof upsertNote.id === 'string' && upsertNote.id.trim())
      ? upsertNote.id.trim()
      : `note_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const existing = (state.stickyNotes || []).find((n) => n.id === id);
    savedNote = {
      id,
      x: Math.round(upsertNote.x),
      y: Math.round(upsertNote.y),
      w: Number.isFinite(upsertNote.w) ? Math.max(160, Math.min(420, Math.round(upsertNote.w))) : (existing?.w || 210),
      h: Number.isFinite(upsertNote.h) ? Math.max(110, Math.min(360, Math.round(upsertNote.h))) : (existing?.h || 148),
      text: typeof upsertNote.text === 'string' ? upsertNote.text.slice(0, 600) : (existing?.text || ''),
      color: ['amber', 'sky', 'mint', 'violet', 'slate'].includes(upsertNote.color) ? upsertNote.color : (existing?.color || 'amber'),
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    state.stickyNotes = [savedNote, ...(state.stickyNotes || []).filter((n) => n.id !== id)].slice(0, 60);
  }
  if (typeof deleteNoteId === 'string' && deleteNoteId.trim()) {
    state.stickyNotes = (state.stickyNotes || []).filter((n) => n.id !== deleteNoteId.trim());
  }

  if (nodePositions && typeof nodePositions === 'object') {
    for (const [id, pos] of Object.entries(nodePositions)) {
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        state.nodePositions[id] = { x: Math.round(pos.x), y: Math.round(pos.y) };
      } else if (pos === null) {
        delete state.nodePositions[id];
      }
    }
  }
  if (zonePositions && typeof zonePositions === 'object') {
    for (const [id, pos] of Object.entries(zonePositions)) {
      if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        state.zonePositions[id] = { x: Math.round(pos.x), y: Math.round(pos.y) };
      } else if (pos === null) {
        delete state.zonePositions[id];
      }
    }
  }
  if (collapsedZones && typeof collapsedZones === 'object') {
    for (const [id, collapsed] of Object.entries(collapsedZones)) {
      if (collapsed) state.collapsedZones[id] = true;
      else delete state.collapsedZones[id];
    }
  }
  const saved = store.save(state);
  return {
    ok: true,
    layout: {
      mode: saved.layoutMode,
      skySkin: saved.skySkin,
      skyFlow: saved.skyFlow,
      starIntensity: saved.starIntensity,
      galaxyMode: saved.galaxyMode,
      followHostLight: saved.followHostLight,
      heatmapMode: saved.heatmapMode,
      nodePositionsCount: Object.keys(saved.nodePositions).length,
      zonePositionsCount: Object.keys(saved.zonePositions).length,
      stickyNotesCount: (saved.stickyNotes || []).length,
    },
    ...(savedNote ? { note: savedNote } : {}),
  };
}

// ---------------------------------------------------------------------------
// 1. Model-visible tools (strictly 3 coarse-grained tools per CASE-04)
// ---------------------------------------------------------------------------

server.tool(
  'open_swarm_canvas',
  '打开 A2A 蜂群空间画布 v2（4 套流动星空皮肤、对话直达流、额度消耗观测站、执行状态空间、原生模型蜂群管家与一键无损收纳/还原左侧列表）。',
  {
    layoutMode: LAYOUT_ENUM.optional(),
    focusNodeId: z.string().optional(),
    showArchived: z.boolean().optional(),
  },
  async (args) => {
    const graph = await buildGraphPayload(store);
    const summaryText = [
      '已打开 A2A 蜂群空间画布 v2。',
      `当前图谱：${graph.stats.zoneCount} 星域 · ${graph.stats.nodeCount} 节点（活跃 ${graph.stats.activeCount} / 归档 ${graph.stats.archivedCount}）· ${graph.stats.edgeCount} 引用边 · 轨迹 ${graph.stats.totalDiskMB} MB。`,
      `数据源：${graph.dataSource} · 星空皮肤：${graph.layout.skySkin}。`,
    ].join('\n');
    return {
      content: [{ type: 'text', text: summaryText }],
      structuredContent: {
        initialLayoutMode: args?.layoutMode || graph.layout.mode,
        initialFocusNodeId: args?.focusNodeId || '',
        initialShowArchived: Boolean(args?.showArchived),
        ...graph,
      },
    };
  }
);
setToolMeta('open_swarm_canvas', {
  ui: { resourceUri: APP_RESOURCE_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'A2A 蜂群画布', hideFloatingComposer: true },
      { type: 'global', title: 'A2A 蜂群画布' },
    ],
  },
});

server.tool(
  'canvas_graph_read',
  '只读查询 A2A 蜂群画布图谱（支持 full_graph / node_card / neighbors / context_bundle / search / swarm_detail）。',
  {
    action: z.enum(['full_graph', 'node_card', 'neighbors', 'context_bundle', 'search', 'swarm_detail']),
    conversationId: z.string().optional(),
    nodeIds: z.array(z.string()).optional(),
    query: z.string().optional(),
    limit: z.number().min(1).max(100).optional(),
  },
  async (args) => {
    if (args.action === 'swarm_detail') {
      const det = getNativeSwarmDetail(args.conversationId || '');
      return det.ok
        ? { content: [{ type: 'text', text: JSON.stringify({ swarmId: det.swarmId, title: det.title, counts: det.counts }, null, 2) }], structuredContent: det }
        : { isError: true, content: [{ type: 'text', text: det.error }] };
    }
    if (args.action === 'node_card') {
      if (!args.conversationId) return { isError: true, content: [{ type: 'text', text: '缺少 conversationId' }] };
      const det = await getNodeDetail(store, args.conversationId);
      return det.ok
        ? { content: [{ type: 'text', text: JSON.stringify(det, null, 2) }], structuredContent: det }
        : { isError: true, content: [{ type: 'text', text: det.error }] };
    }
    if (args.action === 'context_bundle') {
      const ids = args.nodeIds?.length ? args.nodeIds : (args.conversationId ? [args.conversationId] : []);
      const bundle = await buildContextBundle(store, ids);
      return bundle.ok
        ? { content: [{ type: 'text', text: bundle.markdown }], structuredContent: bundle }
        : { isError: true, content: [{ type: 'text', text: bundle.error }] };
    }
    const graph = await buildGraphPayload(store);
    if (args.action === 'neighbors') {
      const targetId = args.conversationId || '';
      const node = graph.nodes.find((n) => n.id === targetId || n.id.startsWith(targetId));
      if (!node) return { isError: true, content: [{ type: 'text', text: `未找到节点：${targetId}` }] };
      const byId = new Map(graph.nodes.map((n) => [n.id, n]));
      const links = graph.edges
        .filter((e) => e.source === node.id || e.target === node.id)
        .map((e) => {
          const isOut = e.source === node.id;
          const peer = byId.get(isOut ? e.target : e.source);
          return { direction: isOut ? 'out' : 'in', type: e.type, label: e.label, origin: e.origin, peer: peer ? { id: peer.id, shortId: peer.shortId, title: peer.title, projectName: peer.projectName } : null };
        });
      const payload = { ok: true, node: { id: node.id, title: node.title, projectName: node.projectName }, neighbors: links };
      return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
    }
    if (args.action === 'search') {
      const q = String(args.query || '').trim().toLowerCase();
      const lim = args.limit || 25;
      const matches = graph.nodes.filter((n) => {
        if (!q) return true;
        return `${n.title} ${n.summary} ${n.projectName} ${n.domain} ${n.tier} ${n.shortId} ${(n.keywords || []).join(' ')}`.toLowerCase().includes(q);
      }).slice(0, lim);
      const payload = { ok: true, query: q, total: matches.length, nodes: matches };
      return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }], structuredContent: payload };
    }
    return {
      content: [{ type: 'text', text: JSON.stringify({ dataSource: graph.dataSource, stats: graph.stats, quotaOverview: graph.quotaOverview, zones: graph.zones.slice(0, 20), sidebarStatus: graph.sidebarStatus }, null, 2) }],
      structuredContent: graph,
    };
  }
);
setToolMeta('canvas_graph_read', {
  annotations: { readOnlyHint: true },
});

server.tool(
  'canvas_a2a_dispatch',
  '执行 A2A 蜂群画布编排动作（upsert_edge / delete_edge / move_nodes / reassign_zone / spawn_from_nodes / dispatch_steward / refresh_quota / hide_sidebar / restore_sidebar / update_node_meta / excalidraw_*）。',
  {
    action: z.enum([
      'upsert_edge',
      'delete_edge',
      'move_nodes',
      'reassign_zone',
      'spawn_from_nodes',
      'dispatch_steward',
      'refresh_quota',
      'hide_sidebar',
      'restore_sidebar',
      'update_node_meta',
      'excalidraw_export',
      'excalidraw_animate_draw',
      'excalidraw_install_script',
      'excalidraw_watch_start',
      'excalidraw_watch_stop',
      'excalidraw_status',
      'excalidraw_poll_commands',
      'excalidraw_ack_command',
    ]),
    edgeId: z.string().optional(),
    source: z.string().optional(),
    target: z.string().optional(),
    edgeType: z.enum(['feeds_context', 'spawns', 'depends_on', 'a2a_route']).optional(),
    label: z.string().optional(),
    origin: z.enum(['manual', 'auto']).optional(),
    nodePositions: z.record(z.object({ x: z.number(), y: z.number() }).nullable()).optional(),
    conversationId: z.string().optional(),
    zoneId: z.string().optional(),
    sourceIds: z.array(z.string()).optional(),
    prompt: z.string().optional(),
    title: z.string().optional(),
    projectId: z.string().optional(),
    model: z.enum(['flash_lite', 'flash', 'pro']).optional(),
    allowBlank: z.boolean().optional(),
    position: z.object({ x: z.number(), y: z.number() }).optional(),
    taskType: z.enum(['auto_wire', 'organize_zones', 'quota_audit', 'custom']).optional(),
    customInstruction: z.string().optional(),
    scopeZoneId: z.string().optional(),
    keepPinned: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    tier: z.enum(['S1', 'S2', 'S3', 'S4']).optional(),
    domain: z.string().optional(),
    pinned: z.boolean().optional(),
    starred: z.boolean().optional(),
    archived: z.boolean().optional(),
    targetDir: z.string().optional(),
    scope: z.enum(['global', 'project', 'conversation']).optional(),
    workspaceDir: z.string().optional(),
    watchId: z.string().optional(),
    alsoRawJson: z.boolean().optional(),
    commandId: z.string().optional(),
    commandStatus: z.enum(['pending', 'synced_composer', 'dispatched', 'dismissed']).optional(),
    receipt: z.string().optional(),
    autoDispatchCli: z.boolean().optional(),
    beatDelayMs: z.number().min(20).max(2000).optional(),
    vaultPath: z.string().optional(),
  },
  async (args) => {
    let res;
    switch (args.action) {
      case 'upsert_edge':
        res = upsertEdgeInternal({ id: args.edgeId, source: args.source, target: args.target, type: args.edgeType, label: args.label });
        break;
      case 'delete_edge':
        res = deleteEdgeInternal({ edgeId: args.edgeId, origin: args.origin });
        break;
      case 'move_nodes':
        res = saveLayoutInternal({ nodePositions: args.nodePositions });
        break;
      case 'reassign_zone': {
        if (!args.conversationId || !args.zoneId) res = { ok: false, error: '缺少 conversationId 或 zoneId' };
        else {
          const state = store.load();
          state.zoneOverrides[args.conversationId] = args.zoneId;
          store.save(state);
          res = { ok: true, conversationId: args.conversationId, zoneId: args.zoneId };
        }
        break;
      }
      case 'spawn_from_nodes':
        res = await spawnConversationFromNodes(store, {
          sourceIds: args.sourceIds || [],
          prompt: args.prompt || '',
          title: args.title || '',
          projectId: args.projectId || '',
          model: args.model || 'flash',
          tier: args.tier || '',
          domain: args.domain || '',
          pinned: Boolean(args.pinned),
          allowBlank: Boolean(args.allowBlank),
          position: args.position || null,
          dryRun: Boolean(args.dryRun),
        });
        break;
      case 'dispatch_steward':
        res = await dispatchSwarmSteward(store, {
          taskType: args.taskType || 'auto_wire',
          model: args.model || 'flash',
          customInstruction: args.customInstruction || '',
          scopeZoneId: args.scopeZoneId || '',
          dryRun: args.dryRun !== false,
        });
        break;
      case 'refresh_quota':
        res = await refreshQuotaWatermark(store);
        break;
      case 'hide_sidebar':
        res = await hideSidebarConversations(store, { keepPinned: args.keepPinned !== false, dryRun: args.dryRun !== false });
        break;
      case 'restore_sidebar':
        res = await restoreSidebarConversations(store, { dryRun: args.dryRun === true });
        break;
      case 'update_node_meta':
        if (!args.conversationId) res = { ok: false, error: '缺少 conversationId' };
        else res = await updateLsNodeMeta(store, args.conversationId, args);
        break;
      case 'excalidraw_export':
        res = await exportToExcalidraw(store, {
          targetDir: args.targetDir,
          scope: args.scope || 'global',
          conversationId: args.conversationId,
          projectId: args.projectId || args.zoneId,
          workspaceDir: args.workspaceDir,
          alsoRawJson: Boolean(args.alsoRawJson),
        });
        break;
      case 'excalidraw_animate_draw':
        res = await animateExcalidrawDraw(store, {
          targetDir: args.targetDir,
          scope: args.scope || 'global',
          conversationId: args.conversationId,
          projectId: args.projectId || args.zoneId,
          workspaceDir: args.workspaceDir,
          alsoRawJson: Boolean(args.alsoRawJson),
          beatDelayMs: args.beatDelayMs,
        });
        break;
      case 'excalidraw_install_script':
        res = installObsidianLiveDrawScript(args.vaultPath || '');
        break;
      case 'excalidraw_watch_start':
        res = await startExcalidrawWatcher(store, {
          targetDir: args.targetDir,
          scope: args.scope || 'global',
          conversationId: args.conversationId,
          projectId: args.projectId || args.zoneId,
          workspaceDir: args.workspaceDir,
          alsoRawJson: Boolean(args.alsoRawJson),
          autoDispatchCli: Boolean(args.autoDispatchCli),
        });
        break;
      case 'excalidraw_watch_stop':
        res = stopExcalidrawWatcher(store, args.watchId || '');
        break;
      case 'excalidraw_status':
        res = listExcalidrawWatchers(store);
        break;
      case 'excalidraw_poll_commands':
        res = pollExcalidrawCommands(store);
        break;
      case 'excalidraw_ack_command':
        res = await ackExcalidrawCommand(store, {
          commandId: args.commandId,
          status: args.commandStatus || 'synced_composer',
          receipt: args.receipt || '',
        });
        break;
    }
    return res?.ok
      ? { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }], structuredContent: res }
      : { isError: true, content: [{ type: 'text', text: res?.error || '操作失败' }], structuredContent: res };
  }
);

// ---------------------------------------------------------------------------
// 2. App-only tools
// ---------------------------------------------------------------------------

server.tool(
  'app_get_graph',
  '刷新画布完整图谱、额度统计与执行状态。',
  { forceRefresh: z.boolean().optional(), etag: z.string().optional() },
  async (args) => {
    const graph = await buildGraphPayload(store, {
      forceRefresh: Boolean(args?.forceRefresh),
      ifNoneMatch: args?.etag || '',
    });
    if (graph.unchanged) {
      return { content: [{ type: 'text', text: 'unchanged' }], structuredContent: graph };
    }
    return { content: [{ type: 'text', text: `graph:${graph.stats.nodeCount}` }], structuredContent: graph };
  }
);
setToolMeta('app_get_graph', { ui: { visibility: ['app'] } });

server.tool(
  'app_get_swarm_detail',
  '读取指定原生 /swarm 蜂群的完整总览、留言板、成员名册与 @mention 通信边。',
  { swarmId: z.string().min(4), etag: z.string().optional() },
  async (args) => {
    const det = getNativeSwarmDetail(args.swarmId, { etag: args?.etag || '' });
    return det.ok
      ? { content: [{ type: 'text', text: det.unchanged ? 'unchanged' : det.title }], structuredContent: det }
      : { isError: true, content: [{ type: 'text', text: det.error }], structuredContent: det };
  }
);
setToolMeta('app_get_swarm_detail', { ui: { visibility: ['app'] } });

server.tool(
  'app_get_node_detail',
  '按需加载单个对话节点的 AgentCard 详情、对话流、子智能体树与产物文件。',
  { conversationId: z.string().min(4) },
  async (args) => {
    const det = await getNodeDetail(store, args.conversationId);
    return det.ok
      ? { content: [{ type: 'text', text: det.agentCard.title }], structuredContent: det }
      : { isError: true, content: [{ type: 'text', text: det.error }], structuredContent: det };
  }
);
setToolMeta('app_get_node_detail', { ui: { visibility: ['app'] } });

server.tool(
  'app_save_layout',
  '批量持久化画布坐标、星域位置、折叠态、布局模式、星空皮肤与热力模式。',
  {
    layoutMode: LAYOUT_ENUM.optional(),
    skySkin: SKY_SKIN_ENUM.optional(),
    skyFlow: SKY_FLOW_ENUM.optional(),
    starIntensity: STAR_INTENSITY_ENUM.optional(),
    galaxyMode: GALAXY_MODE_ENUM.optional(),
    followHostLight: z.boolean().optional(),
    heatmapMode: z.boolean().optional(),
    nodePositions: z.record(z.object({ x: z.number(), y: z.number() }).nullable()).optional(),
    zonePositions: z.record(z.object({ x: z.number(), y: z.number() }).nullable()).optional(),
    collapsedZones: z.record(z.boolean()).optional(),
    upsertNote: z.object({
      id: z.string().optional(),
      x: z.number(),
      y: z.number(),
      w: z.number().optional(),
      h: z.number().optional(),
      text: z.string().max(600).optional(),
      color: z.enum(['amber', 'sky', 'mint', 'violet', 'slate']).optional(),
    }).optional(),
    deleteNoteId: z.string().optional(),
    reset: z.boolean().optional(),
  },
  async (args) => {
    const res = saveLayoutInternal(args || {});
    return { content: [{ type: 'text', text: 'layout_saved' }], structuredContent: res };
  }
);
setToolMeta('app_save_layout', { ui: { visibility: ['app'] } });

server.tool(
  'app_manage_edge',
  '创建/更新/删除手动引用边，或隐藏/恢复自动关联边。',
  {
    action: z.enum(['upsert', 'delete', 'restore_auto_all']),
    edgeId: z.string().optional(),
    source: z.string().optional(),
    target: z.string().optional(),
    type: z.enum(['feeds_context', 'spawns', 'depends_on', 'a2a_route']).optional(),
    label: z.string().optional(),
    origin: z.enum(['manual', 'auto']).optional(),
  },
  async (args) => {
    let res;
    if (args.action === 'upsert') {
      res = upsertEdgeInternal({ id: args.edgeId, source: args.source, target: args.target, type: args.type, label: args.label });
    } else if (args.action === 'delete') {
      res = deleteEdgeInternal({ edgeId: args.edgeId, origin: args.origin });
    } else {
      const state = store.load();
      state.suppressedAutoEdges = [];
      store.save(state);
      res = { ok: true, restoredAuto: true };
    }
    return res.ok
      ? { content: [{ type: 'text', text: 'edge_updated' }], structuredContent: res }
      : { isError: true, content: [{ type: 'text', text: res.error }], structuredContent: res };
  }
);
setToolMeta('app_manage_edge', { ui: { visibility: ['app'] } });

server.tool(
  'app_reassign_zone',
  '将对话节点移入另一项目星域或更新节点元信息。',
  {
    conversationId: z.string().min(4),
    zoneId: z.string().optional(),
    position: z.object({ x: z.number(), y: z.number() }).optional(),
    title: z.string().max(200).optional(),
    tier: z.enum(['S1', 'S2', 'S3', 'S4']).optional(),
    domain: z.string().optional(),
    pinned: z.boolean().optional(),
    starred: z.boolean().optional(),
    archived: z.boolean().optional(),
  },
  async (args) => {
    const state = store.load();
    if (args.zoneId) state.zoneOverrides[args.conversationId] = args.zoneId;
    if (args.position && Number.isFinite(args.position.x) && Number.isFinite(args.position.y)) {
      state.nodePositions[args.conversationId] = { x: Math.round(args.position.x), y: Math.round(args.position.y) };
    }
    store.save(state);

    let metaResult = null;
    if (args.title !== undefined || args.tier !== undefined || args.domain !== undefined || args.pinned !== undefined || args.starred !== undefined || args.archived !== undefined) {
      metaResult = await updateLsNodeMeta(store, args.conversationId, args);
    }
    const res = { ok: true, conversationId: args.conversationId, zoneId: args.zoneId, metaResult };
    return { content: [{ type: 'text', text: 'node_updated' }], structuredContent: res };
  }
);
setToolMeta('app_reassign_zone', { ui: { visibility: ['app'] } });

server.tool(
  'app_a2a_action',
  '画布内执行跨对话引用包构建、孵化新对话、调度原生蜂群管家、刷新实时额度、无损隐藏/还原左侧列表或 Obsidian Excalidraw 镜像导出与后台监控。',
  {
    action: z.enum([
      'build_context_bundle', 'spawn_from_nodes', 'dispatch_steward', 'refresh_quota', 'hide_sidebar', 'restore_sidebar',
      'excalidraw_export', 'excalidraw_animate_draw', 'excalidraw_install_script',
      'excalidraw_watch_start', 'excalidraw_watch_stop', 'excalidraw_status',
      'excalidraw_poll_commands', 'excalidraw_ack_command',
    ]),
    nodeIds: z.array(z.string()).optional(),
    sourceIds: z.array(z.string()).optional(),
    prompt: z.string().optional(),
    title: z.string().optional(),
    projectId: z.string().optional(),
    conversationId: z.string().optional(),
    model: z.enum(['flash_lite', 'flash', 'pro']).optional(),
    tier: z.enum(['S1', 'S2', 'S3', 'S4']).optional(),
    domain: z.string().optional(),
    pinned: z.boolean().optional(),
    allowBlank: z.boolean().optional(),
    position: z.object({ x: z.number(), y: z.number() }).optional(),
    taskType: z.enum(['auto_wire', 'organize_zones', 'quota_audit', 'custom']).optional(),
    customInstruction: z.string().optional(),
    scopeZoneId: z.string().optional(),
    keepPinned: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    targetDir: z.string().optional(),
    scope: z.enum(['global', 'project', 'conversation']).optional(),
    workspaceDir: z.string().optional(),
    watchId: z.string().optional(),
    alsoRawJson: z.boolean().optional(),
    commandId: z.string().optional(),
    commandStatus: z.enum(['pending', 'synced_composer', 'dispatched', 'dismissed']).optional(),
    receipt: z.string().optional(),
    autoDispatchCli: z.boolean().optional(),
    beatDelayMs: z.number().min(20).max(2000).optional(),
    vaultPath: z.string().optional(),
  },
  async (args) => {
    let res;
    if (args.action === 'build_context_bundle') {
      res = await buildContextBundle(store, args.nodeIds || []);
    } else if (args.action === 'spawn_from_nodes') {
      res = await spawnConversationFromNodes(store, {
        sourceIds: args.sourceIds || [],
        prompt: args.prompt || '',
        title: args.title || '',
        projectId: args.projectId || '',
        model: args.model || 'flash',
        tier: args.tier || '',
        domain: args.domain || '',
        pinned: Boolean(args.pinned),
        allowBlank: Boolean(args.allowBlank),
        position: args.position || null,
        dryRun: Boolean(args.dryRun),
      });
    } else if (args.action === 'dispatch_steward') {
      res = await dispatchSwarmSteward(store, {
        taskType: args.taskType || 'auto_wire',
        model: args.model || 'flash',
        customInstruction: args.customInstruction || '',
        scopeZoneId: args.scopeZoneId || '',
        dryRun: Boolean(args.dryRun),
      });
    } else if (args.action === 'refresh_quota') {
      res = await refreshQuotaWatermark(store);
    } else if (args.action === 'hide_sidebar') {
      res = await hideSidebarConversations(store, { keepPinned: args.keepPinned !== false, dryRun: Boolean(args.dryRun) });
    } else if (args.action === 'excalidraw_export') {
      res = await exportToExcalidraw(store, {
        targetDir: args.targetDir,
        scope: args.scope || 'global',
        conversationId: args.conversationId,
        projectId: args.projectId,
        workspaceDir: args.workspaceDir,
        alsoRawJson: Boolean(args.alsoRawJson),
      });
    } else if (args.action === 'excalidraw_animate_draw') {
      res = await animateExcalidrawDraw(store, {
        targetDir: args.targetDir,
        scope: args.scope || 'global',
        conversationId: args.conversationId,
        projectId: args.projectId,
        workspaceDir: args.workspaceDir,
        alsoRawJson: Boolean(args.alsoRawJson),
        beatDelayMs: args.beatDelayMs,
      });
    } else if (args.action === 'excalidraw_install_script') {
      res = installObsidianLiveDrawScript(args.vaultPath || '');
    } else if (args.action === 'excalidraw_watch_start') {
      res = await startExcalidrawWatcher(store, {
        targetDir: args.targetDir,
        scope: args.scope || 'global',
        conversationId: args.conversationId,
        projectId: args.projectId,
        workspaceDir: args.workspaceDir,
        alsoRawJson: Boolean(args.alsoRawJson),
        autoDispatchCli: Boolean(args.autoDispatchCli),
      });
    } else if (args.action === 'excalidraw_watch_stop') {
      res = stopExcalidrawWatcher(store, args.watchId || '');
    } else if (args.action === 'excalidraw_status') {
      res = listExcalidrawWatchers(store);
    } else if (args.action === 'excalidraw_poll_commands') {
      res = pollExcalidrawCommands(store);
    } else if (args.action === 'excalidraw_ack_command') {
      res = await ackExcalidrawCommand(store, {
        commandId: args.commandId,
        status: args.commandStatus || 'synced_composer',
        receipt: args.receipt || '',
      });
    } else {
      res = await restoreSidebarConversations(store, { dryRun: Boolean(args.dryRun) });
    }
    return res.ok
      ? { content: [{ type: 'text', text: JSON.stringify({ ok: true, action: args.action }) }], structuredContent: res }
      : { isError: true, content: [{ type: 'text', text: res.error || 'A2A 操作失败' }], structuredContent: res };
  }
);
setToolMeta('app_a2a_action', { ui: { visibility: ['app'] } });

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('antigravity-swarm-canvas server fatal error:', err);
  process.exit(1);
});
