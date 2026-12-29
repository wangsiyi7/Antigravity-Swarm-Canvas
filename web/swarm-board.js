// Official Antigravity Swarm Board Inspector Module (v7.0)
// Renders Narrator Overview + Live ShimmerText, ETag Auto-Polling, Attention Strip,
// Multi-Channel Grouped Board with #seq Jump & Unread Divider,
// Dual Graph Replay (Hive + Mentions + Single-Shot Edge Packet + GIF89a Export), and Members Roster.
import { renderBeeBadgeHtml, getBeeHueColor, getBeeCanvas } from './bee-sprites.js';
import { encodeAnimatedGif, triggerGifDownload } from './gif-encoder.js';

const POLL_INTERVAL_MS = 3000;
const GROUP_WINDOW_MS = 10 * 60 * 1000;
const MAX_GIF_FRAMES = 36;

const ATTENTION_META = {
  quota: { label: '额度限流', color: '#fbbf24' },
  error: { label: '执行报错', color: '#f87171' },
  stuck: { label: '停滞超时', color: '#f59e0b' },
  needs_you: { label: '等待确认', color: '#38bdf8' },
};

const NARRATOR_STATE_META = {
  working: { label: 'Narrator 更新中', color: '#34d399' },
  waiting: { label: 'Narrator 守望中', color: '#38bdf8' },
  paused: { label: 'Narrator 暂停', color: '#fbbf24' },
  killed: { label: 'Narrator 已停止', color: '#94a3b8' },
};

const WS_STATE_META = {
  done: { bucket: 'done', label: '已完成', color: '#34d399' },
  completed: { bucket: 'done', label: '已完成', color: '#34d399' },
  active: { bucket: 'running', label: '进行中', color: '#38bdf8' },
  running: { bucket: 'running', label: '进行中', color: '#38bdf8' },
  working: { bucket: 'running', label: '进行中', color: '#38bdf8' },
  in_progress: { bucket: 'running', label: '进行中', color: '#38bdf8' },
  review: { bucket: 'running', label: '待审阅', color: '#a78bfa' },
  blocked: { bucket: 'blocked', label: '已阻塞', color: '#f87171' },
  failed: { bucket: 'blocked', label: '失败', color: '#f87171' },
  error: { bucket: 'blocked', label: '异常', color: '#f87171' },
  queued: { bucket: 'queued', label: '排队中', color: '#94a3b8' },
  pending: { bucket: 'queued', label: '排队中', color: '#94a3b8' },
  waiting: { bucket: 'queued', label: '待命', color: '#94a3b8' },
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(11, 16);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function parsePostMs(iso) {
  if (!iso) return NaN;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? NaN : ms;
}

function formatPostBodyHtml(text) {
  const escaped = escapeHtml(text);
  return escaped.replace(/(^|[^&\w])#(\d+)\b/g, '$1<button type="button" class="sb-seq-link" data-jump-seq="$2">#$2</button>');
}

function renderShimmerActivity(member) {
  const actText = typeof member?.activity === 'string' ? member.activity : member?.activity?.text;
  if (!actText) return '';
  if (member.state === 'working' && !member.killed) {
    return `<div class="animate-shimmer-text" style="--shimmer-phase:-${Date.now() % 2200}ms">${escapeHtml(actText)}</div>`;
  }
  return `<div style="font-size:11px;color:var(--s-text-subtle);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(actText)}</div>`;
}

function renderTroubleChip(trouble) {
  if (!trouble) return '';
  const kind = typeof trouble === 'string' ? trouble : (trouble.kind || '');
  const meta = ATTENTION_META[kind];
  const label = meta ? meta.label : (typeof trouble === 'string' ? trouble : (trouble.text || kind || '异常'));
  const col = meta ? meta.color : '#f87171';
  return `<span class="kw-chip" style="color:${col};border-color:${col}55;">⚠ ${escapeHtml(label)}</span>`;
}

function renderRefChips(refs) {
  if (!Array.isArray(refs) || !refs.length) return '';
  return refs.map((ref) => {
    if (typeof ref === 'number' && Number.isFinite(ref)) {
      return `<button type="button" class="sb-seq-link" data-jump-seq="${ref}">#${ref}</button>`;
    }
    if (ref && typeof ref === 'object') {
      if (ref.seq !== undefined && ref.seq !== null && Number.isFinite(Number(ref.seq))) {
        const s = Number(ref.seq);
        return `<button type="button" class="sb-seq-link" data-jump-seq="${s}">#${s}</button>`;
      }
      if (ref.member) {
        return `<span class="kw-chip">@${escapeHtml(ref.member)}</span>`;
      }
    }
    return '';
  }).filter(Boolean).join(' ');
}

function parseWorkstreamProgress(progress) {
  if (progress === null || progress === undefined) return null;
  if (typeof progress === 'number' && Number.isFinite(progress)) {
    const pct = progress > 0 && progress <= 1 ? Math.round(progress * 100) : Math.round(progress);
    const clamped = Math.max(0, Math.min(100, pct));
    return { pct: clamped, label: `${clamped}%` };
  }
  if (typeof progress === 'object') {
    if (typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
      const clamped = Math.max(0, Math.min(100, Math.round(progress.percent)));
      return { pct: clamped, label: `${clamped}%` };
    }
    const done = Number(progress.done ?? progress.completed ?? progress.current);
    const total = Number(progress.total);
    if (Number.isFinite(done) && Number.isFinite(total) && total > 0) {
      const clamped = Math.max(0, Math.min(100, Math.round((done / total) * 100)));
      return { pct: clamped, label: `${done}/${total}` };
    }
  }
  return null;
}

function normalizeViewPayload(rawView) {
  if (!rawView || typeof rawView !== 'object') return null;
  const v = rawView.json && typeof rawView.json === 'object'
    ? { ...rawView.json, stale: Boolean(rawView.stale ?? rawView.json.stale) }
    : rawView;
  const hasContent = Boolean(
    v.headline
    || v.phase
    || (Array.isArray(v.workstreams) && v.workstreams.length)
    || (Array.isArray(v.milestones) && v.milestones.length)
    || (Array.isArray(v.risks) && v.risks.length)
  );
  return hasContent ? v : null;
}

function renderWorkstreamRingSvg(workstreams) {
  const counts = { done: 0, running: 0, blocked: 0, queued: 0 };
  for (const w of workstreams) {
    const meta = WS_STATE_META[String(w?.state || 'queued').toLowerCase()] || WS_STATE_META.queued;
    counts[meta.bucket] += 1;
  }
  const total = counts.done + counts.running + counts.blocked + counts.queued;
  const r = 17;
  const circ = 2 * Math.PI * r;
  const segs = [
    { key: 'done', count: counts.done, color: '#34d399', label: '完成' },
    { key: 'running', count: counts.running, color: '#38bdf8', label: '进行中' },
    { key: 'blocked', count: counts.blocked, color: '#f87171', label: '阻塞' },
    { key: 'queued', count: counts.queued, color: '#94a3b8', label: '队列' },
  ];
  let offset = 0;
  const arcs = total > 0
    ? segs.filter((s) => s.count > 0).map((s) => {
      const len = (s.count / total) * circ;
      const arc = `<circle cx="24" cy="24" r="${r}" fill="none" stroke="${s.color}" stroke-width="5" stroke-dasharray="${len.toFixed(2)} ${(circ - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 24 24)"/>`;
      offset += len;
      return arc;
    }).join('')
    : '';
  const legend = segs
    .filter((s) => s.count > 0)
    .map((s) => `<span class="kw-chip tabular" style="color:${s.color};">${s.label} ${s.count}</span>`)
    .join('');

  return {
    svg: `<svg viewBox="0 0 48 48" width="48" height="48" aria-label="工作流进度环">
      <circle cx="24" cy="24" r="${r}" fill="none" stroke="rgba(148,163,184,0.2)" stroke-width="5"/>
      ${arcs}
      <text x="24" y="27" text-anchor="middle" fill="#e2e8f0" font-size="10" font-weight="700">${counts.done}/${total}</text>
    </svg>`,
    legend,
  };
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function truncateCanvasText(ctx, text, maxWidth) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  let lo = 0;
  let hi = clean.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(`${clean.slice(0, mid)}…`).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${clean.slice(0, Math.max(0, lo))}…`;
}

function computeQuadraticArc(a, b, cx, cy, trimEnd = 34) {
  const mx = (a.x + b.x) / 2 + (cy - (a.y + b.y) / 2) * 0.16;
  const my = (a.y + b.y) / 2 + ((a.x + b.x) / 2 - cx) * 0.1;
  const dx = b.x - mx;
  const dy = b.y - my;
  const len = Math.hypot(dx, dy) || 1;
  const cut = Math.min(trimEnd, len * 0.36);
  const ex = b.x - (dx / len) * cut;
  const ey = b.y - (dy / len) * cut;
  return { sx: a.x, sy: a.y, mx, my, ex, ey };
}

export function createSwarmBoardController({ app, onJumpConversation, showToast }) {
  const $ = (id) => document.getElementById(id);

  const st = {
    swarms: [],
    currentId: '',
    detail: null,
    tab: 'overview', // overview | graph | board | members
    gview: 'hive', // hive | mentions
    hideInactive: false,
    expandAll: false,
    replayIdx: null, // null = live (show all)
    playing: false,
    speed: 1,
    playTimer: null,
    filterQuery: '',
    filterFrom: '',
    filterTo: '',
    etag: '',
    pollTimer: null,
    pollInFlight: false,
    loadGen: 0,
    activeChannel: '',
    showKilled: false,
    lastSeenBySwarm: new Map(),
    highlightSeq: 0,
    exportingGif: false,
  };

  function ensureAttentionStrip() {
    let strip = $('sb-attn-strip');
    if (strip) return strip;
    const tabsBar = document.querySelector('#dlg-swarm-board .sb-shell > .insp-tabs');
    if (!tabsBar) return null;
    strip = document.createElement('div');
    strip.id = 'sb-attn-strip';
    strip.className = 'sb-attn-strip';
    strip.hidden = true;
    tabsBar.insertAdjacentElement('afterend', strip);
    return strip;
  }

  function ensureChannelBar() {
    let bar = $('sb-channel-bar');
    if (bar) return bar;
    const boardList = $('sb-board-list');
    if (!boardList) return null;
    bar = document.createElement('div');
    bar.id = 'sb-channel-bar';
    bar.className = 'sb-channel-bar';
    bar.hidden = true;
    boardList.insertAdjacentElement('beforebegin', bar);
    return bar;
  }

  function ensureExportGifButton() {
    let btn = $('sb-export-gif');
    if (btn) return btn;
    const row = document.querySelector('#dlg-swarm-board .sb-player-row');
    if (!row) return null;
    btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'sb-export-gif';
    btn.className = 'mini-btn';
    btn.title = '导出当前蜂群通信回放为动态 GIF89a';
    btn.textContent = '导出 GIF';
    row.appendChild(btn);
    return btn;
  }

  function stopPlay() {
    if (st.playTimer) {
      clearInterval(st.playTimer);
      st.playTimer = null;
    }
    st.playing = false;
    const btn = $('sb-play');
    if (btn) btn.textContent = '▶';
  }

  function stopPolling() {
    if (st.pollTimer) {
      clearInterval(st.pollTimer);
      st.pollTimer = null;
    }
  }

  function startPolling() {
    stopPolling();
    st.pollTimer = setInterval(() => {
      const dlg = $('dlg-swarm-board');
      if (!dlg?.open || document.hidden || st.replayIdx !== null || !st.currentId) return;
      loadSwarm(st.currentId, { silent: true });
    }, POLL_INTERVAL_MS);
  }

  function posTabIndicator() {
    const ind = $('sb-tab-indicator');
    const idx = ['overview', 'graph', 'board', 'members'].indexOf(st.tab);
    if (ind && idx >= 0) ind.style.transform = `translateX(${idx * 100}%)`;
  }

  function setTab(tab) {
    st.tab = tab;
    document.querySelectorAll('#dlg-swarm-board .insp-tab').forEach((b) => {
      const a = b.dataset.sbTab === tab;
      b.classList.toggle('is-active', a);
      b.setAttribute('aria-selected', String(a));
    });
    document.querySelectorAll('#dlg-swarm-board .sb-pane').forEach((p) => {
      p.hidden = p.dataset.sbPane !== tab;
    });
    posTabIndicator();
    renderCurrentPane();
  }

  function renderAttentionStrip(det) {
    const strip = ensureAttentionStrip();
    if (!strip) return;
    const items = Array.isArray(det?.systemAttention) ? det.systemAttention : [];
    if (!items.length) {
      strip.hidden = true;
      strip.innerHTML = '';
      return;
    }
    const mByName = new Map((det.members || []).map((m) => [m.name, m]));
    strip.hidden = false;
    strip.innerHTML = items.map((item, idx) => {
      const meta = ATTENTION_META[item.kind] || { label: item.kind || '提醒', color: '#fbbf24' };
      const member = item.member || '';
      const convId = item.conversationId || item.conversation_id || mByName.get(member)?.conversationId || '';
      const seq = Number.isFinite(Number(item.seq)) && Number(item.seq) > 0 ? Number(item.seq) : 0;
      const hint = convId ? '点击查看成员对话' : (seq ? `点击跳转留言 #${seq}` : '点击查看详情');
      return `
        <button type="button" class="sb-attn-chip is-${escapeHtml(item.kind || 'error')}" data-attn-idx="${idx}" data-attn-conv="${escapeHtml(convId)}" data-attn-seq="${seq || ''}" data-attn-member="${escapeHtml(member)}" title="${escapeHtml(hint)}" style="border-color:${meta.color}66;">
          <span class="kw-chip" style="color:${meta.color};border-color:${meta.color}55;">${escapeHtml(meta.label)}</span>
          ${member ? `<strong>@${escapeHtml(member)}</strong>` : ''}
          <span style="color:var(--s-text-muted);">${escapeHtml(item.text || '')}</span>
          ${seq ? `<span class="kw-chip tabular">#${seq}</span>` : ''}
        </button>
      `;
    }).join('');
  }

  async function loadSwarm(swarmId, { silent = false } = {}) {
    if (!swarmId) return;
    if (silent && st.pollInFlight) return;

    if (!silent) {
      stopPlay();
      const switched = st.currentId !== swarmId;
      st.currentId = swarmId;
      st.etag = '';
      st.replayIdx = null;
      if (switched) {
        st.activeChannel = '';
        st.showKilled = false;
        st.filterQuery = '';
        st.filterFrom = '';
        st.filterTo = '';
        st.highlightSeq = 0;
        if ($('sb-search')) $('sb-search').value = '';
        const strip = $('sb-attn-strip');
        if (strip) {
          strip.hidden = true;
          strip.innerHTML = '';
        }
      }
      $('sb-body-overview').innerHTML = '<div class="insp-section"><div class="skel-line"></div><div class="skel-line is-short"></div></div>';
    }

    const gen = ++st.loadGen;
    if (silent) st.pollInFlight = true;
    try {
      const res = await app.callServerTool({
        name: 'app_get_swarm_detail',
        arguments: { swarmId, etag: silent ? st.etag : '' },
      });
      if (st.currentId !== swarmId || st.loadGen !== gen) return;
      const det = res?.structuredContent;
      if (!det?.ok) {
        if (!silent) {
          $('sb-body-overview').innerHTML = `<div class="insp-section">${escapeHtml(det?.error || '读取失败')}</div>`;
        }
        return;
      }
      if (det.unchanged === true) return;

      st.etag = det.etag || '';
      st.detail = det;
      if (!st.lastSeenBySwarm.has(det.swarmId)) {
        st.lastSeenBySwarm.set(det.swarmId, det.headSeq || 0);
      }

      const channelSuffix = (det.channels?.length || 0) > 1 ? ` · ${det.channels.length} 频道` : '';
      $('sb-meta').textContent = `${det.counts.memberCount} 成员 · ${det.counts.postCount} 帖 · #${det.headSeq}${channelSuffix}`;

      // Validate activeChannel against refreshed channel list
      if (st.activeChannel && !(det.channels || []).some((c) => c.name === st.activeChannel)) {
        st.activeChannel = '';
      }

      // Update filter dropdowns while preserving current selection during live polls
      const opts = '<option value="">全部</option>' + (det.members || []).map((m) => `<option value="${escapeHtml(m.name)}">@${escapeHtml(m.name)}</option>`).join('');
      const selFrom = $('sb-filter-from');
      const selTo = $('sb-filter-to');
      if (selFrom) {
        selFrom.innerHTML = opts;
        if (st.filterFrom && (det.members || []).some((m) => m.name === st.filterFrom)) selFrom.value = st.filterFrom;
        else { st.filterFrom = ''; selFrom.value = ''; }
      }
      if (selTo) {
        selTo.innerHTML = opts;
        if (st.filterTo && (det.members || []).some((m) => m.name === st.filterTo)) selTo.value = st.filterTo;
        else { st.filterTo = ''; selTo.value = ''; }
      }

      // Update replay slider cleanly when in Live mode
      const slider = $('sb-slider');
      if (slider) {
        slider.max = String((det.posts || []).length);
        if (st.replayIdx === null) {
          slider.value = String((det.posts || []).length);
          $('sb-live-btn')?.classList.add('is-on');
        }
      }

      renderAttentionStrip(det);
      renderCurrentPane();
    } catch (err) {
      if (!silent) {
        showToast(`读取蜂群失败：${err?.message || err}`, 'err');
      } else {
        console.warn('[swarm-board] ETag poll failed:', err);
      }
    } finally {
      if (silent) st.pollInFlight = false;
    }
  }

  function renderCurrentPane() {
    if (!st.detail) return;
    if (st.tab === 'overview') renderOverview();
    else if (st.tab === 'graph') renderGraphPane();
    else if (st.tab === 'board') renderBoardPane();
    else renderMembersPane();
  }

  function renderOverview() {
    const d = st.detail;
    const mByName = new Map((d.members || []).map((m) => [m.name, m]));
    const view = normalizeViewPayload(d.view);
    const kpiHtml = `
      <div class="kpi-grid tabular">
        <div class="kpi-card"><div class="kpi-val" style="color:#34d399">${d.counts.workingCount}</div><div class="kpi-lbl">工作中</div></div>
        <div class="kpi-card"><div class="kpi-val" style="color:#38bdf8">${d.counts.waitingCount}</div><div class="kpi-lbl">待命中</div></div>
        <div class="kpi-card"><div class="kpi-val" style="color:#94a3b8">${d.counts.killedCount}</div><div class="kpi-lbl">已收工</div></div>
        <div class="kpi-card"><div class="kpi-val">${d.counts.postCount}</div><div class="kpi-lbl">消息板帖数</div></div>
      </div>
    `;

    if (view) {
      const phase = view.phase && typeof view.phase === 'object' ? view.phase : null;
      const phaseChip = phase
        ? `<span class="kw-chip tabular" style="color:#38bdf8;border-color:#38bdf855;">${escapeHtml(phase.label || 'Phase')}${phase.index !== undefined && phase.total !== undefined ? ` · ${phase.index}/${phase.total}` : ''}</span>`
        : (typeof view.phase === 'string' && view.phase ? `<span class="kw-chip" style="color:#38bdf8;">${escapeHtml(view.phase)}</span>` : '');
      const staleChip = view.stale
        ? '<span class="kw-chip" style="color:#fbbf24;border-color:#fbbf2466;">⚠ 视图滞后 (stale)</span>'
        : '';
      const narMeta = NARRATOR_STATE_META[d.narratorState];
      const narChip = narMeta
        ? `<span class="kw-chip" style="color:${narMeta.color};">${escapeHtml(narMeta.label)}</span>`
        : '';
      const asOfChip = Number.isFinite(Number(view.as_of_seq))
        ? `<button type="button" class="sb-seq-link" data-jump-seq="${Number(view.as_of_seq)}">as of #${Number(view.as_of_seq)}</button>`
        : '';

      const workstreams = Array.isArray(view.workstreams) ? view.workstreams : [];
      const ring = renderWorkstreamRingSvg(workstreams);

      const wsHtml = workstreams.length
        ? `<div class="sb-ws-list">${workstreams.map((w) => {
          const stateMeta = WS_STATE_META[String(w?.state || 'queued').toLowerCase()] || WS_STATE_META.queued;
          const owners = Array.isArray(w.owners) ? w.owners : (w.owner ? [w.owner] : []);
          const ownerModels = owners.map((name) => ({ name, m: mByName.get(name) }));
          const ownersHtml = ownerModels.map(({ name, m }) => `
            <span style="display:inline-flex;align-items:center;gap:4px;">
              ${renderBeeBadgeHtml(name, m?.state || 'waiting', 20, m?.trouble)}
              <span class="kw-chip">@${escapeHtml(name)}</span>
              ${renderTroubleChip(m?.trouble)}
            </span>
          `).join('');

          const prog = parseWorkstreamProgress(w.progress);
          const progHtml = prog
            ? `<div style="display:flex;align-items:center;gap:8px;margin-top:6px;">
                <div style="flex:1;height:5px;border-radius:999px;background:rgba(148,163,184,0.18);overflow:hidden;">
                  <div style="width:${prog.pct}%;height:100%;background:${stateMeta.color};border-radius:999px;"></div>
                </div>
                <span class="domain-label tabular">${escapeHtml(prog.label)}</span>
              </div>`
            : '';

          const liveActivities = ownerModels
            .map(({ name, m }) => {
              const html = renderShimmerActivity(m);
              if (!html) return '';
              return `<div style="display:flex;align-items:center;gap:6px;margin-top:4px;min-width:0;">
                <span class="domain-label" style="flex:none;">@${escapeHtml(name)}</span>
                <div style="min-width:0;flex:1;">${html}</div>
              </div>`;
            })
            .filter(Boolean)
            .join('');

          const refsHtml = renderRefChips(w.refs);
          return `
            <div class="sb-thread-card">
              <div class="sb-thread-head">
                <strong>${escapeHtml(w.title || w.id || '工作流')}</strong>
                <span class="kw-chip" style="color:${stateMeta.color};border-color:${stateMeta.color}55;">${escapeHtml(stateMeta.label)}</span>
              </div>
              ${w.note ? `<div class="sb-thread-goal">${escapeHtml(w.note)}</div>` : ''}
              ${ownersHtml ? `<div class="kw-strip" style="margin-top:6px;">${ownersHtml}</div>` : ''}
              ${progHtml}
              ${liveActivities}
              ${refsHtml ? `<div class="kw-strip" style="margin-top:6px;">${refsHtml}</div>` : ''}
            </div>
          `;
        }).join('')}</div>`
        : '';

      const milestones = Array.isArray(view.milestones) ? view.milestones : [];
      const milestonesHtml = milestones.length
        ? `<div class="insp-section" style="margin-top:10px;">
            <h4 class="insp-sec-title">里程碑 Milestones</h4>
            <div class="kw-strip" style="flex-wrap:wrap;gap:6px;">
              ${milestones.map((ms) => {
                const txt = typeof ms === 'string' ? ms : (ms?.text || ms?.title || '');
                const refs = typeof ms === 'object' ? renderRefChips(ms?.refs) : '';
                return `<span class="kw-chip" style="color:#6ee7b7;border-color:#34d39944;display:inline-flex;align-items:center;gap:5px;">◆ ${escapeHtml(txt)}${refs ? ` ${refs}` : ''}</span>`;
              }).join('')}
            </div>
          </div>`
        : '';

      const risks = Array.isArray(view.risks) ? view.risks : [];
      const risksHtml = risks.length
        ? `<div class="insp-section" style="margin-top:10px;">
            <h4 class="insp-sec-title">风险提示 Risks</h4>
            <div class="kw-strip" style="flex-wrap:wrap;gap:6px;">
              ${risks.map((rk) => {
                const txt = typeof rk === 'string' ? rk : (rk?.text || rk?.title || '');
                const refs = typeof rk === 'object' ? renderRefChips(rk?.refs) : '';
                return `<span class="kw-chip" style="color:#fbbf24;border-color:#fbbf2455;display:inline-flex;align-items:center;gap:5px;">▲ ${escapeHtml(txt)}${refs ? ` ${refs}` : ''}</span>`;
              }).join('')}
            </div>
          </div>`
        : '';

      const ackHtml = view.feedback_ack?.text
        ? `<div class="domain-label" style="margin-top:8px;">Narrator 回执${view.feedback_ack.through_seq ? ` (#${view.feedback_ack.through_seq})` : ''}：${escapeHtml(view.feedback_ack.text)}</div>`
        : '';

      $('sb-body-overview').innerHTML = `
        <div class="insp-section sb-view-card">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
                <span class="inspector-kicker">NARRATOR STRUCTURED VIEW</span>
                ${phaseChip}
                ${narChip}
                ${staleChip}
                ${asOfChip}
              </div>
              <h4 style="margin:2px 0 6px;font-size:15px;color:var(--s-text);">${escapeHtml(view.headline || d.title)}</h4>
              ${ring.legend ? `<div class="kw-strip">${ring.legend}</div>` : ''}
            </div>
            <div style="flex:none;">${ring.svg}</div>
          </div>
          ${ackHtml}
        </div>
        ${kpiHtml}
        ${wsHtml}
        ${milestonesHtml}
        ${risksHtml}
      `;
      return;
    }

    // Fallback: Enhanced plan.json / roster overview with live ShimmerText activity, steps, and trouble badges
    const g = d.plan?.goal || { title: d.title, line: '原生消息板驱动的协作蜂群' };
    const threads = d.plan?.threads || [];

    const threadsHtml = threads.length
      ? threads.map((th) => {
        const bees = (th.tasks || []).map((name) => {
          const m = mByName.get(name);
          const mState = m?.state || 'waiting';
          const desc = d.plan?.tasks?.[name] || '';
          const actHtml = renderShimmerActivity(m);
          const stepsChip = typeof m?.steps === 'number' ? `<span class="kw-chip tabular">${m.steps} 步</span>` : '';
          return `
            <div class="sb-thread-bee">
              ${renderBeeBadgeHtml(name, mState, 24, m?.trouble)}
              <div style="min-width:0;flex:1;">
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:12px;font-weight:600;">
                  <span>@${escapeHtml(name)}</span>
                  <span class="kw-chip">${escapeHtml(mState)}</span>
                  ${stepsChip}
                  ${renderTroubleChip(m?.trouble)}
                </div>
                ${desc ? `<div style="font-size:11px;color:var(--s-text-subtle);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(desc)}</div>` : ''}
                ${actHtml}
              </div>
            </div>
          `;
        }).join('');
        return `
          <div class="sb-thread-card">
            <div class="sb-thread-head">
              <strong>${escapeHtml(th.title)}</strong>
              <span class="kw-chip">${(th.tasks || []).length} 蜂</span>
            </div>
            <div class="sb-thread-goal">${escapeHtml(th.goal || '')}</div>
            <div class="sb-thread-bees">${bees}</div>
          </div>
        `;
      }).join('')
      : `<div class="insp-section">
          <h4 class="insp-sec-title">成员协作阵列（实时活动与状态）</h4>
          <div class="sb-hive-grid">${(d.members || []).map((m) => `
            <div class="sb-bee-tile">
              ${renderBeeBadgeHtml(m.name, m.state, 28, m.trouble)}
              <strong>@${escapeHtml(m.name)}</strong>
              <div style="display:flex;gap:4px;flex-wrap:wrap;justify-content:center;">
                <span class="kw-chip">${escapeHtml(m.state)}</span>
                ${typeof m.steps === 'number' ? `<span class="kw-chip tabular">${m.steps} 步</span>` : ''}
                ${renderTroubleChip(m.trouble)}
              </div>
              <div style="width:100%;min-width:0;">${renderShimmerActivity(m)}</div>
            </div>
          `).join('')}</div>
        </div>`;

    $('sb-body-overview').innerHTML = `
      <div class="insp-section sb-goal-card">
        <div style="display:flex;align-items:center;gap:10px;">
          ${renderBeeBadgeHtml('coordinator', d.counts.workingCount > 0 ? 'working' : 'waiting', 34)}
          <div style="min-width:0;flex:1;">
            <div class="inspector-kicker">SWARM GOAL</div>
            <h4 style="margin:2px 0;font-size:15px;">${escapeHtml(g.title)}</h4>
            <div style="font-size:12px;color:var(--s-text-muted);">${escapeHtml(g.line || '')}</div>
          </div>
        </div>
      </div>
      ${kpiHtml}
      <div class="sb-threads-grid">${threadsHtml}</div>
    `;
  }

  function getActiveReplaySlice() {
    const all = st.detail?.posts || [];
    if (st.replayIdx === null) return { slice: all, curPost: null };
    const idx = Math.max(0, Math.min(all.length, st.replayIdx));
    return { slice: all.slice(0, idx), curPost: idx > 0 ? all[idx - 1] : null };
  }

  function getVisibleGraphMembers(d, curPost) {
    const hotNames = new Set(curPost ? [curPost.agent, ...(curPost.mentions || [])] : []);
    return (d.members || []).filter((m) => {
      if (hotNames.has(m.name)) return true;
      if (m.isSystem && !st.expandAll) return false;
      if (st.hideInactive && (m.killed || m.state === 'stopped')) return false;
      return true;
    });
  }

  function renderGraphPane() {
    const d = st.detail;
    const { slice, curPost } = getActiveReplaySlice();
    const isHive = st.gview === 'hive';
    $('sb-hive-view').hidden = !isHive;
    $('sb-mentions-wrap').hidden = isHive;
    document.querySelectorAll('[data-sb-gview]').forEach((b) => b.classList.toggle('is-on', b.dataset.sbGview === st.gview));

    $('sb-replay-label').textContent = st.replayIdx === null
      ? `Live · 全部 ${d.posts.length} 帖`
      : `回放 #${curPost?.seq || 0} (${st.replayIdx}/${d.posts.length})`;
    $('sb-replay-caption').hidden = !curPost;
    if (curPost) {
      $('sb-replay-caption').innerHTML = `<strong>#${curPost.seq} @${escapeHtml(curPost.agent)}</strong>${curPost.isDone ? ' <span class="kw-chip" style="color:#6ee7b7">DONE</span>' : ''} · ${escapeHtml(curPost.text.slice(0, 140))}`;
    }

    const visibleMembers = getVisibleGraphMembers(d, curPost);

    if (isHive) {
      const mByName = new Map(visibleMembers.map((m) => [m.name, m]));
      const threads = d.plan?.threads?.length ? d.plan.threads : [{ id: 'all', title: '全部蜂群成员', goal: '当前无 plan.json 分组', tasks: visibleMembers.map((m) => m.name) }];
      const activeNames = new Set(curPost ? [curPost.agent, ...(curPost.mentions || [])] : []);

      $('sb-hive-view').innerHTML = threads.map((th) => {
        const tiles = (th.tasks || []).map((nm) => {
          const m = mByName.get(nm);
          if (!m) return '';
          const postsFrom = slice.filter((p) => p.agent === nm).length;
          const hot = activeNames.has(nm);
          return `
            <div class="sb-hex-cell ${hot ? 'is-firing' : ''} ${m.state === 'killed' ? 'is-dim' : ''}" style="--bee-col:${getBeeHueColor(nm)}">
              ${renderBeeBadgeHtml(nm, curPost ? (hot ? 'working' : 'waiting') : m.state, 30, m.trouble)}
              <span class="sb-cell-name">@${escapeHtml(nm)}</span>
              <span class="sb-cell-sub tabular">${postsFrom} 帖 · ${escapeHtml(m.state)}</span>
            </div>
          `;
        }).filter(Boolean).join('');
        return `
          <div class="sb-hive-group">
            <div class="sb-hive-title">${escapeHtml(th.title)}</div>
            <div class="sb-hive-cells">${tiles || '<span class="domain-label">已筛选隐藏</span>'}</div>
          </div>
        `;
      }).join('');
    } else {
      renderMentionsSvg(visibleMembers, slice, curPost);
    }
  }

  function renderMentionsSvg(members, posts, curPost) {
    const svg = $('sb-graph-svg');
    const W = 680;
    const H = 330;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    const cx = W / 2;
    const cy = H / 2 + 8;
    const rx = 225;
    const ry = 112;
    const pos = new Map();
    members.forEach((m, i) => {
      const a = (i / Math.max(1, members.length)) * Math.PI * 2 - Math.PI / 2;
      pos.set(m.name, { x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry, m });
    });

    const edgeMap = new Map();
    const allCountBySender = new Map();
    const names = members.map((m) => m.name);
    for (const p of posts) {
      const mentions = p.mentions || [];
      for (const tgt of mentions) {
        if (!pos.has(p.agent) || !pos.has(tgt) || p.agent === tgt) continue;
        const k = `${p.agent}->${tgt}`;
        const prev = edgeMap.get(k) || { source: p.agent, target: tgt, count: 0, viaAll: false };
        prev.count += 1;
        edgeMap.set(k, prev);
      }
      if (p.hasAll) {
        allCountBySender.set(p.agent, (allCountBySender.get(p.agent) || 0) + 1);
        if (st.expandAll) {
          for (const tgt of names) {
            if (tgt === p.agent || !pos.has(p.agent) || mentions.includes(tgt)) continue;
            const k = `${p.agent}->${tgt}`;
            const prev = edgeMap.get(k) || { source: p.agent, target: tgt, count: 0, viaAll: true };
            prev.count += 1;
            edgeMap.set(k, prev);
          }
        }
      }
    }

    const parts = [
      `<defs>
        <filter id="sb-pkt-glow" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="2.4" result="blur"/>
          <feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
        <marker id="sb-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 1.5L9 5L0 8.5z" fill="#38bdf8"/></marker>
        <marker id="sb-arr-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1.5L9 5L0 8.5z" fill="#fbbf24"/></marker>
      </defs>`,
    ];

    const hotPackets = [];
    for (const e of edgeMap.values()) {
      const a = pos.get(e.source);
      const b = pos.get(e.target);
      if (!a || !b) continue;
      const isHot = Boolean(
        curPost
        && curPost.agent === e.source
        && ((curPost.mentions || []).includes(e.target) || (curPost.hasAll && st.expandAll))
      );
      const arc = computeQuadraticArc(a, b, cx, cy, 36);
      const sw = Math.min(5, 1.3 + e.count * 0.65);
      const col = isHot ? '#fbbf24' : (e.viaAll ? '#94a3b8' : getBeeHueColor(e.source));
      const dPath = `M ${arc.sx.toFixed(1)} ${arc.sy.toFixed(1)} Q ${arc.mx.toFixed(1)} ${arc.my.toFixed(1)} ${arc.ex.toFixed(1)} ${arc.ey.toFixed(1)}`;
      parts.push(`<path d="${dPath}" fill="none" stroke="${col}" stroke-width="${sw.toFixed(1)}" stroke-opacity="${isHot ? '1' : '0.68'}" ${e.viaAll ? 'stroke-dasharray="5 4"' : ''} marker-end="url(#${isHot ? 'sb-arr-hot' : 'sb-arr'})" class="${isHot ? 'edge-path is-flow' : ''}"/>`);
      if (isHot) {
        hotPackets.push(`<circle r="4.5" fill="#fbbf24" filter="url(#sb-pkt-glow)"><animateMotion dur="0.7s" repeatCount="1" fill="freeze" path="${dPath}"/></circle>`);
      }
    }

    for (const { x, y, m } of pos.values()) {
      const isHot = Boolean(
        curPost
        && (curPost.agent === m.name || (curPost.mentions || []).includes(m.name) || (curPost.hasAll && st.expandAll))
      );
      const col = m.name === 'coordinator' ? '#f59e0b' : getBeeHueColor(m.name);
      const allCnt = !st.expandAll ? (allCountBySender.get(m.name) || 0) : 0;
      const allHot = Boolean(curPost && curPost.agent === m.name && curPost.hasAll && !st.expandAll);
      const allPill = allCnt > 0
        ? `<g transform="translate(14,-30)">
            <rect x="0" y="0" width="48" height="16" rx="8" fill="${allHot ? 'rgba(251,191,36,0.28)' : 'rgba(15,23,42,0.95)'}" stroke="${allHot ? '#fbbf24' : '#f59e0b'}" stroke-width="${allHot ? '1.5' : '1'}"/>
            <text x="24" y="11" text-anchor="middle" fill="#fde68a" font-size="9" font-weight="700">@all ×${allCnt}</text>
          </g>`
        : '';
      parts.push(`<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
        <rect x="-48" y="-20" width="96" height="40" rx="20" fill="${isHot ? 'rgba(245,158,11,0.2)' : 'rgba(15,23,42,0.92)'}" stroke="${isHot ? '#fbbf24' : col}" stroke-width="${isHot ? 2.4 : 1.5}"/>
        <text x="0" y="3" text-anchor="middle" fill="#e2e8f0" font-size="11" font-weight="600">@${escapeHtml(m.name.slice(0, 12))}</text>
        <text x="0" y="15" text-anchor="middle" fill="#94a3b8" font-size="8.5">${escapeHtml(m.state)}</text>
        ${allPill}
      </g>`);
    }

    parts.push(...hotPackets);
    svg.innerHTML = parts.join('');
  }

  async function exportSwarmReplayGif() {
    if (st.exportingGif) return;
    const d = st.detail;
    const allPosts = d?.posts || [];
    if (!d || !allPosts.length) {
      showToast('当前蜂群暂无可导出的通信回放', 'warn');
      return;
    }

    const btn = $('sb-export-gif');
    const prevLabel = btn ? btn.textContent : '导出 GIF';
    st.exportingGif = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = '编码中…';
    }

    try {
      const W = 680;
      const H = 360;
      const cv = document.createElement('canvas');
      cv.width = W;
      cv.height = H;
      const ctx = cv.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas 2D 上下文不可用');

      // Evenly sample up to MAX_GIF_FRAMES (36) posts across allPosts
      const sampleIndices = [];
      if (allPosts.length <= MAX_GIF_FRAMES) {
        for (let i = 0; i < allPosts.length; i++) sampleIndices.push(i);
      } else {
        for (let k = 0; k < MAX_GIF_FRAMES; k++) {
          const idx = Math.min(allPosts.length - 1, Math.round((k * (allPosts.length - 1)) / (MAX_GIF_FRAMES - 1)));
          if (!sampleIndices.length || sampleIndices[sampleIndices.length - 1] !== idx) {
            sampleIndices.push(idx);
          }
        }
      }

      const baseMembers = (d.members || []).filter((m) => {
        if (m.isSystem && !st.expandAll) return false;
        if (st.hideInactive && (m.killed || m.state === 'stopped')) return false;
        return true;
      });
      const members = baseMembers.length ? baseMembers : (d.members || []);

      const cx = W / 2;
      const cy = 176;
      const rx = 228;
      const ry = 92;
      const pos = new Map();
      members.forEach((m, i) => {
        const angle = (i / Math.max(1, members.length)) * Math.PI * 2 - Math.PI / 2;
        pos.set(m.name, { x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry, m });
      });
      const names = members.map((m) => m.name);

      // Deterministic subtle cosmic backdrop stars
      const stars = Array.from({ length: 24 }, (_, i) => ({
        x: ((i * 197 + 43) % (W - 24)) + 12,
        y: ((i * 131 + 59) % (H - 96)) + 48,
        r: (i % 3 === 0) ? 1.4 : 0.9,
        a: 0.18 + (i % 4) * 0.08,
      }));

      const frames = [];
      const baseDelay = Math.max(220, Math.round(520 / (st.speed || 1)));

      for (let step = 0; step < sampleIndices.length; step++) {
        const postIdx = sampleIndices[step];
        const curPost = allPosts[postIdx];
        const slice = allPosts.slice(0, postIdx + 1);

        // 1. Dark cosmic background gradient (#0b1120)
        const bgGrad = ctx.createLinearGradient(0, 0, W, H);
        bgGrad.addColorStop(0, '#0b1120');
        bgGrad.addColorStop(0.55, '#0f172a');
        bgGrad.addColorStop(1, '#111827');
        ctx.fillStyle = bgGrad;
        ctx.fillRect(0, 0, W, H);

        const glow = ctx.createRadialGradient(cx, cy, 18, cx, cy, 260);
        glow.addColorStop(0, 'rgba(56, 189, 248, 0.10)');
        glow.addColorStop(0.6, 'rgba(139, 92, 246, 0.05)');
        glow.addColorStop(1, 'rgba(11, 17, 32, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, H);

        for (const s of stars) {
          ctx.fillStyle = `rgba(226, 232, 240, ${s.a})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
        }

        // 2. Header: swarm title + #seq @agent + progress counter
        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        ctx.fillRect(0, 0, W, 42);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, 42.5);
        ctx.lineTo(W, 42.5);
        ctx.stroke();

        ctx.font = '700 13px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#e2e8f0';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateCanvasText(ctx, d.title || 'Swarm Replay', 330), 18, 21);

        const counterText = `${postIdx + 1}/${allPosts.length}`;
        ctx.font = '600 11px ui-monospace, SFMono-Regular, monospace';
        ctx.fillStyle = '#94a3b8';
        ctx.textAlign = 'right';
        ctx.fillText(counterText, W - 18, 21);

        const counterW = ctx.measureText(counterText).width;
        ctx.font = '700 12px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#fbbf24';
        ctx.fillText(truncateCanvasText(ctx, `#${curPost.seq} @${curPost.agent}`, 210), W - 30 - counterW, 21);

        // 3. Accumulate edges + @all counts up to curPost
        const edgeMap = new Map();
        const allCountBySender = new Map();
        for (const p of slice) {
          const mentions = p.mentions || [];
          for (const tgt of mentions) {
            if (!pos.has(p.agent) || !pos.has(tgt) || p.agent === tgt) continue;
            const k = `${p.agent}->${tgt}`;
            const prev = edgeMap.get(k) || { source: p.agent, target: tgt, count: 0, viaAll: false };
            prev.count += 1;
            edgeMap.set(k, prev);
          }
          if (p.hasAll) {
            allCountBySender.set(p.agent, (allCountBySender.get(p.agent) || 0) + 1);
            if (st.expandAll) {
              for (const tgt of names) {
                if (tgt === p.agent || !pos.has(p.agent) || mentions.includes(tgt)) continue;
                const k = `${p.agent}->${tgt}`;
                const prev = edgeMap.get(k) || { source: p.agent, target: tgt, count: 0, viaAll: true };
                prev.count += 1;
                edgeMap.set(k, prev);
              }
            }
          }
        }

        // Draw curved quadratic mention arcs
        const activeOrbs = [];
        for (const e of edgeMap.values()) {
          const a = pos.get(e.source);
          const b = pos.get(e.target);
          if (!a || !b) continue;
          const isHot = curPost.agent === e.source
            && ((curPost.mentions || []).includes(e.target) || (curPost.hasAll && st.expandAll));
          const arc = computeQuadraticArc(a, b, cx, cy, 42);
          const sw = Math.min(4.5, 1.3 + e.count * 0.55);

          ctx.save();
          if (e.viaAll) ctx.setLineDash([5, 4]);
          if (isHot) {
            ctx.strokeStyle = 'rgba(251, 191, 36, 0.28)';
            ctx.lineWidth = sw + 5;
            ctx.beginPath();
            ctx.moveTo(arc.sx, arc.sy);
            ctx.quadraticCurveTo(arc.mx, arc.my, arc.ex, arc.ey);
            ctx.stroke();
          }
          ctx.strokeStyle = isHot ? '#fbbf24' : (e.viaAll ? 'rgba(148,163,184,0.55)' : getBeeHueColor(e.source));
          ctx.globalAlpha = isHot ? 1 : 0.62;
          ctx.lineWidth = isHot ? Math.max(2.4, sw) : sw;
          ctx.beginPath();
          ctx.moveTo(arc.sx, arc.sy);
          ctx.quadraticCurveTo(arc.mx, arc.my, arc.ex, arc.ey);
          ctx.stroke();
          ctx.setLineDash([]);

          // Arrowhead at (ex, ey)
          const ang = Math.atan2(arc.ey - arc.my, arc.ex - arc.mx);
          const headLen = isHot ? 8 : 6.5;
          ctx.fillStyle = isHot ? '#fbbf24' : '#38bdf8';
          ctx.beginPath();
          ctx.moveTo(arc.ex, arc.ey);
          ctx.lineTo(arc.ex - headLen * Math.cos(ang - 0.42), arc.ey - headLen * Math.sin(ang - 0.42));
          ctx.lineTo(arc.ex - headLen * Math.cos(ang + 0.42), arc.ey - headLen * Math.sin(ang + 0.42));
          ctx.closePath();
          ctx.fill();
          ctx.restore();

          if (isHot) {
            const t = step % 2 === 0 ? 0.55 : 0.68;
            const mt = 1 - t;
            activeOrbs.push({
              x: mt * mt * arc.sx + 2 * mt * t * arc.mx + t * t * arc.ex,
              y: mt * mt * arc.sy + 2 * mt * t * arc.my + t * t * arc.ey,
            });
          }
        }

        // 4. Member pill nodes with 3D pixel bee sprites
        for (const { x, y, m } of pos.values()) {
          const active = curPost.agent === m.name
            || (curPost.mentions || []).includes(m.name)
            || (curPost.hasAll && st.expandAll);
          const col = m.name === 'coordinator' ? '#f59e0b' : getBeeHueColor(m.name);
          const pw = 114;
          const ph = 38;
          const px = x - pw / 2;
          const py = y - ph / 2;

          drawRoundedRectPath(ctx, px, py, pw, ph, 19);
          ctx.fillStyle = active ? 'rgba(245, 158, 11, 0.24)' : 'rgba(15, 23, 42, 0.94)';
          ctx.fill();
          ctx.strokeStyle = active ? '#fbbf24' : col;
          ctx.lineWidth = active ? 2.2 : 1.4;
          ctx.stroke();

          const beeCv = typeof getBeeCanvas === 'function'
            ? getBeeCanvas(m.name, active ? 'working' : m.state, step % 2)
            : null;
          if (beeCv) {
            ctx.save();
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(beeCv, Math.round(px + 8), Math.round(y - 10), 24, 20);
            ctx.restore();
          }

          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.font = '700 10.5px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = '#e2e8f0';
          ctx.fillText(truncateCanvasText(ctx, `@${m.name}`, 72), px + 36, y - 4);
          ctx.font = '500 8.5px system-ui, -apple-system, sans-serif';
          ctx.fillStyle = active ? '#fde68a' : '#94a3b8';
          ctx.fillText(m.state || 'waiting', px + 36, y + 9);

          const allCnt = !st.expandAll ? (allCountBySender.get(m.name) || 0) : 0;
          if (allCnt > 0) {
            const pillW = 46;
            const pillH = 15;
            const bx = x + 12;
            const by = py - 11;
            drawRoundedRectPath(ctx, bx, by, pillW, pillH, 7.5);
            ctx.fillStyle = curPost.agent === m.name && curPost.hasAll ? 'rgba(251,191,36,0.32)' : 'rgba(15,23,42,0.96)';
            ctx.fill();
            ctx.strokeStyle = '#fbbf24';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.textAlign = 'center';
            ctx.font = '700 8.5px system-ui, -apple-system, sans-serif';
            ctx.fillStyle = '#fde68a';
            ctx.fillText(`@all ×${allCnt}`, bx + pillW / 2, by + pillH / 2 + 0.5);
          }
        }

        // Draw mid-flight packet orbs on top so they shine visibly
        for (const orb of activeOrbs) {
          ctx.fillStyle = 'rgba(251, 191, 36, 0.34)';
          ctx.beginPath();
          ctx.arc(orb.x, orb.y, 9.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fbbf24';
          ctx.beginPath();
          ctx.arc(orb.x, orb.y, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#fef3c7';
          ctx.beginPath();
          ctx.arc(orb.x - 1, orb.y - 1, 1.7, 0, Math.PI * 2);
          ctx.fill();
        }

        // 5. Bottom replay progress bar & post excerpt caption
        ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
        ctx.fillRect(0, 300, W, H - 300);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, 300.5);
        ctx.lineTo(W, 300.5);
        ctx.stroke();

        const barX = 18;
        const barY = 310;
        const barW = W - 36;
        const barH = 5;
        drawRoundedRectPath(ctx, barX, barY, barW, barH, 2.5);
        ctx.fillStyle = '#1e293b';
        ctx.fill();

        const fillW = Math.max(8, Math.round((barW * (postIdx + 1)) / allPosts.length));
        const pGrad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
        pGrad.addColorStop(0, '#38bdf8');
        pGrad.addColorStop(1, '#fbbf24');
        drawRoundedRectPath(ctx, barX, barY, fillW, barH, 2.5);
        ctx.fillStyle = pGrad;
        ctx.fill();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = '600 11.5px system-ui, -apple-system, sans-serif';
        ctx.fillStyle = '#cbd5e1';
        const caption = `#${curPost.seq} @${curPost.agent}${curPost.isDone ? ' [DONE]' : ''} · ${curPost.text || ''}`;
        ctx.fillText(truncateCanvasText(ctx, caption, W - 36), 18, 336);

        const imgData = ctx.getImageData(0, 0, W, H);
        const isLast = step === sampleIndices.length - 1;
        frames.push({
          data: imgData.data,
          rgba: imgData.data,
          imageData: imgData,
          width: W,
          height: H,
          delayMs: isLast ? Math.max(1200, Math.round(baseDelay * 2.4)) : baseDelay,
        });
      }

      const encoded = await encodeAnimatedGif({ width: W, height: H, frames });
      const bytes = encoded instanceof Uint8Array ? encoded : (encoded?.bytes || new Uint8Array(encoded));
      const filename = `swarm-${String(d.swarmId || 'board').slice(0, 8)}-replay.gif`;
      triggerGifDownload(bytes, filename);
      const kb = ((bytes?.byteLength || bytes?.length || 0) / 1024).toFixed(1);
      showToast(`已导出回放 GIF：${frames.length} 帧 · ${kb} KB`, 'ok');
    } catch (err) {
      showToast(`导出 GIF 失败：${err?.message || err}`, 'err');
    } finally {
      st.exportingGif = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevLabel;
      }
    }
  }

  function renderBoardPane() {
    const d = st.detail;
    const mByName = new Map((d.members || []).map((m) => [m.name, m]));

    // Multi-channel selector bar above #sb-board-list
    const chBar = ensureChannelBar();
    const channels = Array.isArray(d.channels) ? d.channels : [];
    if (chBar) {
      if (channels.length >= 1) {
        chBar.hidden = false;
        chBar.innerHTML = [
          `<button type="button" class="sb-channel-pill ${!st.activeChannel ? 'is-active' : ''}" data-sb-channel="">全部 <span class="tabular">(${(d.posts || []).length})</span></button>`,
          ...channels.map((ch) => {
            const subs = Array.isArray(ch.subscribers) && ch.subscribers.length
              ? `订阅成员：${ch.subscribers.map((s) => `@${s}`).join(' ')}`
              : '';
            return `<button type="button" class="sb-channel-pill ${st.activeChannel === ch.name ? 'is-active' : ''}" data-sb-channel="${escapeHtml(ch.name)}" title="${escapeHtml(subs)}">#${escapeHtml(ch.name)} <span class="tabular">(${ch.postCount ?? 0})</span></button>`;
          }),
        ].join('');
      } else {
        chBar.hidden = true;
        chBar.innerHTML = '';
      }
    }

    const q = st.filterQuery.trim().toLowerCase();
    const filtered = (d.posts || []).filter((p) => {
      if (st.activeChannel && (p.channel || 'general') !== st.activeChannel) return false;
      if (st.filterFrom && p.agent !== st.filterFrom) return false;
      if (st.filterTo && !(p.mentions || []).includes(st.filterTo) && !p.hasAll) return false;
      if (q && !`${p.agent} #${p.seq} ${p.channel || ''} ${p.text || ''}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const boardEl = $('sb-board-list');
    if (!filtered.length) {
      boardEl.innerHTML = '<div class="domain-label" style="padding:14px;text-align:center;">没有匹配的留言记录</div>';
      st.lastSeenBySwarm.set(d.swarmId, d.headSeq || 0);
      return;
    }

    const prevSeen = st.lastSeenBySwarm.get(d.swarmId) ?? (d.headSeq || 0);
    const hasUnread = (d.headSeq || 0) > prevSeen;

    // 10-minute consecutive sender grouping (same agent + same channel + <= 10 min, never crossing unread boundary)
    const groups = [];
    for (const p of filtered) {
      const ch = p.channel || 'general';
      const lastGrp = groups[groups.length - 1];
      const prevPost = lastGrp ? lastGrp.posts[lastGrp.posts.length - 1] : null;
      const tA = prevPost ? parsePostMs(prevPost.time) : NaN;
      const tB = parsePostMs(p.time);
      const crossesUnread = Boolean(hasUnread && prevPost && prevPost.seq <= prevSeen && p.seq > prevSeen);
      const canMerge = Boolean(
        prevPost
        && !crossesUnread
        && prevPost.agent === p.agent
        && lastGrp.channel === ch
        && Number.isFinite(tA)
        && Number.isFinite(tB)
        && Math.abs(tA - tB) <= GROUP_WINDOW_MS
      );
      if (canMerge) {
        lastGrp.posts.push(p);
      } else {
        groups.push({ agent: p.agent, channel: ch, posts: [p] });
      }
    }

    const showChannelChip = channels.length > 1;
    let unreadInserted = false;
    const htmlParts = [];

    for (const grp of groups) {
      const first = grp.posts[0];
      if (hasUnread && !unreadInserted && first.seq > prevSeen) {
        unreadInserted = true;
        htmlParts.push('<div class="sb-unread-divider"><span>NEW · 以下为新消息</span></div>');
      }
      const member = mByName.get(grp.agent);
      const itemsHtml = grp.posts.map((p, idx) => {
        const mentionsHtml = (p.mentions || []).map((mn) => `<span class="kw-chip">@${escapeHtml(mn)}</span>`).join('');
        const chMentionsHtml = (p.channelMentions || []).map((cm) => `<button type="button" class="kw-chip" data-sb-channel="${escapeHtml(cm)}">#${escapeHtml(cm)}</button>`).join('');
        const stripHtml = mentionsHtml || chMentionsHtml ? `<div class="kw-strip">${mentionsHtml}${chMentionsHtml}</div>` : '';
        const flashCls = st.highlightSeq === p.seq ? ' is-seq-flash' : '';
        return `
          <div id="sb-post-${p.seq}" class="sb-post-item ${idx === 0 ? 'is-lead' : 'is-followup'}${flashCls}" data-seq="${p.seq}">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:3px;">
              <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                <span class="kw-chip tabular">#${p.seq}</span>
                ${p.isDone ? '<span class="kw-chip" style="color:#6ee7b7">DONE</span>' : ''}
                ${p.hasAll ? '<span class="kw-chip" style="color:#fde68a">@all</span>' : ''}
                ${p.isControl ? '<span class="kw-chip" style="color:#94a3b8">control</span>' : ''}
              </div>
              <span class="domain-label tabular" title="${escapeHtml(p.time || '')}">${escapeHtml(formatTime(p.time))}</span>
            </div>
            <div class="sb-post-body">${formatPostBodyHtml(p.text)}</div>
            ${stripHtml}
          </div>
        `;
      }).join('');

      htmlParts.push(`
        <div class="sb-post-card sb-post-group">
          <div class="sb-post-head">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${renderBeeBadgeHtml(grp.agent, member?.state || 'waiting', 20, member?.trouble)}
              <strong>@${escapeHtml(grp.agent)}</strong>
              ${showChannelChip ? `<span class="kw-chip" style="color:#7dd3fc;">#${escapeHtml(grp.channel)}</span>` : ''}
              ${grp.posts.length > 1 ? `<span class="domain-label tabular">${grp.posts.length} 条连续消息</span>` : ''}
            </div>
            <span class="domain-label tabular" title="${escapeHtml(first.time || '')}">${escapeHtml(formatTime(first.time))}</span>
          </div>
          <div class="sb-post-group-items">${itemsHtml}</div>
        </div>
      `);
    }

    boardEl.innerHTML = htmlParts.join('');
    st.lastSeenBySwarm.set(d.swarmId, d.headSeq || 0);
  }

  function jumpToBoardSeq(seq) {
    const targetSeq = Number(seq);
    if (!Number.isFinite(targetSeq) || targetSeq <= 0 || !st.detail) return;
    st.highlightSeq = targetSeq;
    if (st.tab !== 'board') {
      setTab('board');
    }
    let el = document.getElementById(`sb-post-${targetSeq}`);
    if (!el) {
      st.activeChannel = '';
      st.filterQuery = '';
      st.filterFrom = '';
      st.filterTo = '';
      if ($('sb-search')) $('sb-search').value = '';
      if ($('sb-filter-from')) $('sb-filter-from').value = '';
      if ($('sb-filter-to')) $('sb-filter-to').value = '';
      renderBoardPane();
      el = document.getElementById(`sb-post-${targetSeq}`);
    }
    if (!el) {
      showToast(`未找到 #${targetSeq} 留言`, 'warn');
      st.highlightSeq = 0;
      return;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('is-seq-flash');
    void el.offsetWidth;
    el.classList.add('is-seq-flash');
    setTimeout(() => {
      el.classList.remove('is-seq-flash');
      if (st.highlightSeq === targetSeq) st.highlightSeq = 0;
    }, 1800);
  }

  function renderMemberRowHtml(m) {
    const stateCol = m.state === 'working' ? '#6ee7b7' : (m.killed || m.state === 'killed' ? '#94a3b8' : '#7dd3fc');
    const channelsHtml = Array.isArray(m.channels) && m.channels.length
      ? `<div class="kw-strip" style="margin-top:4px;">${m.channels.map((ch) => `<button type="button" class="kw-chip" data-sb-jump-channel="${escapeHtml(ch)}">#${escapeHtml(ch)}</button>`).join('')}</div>`
      : '';
    const stepsText = typeof m.steps === 'number' ? `${m.steps} 步 · ` : '';
    const wakeText = m.wakeMode ? ` · ${m.wakeMode}` : '';
    const nameStyle = m.killed ? 'text-decoration:line-through;color:var(--s-text-subtle);' : '';
    return `
      <div class="sb-member-row">
        <div style="display:flex;align-items:flex-start;gap:10px;min-width:0;flex:1;">
          ${renderBeeBadgeHtml(m.name, m.state, 28, m.trouble)}
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <strong style="${nameStyle}">@${escapeHtml(m.name)}</strong>
              <span class="kw-chip">${escapeHtml(m.role)}</span>
              <span class="kw-chip" style="color:${stateCol};">${escapeHtml(m.state)}</span>
              ${renderTroubleChip(m.trouble)}
            </div>
            <div style="font-size:11px;color:var(--s-text-subtle);font-family:var(--s-mono);margin-top:2px;">
              ${escapeHtml(m.model || 'default')}${escapeHtml(wakeText)} · ${stepsText}未读 ${m.unread ?? 0}
            </div>
            ${renderShimmerActivity(m)}
            ${channelsHtml}
          </div>
        </div>
        ${m.conversationId ? `<button type="button" class="mini-btn" data-sb-jump-conv="${escapeHtml(m.conversationId)}">看对话流</button>` : ''}
      </div>
    `;
  }

  function renderMembersPane() {
    const d = st.detail;
    const all = d.members || [];
    const rank = (m) => (m.state === 'working' ? 0 : 1) * 10 + (m.name === 'coordinator' ? 0 : 1);
    const activeMembers = all.filter((m) => !m.killed).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const killedMembers = all.filter((m) => m.killed).sort((a, b) => a.name.localeCompare(b.name));

    const parts = [];
    if (activeMembers.length) {
      parts.push(...activeMembers.map(renderMemberRowHtml));
    } else if (!killedMembers.length) {
      parts.push('<div class="domain-label" style="padding:14px;text-align:center;">暂无成员记录</div>');
    }

    if (killedMembers.length) {
      parts.push(`
        <button type="button" class="sb-killed-toggle" data-sb-toggle-killed="1">
          ${st.showKilled ? `隐藏已收工成员 (${killedMembers.length})` : `显示已收工成员 (${killedMembers.length})`}
        </button>
      `);
      if (st.showKilled) {
        parts.push(...killedMembers.map(renderMemberRowHtml));
      }
    }

    $('sb-members-list').innerHTML = parts.join('');
  }

  function togglePlay() {
    if (!st.detail?.posts?.length) return;
    if (st.playing) {
      stopPlay();
      return;
    }
    const max = st.detail.posts.length;
    if (st.replayIdx === null || st.replayIdx >= max) st.replayIdx = 0;
    st.playing = true;
    $('sb-play').textContent = '⏸';
    $('sb-live-btn').classList.remove('is-on');
    const stepMs = Math.max(220, Math.round(900 / st.speed));
    st.playTimer = setInterval(() => {
      st.replayIdx = Math.min(max, (st.replayIdx || 0) + 1);
      $('sb-slider').value = String(st.replayIdx);
      renderGraphPane();
      if (st.replayIdx >= max) stopPlay();
    }, stepMs);
  }

  function bindEvents() {
    ensureAttentionStrip();
    ensureChannelBar();
    const gifBtn = ensureExportGifButton();

    $('sb-select').addEventListener('change', (e) => loadSwarm(e.target.value));
    document.querySelectorAll('#dlg-swarm-board .insp-tab').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.sbTab)));
    document.querySelectorAll('[data-sb-gview]').forEach((b) => b.addEventListener('click', () => { st.gview = b.dataset.sbGview; renderGraphPane(); }));
    $('sb-hide-inactive').addEventListener('change', (e) => { st.hideInactive = e.target.checked; renderGraphPane(); });
    $('sb-expand-all').addEventListener('change', (e) => { st.expandAll = e.target.checked; renderGraphPane(); });
    $('sb-start').addEventListener('click', () => { stopPlay(); st.replayIdx = 0; $('sb-slider').value = '0'; $('sb-live-btn').classList.remove('is-on'); renderGraphPane(); });
    $('sb-back').addEventListener('click', () => { stopPlay(); const max = st.detail?.posts?.length || 0; st.replayIdx = Math.max(0, (st.replayIdx === null ? max : st.replayIdx) - 1); $('sb-slider').value = String(st.replayIdx); $('sb-live-btn').classList.remove('is-on'); renderGraphPane(); });
    $('sb-fwd').addEventListener('click', () => { stopPlay(); const max = st.detail?.posts?.length || 0; st.replayIdx = Math.min(max, (st.replayIdx === null ? max : st.replayIdx) + 1); $('sb-slider').value = String(st.replayIdx); $('sb-live-btn').classList.remove('is-on'); renderGraphPane(); });
    $('sb-play').addEventListener('click', togglePlay);
    $('sb-slider').addEventListener('input', (e) => { stopPlay(); st.replayIdx = Number(e.target.value); $('sb-live-btn').classList.remove('is-on'); renderGraphPane(); });
    $('sb-speed').addEventListener('change', (e) => { st.speed = Number(e.target.value) || 1; if (st.playing) { stopPlay(); togglePlay(); } });
    $('sb-live-btn').addEventListener('click', () => { stopPlay(); st.replayIdx = null; $('sb-slider').value = String(st.detail?.posts?.length || 0); $('sb-live-btn').classList.add('is-on'); renderGraphPane(); });
    if (gifBtn) gifBtn.addEventListener('click', exportSwarmReplayGif);

    $('sb-search').addEventListener('input', (e) => { st.filterQuery = e.target.value; renderBoardPane(); });
    $('sb-filter-from').addEventListener('change', (e) => { st.filterFrom = e.target.value; renderBoardPane(); });
    $('sb-filter-to').addEventListener('change', (e) => { st.filterTo = e.target.value; renderBoardPane(); });

    const dlg = $('dlg-swarm-board');
    dlg.addEventListener('click', (e) => {
      const seqBtn = e.target.closest('[data-jump-seq]');
      if (seqBtn) {
        jumpToBoardSeq(seqBtn.dataset.jumpSeq);
        return;
      }
      const chBtn = e.target.closest('[data-sb-channel]');
      if (chBtn) {
        st.activeChannel = chBtn.dataset.sbChannel || '';
        renderBoardPane();
        return;
      }
      const jumpChBtn = e.target.closest('[data-sb-jump-channel]');
      if (jumpChBtn) {
        st.activeChannel = jumpChBtn.dataset.sbJumpChannel || '';
        setTab('board');
        return;
      }
      const toggleKilledBtn = e.target.closest('[data-sb-toggle-killed]');
      if (toggleKilledBtn) {
        st.showKilled = !st.showKilled;
        renderMembersPane();
        return;
      }
      const convBtn = e.target.closest('[data-sb-jump-conv]');
      if (convBtn) {
        dlg.close();
        onJumpConversation(convBtn.dataset.sbJumpConv);
        return;
      }
      const attnBtn = e.target.closest('[data-attn-idx]');
      if (attnBtn) {
        const convId = attnBtn.dataset.attnConv;
        const seq = attnBtn.dataset.attnSeq;
        const member = attnBtn.dataset.attnMember;
        if (convId) {
          dlg.close();
          onJumpConversation(convId);
        } else if (seq) {
          jumpToBoardSeq(seq);
        } else if (member) {
          st.filterFrom = member;
          if ($('sb-filter-from')) $('sb-filter-from').value = member;
          setTab('board');
        }
      }
    });

    dlg.addEventListener('close', () => {
      stopPlay();
      stopPolling();
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && dlg.open && st.replayIdx === null && st.currentId) {
        loadSwarm(st.currentId, { silent: true });
      }
    });
  }

  bindEvents();

  return {
    setSwarms(swarms) {
      st.swarms = Array.isArray(swarms) ? swarms : [];
    },
    async open(swarmId) {
      if (!st.swarms.length) {
        showToast('未检测到本地原生 /swarm 记录', 'warn');
        return;
      }
      const sel = $('sb-select');
      sel.innerHTML = st.swarms.map((s) => `<option value="${escapeHtml(s.swarmId)}">${escapeHtml(s.title)} (${s.memberCount}员 · ${s.postCount}帖)</option>`).join('');
      const target = (swarmId && st.swarms.some((s) => s.swarmId === swarmId)) ? swarmId : st.swarms[0].swarmId;
      sel.value = target;
      $('dlg-swarm-board').showModal();
      posTabIndicator();
      await loadSwarm(target);
      startPolling();
    },
  };
}
