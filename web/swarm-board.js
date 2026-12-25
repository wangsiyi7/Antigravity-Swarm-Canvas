// Official Antigravity Swarm Board Inspector Module
// Renders Overview (Goal + Threads), Dual Graph Replay (Hive + Mentions), Board Feed, and Members Roster.
import { renderBeeBadgeHtml, getBeeHueColor } from './bee-sprites.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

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
  };

  function stopPlay() {
    if (st.playTimer) {
      clearInterval(st.playTimer);
      st.playTimer = null;
    }
    st.playing = false;
    const btn = $('sb-play');
    if (btn) btn.textContent = '▶';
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

  async function loadSwarm(swarmId) {
    stopPlay();
    st.currentId = swarmId;
    st.replayIdx = null;
    $('sb-body-overview').innerHTML = '<div class="insp-section"><div class="skel-line"></div><div class="skel-line is-short"></div></div>';
    try {
      const res = await app.callServerTool({ name: 'app_get_swarm_detail', arguments: { swarmId } });
      const det = res?.structuredContent;
      if (!det?.ok) {
        $('sb-body-overview').innerHTML = `<div class="insp-section">${escapeHtml(det?.error || '读取失败')}</div>`;
        return;
      }
      st.detail = det;
      $('sb-meta').textContent = `${det.counts.memberCount} 成员 · ${det.counts.postCount} 帖 · #${det.headSeq}`;
      // Update filter dropdowns
      const opts = '<option value="">全部</option>' + det.members.map((m) => `<option value="${escapeHtml(m.name)}">@${escapeHtml(m.name)}</option>`).join('');
      $('sb-filter-from').innerHTML = opts;
      $('sb-filter-to').innerHTML = opts;
      // Slider setup
      const slider = $('sb-slider');
      slider.max = String(det.posts.length);
      slider.value = String(det.posts.length);
      $('sb-live-btn').classList.add('is-on');
      renderCurrentPane();
    } catch (err) {
      showToast(`读取蜂群失败：${err?.message || err}`, 'err');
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
    const g = d.plan?.goal || { title: d.title, line: '原生消息板驱动的协作蜂群' };
    const mByName = new Map(d.members.map((m) => [m.name, m]));
    const threads = d.plan?.threads || [];

    const threadsHtml = threads.length
      ? threads.map((th) => {
        const bees = (th.tasks || []).map((name) => {
          const m = mByName.get(name);
          const mState = m?.state || 'waiting';
          const desc = d.plan?.tasks?.[name] || '';
          return `
            <div class="sb-thread-bee">
              ${renderBeeBadgeHtml(name, mState, 24)}
              <div style="min-width:0;flex:1;">
                <div style="font-size:12px;font-weight:600;">@${escapeHtml(name)} <span class="kw-chip">${escapeHtml(mState)}</span></div>
                ${desc ? `<div style="font-size:11px;color:var(--s-text-subtle);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(desc)}</div>` : ''}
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
          <h4 class="insp-sec-title">成员协作阵列（无 plan.json 分组）</h4>
          <div class="sb-hive-grid">${d.members.map((m) => `
            <div class="sb-bee-tile">
              ${renderBeeBadgeHtml(m.name, m.state, 28)}
              <strong>@${escapeHtml(m.name)}</strong>
              <span class="kw-chip">${escapeHtml(m.state)}</span>
            </div>
          `).join('')}</div>
        </div>`;

    $('sb-body-overview').innerHTML = `
      <div class="insp-section sb-goal-card">
        <div style="display:flex;align-items:center;gap:10px;">
          ${renderBeeBadgeHtml('coordinator', d.counts.workingCount > 0 ? 'working' : 'waiting', 34)}
          <div>
            <div class="inspector-kicker">SWARM GOAL</div>
            <h4 style="margin:2px 0;font-size:15px;">${escapeHtml(g.title)}</h4>
            <div style="font-size:12px;color:var(--s-text-muted);">${escapeHtml(g.line || '')}</div>
          </div>
        </div>
      </div>
      <div class="kpi-grid tabular">
        <div class="kpi-card"><div class="kpi-val" style="color:#34d399">${d.counts.workingCount}</div><div class="kpi-lbl">工作中</div></div>
        <div class="kpi-card"><div class="kpi-val" style="color:#38bdf8">${d.counts.waitingCount}</div><div class="kpi-lbl">待命中</div></div>
        <div class="kpi-card"><div class="kpi-val" style="color:#94a3b8">${d.counts.killedCount}</div><div class="kpi-lbl">已收工</div></div>
        <div class="kpi-card"><div class="kpi-val">${d.counts.postCount}</div><div class="kpi-lbl">消息板帖数</div></div>
      </div>
      <div class="sb-threads-grid">${threadsHtml}</div>
    `;
  }

  function getActiveReplaySlice() {
    const all = st.detail?.posts || [];
    if (st.replayIdx === null) return { slice: all, curPost: null };
    const idx = Math.max(0, Math.min(all.length, st.replayIdx));
    return { slice: all.slice(0, idx), curPost: idx > 0 ? all[idx - 1] : null };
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

    const visibleMembers = d.members.filter((m) => {
      if (m.isSystem && !st.expandAll) return false;
      if (st.hideInactive && (m.killed || m.state === 'stopped')) return false;
      return true;
    });

    if (isHive) {
      const mByName = new Map(visibleMembers.map((m) => [m.name, m]));
      const threads = d.plan?.threads?.length ? d.plan.threads : [{ id: 'all', title: '全部蜂群成员', goal: '当前无 plan.json 分组', tasks: visibleMembers.map((m) => m.name) }];
      const activeNames = new Set(curPost ? [curPost.agent, ...curPost.mentions] : []);

      $('sb-hive-view').innerHTML = threads.map((th) => {
        const tiles = (th.tasks || []).map((nm) => {
          const m = mByName.get(nm);
          if (!m) return '';
          const postsFrom = slice.filter((p) => p.agent === nm).length;
          const hot = activeNames.has(nm);
          return `
            <div class="sb-hex-cell ${hot ? 'is-firing' : ''} ${m.state === 'killed' ? 'is-dim' : ''}" style="--bee-col:${getBeeHueColor(nm)}">
              ${renderBeeBadgeHtml(nm, curPost ? (hot ? 'working' : 'waiting') : m.state, 30)}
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
    const names = members.map((m) => m.name);
    for (const p of posts) {
      for (const tgt of p.mentions) {
        if (!pos.has(p.agent) || !pos.has(tgt) || p.agent === tgt) continue;
        const k = `${p.agent}->${tgt}`;
        const prev = edgeMap.get(k) || { source: p.agent, target: tgt, count: 0, viaAll: false };
        prev.count += 1;
        edgeMap.set(k, prev);
      }
      if (p.hasAll && st.expandAll) {
        for (const tgt of names) {
          if (tgt === p.agent || !pos.has(p.agent) || p.mentions.includes(tgt)) continue;
          const k = `${p.agent}->${tgt}`;
          const prev = edgeMap.get(k) || { source: p.agent, target: tgt, count: 0, viaAll: true };
          prev.count += 1;
          edgeMap.set(k, prev);
        }
      }
    }

    const parts = [
      `<defs><marker id="sb-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0 1.5L9 5L0 8.5z" fill="#38bdf8"/></marker><marker id="sb-arr-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 1.5L9 5L0 8.5z" fill="#fbbf24"/></marker></defs>`,
    ];

    for (const e of edgeMap.values()) {
      const a = pos.get(e.source);
      const b = pos.get(e.target);
      if (!a || !b) continue;
      const isHot = curPost && curPost.agent === e.source && (curPost.mentions.includes(e.target) || (curPost.hasAll && st.expandAll));
      const mx = (a.x + b.x) / 2 + (cy - (a.y + b.y) / 2) * 0.16;
      const my = (a.y + b.y) / 2 + ((a.x + b.x) / 2 - cx) * 0.1;
      const sw = Math.min(5, 1.3 + e.count * 0.65);
      const col = isHot ? '#fbbf24' : (e.viaAll ? '#94a3b8' : getBeeHueColor(e.source));
      const d = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
      parts.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="${sw.toFixed(1)}" stroke-opacity="${isHot ? '1' : '0.68'}" ${e.viaAll ? 'stroke-dasharray="5 4"' : ''} marker-end="url(#${isHot ? 'sb-arr-hot' : 'sb-arr'})" class="${isHot ? 'edge-path is-flow' : ''}"/>`);
    }

    for (const { x, y, m } of pos.values()) {
      const isHot = curPost && (curPost.agent === m.name || curPost.mentions.includes(m.name));
      const col = m.name === 'coordinator' ? '#f59e0b' : getBeeHueColor(m.name);
      parts.push(`<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})">
        <rect x="-48" y="-20" width="96" height="40" rx="20" fill="${isHot ? 'rgba(245,158,11,0.2)' : 'rgba(15,23,42,0.92)'}" stroke="${isHot ? '#fbbf24' : col}" stroke-width="${isHot ? 2.4 : 1.5}"/>
        <text x="0" y="3" text-anchor="middle" fill="#e2e8f0" font-size="11" font-weight="600">@${escapeHtml(m.name.slice(0, 12))}</text>
        <text x="0" y="15" text-anchor="middle" fill="#94a3b8" font-size="8.5">${escapeHtml(m.state)}</text>
      </g>`);
    }
    svg.innerHTML = parts.join('');
  }

  function renderBoardPane() {
    const d = st.detail;
    const q = st.filterQuery.trim().toLowerCase();
    const list = d.posts.filter((p) => {
      if (st.filterFrom && p.agent !== st.filterFrom) return false;
      if (st.filterTo && !p.mentions.includes(st.filterTo) && !p.hasAll) return false;
      if (q && !`${p.agent} ${p.text}`.toLowerCase().includes(q)) return false;
      return true;
    }).reverse();

    $('sb-board-list').innerHTML = list.length
      ? list.map((p) => `
        <div class="sb-post-card">
          <div class="sb-post-head">
            <div style="display:flex;align-items:center;gap:6px;">
              ${renderBeeBadgeHtml(p.agent, 'waiting', 20)}
              <strong>@${escapeHtml(p.agent)}</strong>
              <span class="kw-chip tabular">#${p.seq}</span>
              ${p.isDone ? '<span class="kw-chip" style="color:#6ee7b7">DONE</span>' : ''}
              ${p.hasAll ? '<span class="kw-chip" style="color:#fde68a">@all</span>' : ''}
            </div>
            <span class="domain-label tabular">${escapeHtml(formatTime(p.time))}</span>
          </div>
          <div class="sb-post-body">${escapeHtml(p.text)}</div>
          ${p.mentions.length ? `<div class="kw-strip">${p.mentions.map((mn) => `<span class="kw-chip">@${escapeHtml(mn)}</span>`).join('')}</div>` : ''}
        </div>
      `).join('')
      : '<div class="domain-label" style="padding:14px;text-align:center;">没有匹配的留言记录</div>';
  }

  function renderMembersPane() {
    const d = st.detail;
    $('sb-members-list').innerHTML = d.members.map((m) => `
      <div class="sb-member-row">
        <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
          ${renderBeeBadgeHtml(m.name, m.state, 28)}
          <div style="min-width:0;">
            <div style="display:flex;align-items:center;gap:6px;">
              <strong>@${escapeHtml(m.name)}</strong>
              <span class="kw-chip">${escapeHtml(m.role)}</span>
              <span class="kw-chip" style="color:${m.state === 'working' ? '#6ee7b7' : (m.state === 'killed' ? '#94a3b8' : '#7dd3fc')}">${escapeHtml(m.state)}</span>
            </div>
            <div style="font-size:11px;color:var(--s-text-subtle);font-family:var(--s-mono);">${escapeHtml(m.model || 'default')} · 未读 ${m.unread}</div>
          </div>
        </div>
        ${m.conversationId ? `<button type="button" class="mini-btn" data-sb-jump-conv="${escapeHtml(m.conversationId)}">看对话流</button>` : ''}
      </div>
    `).join('');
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

    $('sb-search').addEventListener('input', (e) => { st.filterQuery = e.target.value; renderBoardPane(); });
    $('sb-filter-from').addEventListener('change', (e) => { st.filterFrom = e.target.value; renderBoardPane(); });
    $('sb-filter-to').addEventListener('change', (e) => { st.filterTo = e.target.value; renderBoardPane(); });
    $('sb-members-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-sb-jump-conv]');
      if (!b) return;
      $('dlg-swarm-board').close();
      onJumpConversation(b.dataset.sbJumpConv);
    });
    $('dlg-swarm-board').addEventListener('close', stopPlay);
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
    },
  };
}
