// Deterministic spatial layout engine for Swarm A2A Canvas (v3.1 zero-overlap)
// Node card dimensions (kept in sync with CSS)
export const NODE_W = 246;
export const NODE_H = 114;
export const NODE_GAP_X = 32;
export const NODE_GAP_Y = 26;
export const ZONE_PAD_X = 24;
export const ZONE_HEAD_H = 50;
export const ZONE_PAD_BOTTOM = 24;
export const ZONE_GAP_X = 56;
export const ZONE_GAP_Y = 52;

const EXEC_CHAMBERS = [
  { id: 'exec:running', key: 'running', name: '运行中 · RUNNING', accent: '#34d399' },
  { id: 'exec:attention', key: 'attention', name: '待关注 · ATTENTION', accent: '#fbbf24' },
  { id: 'exec:hot', key: 'hot', name: '24h 热活跃 · HOT', accent: '#38bdf8' },
  { id: 'exec:idle', key: 'idle', name: '空闲待命 · IDLE', accent: '#a78bfa' },
  { id: 'exec:archived', key: 'archived', name: '无损归档 · ARCHIVED', accent: '#64748b' },
];

export function getZoneInfo(node, mode, zoneMetaMap, domainMap, tierMap) {
  if (mode === 'exec_space') {
    const ch = EXEC_CHAMBERS.find((c) => c.key === node.execSpace) || EXEC_CHAMBERS[3];
    return {
      id: ch.id,
      name: ch.name,
      accent: ch.accent,
      kind: 'exec',
    };
  }
  if (mode === 'domain_zones') {
    const d = domainMap.get(node.domain);
    return {
      id: `dom:${node.domain}`,
      name: d ? d.label : node.domain,
      accent: d ? d.color : '#64748b',
      kind: 'domain',
    };
  }
  if (mode === 'tier_lanes') {
    const t = tierMap.get(node.tier);
    return {
      id: `tier:${node.tier}`,
      name: t ? t.label : node.tier,
      accent: t ? t.color : '#94a3b8',
      kind: 'tier',
    };
  }
  if (mode === 'a2a_topology') {
    return {
      id: 'topo:all',
      name: 'A2A 拓扑全域',
      accent: '#38bdf8',
      kind: 'topology',
    };
  }
  const zm = zoneMetaMap.get(node.zoneId);
  return {
    id: node.zoneId,
    name: zm?.name || node.projectName || '未归属项目',
    accent: zm?.isSystem ? '#64748b' : '#38bdf8',
    kind: 'project',
  };
}

// ---------------------------------------------------------------------------
// Deterministic 2-Phase Anti-Overlap Resolvers
// ---------------------------------------------------------------------------

function resolveNodeOverlaps(nodeIds, nodePos, minGapX = 18, minGapY = 16) {
  const ids = nodeIds.filter((id) => nodePos.has(id));
  if (ids.length <= 1) return;
  const reqW = NODE_W + minGapX;
  const reqH = NODE_H + minGapY;

  for (let pass = 0; pass < 24; pass++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      const a = nodePos.get(ids[i]);
      if (!a) continue;
      for (let j = i + 1; j < ids.length; j++) {
        const b = nodePos.get(ids[j]);
        if (!b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const overlapX = reqW - Math.abs(dx);
        const overlapY = reqH - Math.abs(dy);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapX <= overlapY) {
            const sign = dx > 0 ? 1 : dx < 0 ? -1 : (i < j ? 1 : -1);
            const push = Math.ceil(overlapX / 2);
            const pushOther = overlapX - push;
            a.x -= sign * pushOther;
            b.x += sign * push;
          } else {
            const sign = dy > 0 ? 1 : dy < 0 ? -1 : (i < j ? 1 : -1);
            const push = Math.ceil(overlapY / 2);
            const pushOther = overlapY - push;
            a.y -= sign * pushOther;
            b.y += sign * push;
          }
        }
      }
    }
    if (!moved) break;
  }

  // Integer grid sweep fallback if any extreme degenerate pileup remains
  let stillOverlapping = false;
  for (let i = 0; i < ids.length && !stillOverlapping; i++) {
    const a = nodePos.get(ids[i]);
    for (let j = i + 1; j < ids.length; j++) {
      const b = nodePos.get(ids[j]);
      if (Math.abs(b.x - a.x) < reqW && Math.abs(b.y - a.y) < reqH) {
        stillOverlapping = true;
        break;
      }
    }
  }
  if (stillOverlapping) {
    let minX = Infinity;
    let minY = Infinity;
    for (const id of ids) {
      const p = nodePos.get(id);
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
    }
    const cols = Math.min(4, Math.max(1, Math.ceil(Math.sqrt(ids.length))));
    ids.forEach((id, idx) => {
      nodePos.set(id, {
        x: Math.round(minX + (idx % cols) * (NODE_W + NODE_GAP_X)),
        y: Math.round(minY + Math.floor(idx / cols) * (NODE_H + NODE_GAP_Y)),
      });
    });
  }
}

function tightenZoneBox(zone, nodePos) {
  if (zone.collapsed) {
    zone.h = ZONE_HEAD_H;
    zone.w = Math.max(260, zone.w || (ZONE_PAD_X * 2 + NODE_W));
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const id of zone.nodeIds) {
    const p = nodePos.get(id);
    if (!p) continue;
    minX = Math.min(minX, p.x - ZONE_PAD_X);
    minY = Math.min(minY, p.y - ZONE_HEAD_H);
    maxX = Math.max(maxX, p.x + NODE_W + ZONE_PAD_X);
    maxY = Math.max(maxY, p.y + NODE_H + ZONE_PAD_BOTTOM);
  }
  if (Number.isFinite(minX)) {
    zone.x = Math.round(minX);
    zone.y = Math.round(minY);
    zone.w = Math.max(260, Math.round(maxX - minX));
    zone.h = Math.max(ZONE_HEAD_H + NODE_H + ZONE_PAD_BOTTOM, Math.round(maxY - minY));
  }
}

function shiftZone(zone, dx, dy, nodePos) {
  if (!dx && !dy) return;
  zone.x = Math.round(zone.x + dx);
  zone.y = Math.round(zone.y + dy);
  for (const id of zone.nodeIds) {
    const p = nodePos.get(id);
    if (p) {
      p.x = Math.round(p.x + dx);
      p.y = Math.round(p.y + dy);
    }
  }
}

function resolveZoneOverlaps(zoneBoxes, nodePos, gap = 48) {
  if (zoneBoxes.length <= 1) return;
  const sorted = [...zoneBoxes].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));

  for (let pass = 0; pass < 40; pass++) {
    let moved = false;
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i];
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        const overlapX = Math.min(a.x + a.w + gap, b.x + b.w + gap) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.h + gap, b.y + b.h + gap) - Math.max(a.y, b.y);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          // Push b away cleanly along the smaller penetration axis (preferring positive direction to avoid cascading negative drift)
          const pushRight = (a.x + a.w + gap) - b.x;
          const pushDown = (a.y + a.h + gap) - b.y;
          if (pushRight <= pushDown * 1.15 && (a.x + a.w + gap + b.w) < 3600) {
            shiftZone(b, Math.ceil(pushRight), 0, nodePos);
          } else {
            shiftZone(b, 0, Math.ceil(pushDown), nodePos);
          }
        }
      }
    }
    if (!moved) break;
  }

  // Deterministic shelf fallback if extreme pileup still causes any overlap
  let hasOverlap = false;
  for (let i = 0; i < sorted.length && !hasOverlap; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (a.x < b.x + b.w + 8 && b.x < a.x + a.w + 8 && a.y < b.y + b.h + 8 && b.y < a.y + a.h + 8) {
        hasOverlap = true;
        break;
      }
    }
  }
  if (hasOverlap) {
    let sx = 60;
    let sy = 60;
    let rowH = 0;
    const maxW = 2600;
    for (const z of sorted) {
      if (sx > 60 && sx + z.w > maxW) {
        sx = 60;
        sy += rowH + Math.max(gap, ZONE_GAP_Y);
        rowH = 0;
      }
      shiftZone(z, sx - z.x, sy - z.y, nodePos);
      sx += z.w + Math.max(gap, ZONE_GAP_X);
      rowH = Math.max(rowH, z.h);
    }
  }
}

export function checkLayoutOverlaps(nodePos, zoneBoxes) {
  const hiddenIds = new Set();
  for (const z of zoneBoxes || []) {
    if (z.collapsed) {
      for (const id of z.nodeIds || []) hiddenIds.add(id);
    }
  }
  const nodeEntries = Array.from(nodePos.entries()).filter(([id]) => !hiddenIds.has(id));
  const sampleNodePairs = [];
  let nodeOverlaps = 0;
  for (let i = 0; i < nodeEntries.length; i++) {
    const [idA, a] = nodeEntries[i];
    for (let j = i + 1; j < nodeEntries.length; j++) {
      const [idB, b] = nodeEntries[j];
      if (a.x < b.x + NODE_W && b.x < a.x + NODE_W && a.y < b.y + NODE_H && b.y < a.y + NODE_H) {
        nodeOverlaps += 1;
        if (sampleNodePairs.length < 5) sampleNodePairs.push([idA, idB]);
      }
    }
  }

  const zones = zoneBoxes || [];
  const sampleZonePairs = [];
  let zoneOverlaps = 0;
  for (let i = 0; i < zones.length; i++) {
    const a = zones[i];
    for (let j = i + 1; j < zones.length; j++) {
      const b = zones[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
        zoneOverlaps += 1;
        if (sampleZonePairs.length < 5) sampleZonePairs.push([a.id, b.id]);
      }
    }
  }
  return { nodeOverlaps, zoneOverlaps, sampleNodePairs, sampleZonePairs };
}

function finalizeLayout(zoneBoxes, nodePos, { nodeGapX = 18, nodeGapY = 16, zoneGap = 48 } = {}) {
  for (const z of zoneBoxes) {
    if (!z.collapsed) {
      resolveNodeOverlaps(z.nodeIds, nodePos, nodeGapX, nodeGapY);
    }
    tightenZoneBox(z, nodePos);
  }
  resolveZoneOverlaps(zoneBoxes, nodePos, zoneGap);
  return { nodePos, zoneBoxes };
}

// ---------------------------------------------------------------------------
// Main Layout Dispatcher
// ---------------------------------------------------------------------------

export function computeLayout({
  nodes,
  edges,
  zones,
  domains,
  tiers,
  mode,
  savedNodePositions = {},
  savedZonePositions = {},
  collapsedZones = {},
}) {
  const zoneMetaMap = new Map((zones || []).map((z) => [z.id, z]));
  const domainMap = new Map((domains || []).map((d) => [d.key, d]));
  const tierMap = new Map((tiers || []).map((t) => [t.key, t]));

  const nodePos = new Map();
  const zoneBoxes = [];

  if (mode === 'mentions_graph') {
    const idSet = new Set(nodes.map((n) => n.id));
    const deg = new Map(nodes.map((n) => [n.id, 0]));
    for (const e of edges) {
      if (!idSet.has(e.source) || !idSet.has(e.target)) continue;
      const w = e.origin === 'manual' ? 3 : (e.weight || 1);
      deg.set(e.source, (deg.get(e.source) || 0) + w);
      deg.set(e.target, (deg.get(e.target) || 0) + w);
    }
    const connected = nodes.filter((n) => (deg.get(n.id) || 0) > 0).sort((a, b) => (deg.get(b.id) || 0) - (deg.get(a.id) || 0));
    const isolated = nodes.filter((n) => (deg.get(n.id) || 0) === 0);

    const innerCount = Math.min(connected.length, Math.max(3, Math.ceil(connected.length * 0.28)));
    const inner = connected.slice(0, innerCount);
    const outer = connected.slice(innerCount);

    const innerR = Math.max(280, inner.length * 80);
    const outerR = outer.length ? Math.max(innerR + 300, outer.length * 56) : innerR;
    const cx = outerR + NODE_W + 120;
    const cy = outerR + NODE_H + 120;

    inner.forEach((n, i) => {
      const a = (i / Math.max(1, inner.length)) * Math.PI * 2 - Math.PI / 2;
      nodePos.set(n.id, {
        x: Math.round(cx + Math.cos(a) * innerR - NODE_W / 2),
        y: Math.round(cy + Math.sin(a) * innerR - NODE_H / 2),
      });
    });
    outer.forEach((n, i) => {
      const a = (i / Math.max(1, outer.length)) * Math.PI * 2 - Math.PI / 2;
      nodePos.set(n.id, {
        x: Math.round(cx + Math.cos(a) * outerR - NODE_W / 2),
        y: Math.round(cy + Math.sin(a) * outerR - NODE_H / 2),
      });
    });

    if (connected.length) {
      zoneBoxes.push({
        id: 'mentions:ring',
        name: `通信核心环（${connected.length} 连通节点）`,
        accent: '#f59e0b',
        kind: 'mentions',
        x: Math.round(cx - outerR - NODE_W / 2 - 48),
        y: Math.round(cy - outerR - NODE_H / 2 - 68),
        w: Math.round((outerR + NODE_W / 2 + 48) * 2),
        h: Math.round((outerR + NODE_H / 2 + 48) * 2 + 20),
        nodeIds: connected.map((n) => n.id),
        count: connected.length,
        collapsed: false,
      });
    }

    if (isolated.length) {
      const isoX = connected.length ? Math.round(cx + outerR + NODE_W + 120) : 80;
      const isoY = 80;
      const cols = Math.min(3, Math.max(2, Math.ceil(Math.sqrt(isolated.length * 0.6))));
      const rows = Math.ceil(isolated.length / cols);
      isolated.forEach((n, idx) => {
        nodePos.set(n.id, {
          x: Math.round(isoX + ZONE_PAD_X + (idx % cols) * (NODE_W + NODE_GAP_X)),
          y: Math.round(isoY + ZONE_HEAD_H + Math.floor(idx / cols) * (NODE_H + NODE_GAP_Y)),
        });
      });
      zoneBoxes.push({
        id: 'mentions:isolated',
        name: `待接入蜂房（${isolated.length} 孤岛）`,
        accent: '#64748b',
        kind: 'mentions',
        x: isoX,
        y: isoY,
        w: ZONE_PAD_X * 2 + cols * NODE_W + (cols - 1) * NODE_GAP_X,
        h: ZONE_HEAD_H + ZONE_PAD_BOTTOM + rows * NODE_H + (rows - 1) * NODE_GAP_Y,
        nodeIds: isolated.map((n) => n.id),
        count: isolated.length,
        collapsed: Boolean(collapsedZones['mentions:isolated']),
      });
    }

    for (const n of nodes) {
      const saved = savedNodePositions[n.id];
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        nodePos.set(n.id, { x: Math.round(saved.x), y: Math.round(saved.y) });
      }
    }
    return finalizeLayout(zoneBoxes, nodePos, { nodeGapX: 18, nodeGapY: 16, zoneGap: 56 });
  }

  if (mode === 'a2a_topology') {
    const idSet = new Set(nodes.map((n) => n.id));
    const adj = new Map();
    const degree = new Map();
    for (const n of nodes) {
      adj.set(n.id, new Set());
      degree.set(n.id, 0);
    }
    for (const e of edges) {
      if (!idSet.has(e.source) || !idSet.has(e.target)) continue;
      adj.get(e.source).add(e.target);
      adj.get(e.target).add(e.source);
      const w = e.origin === 'manual' ? 3 : 1;
      degree.set(e.source, (degree.get(e.source) || 0) + w);
      degree.set(e.target, (degree.get(e.target) || 0) + w);
    }

    const sorted = [...nodes].sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0));
    const visited = new Set();
    const clusters = [];

    for (const n of sorted) {
      if (visited.has(n.id)) continue;
      const comp = [];
      const queue = [n.id];
      visited.add(n.id);
      while (queue.length) {
        const cur = queue.shift();
        comp.push(cur);
        for (const nb of adj.get(cur) || []) {
          if (!visited.has(nb)) {
            visited.add(nb);
            queue.push(nb);
          }
        }
      }
      clusters.push(comp);
    }

    const connected = clusters.filter((c) => c.length > 1).sort((a, b) => b.length - a.length);
    const isolated = clusters.filter((c) => c.length === 1).flat();
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    let curX = 60;
    let curY = 60;
    let rowMaxH = 0;
    const MAX_ROW_W = 2500;

    for (let ci = 0; ci < connected.length; ci++) {
      const comp = connected[ci].sort((a, b) => (degree.get(b) || 0) - (degree.get(a) || 0));
      const count = comp.length;
      if (count <= 6) {
        const radius = Math.max(230, count * 70);
        const boxW = Math.round(radius * 2 + NODE_W + 64);
        const boxH = Math.round(radius * 2 + NODE_H + 84);
        if (curX > 60 && curX + boxW > MAX_ROW_W) {
          curX = 60;
          curY += rowMaxH + 72;
          rowMaxH = 0;
        }
        const cx = curX + boxW / 2;
        const cy = curY + boxH / 2 + 12;
        comp.forEach((id, idx) => {
          const angle = (idx / count) * Math.PI * 2 - Math.PI / 2;
          nodePos.set(id, {
            x: Math.round(cx + Math.cos(angle) * radius - NODE_W / 2),
            y: Math.round(cy + Math.sin(angle) * radius - NODE_H / 2),
          });
        });
        zoneBoxes.push({
          id: `cluster:${ci}`,
          name: `协同星团 ${ci + 1}`,
          accent: '#38bdf8',
          kind: 'cluster',
          x: curX,
          y: curY,
          w: boxW,
          h: boxH,
          nodeIds: comp,
          count: comp.length,
          collapsed: false,
        });
        curX += boxW + ZONE_GAP_X;
        rowMaxH = Math.max(rowMaxH, boxH);
      } else {
        const cols = Math.min(5, Math.ceil(Math.sqrt(count)));
        const rows = Math.ceil(count / cols);
        const boxW = ZONE_PAD_X * 2 + cols * NODE_W + (cols - 1) * (NODE_GAP_X + 24);
        const boxH = ZONE_HEAD_H + ZONE_PAD_BOTTOM + rows * NODE_H + (rows - 1) * (NODE_GAP_Y + 18);
        if (curX > 60 && curX + boxW > MAX_ROW_W) {
          curX = 60;
          curY += rowMaxH + 72;
          rowMaxH = 0;
        }
        comp.forEach((id, idx) => {
          const col = idx % cols;
          const row = Math.floor(idx / cols);
          nodePos.set(id, {
            x: Math.round(curX + ZONE_PAD_X + col * (NODE_W + NODE_GAP_X + 24)),
            y: Math.round(curY + ZONE_HEAD_H + row * (NODE_H + NODE_GAP_Y + 18)),
          });
        });
        zoneBoxes.push({
          id: `cluster:${ci}`,
          name: `核心星团 ${ci + 1}（${count} 节点）`,
          accent: '#2dd4bf',
          kind: 'cluster',
          x: curX,
          y: curY,
          w: boxW,
          h: boxH,
          nodeIds: comp,
          count: comp.length,
          collapsed: false,
        });
        curX += boxW + ZONE_GAP_X;
        rowMaxH = Math.max(rowMaxH, boxH);
      }
    }

    if (isolated.length > 0) {
      const cols = Math.min(6, Math.max(2, Math.ceil(Math.sqrt(isolated.length * 1.4))));
      const rows = Math.ceil(isolated.length / cols);
      const boxW = ZONE_PAD_X * 2 + cols * NODE_W + (cols - 1) * NODE_GAP_X;
      const boxH = ZONE_HEAD_H + ZONE_PAD_BOTTOM + rows * NODE_H + (rows - 1) * NODE_GAP_Y;
      const isoX = 60;
      const isoY = curY + rowMaxH + (connected.length ? 72 : 0);
      isolated.forEach((id, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        nodePos.set(id, {
          x: Math.round(isoX + ZONE_PAD_X + col * (NODE_W + NODE_GAP_X)),
          y: Math.round(isoY + ZONE_HEAD_H + row * (NODE_H + NODE_GAP_Y)),
        });
      });
      zoneBoxes.push({
        id: 'cluster:isolated',
        name: '独立节点池（待拉线连入）',
        accent: '#64748b',
        kind: 'cluster',
        x: isoX,
        y: isoY,
        w: boxW,
        h: boxH,
        nodeIds: isolated.filter((id) => nodeById.has(id)),
        count: isolated.length,
        collapsed: Boolean(collapsedZones['cluster:isolated']),
      });
    }

    for (const n of nodes) {
      const saved = savedNodePositions[n.id];
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
        nodePos.set(n.id, { x: Math.round(saved.x), y: Math.round(saved.y) });
      }
    }
    return finalizeLayout(zoneBoxes, nodePos, { nodeGapX: 18, nodeGapY: 16, zoneGap: 52 });
  }

  // Group nodes into Zones (project_zones / domain_zones / tier_lanes / exec_space / hive_cells)
  const grouped = new Map();
  for (const n of nodes) {
    const z = getZoneInfo(n, mode, zoneMetaMap, domainMap, tierMap);
    if (!grouped.has(z.id)) grouped.set(z.id, { ...z, nodes: [] });
    grouped.get(z.id).nodes.push(n);
  }

  let groupList = Array.from(grouped.values());
  if (mode === 'tier_lanes') {
    const order = { 'tier:S1': 1, 'tier:S2': 2, 'tier:S3': 3, 'tier:S4': 4 };
    groupList.sort((a, b) => (order[a.id] || 9) - (order[b.id] || 9));
  } else if (mode === 'exec_space') {
    const order = { 'exec:running': 1, 'exec:attention': 2, 'exec:hot': 3, 'exec:idle': 4, 'exec:archived': 5 };
    groupList.sort((a, b) => (order[a.id] || 9) - (order[b.id] || 9));
  } else {
    groupList.sort((a, b) => b.nodes.length - a.nodes.length || a.name.localeCompare(b.name, 'zh-CN'));
  }

  // Tier lanes & Execution State Space: clean horizontal swimlanes
  if (mode === 'tier_lanes' || mode === 'exec_space') {
    let laneY = 60;
    for (const g of groupList) {
      const isCollapsed = Boolean(collapsedZones[g.id]);
      const cols = Math.min(7, Math.max(4, Math.ceil(g.nodes.length / 2)));
      const rows = Math.max(1, Math.ceil(g.nodes.length / cols));
      const boxW = ZONE_PAD_X * 2 + cols * NODE_W + (cols - 1) * NODE_GAP_X;
      const boxH = isCollapsed ? ZONE_HEAD_H : ZONE_HEAD_H + ZONE_PAD_BOTTOM + rows * NODE_H + (rows - 1) * NODE_GAP_Y;
      const savedZ = savedZonePositions[g.id];
      const zx = savedZ && Number.isFinite(savedZ.x) ? Math.round(savedZ.x) : 60;
      const zy = savedZ && Number.isFinite(savedZ.y) ? Math.round(savedZ.y) : laneY;

      g.nodes.forEach((n, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const savedN = savedNodePositions[n.id];
        if (savedN && Number.isFinite(savedN.x) && Number.isFinite(savedN.y)) {
          nodePos.set(n.id, { x: Math.round(savedN.x), y: Math.round(savedN.y) });
        } else {
          nodePos.set(n.id, {
            x: Math.round(zx + ZONE_PAD_X + col * (NODE_W + NODE_GAP_X)),
            y: Math.round(zy + ZONE_HEAD_H + row * (NODE_H + NODE_GAP_Y)),
          });
        }
      });

      zoneBoxes.push({
        id: g.id,
        name: g.name,
        accent: g.accent,
        kind: g.kind,
        x: zx,
        y: zy,
        w: boxW,
        h: boxH,
        nodeIds: g.nodes.map((n) => n.id),
        count: g.nodes.length,
        collapsed: isCollapsed,
      });
      laneY += boxH + ZONE_GAP_Y;
    }
    return finalizeLayout(zoneBoxes, nodePos, { nodeGapX: 18, nodeGapY: 16, zoneGap: 48 });
  }

  // Masonry-style balanced Zone grid (project_zones / domain_zones / hive_cells)
  const MAX_CANVAS_W = mode === 'hive_cells' ? 2280 : 2640;
  let curX = 60;
  let curY = 60;
  let rowMaxH = 0;
  let rowIdx = 0;

  for (const g of groupList) {
    const isCollapsed = Boolean(collapsedZones[g.id]);
    const nCount = g.nodes.length;
    const cols = mode === 'hive_cells'
      ? (nCount <= 2 ? nCount : nCount <= 6 ? 2 : 3)
      : (nCount <= 2 ? nCount : nCount <= 6 ? 2 : nCount <= 12 ? 3 : 4);
    const rows = Math.max(1, Math.ceil(nCount / Math.max(1, cols)));
    const w = isCollapsed
      ? Math.max(260, ZONE_PAD_X * 2 + NODE_W)
      : ZONE_PAD_X * 2 + Math.max(1, cols) * NODE_W + (Math.max(1, cols) - 1) * NODE_GAP_X;
    const h = isCollapsed
      ? ZONE_HEAD_H
      : ZONE_HEAD_H + ZONE_PAD_BOTTOM + rows * NODE_H + (rows - 1) * NODE_GAP_Y;

    if (curX > 60 && curX + w > MAX_CANVAS_W) {
      rowIdx += 1;
      curX = mode === 'hive_cells' && (rowIdx % 2 === 1) ? 180 : 60;
      curY += rowMaxH + ZONE_GAP_Y;
      rowMaxH = 0;
    }

    const hasSwarm = g.nodes.some((n) => n.nativeSwarm);
    const useSavedZone = mode === 'project_zones' && savedZonePositions[g.id] && Number.isFinite(savedZonePositions[g.id].x) && Number.isFinite(savedZonePositions[g.id].y);
    const zx = useSavedZone ? Math.round(savedZonePositions[g.id].x) : curX;
    const zy = useSavedZone ? Math.round(savedZonePositions[g.id].y) : curY;

    g.nodes.forEach((n, idx) => {
      const col = idx % Math.max(1, cols);
      const row = Math.floor(idx / Math.max(1, cols));
      const useSavedNode = mode === 'project_zones' && savedNodePositions[n.id] && Number.isFinite(savedNodePositions[n.id].x) && Number.isFinite(savedNodePositions[n.id].y);
      if (useSavedNode) {
        nodePos.set(n.id, { x: Math.round(savedNodePositions[n.id].x), y: Math.round(savedNodePositions[n.id].y) });
      } else {
        nodePos.set(n.id, {
          x: Math.round(zx + ZONE_PAD_X + col * (NODE_W + NODE_GAP_X)),
          y: Math.round(zy + ZONE_HEAD_H + row * (NODE_H + NODE_GAP_Y)),
        });
      }
    });

    zoneBoxes.push({
      id: g.id,
      name: g.name,
      accent: mode === 'hive_cells' ? (hasSwarm ? '#f59e0b' : '#2dd4bf') : g.accent,
      kind: mode === 'hive_cells' ? 'hive' : g.kind,
      hasSwarm,
      x: zx,
      y: zy,
      w,
      h,
      nodeIds: g.nodes.map((n) => n.id),
      count: nCount,
      collapsed: isCollapsed,
    });

    // Always advance layout cursors so subsequent unsaved zones never stack at (60, 60)
    curX += w + ZONE_GAP_X;
    rowMaxH = Math.max(rowMaxH, h);
  }

  return finalizeLayout(zoneBoxes, nodePos, { nodeGapX: 18, nodeGapY: 16, zoneGap: 48 });
}
