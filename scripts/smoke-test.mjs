import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { computeLayout, checkLayoutOverlaps } from '../web/layout.js';
import { compressToBase64, parseExistingExcalidrawMarkdown } from '../server/excalidraw-compiler.mjs';
import { parseSwarmMentions } from '../server/swarm-reader.mjs';
import { encodeAnimatedGif } from '../web/gif-encoder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const targetServer = process.argv[2] ? path.resolve(process.argv[2]) : path.join(rootDir, 'server', 'index.mjs');
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-canvas-smoke-'));

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function run() {
  const child = spawn(process.execPath, [targetServer, `--data-dir=${tempDataDir}`], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env },
  });
  let stderrBuf = '';
  child.stderr.on('data', (c) => { stderrBuf += c.toString('utf8'); });

  let stdoutBuf = '';
  const pending = new Map();
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  });

  let nextId = 1;
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`timeout: ${method}`)); }, 30000);
    pending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  try {
    console.log('[TEST] server:', targetServer);
    await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'smoke', version: '1.0.0' } });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })}\n`);

    const toolsRes = await rpc('tools/list', {});
    const tools = toolsRes.tools || [];
    const names = tools.map((t) => t.name);
    const modelVisible = tools.filter((t) => {
      const vis = t._meta?.ui?.visibility;
      return !Array.isArray(vis) || vis.length === 0 || vis.includes('model');
    });
    for (const req of [
      'open_swarm_canvas',
      'canvas_graph_read',
      'canvas_a2a_dispatch',
      'app_get_graph',
      'app_get_node_detail',
      'app_save_layout',
      'app_manage_edge',
      'app_reassign_zone',
      'app_a2a_action',
    ]) {
      assert(names.includes(req), `missing tool: ${req}`);
    }
    assert(modelVisible.length === 3, `expected 3 model-visible tools, got ${modelVisible.length}: ${modelVisible.map((t) => t.name).join(', ')}`);
    console.log('[OK] tools/list: total=%d, modelVisible=%d (%s)', tools.length, modelVisible.length, modelVisible.map((t) => t.name).join(', '));

    const resRead = await rpc('resources/read', { uri: 'ui://swarm-canvas/app.html' });
    const item = resRead.contents?.[0];
    assert(item?.mimeType === 'text/html;profile=mcp-app', `bad MIME: ${item?.mimeType}`);
    const htmlBytes = Buffer.byteLength(item.text, 'utf8');
    assert(htmlBytes > 10000 && htmlBytes < 320 * 1024, `app.html bad size (v7.0 zero-Zod target <320 KiB): ${htmlBytes}`);
    assert(!item.text.includes('/*__INLINE_JS__*/') && !item.text.includes('/*__INLINE_CSS__*/'), 'unreplaced bundle markers');
    for (const reqId of ['tool-dock', 'marquee-box', 'guides-layer', 'dlg-cmd', 'swarm-pulse-btn', 'starfield-canvas', 'dlg-overview', 'dlg-steward', 'exec-hud', 'sky-popover', 'dlg-swarm-board', 'replay-bar', 'btn-native-swarms', 'sb-graph-svg', 'chk-follow-light', 'btn-new-session', 'ctx-menu', 'notes-layer', 'dlg-shortcuts', 'btn-redo', 'btn-tool-lock', 'btn-excal-mirror', 'dlg-excalidraw', 'excal-inbox-list', 'excal-auto-send-chk', 'btn-excal-animate', 'cv-rp-gif', 'sb-export-gif']) {
      assert(item.text.includes(`id="${reqId}"`), `missing UI component id="${reqId}"`);
    }
    assert(item.text.includes('data-tool="hand"') && item.text.includes('data-tool="create"') && item.text.includes('data-tool="note"') && item.text.includes('data-spawn-mode="blank"'), 'missing v4.0 Excalidraw tools / blank session UI');
    assert(item.text.includes('data-sky="nebulapkm_void"') && item.text.includes('data-intensity="cinematic"') && item.text.includes('data-galaxy="spiral"') && item.text.includes('data-galaxy="horizon"'), 'missing v3.2 nebulapkm_void / galaxyMode UI');
    console.log('[OK] resources/read: %s (%d bytes / %s KiB, zero-Zod v7.0 UI ids verified)', item.mimeType, htmlBytes, (htmlBytes / 1024).toFixed(2));

    // v7.0 GIF89a zero-dep encoder + Official Swarm channel/sharded-prefix mention checks
    const gf1 = new Uint8ClampedArray(16 * 16 * 4);
    const gf2 = new Uint8ClampedArray(16 * 16 * 4);
    for (let i = 0; i < 16 * 16; i++) {
      gf1[i * 4] = 11; gf1[i * 4 + 1] = 17; gf1[i * 4 + 2] = 32; gf1[i * 4 + 3] = 255;
      gf2[i * 4] = 11; gf2[i * 4 + 1] = 17; gf2[i * 4 + 2] = 32; gf2[i * 4 + 3] = 255;
    }
    gf2[(4 * 16 + 4) * 4] = 251; gf2[(4 * 16 + 4) * 4 + 1] = 191; gf2[(4 * 16 + 4) * 4 + 2] = 36;
    const gifBytes = encodeAnimatedGif({ width: 16, height: 16, frames: [{ rgba: gf1, delayMs: 180 }, { rgba: gf2, delayMs: 180 }] });
    assert(Buffer.from(gifBytes.slice(0, 6)).toString('ascii') === 'GIF89a' && gifBytes[gifBytes.length - 1] === 0x3B, 'GIF89a header/trailer invalid');
    const swMention = parseSwarmMentions('Ping @worker and @#ops see #12 and #4', ['coordinator', 'worker-1', 'worker-2', 'auditor'], new Map([['ops', new Set(['auditor'])]]));
    assert(swMention.mentions.includes('worker-1') && swMention.mentions.includes('worker-2') && swMention.mentions.includes('auditor') && swMention.refs.includes(12), `parseSwarmMentions failed: ${JSON.stringify(swMention)}`);
    console.log('[OK] v7.0 zero-dep GIF89a (%d bytes) + Swarm sharded prefix/@#channel/#seq parser passed', gifBytes.length);

    const t0 = Date.now();
    const gRes = await rpc('tools/call', { name: 'canvas_graph_read', arguments: { action: 'full_graph' } });
    const elapsed = Date.now() - t0;
    const g = gRes.structuredContent;
    const graphBytes = Buffer.byteLength(JSON.stringify(g), 'utf8');
    assert(g.nodes?.length >= 1, `expected >= 1 node, got ${g.nodes?.length}`);
    assert(g.zones?.length >= 1, `expected >= 1 zone, got ${g.zones?.length}`);
    assert(g.stats.autoEdgeCount > 0, `expected autoEdgeCount > 0, got ${g.stats.autoEdgeCount}`);
    assert(g.quotaOverview && Array.isArray(g.quotaOverview.topCostNodes), 'missing quotaOverview');
    assert(Array.isArray(g.nativeSwarms), 'missing nativeSwarms array');
    assert(typeof g.nodes[0].costScore === 'number' && g.nodes[0].costTier && g.nodes[0].execSpace, 'missing node cost/execSpace fields');
    assert(graphBytes < 512 * 1024, `graph payload too large: ${graphBytes} bytes`);
    assert(typeof g.etag === 'string' && g.etag.startsWith('g7_'), `missing v7.0 graph etag: ${g.etag}`);
    console.log('[OK] full_graph (%dms, %d bytes, etag=%s, source=%s, diskMB=%s, nativeSwarms=%d): %s', elapsed, graphBytes, g.etag, g.dataSource, g.stats.totalDiskMB, g.nativeSwarms.length, JSON.stringify(g.stats));

    // v7.0 ETag 100x short-circuit check
    const tEtag0 = performance.now();
    const gHit = (await rpc('tools/call', { name: 'app_get_graph', arguments: { etag: g.etag } })).structuredContent;
    const etagHitMs = +(performance.now() - tEtag0).toFixed(2);
    assert(gHit?.unchanged === true && gHit.etag === g.etag && etagHitMs < 40, `ETag short-circuit failed: ms=${etagHitMs}, res=${JSON.stringify(gHit)}`);
    console.log('[OK] v7.0 app_get_graph ETag short-circuit passed (%sms, unchanged=true)', etagHitMs);

    if (g.nativeSwarms.length > 0) {
      const swId = g.nativeSwarms[0].swarmId;
      const swRes = await rpc('tools/call', { name: 'app_get_swarm_detail', arguments: { swarmId: swId } });
      const sw = swRes.structuredContent;
      assert(sw?.ok === true && sw.members?.length >= 2 && Array.isArray(sw.posts) && Array.isArray(sw.mentionEdges) && typeof sw.etag === 'string' && Array.isArray(sw.channels) && Array.isArray(sw.systemAttention), 'app_get_swarm_detail failed');
      const tSwHit0 = performance.now();
      const swHit = (await rpc('tools/call', { name: 'app_get_swarm_detail', arguments: { swarmId: swId, etag: sw.etag } })).structuredContent;
      const swHitMs = +(performance.now() - tSwHit0).toFixed(2);
      assert(swHit?.ok === true && swHit.unchanged === true && swHit.etag === sw.etag, 'app_get_swarm_detail ETag hit failed');
      console.log('[OK] app_get_swarm_detail (%s): title="%s", members=%d, posts=%d, channels=%d, attn=%d, etagHit=%sms', swId.slice(0, 8), sw.title, sw.members.length, sw.posts.length, sw.channels.length, sw.systemAttention.length, swHitMs);
    }

    // Node detail check (fast path via graph cache + 96KB EOF tail)
    const sampleNode = g.nodes.find((n) => n.childCount > 0) || g.nodes[0];
    const tDet0 = performance.now();
    const dRes = await rpc('tools/call', { name: 'app_get_node_detail', arguments: { conversationId: sampleNode.id } });
    const detMs = +(performance.now() - tDet0).toFixed(2);
    assert(dRes.structuredContent?.ok === true, 'app_get_node_detail failed');
    assert(dRes.structuredContent.agentCard?.id === sampleNode.id, 'detail id mismatch');
    console.log('[OK] app_get_node_detail (%s, %sms): excerpts=%d, artifacts=%d, children=%d', sampleNode.shortId, detMs, dRes.structuredContent.excerpts.length, dRes.structuredContent.artifacts.length, dRes.structuredContent.children.length);

    // Context bundle check
    const bRes = await rpc('tools/call', { name: 'canvas_graph_read', arguments: { action: 'context_bundle', nodeIds: [g.nodes[0].id, g.nodes[1].id] } });
    assert(bRes.structuredContent?.ok === true && bRes.structuredContent.markdown.length > 100, 'context_bundle failed');
    console.log('[OK] context_bundle: count=%d, chars=%d', bRes.structuredContent.count, bRes.structuredContent.markdown.length);

    // Edge CRUD check (handle transient sqlite-fallback -> live-ls cold-start switch)
    let eSrc = g.nodes[0].id;
    let eDst = g.nodes[1].id;
    let eCreate = await rpc('tools/call', { name: 'app_manage_edge', arguments: { action: 'upsert', source: eSrc, target: eDst, type: 'feeds_context', label: 'smoke-test' } });
    assert(eCreate.structuredContent?.ok === true, 'edge upsert failed');
    let edgeId = eCreate.structuredContent.edge.id;
    // Verify mutation invalidates ETag immediately
    let g2 = (await rpc('tools/call', { name: 'app_get_graph', arguments: { etag: g.etag } })).structuredContent;
    assert(g2.unchanged !== true && g2.etag !== g.etag, 'edge upsert failed to invalidate graph ETag');
    if (!g2.edges.some((e) => e.id === edgeId) && g2.dataSource !== g.dataSource && g2.nodes?.length >= 2) {
      await rpc('tools/call', { name: 'app_manage_edge', arguments: { action: 'delete', edgeId, origin: 'manual' } });
      eSrc = g2.nodes[0].id;
      eDst = g2.nodes[1].id;
      eCreate = await rpc('tools/call', { name: 'app_manage_edge', arguments: { action: 'upsert', source: eSrc, target: eDst, type: 'feeds_context', label: 'smoke-test' } });
      assert(eCreate.structuredContent?.ok === true, 'edge retry upsert failed');
      edgeId = eCreate.structuredContent.edge.id;
      g2 = (await rpc('tools/call', { name: 'app_get_graph', arguments: {} })).structuredContent;
    }
    assert(g2.edges.some((e) => e.id === edgeId), 'created edge missing after reload');
    const eDel = await rpc('tools/call', { name: 'app_manage_edge', arguments: { action: 'delete', edgeId, origin: 'manual' } });
    assert(eDel.structuredContent?.ok === true, 'edge delete failed');
    console.log('[OK] app_manage_edge (upsert/reload/delete) passed');

    // v3.1 Zero-Overlap verification across all 6 layout modes + adversarial pileup stress test
    const layoutModes = ['project_zones', 'hive_cells', 'mentions_graph', 'exec_space', 'tier_lanes', 'domain_zones'];
    for (const mode of layoutModes) {
      const laid = computeLayout({
        nodes: g.nodes,
        edges: g.edges,
        zones: g.zones,
        domains: g.domains,
        tiers: g.tiers,
        mode,
        savedNodePositions: {},
        savedZonePositions: {},
        collapsedZones: {},
      });
      const ov = checkLayoutOverlaps(laid.nodePos, laid.zoneBoxes);
      assert(ov.nodeOverlaps === 0 && ov.zoneOverlaps === 0, `overlap in mode=${mode}: nodes=${ov.nodeOverlaps} (${JSON.stringify(ov.sampleNodePairs)}), zones=${ov.zoneOverlaps} (${JSON.stringify(ov.sampleZonePairs)})`);
    }
    // Stress test: deliberately stack stale savedZonePositions & savedNodePositions at (60, 60)
    const badZones = {};
    for (const z of g.zones.slice(0, 6)) badZones[z.id] = { x: 60, y: 60 };
    const badNodes = {};
    for (const n of g.nodes.slice(0, 12)) badNodes[n.id] = { x: 80, y: 110 };
    const stress = computeLayout({
      nodes: g.nodes,
      edges: g.edges,
      zones: g.zones,
      domains: g.domains,
      tiers: g.tiers,
      mode: 'project_zones',
      savedNodePositions: badNodes,
      savedZonePositions: badZones,
      collapsedZones: {},
    });
    const stressOv = checkLayoutOverlaps(stress.nodePos, stress.zoneBoxes);
    assert(stressOv.nodeOverlaps === 0 && stressOv.zoneOverlaps === 0, `stress overlap failed: nodes=${stressOv.nodeOverlaps}, zones=${stressOv.zoneOverlaps}`);
    console.log('[OK] zero-overlap verified across all 6 modes + stacked-saved stress test (0 node / 0 zone overlaps)');

    // Layout & sky skin save check
    const lSave = await rpc('tools/call', {
      name: 'app_save_layout',
      arguments: {
        layoutMode: 'exec_space',
        skySkin: 'nebulapkm_void',
        skyFlow: 'meteor',
        starIntensity: 'cinematic',
        galaxyMode: 'horizon',
        followHostLight: true,
        heatmapMode: true,
        nodePositions: { [g.nodes[0].id]: { x: 320, y: 240 } },
      },
    });
    assert(lSave.structuredContent?.ok === true, 'app_save_layout failed');
    const g3 = (await rpc('tools/call', { name: 'app_get_graph', arguments: {} })).structuredContent;
    assert(
      g3.layout.mode === 'exec_space'
      && g3.layout.skySkin === 'nebulapkm_void'
      && g3.layout.skyFlow === 'meteor'
      && g3.layout.starIntensity === 'cinematic'
      && g3.layout.galaxyMode === 'horizon'
      && g3.layout.followHostLight === true
      && g3.layout.heatmapMode === true
      && g3.layout.nodePositions[g.nodes[0].id]?.x === 320,
      'layout/sky persistence mismatch'
    );
    console.log('[OK] app_save_layout (exec_space + nebulapkm_void + horizon + cinematic + followHostLight + meteor + heatmap) persistence passed');

    // Verify hive_cells and mentions_graph modes persist
    const mSave = await rpc('tools/call', { name: 'app_save_layout', arguments: { layoutMode: 'hive_cells' } });
    assert(mSave.structuredContent?.ok === true && mSave.structuredContent.layout.mode === 'hive_cells', 'hive_cells persist failed');
    const mSave2 = await rpc('tools/call', { name: 'app_save_layout', arguments: { layoutMode: 'mentions_graph' } });
    assert(mSave2.structuredContent?.ok === true && mSave2.structuredContent.layout.mode === 'mentions_graph', 'mentions_graph persist failed');
    console.log('[OK] hive_cells & mentions_graph layout modes persistence passed');

    // Sticky notes CRUD persistence check (Excalidraw annotations)
    const nAdd = await rpc('tools/call', {
      name: 'app_save_layout',
      arguments: { upsertNote: { x: 420, y: 260, text: 'Excalidraw 便签测试', color: 'amber' } },
    });
    const noteId = nAdd.structuredContent?.note?.id;
    assert(nAdd.structuredContent?.ok === true && noteId, 'upsertNote failed');
    const gNote = (await rpc('tools/call', { name: 'app_get_graph', arguments: {} })).structuredContent;
    assert((gNote.stickyNotes || []).some((n) => n.id === noteId && n.text === 'Excalidraw 便签测试'), 'stickyNote missing after reload');
    const nDel = await rpc('tools/call', { name: 'app_save_layout', arguments: { deleteNoteId: noteId } });
    assert(nDel.structuredContent?.ok === true, 'deleteNoteId failed');
    const gNote2 = (await rpc('tools/call', { name: 'app_get_graph', arguments: {} })).structuredContent;
    assert(!(gNote2.stickyNotes || []).some((n) => n.id === noteId), 'stickyNote not deleted');
    console.log('[OK] stickyNotes CRUD persistence passed');

    // Symmetric New Session dryRun checks (blank 0-token & task dispatch, zero real mutations)
    const spBlank = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: {
        action: 'spawn_from_nodes',
        allowBlank: true,
        prompt: '',
        title: '空白测试',
        projectId: g.zones[0]?.id || 'outside-of-project',
        model: 'flash',
        tier: 'S1',
        domain: '知识飞轮',
        pinned: true,
        position: { x: 500, y: 300 },
        dryRun: true,
      },
    });
    const sb = spBlank.structuredContent;
    assert(sb?.ok === true && sb.dryRun === true && sb.blank === true && sb.requestPreview?.hasPrompt === false && sb.position?.x === 500, 'blank session dryRun failed');
    const spTask = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: { action: 'spawn_from_nodes', prompt: '测试任务指令', model: 'flash', dryRun: true },
    });
    assert(spTask.structuredContent?.ok === true && spTask.structuredContent.blank === false && spTask.structuredContent.requestPreview?.hasPrompt === true, 'task session dryRun failed');
    console.log('[OK] symmetric new session dryRun (blank 0-token + task dispatch) passed');

    // Swarm Steward dryRun check (0 LLM tokens, 0 real conversations created)
    const stRes = await rpc('tools/call', { name: 'app_a2a_action', arguments: { action: 'dispatch_steward', taskType: 'auto_wire', model: 'flash', dryRun: true } });
    assert(stRes.structuredContent?.ok === true && stRes.structuredContent.dryRun === true && stRes.structuredContent.promptPreview?.length > 40, 'dispatch_steward dryRun failed');
    console.log('[OK] dispatch_steward dryRun: task=%s, model=%s, targets=%d', stRes.structuredContent.taskType, stRes.structuredContent.model, stRes.structuredContent.targetNodeCount);

    // Zone reassign check (handle background SWR sqlite-fallback -> live-ls switch)
    let zNode = g.nodes[0];
    let zTarget = g.zones.find((z) => z.id !== zNode.zoneId)?.id;
    assert(zTarget, 'need a second zone');
    let zRes = await rpc('tools/call', { name: 'app_reassign_zone', arguments: { conversationId: zNode.id, zoneId: zTarget } });
    assert(zRes.structuredContent?.ok === true, 'app_reassign_zone failed');
    let g4 = (await rpc('tools/call', { name: 'app_get_graph', arguments: {} })).structuredContent;
    if (!g4.nodes.some((n) => n.id === zNode.id) && g4.dataSource !== g.dataSource && g4.nodes?.length >= 1) {
      zNode = g4.nodes[0];
      zTarget = g4.zones.find((z) => z.id !== zNode.zoneId)?.id;
      assert(zTarget, 'need a second zone after SWR switch');
      zRes = await rpc('tools/call', { name: 'app_reassign_zone', arguments: { conversationId: zNode.id, zoneId: zTarget } });
      assert(zRes.structuredContent?.ok === true, 'app_reassign_zone retry failed');
      g4 = (await rpc('tools/call', { name: 'app_get_graph', arguments: {} })).structuredContent;
    }
    assert(g4.nodes.find((n) => n.id === zNode.id)?.zoneId === zTarget, 'zone override not persisted');
    console.log('[OK] app_reassign_zone persistence passed');

    // Verify bridgeScriptPath exists and test ls-bridge.mjs directly (with official LS env vars)
    assert(typeof g.bridgeScriptPath === 'string' && fs.existsSync(g.bridgeScriptPath), `missing bridgeScriptPath: ${g.bridgeScriptPath}`);
    const runBridge = (args) => JSON.parse(execFileSync(process.execPath, [g.bridgeScriptPath, `--data-dir=${tempDataDir}`, ...args], { encoding: 'utf8' }));
    const brStatus = runBridge(['status']);
    assert(brStatus.ok === true && brStatus.lsAvailable === true, `ls-bridge status failed: ${JSON.stringify(brStatus)}`);
    const brHide = runBridge(['hide-sidebar', '--keep-pinned', '--dry-run']);
    assert(brHide.ok === true && brHide.dryRun === true, `ls-bridge hide-sidebar dryRun failed: ${JSON.stringify(brHide)}`);
    const brBlank = runBridge(['create-session', '--allow-blank', '--title=桥接空白测试', '--x=300', '--y=200', '--dry-run']);
    assert(brBlank.ok === true && brBlank.dryRun === true && brBlank.blank === true, `ls-bridge create-session dryRun failed: ${JSON.stringify(brBlank)}`);
    console.log('[OK] ls-bridge.mjs (status, hide-sidebar dryRun, create-session blank dryRun) passed');

    // Dry-run sidebar hide (NEVER mutate real sidebar in test!)
    const hRes = await rpc('tools/call', { name: 'app_a2a_action', arguments: { action: 'hide_sidebar', keepPinned: true, dryRun: true } });
    assert(hRes.structuredContent?.ok === true && hRes.structuredContent.dryRun === true, 'hide_sidebar dryRun failed');
    console.log('[OK] hide_sidebar dryRun:', JSON.stringify(hRes.structuredContent));

    // v5.1 Obsidian Excalidraw 5-frame native dashboard + LZ-String + bidirectional command queue (in os.tmpdir only)
    const excalDir = path.join(tempDataDir, 'excal-out');
    const ex1 = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: { action: 'excalidraw_export', targetDir: excalDir, scope: 'global', alsoRawJson: true },
    });
    const sc1 = ex1.structuredContent;
    assert(sc1?.ok === true && fs.existsSync(sc1.outputFile) && fs.existsSync(sc1.rawJsonFile), 'excalidraw_export failed');
    const rawMd = fs.readFileSync(sc1.outputFile, 'utf8');
    const mDraw = rawMd.match(/(```json\s*\r?\n)([\s\S]*?)(\r?\n```)/);
    assert(mDraw, 'excalidraw markdown missing json block');
    const parsedDoc = JSON.parse(mDraw[2]);

    // Assert native v2 components: frame, ellipse, diamond, image(embedded SVG), groupIds, drawOrder, inbox-zone
    const elTypes = new Set(parsedDoc.elements.map((e) => e.type));
    assert(elTypes.has('frame') && elTypes.has('ellipse') && elTypes.has('diamond') && elTypes.has('image'), `missing native Excalidraw v6.0 types: ${Array.from(elTypes).join(',')}`);
    assert(Object.keys(parsedDoc.files || {}).length >= 2, 'expected >= 2 embedded SVG files in Excalidraw doc');
    assert(parsedDoc.elements.some((e) => Array.isArray(e.groupIds) && e.groupIds.length > 0), 'expected grouped composite elements');
    assert(parsedDoc.elements.some((e) => Number(e.customData?.drawOrder) > 0 && Number(e.customData?.beat) > 0), 'expected beat/drawOrder metadata');
    const inboxZone = parsedDoc.elements.find((e) => e.customData?.kind === 'inbox-zone');
    assert(inboxZone, 'missing inbox-zone element');
    assert(parsedDoc.elements.filter((e) => e.type === 'frame').length === 5, 'expected 5 native frames');

    // Verify LZ-String Base64 compressed-json round-trip decoding
    const compPayload = compressToBase64(JSON.stringify(parsedDoc));
    const compMd = `---\nexcalidraw-plugin: parsed\n---\n# Drawing\n\`\`\`compressed-json\n${compPayload}\n\`\`\`\n`;
    const decomp = parseExistingExcalidrawMarkdown(compMd);
    assert(decomp.ok === true && decomp.compressed === true && decomp.doc.elements.length === parsedDoc.elements.length, 'LZ-String compressed-json parse failed');

    // Inject user hand-drawn element, move a managed card, AND inject 2 user commands
    parsedDoc.elements.push({ id: 'user_hand_drawn_1', type: 'text', x: 1200, y: 80, width: 120, height: 24, text: 'User Note', originalText: 'User Note', fontSize: 16, fontFamily: 2, isDeleted: false });
    parsedDoc.elements.push({ id: 'user_cmd_inbox_1', type: 'text', x: inboxZone.x + 24, y: inboxZone.y + 80, width: 180, height: 24, text: '>> 优化缓存策略', originalText: '>> 优化缓存策略', fontSize: 14, fontFamily: 2, isDeleted: false });
    const movedCard = parsedDoc.elements.find((e) => e.customData?.kind === 'card');
    assert(movedCard, 'no managed card found in excalidraw output');
    parsedDoc.elements.push({ id: 'user_cmd_bang_1', type: 'text', x: movedCard.x + 20, y: movedCard.y + 10, width: 180, height: 24, text: '@agy! 检查构建脚本', originalText: '@agy! 检查构建脚本', fontSize: 14, fontFamily: 2, isDeleted: false });
    movedCard.x += 77; movedCard.y += 33;
    const savedMovedX = movedCard.x;
    const patchedMd = rawMd.replace(mDraw[0], `${mDraw[1]}${JSON.stringify(parsedDoc, null, 2)}${mDraw[3]}`);
    fs.writeFileSync(sc1.outputFile, patchedMd, 'utf8');

    // Start detached watcher so poll_commands discovers outputFile
    const wsRes = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: { action: 'excalidraw_watch_start', targetDir: excalDir, scope: 'global' },
    });
    const wsSc = wsRes.structuredContent;
    assert(wsSc?.ok === true && wsSc.watcher?.watchId && wsSc.watcher?.pid > 0, `excalidraw_watch_start failed: ${JSON.stringify(wsSc)}`);

    // Poll inbound commands
    const pollRes = await rpc('tools/call', { name: 'app_a2a_action', arguments: { action: 'excalidraw_poll_commands' } });
    const pollSc = pollRes.structuredContent;
    const cmd1 = (pollSc?.pending || []).find((c) => c.prompt.includes('优化缓存策略'));
    const cmd2 = (pollSc?.pending || []).find((c) => c.prompt.includes('检查构建脚本'));
    assert(cmd1 && cmd1.mode === 'composer' && cmd1.inInbox === true, `inbox command missing or bad mode: ${JSON.stringify(pollSc?.pending)}`);
    assert(cmd2 && cmd2.mode === 'send_now' && Boolean(cmd2.nearestContext), `bang command missing context: ${JSON.stringify(cmd2)}`);

    // Ack command -> verify receipt written into Frame 5 and user elements preserved
    const ackRes = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: { action: 'excalidraw_ack_command', commandId: cmd1.commandId, commandStatus: 'synced_composer', receipt: 'smoke_pill' },
    });
    assert(ackRes.structuredContent?.ok === true && ackRes.structuredContent.command.status === 'synced_composer', 'excalidraw_ack_command failed');

    const rawMd2 = fs.readFileSync(sc1.outputFile, 'utf8');
    assert(rawMd2.includes('user_hand_drawn_1') && rawMd2.includes('User Note'), 'user hand-drawn element lost!');
    assert(rawMd2.includes('[已填入对话框]') && rawMd2.includes('优化缓存策略'), 'sync receipt missing from Frame 5!');
    const parsedDoc2 = JSON.parse(rawMd2.match(/```json\s*\r?\n([\s\S]*?)\r?\n```/)[1]);
    const checkMoved = parsedDoc2.elements.find((e) => e.id === movedCard.id);
    assert(checkMoved && checkMoved.x === savedMovedX, 'user-moved managed card position lost!');
    console.log('[OK] excalidraw v5.1 (5 frames + LZ-String + bidirectional cmd + receipt + non-destructive merge) passed');

    const tEx2 = performance.now();
    const ex2 = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: { action: 'excalidraw_export', targetDir: excalDir, scope: 'global', workspaceDir: rootDir },
    });
    const ex2Ms = +(performance.now() - tEx2).toFixed(2);
    const tEx3 = performance.now();
    const ex3 = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: { action: 'excalidraw_export', targetDir: excalDir, scope: 'global', workspaceDir: rootDir },
    });
    const ex3Ms = +(performance.now() - tEx3).toFixed(2);
    assert(ex2.structuredContent?.ok === true && ex3.structuredContent?.ok === true, 'cached excalidraw_export failed');
    console.log('[OK] excalidraw v7.0 workspace cache passed (1st=%sms -> 2nd cached=%sms)', ex2Ms, ex3Ms);

    // Verify conversation-scoped de-templated storyboard + animate-draw keeping user elements
    const convSample = g.nodes.find((n) => n.stepCount >= 10) || g.nodes[0];
    const animRes = await rpc('tools/call', {
      name: 'app_a2a_action',
      arguments: { action: 'excalidraw_animate_draw', targetDir: excalDir, scope: 'conversation', conversationId: convSample.id, beatDelayMs: 25 },
    });
    const animSc = animRes.structuredContent;
    assert(animSc?.ok === true && animSc.beatCount >= 3 && fs.existsSync(animSc.outputFile), `excalidraw_animate_draw failed: ${JSON.stringify(animSc)}`);
    assert(animSc.archetype !== 'global_atlas', `expected dynamic conversation archetype, got ${animSc.archetype}`);
    console.log('[OK] excalidraw v6.0 storyboard + animate_draw passed (archetype=%s, beats=%d, images=%d, grouped=%d)', animSc.archetype, animSc.beatCount, animSc.stats.imageCount, animSc.stats.groupedCount);

    // Verify watcher alive -> stop cleanly
    await new Promise((r) => setTimeout(r, 300));
    const stWatch = await rpc('tools/call', { name: 'app_a2a_action', arguments: { action: 'excalidraw_status' } });
    const foundW = (stWatch.structuredContent?.watchers || []).find((w) => w.watchId === wsSc.watcher.watchId);
    assert(foundW && foundW.alive === true, `watcher not alive: ${JSON.stringify(foundW)}`);
    const stopRes = await rpc('tools/call', { name: 'app_a2a_action', arguments: { action: 'excalidraw_watch_stop', watchId: wsSc.watcher.watchId } });
    assert(stopRes.structuredContent?.ok === true, `excalidraw_watch_stop failed: ${JSON.stringify(stopRes.structuredContent)}`);
    console.log('[OK] excalidraw detached watcher lifecycle passed (pid=%d, started->alive->stopped)', wsSc.watcher.pid);

    console.log('ALL SWARM CANVAS SMOKE TESTS PASSED!');
  } finally {
    child.kill();
    try { fs.rmSync(tempDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (stderrBuf && !stderrBuf.includes('ExperimentalWarning')) console.error('STDERR:', stderrBuf.trim());
  }
}

run().catch((err) => {
  console.error('SMOKE TEST FAILED:', err);
  process.exit(1);
});
