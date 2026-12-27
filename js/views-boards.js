// MPMG MUSIC Creative Calendar v1 — js/views-boards.js
import { $, ROLE_LABELS, TEAM_META, state } from './firebase-state.js?v=7';
import {
  canConfirmCreativeTask,
  canEditCreativeBoard,
  canViewAllCreativeTeamTasks,
  canManageCreativeTeam,
  copyTextToClipboard,
  esc,
  formatShortDate,
  formatShortTimestamp,
  getCategoryTheme,
  getCreativeMembers,
  getDdayDiff,
  getEffectiveUser,
  getMainScrollEl,
  getMemberCreativeFlags,
  getNextTaskStatus,
  getStatusMeta,
  getTodayKstStr,
  getWeekDates,
  isAdminRole,
  showToast,
} from './utils.js?v=7';
import {
  ensureRoadmapYearInitialized,
  saveCreativeConfigPatch,
  saveCreativeProject,
  saveCreativeRequest,
  saveCreativeTask,
  CREATIVE_APPS_SCRIPT_TEMPLATE,
  commitParsedSheetImport,
  ensureCreativeTasksCoverDate,
  importRealDesignSheetData,
  parseCreativeSheetTsv,
  runLiveCreativeSheetSync,
} from './data-sync.js?v=7';
import {
  getCreativeBriefingData,
  getCreativeLeadEmails,
  getEmailByStaffName,
  sendCreativeInAppNotif,
} from './notifications.js?v=7';
import {
  closeModal,
  openModal,
  openQuickDayModal,
  openRequestModal,
  openTaskModal,
  showAppConfirm,
} from './modals.js?v=7';

// =========================================================
// 탭 2: 내 작업 · 마감 관리
// =========================================================
function scrollMyTasksToToday({ behavior = 'smooth', highlight = true, notifyEmpty = true } = {}) {
  const mainEl = getMainScrollEl();
  const bodyEl = $('myTasksBody');
  if (!mainEl || !bodyEl) return false;

  const todayBlock = bodyEl.querySelector('.my-task-group-block[data-my-group="today"]');
  const urgentBlock = bodyEl.querySelector('.my-task-group-block[data-my-group="urgent"]');
  const targetBlock = todayBlock || urgentBlock || bodyEl.querySelector('.my-task-group-block');

  if (targetBlock) {
    const stickyHead = document.querySelector('#tab-mytasks .tab-sticky-head');
    const stickyH = stickyHead ? Math.round(stickyHead.getBoundingClientRect().height) : 0;
    const mainTop = mainEl.getBoundingClientRect().top;
    const targetTop = targetBlock.getBoundingClientRect().top;
    const nextScroll = Math.max(0, mainEl.scrollTop + (targetTop - mainTop) - stickyH - 8);
    try {
      mainEl.scrollTo({ top: nextScroll, behavior });
    } catch (_) {
      mainEl.scrollTop = nextScroll;
    }
    if (highlight) {
      targetBlock.classList.remove('is-jump-flash');
      void targetBlock.offsetWidth;
      targetBlock.classList.add('is-jump-flash');
      setTimeout(() => targetBlock.classList.remove('is-jump-flash'), 1200);
    }
    if (notifyEmpty && !todayBlock) {
      showToast('오늘 배정된 작업이 없어 가장 가까운 마감 목록으로 이동했습니다.');
    }
    return Boolean(todayBlock);
  }

  try { mainEl.scrollTo({ top: 0, behavior }); } catch (_) { mainEl.scrollTop = 0; }
  if (notifyEmpty) showToast('오늘 배정된 작업이 없습니다.');
  return false;
}

function getScopedOpenTasksForMyTab(user) {
  const canAll = canViewAllCreativeTeamTasks(user);
  const flags = getMemberCreativeFlags(user);
  const hasOwnCreativePart = flags.isDesign || flags.isVideo || flags.isCreativeLead;
  const effectiveScope = !canAll
    ? 'mine'
    : (!hasOwnCreativePart ? 'all' : (state.myTasksScope === 'mine' ? 'mine' : 'all'));

  const allOpen = (state.tasks || []).filter((t) => t && t.status !== 'done');
  let baseList = effectiveScope === 'all'
    ? allOpen.slice()
    : allOpen.filter((t) => t.assignee === user.name);

  if (effectiveScope === 'all') {
    if (state.myTasksPart !== 'all') {
      baseList = baseList.filter((t) => (t.part || 'design') === state.myTasksPart);
    }
    if (state.myTasksMember) {
      baseList = baseList.filter((t) => t.assignee === state.myTasksMember);
    }
  }

  let filtered = baseList.slice();
  if (state.myTasksStatusFilter === 'confirm') {
    filtered = filtered.filter((t) => t.status === 'confirm' || t.status === 'revision');
  } else if (state.myTasksStatusFilter === 'urgent') {
    filtered = filtered.filter((t) => {
      const ref = t.dueDate || (t.isDeadline ? t.date : '');
      const d = getDdayDiff(ref);
      return d !== null && d <= 3;
    });
  }

  filtered.sort((a, b) => String(a.dueDate || a.date).localeCompare(String(b.dueDate || b.date)));
  return { canAll, hasOwnCreativePart, effectiveScope, baseList, filtered, allOpen };
}

export function renderMyTasksTab() {
  const user = getEffectiveUser();
  if (!user) return;
  const today = getTodayKstStr();
  const weekEnd = getWeekDates(today)[6];
  const { canAll, hasOwnCreativePart, effectiveScope, baseList, filtered, allOpen } = getScopedOpenTasksForMyTab(user);

  const teamInfo = TEAM_META[user.team || 'none'] || null;
  const teamBadgeHtml = teamInfo
    ? `<span class="uc-team ${teamInfo.cls}">${esc(teamInfo.label)}</span>`
    : '';

  if (effectiveScope === 'all') {
    const scopeTitle = state.myTasksMember
      ? `${state.myTasksMember} 님 작업 · 마감`
      : state.myTasksPart === 'design'
        ? '디자인 파트 전체 작업'
        : state.myTasksPart === 'video'
          ? '영상 파트 전체 작업'
          : '크리에이티브 팀 전체 작업';
    $('myTasksTitle').innerHTML = `${teamBadgeHtml}<span>${esc(scopeTitle)}</span>`;
  } else {
    $('myTasksTitle').innerHTML = `${teamBadgeHtml}<span>${esc(user.name)} 님 작업 · 마감</span>`;
  }
  $('myTasksCountBadge').textContent = `진행 ${filtered.length}건`;

  const todayTasks = filtered.filter((t) => t.date === today || t.dueDate === today);
  const weekDeadlines = filtered.filter((t) => {
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    return ref && ref <= weekEnd;
  });
  const overdueCount = filtered.filter((t) => {
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    return ref && ref < today;
  }).length;
  const confirmCount = filtered.filter((t) => t.status === 'confirm' || t.status === 'revision').length;
  const openReqCount = (state.requests || []).filter((r) => r.status === 'open').length;

  const statDetail = overdueCount > 0
    ? `지연 ${overdueCount} · 컨펌 ${confirmCount}`
    : `컨펌 ${confirmCount} · 요청 ${openReqCount}`;

  $('myTasksSummaryStrip').innerHTML = `
    <button type="button" class="my-today-action-btn ${todayTasks.length > 0 ? 'has-items' : ''}" data-my-jump-today="1" title="오늘 할 일 위치로 바로 이동">
      <span class="my-today-btn-label">오늘 할 일</span>
      <span class="my-today-btn-count">${todayTasks.length}건</span>
      <span class="my-today-btn-arrow" aria-hidden="true">↓</span>
    </button>
    <div class="my-month-stat-bar" aria-label="이번주 마감 및 현황 요약">
      <span class="my-month-stat-total">이번주 마감 <strong>${weekDeadlines.length}건</strong></span>
      <span class="my-month-stat-sep" aria-hidden="true"></span>
      <span class="my-month-stat-detail">${esc(statDetail)}</span>
    </div>
  `;

  // [v3.8] 크리에이티브 LEADER + 관리자(총괄·부관리자) 전용 팀원 전체 모아보기 필터 바
  const teamCtrlEl = $('myTasksTeamControls');
  if (teamCtrlEl) {
    if (!canAll) {
      teamCtrlEl.classList.add('hidden');
      teamCtrlEl.innerHTML = '';
    } else {
      teamCtrlEl.classList.remove('hidden');
      const scopeSegHtml = hasOwnCreativePart
        ? `
          <div class="seg-group" role="tablist" aria-label="작업 범위">
            <button type="button" class="seg-btn ${effectiveScope === 'all' ? 'active' : ''}" data-mt-scope="all">전체 팀원</button>
            <button type="button" class="seg-btn ${effectiveScope === 'mine' ? 'active' : ''}" data-mt-scope="mine">내 작업만</button>
          </div>
        `
        : '';

      const partSegHtml = effectiveScope === 'all'
        ? `
          <div class="seg-group" role="tablist" aria-label="파트 필터">
            <button type="button" class="seg-btn ${state.myTasksPart === 'all' ? 'active' : ''}" data-mt-part="all">전체</button>
            <button type="button" class="seg-btn ${state.myTasksPart === 'design' ? 'active' : ''}" data-mt-part="design">디자인</button>
            <button type="button" class="seg-btn ${state.myTasksPart === 'video' ? 'active' : ''}" data-mt-part="video">영상</button>
          </div>
        `
        : '';

      const statusChipsHtml = `
        <button type="button" class="chip ${state.myTasksStatusFilter === 'all' ? 'active' : ''}" data-mt-status="all">전체 ${baseList.length}</button>
        <button type="button" class="chip warn ${state.myTasksStatusFilter === 'confirm' ? 'active' : ''}" data-mt-status="confirm">컨펌·수정 ${baseList.filter((t) => t.status === 'confirm' || t.status === 'revision').length}</button>
        <button type="button" class="chip danger ${state.myTasksStatusFilter === 'urgent' ? 'active' : ''}" data-mt-status="urgent">마감 임박 ${baseList.filter((t) => { const d = getDdayDiff(t.dueDate || (t.isDeadline ? t.date : '')); return d !== null && d <= 3; }).length}</button>
      `;

      let memberRowHtml = '';
      if (effectiveScope === 'all') {
        const partScopedOpen = state.myTasksPart === 'all'
          ? allOpen
          : allOpen.filter((t) => (t.part || 'design') === state.myTasksPart);
        const countByName = new Map();
        for (const t of partScopedOpen) {
          if (!t.assignee) continue;
          countByName.set(t.assignee, (countByName.get(t.assignee) || 0) + 1);
        }
        const creativeMemberNames = getCreativeMembers()
          .filter((m) => state.myTasksPart === 'all' || (state.myTasksPart === 'video' ? m.flags.isVideo : m.flags.isDesign))
          .map((m) => m.name);
        const allNames = Array.from(new Set([...creativeMemberNames, ...countByName.keys()]));

        memberRowHtml = `
          <div class="my-team-member-chips">
            <button type="button" class="chip ${!state.myTasksMember ? 'active' : ''}" data-mt-member="">전체 팀원 <span class="mt-cnt">${partScopedOpen.length}</span></button>
            ${allNames.map((nm) => `
              <button type="button" class="chip ${state.myTasksMember === nm ? 'active' : ''}" data-mt-member="${esc(nm)}">${esc(nm)} <span class="mt-cnt">${countByName.get(nm) || 0}</span></button>
            `).join('')}
          </div>
        `;
      }

      teamCtrlEl.innerHTML = `
        <div class="my-team-filter-row">
          ${scopeSegHtml}
          ${partSegHtml}
          <div class="my-team-status-chips">${statusChipsHtml}</div>
        </div>
        ${memberRowHtml}
      `;
    }
  }

  const canEdit = canEditCreativeBoard(user);
  const showAssigneeBadge = effectiveScope === 'all';
  const renderRow = (t) => {
    const theme = getCategoryTheme(t.category);
    const st = getStatusMeta(t.status);
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    const dday = ref ? getDdayDiff(ref) : null;
    const ddayTag = dday !== null
      ? `<span class="badge ${dday <= 0 ? 'badge-danger' : dday <= 3 ? 'badge-warn' : 'badge-info'}">${dday < 0 ? `D+${Math.abs(dday)}` : dday === 0 ? '오늘 마감' : `D-${dday}`}</span>`
      : '';
    const ownerChip = showAssigneeBadge && t.assignee
      ? `<span class="my-task-owner-pill">${esc(t.assignee)}</span><span class="ct-proj-part-tag ${t.part === 'video' ? 'badge-video' : 'badge-design'}">${t.part === 'video' ? '영상' : '디자인'}</span>`
      : '';
    return `
      <div class="my-task-row" style="--accent:${theme.accent};--row-bg:${theme.bg};" data-open-task-card="${esc(t.id)}">
        <div class="board-item-main">
          <div class="board-item-title">${t.isDeadline ? '<span class="my-task-star">★</span>' : ''}${esc(t.category ? `[${t.category}] ` : '')}${esc(t.text)}</div>
          <div class="board-item-sub">
            ${ownerChip}
            <span>작업일 ${esc(formatShortDate(t.date))}</span>
            ${t.dueDate ? `<span>· 마감 ${esc(formatShortDate(t.dueDate))}</span>` : ''}
            ${ddayTag}
          </div>
        </div>
        <div class="board-item-actions">
          ${canEdit
            ? `<button type="button" class="ct-status-pill ${st.cls}" data-my-cycle-status="${esc(t.id)}" title="클릭하여 상태 전환">${esc(st.label)}</button>`
            : `<span class="ct-status-pill ${st.cls}">${esc(st.label)}</span>`}
        </div>
      </div>
    `;
  };

  const todayIdSet = new Set(todayTasks.map((t) => t.id));
  const todayList = filtered.filter((t) => todayIdSet.has(t.id));
  const confirmList = canAll
    ? filtered.filter((t) => !todayIdSet.has(t.id) && (t.status === 'confirm' || t.status === 'revision'))
    : [];
  const confirmIdSet = new Set(confirmList.map((t) => t.id));
  const urgentList = filtered.filter((t) => {
    if (todayIdSet.has(t.id) || confirmIdSet.has(t.id)) return false;
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    const d = getDdayDiff(ref);
    return d !== null && d <= 3;
  });
  const urgentIdSet = new Set(urgentList.map((t) => t.id));
  const restList = filtered.filter((t) => !todayIdSet.has(t.id) && !confirmIdSet.has(t.id) && !urgentIdSet.has(t.id));

  const renderGroupBlock = (groupKey, title, items, extraCls = '') => {
    if (items.length === 0) return '';
    return `
      <div class="my-task-group-block ${extraCls}" data-my-group="${groupKey}">
        <div class="my-task-group-head">
          <span class="my-task-group-title">${esc(title)}</span>
          <span class="my-task-group-cnt">${items.length}건</span>
        </div>
        <div class="my-task-group-items">${items.map(renderRow).join('')}</div>
      </div>
    `;
  };

  $('myTasksBody').innerHTML = filtered.length === 0
    ? '<div class="grouped-empty-state">조건에 맞는 진행 중 작업이 없습니다.</div>'
    : `
      <div class="my-task-groups">
        ${renderGroupBlock('today', `오늘 할 일 · ${formatShortDate(today)}`, todayList, 'is-today-block')}
        ${renderGroupBlock('confirm', '컨펌 · 수정 대기', confirmList, 'is-confirm-block')}
        ${renderGroupBlock('urgent', '마감 임박 · 지연', urgentList, 'is-urgent-block')}
        ${renderGroupBlock('rest', '진행 중 작업', restList)}
      </div>
    `;
}

// =========================================================
// 탭 3: 요청업무 리스트 (인박스 + 원클릭 캘린더 배정)
// =========================================================
export function renderRequestsTab() {
  const user = getEffectiveUser();
  if (!user) return;
  const isManager = canManageCreativeTeam(user);
  const openCnt = state.requests.filter((r) => r.status === 'open').length;

  $('reqOpenCountBadge').textContent = `대기 ${openCnt}건`;
  const tabBadge = $('tabReqBadge');
  if (tabBadge) {
    tabBadge.textContent = String(openCnt);
    tabBadge.classList.toggle('hidden', openCnt === 0);
  }
  document.querySelectorAll('[data-req-filter]').forEach((b) => b.classList.toggle('active', b.dataset.reqFilter === state.reqFilter));

  const list = state.requests.filter((r) => (r.status || 'open') === state.reqFilter);
  const members = getCreativeMembers();

  if (list.length === 0) {
    $('requestsListWrap').innerHTML = '<div class="grouped-empty-state">해당 상태의 요청업무가 없습니다.</div>';
    return;
  }

  $('requestsListWrap').innerHTML = `
    <div class="board-card-list">
      ${list.map((r) => {
        const theme = getCategoryTheme(r.category);
        const partMembers = members.filter((m) => (r.part === 'video' ? m.flags.isVideo : m.flags.isDesign));
        const assignPool = partMembers.length > 0 ? partMembers : members;
        const quickAssignHtml = isManager && r.status === 'open'
          ? assignPool.slice(0, 4).map((m) => `<button type="button" class="btn btn-sm" data-quick-assign-req="${esc(r.id)}__${esc(m.name)}">${esc(m.name)} 배정</button>`).join('')
          : '';
        return `
          <div class="board-item-card" style="--accent:${theme.accent};--row-bg:${theme.bg};" data-open-req="${esc(r.id)}">
            <div class="board-item-main">
              <div class="board-item-title">
                <span class="badge ${r.part === 'video' ? 'badge-video' : 'badge-design'}" style="margin-right:4px;">${r.part === 'video' ? '영상' : '디자인'}</span>
                ${esc(r.category)} · ${esc(r.title)}
              </div>
              <div class="board-item-sub">
                <span>요청자: ${esc(r.requesterName || '-')}</span>
                ${r.dueDate ? `<span>· 희망 마감 ${esc(formatShortDate(r.dueDate))}</span>` : ''}
                ${r.assignee ? `<span>· 담당: <strong>${esc(r.assignee)}</strong></span>` : ''}
                ${r.note ? `<span>· ${esc(r.note.slice(0, 50))}</span>` : ''}
              </div>
            </div>
            <div class="board-item-actions" onclick="event.stopPropagation()">
              ${quickAssignHtml}
              ${r.status === 'assigned' && canEditCreativeBoard(user) ? `<button type="button" class="btn btn-sm btn-primary" data-done-req="${esc(r.id)}">완료</button>` : ''}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

// =========================================================
// 탭 4: 연간/반기 로드맵 (6개월 분기점 리뷰 포함)
// =========================================================
export function renderRoadmapTab() {
  const user = getEffectiveUser();
  if (!user) return;
  const year = state.roadmapYear;
  const canEdit = canManageCreativeTeam(user) || canEditCreativeBoard(user);
  $('roadmapYearLabel').textContent = `${year}년`;

  const yearData = state.roadmapByYear?.[year];
  if (!yearData || !Array.isArray(yearData.rows) || yearData.rows.length === 0) {
    $('roadmapWrap').innerHTML = `
      <div class="grouped-empty-state">
        ${year}년 로드맵이 아직 생성되지 않았습니다.<br />
        ${canEdit ? `<button type="button" id="btnInitRoadmapYear" class="btn btn-primary btn-sm" style="margin-top:10px;">${year}년 기본 로드맵 생성</button>` : ''}
      </div>
    `;
    return;
  }

  const cols = [
    { key: 'm1', label: '1월' }, { key: 'm2', label: '2월' }, { key: 'm3', label: '3월' },
    { key: 'm4', label: '4월' }, { key: 'm5', label: '5월' }, { key: 'm6', label: '6월' },
    { key: 'pivot', label: '분기점 (6개월 리뷰)', isPivot: true },
    { key: 'm7', label: '7월' }, { key: 'm8', label: '8월' }, { key: 'm9', label: '9월' },
    { key: 'm10', label: '10월' }, { key: 'm11', label: '11월' }, { key: 'm12', label: '12월' },
  ];

  $('roadmapWrap').innerHTML = `
    <table class="roadmap-table">
      <thead>
        <tr>
          <th class="rm-sticky-col">구분 · 담당</th>
          ${cols.map((c) => `<th class="${c.isPivot ? 'rm-pivot-col' : ''}">${c.label}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${yearData.rows.map((r) => {
          const theme = getCategoryTheme(r.artist);
          return `
            <tr>
              <td class="rm-sticky-col">
                <span class="ct-cat-badge" style="--accent:${theme.accent};--row-bg:${theme.bg};">${esc(r.artist)}</span>
                <div style="font-size:10.5px;color:var(--muted);margin-top:3px;">${esc(r.owner || '')}</div>
              </td>
              ${cols.map((c) => {
                const val = r.cells?.[c.key] || '';
                return `<td class="rm-cell ${c.isPivot ? 'rm-pivot-col' : ''}" ${canEdit ? `data-edit-rm="${year}__${esc(r.id)}__${c.key}__${esc(r.artist)} ${c.label}"` : ''}>${esc(val)}</td>`;
              }).join('')}
            </tr>
          `;
        }).join('')}
      </tbody>
    </table>
  `;
}

// =========================================================
// 탭 5: 크리에이티브 팀 · 파트 설정 (스타일리스트 토글 UI)
// =========================================================
export function renderTeamSettingsTab() {
  const user = getEffectiveUser();
  if (!user || !canManageCreativeTeam(user)) return;
  const isSuperAdmin = user.role === 'admin';

  const teamOrder = [
    { key: 'all', label: '전체' },
    { key: 'creative', label: '크리에이티브' },
    { key: 'management', label: '매니지먼트' },
    { key: 'marketing', label: '마케팅' },
    { key: 'anr', label: 'A&R' },
    { key: 'none', label: 'MPMG MUSIC' },
  ];

  const activeStaff = (state.staffList || []).filter((s) => s && s.active !== false);

  const chipsEl = $('teamFilterChips');
  if (chipsEl) {
    chipsEl.innerHTML = teamOrder.map((t) => {
      const cnt = t.key === 'all'
        ? activeStaff.length
        : activeStaff.filter((s) => (s.team || 'none') === t.key).length;
      if (t.key !== 'all' && cnt === 0) return '';
      const tCls = TEAM_META[t.key]?.cls || '';
      const dot = tCls ? `<span class="chip-team-dot ${tCls}"></span>` : '';
      return `<button type="button" class="chip ${state.staffTeamFilter === t.key ? 'active' : ''}" data-cr-team-filter="${t.key}">${dot}${esc(t.label)} (${cnt})</button>`;
    }).join('');
  }

  const q = (state.staffSearch || '').trim().toLowerCase();
  const roleOrder = { admin: 0, subadmin: 1, lead: 2, manager: 2, member: 3, viewer: 4 };
  const groups = state.staffTeamFilter === 'all'
    ? teamOrder.filter((t) => t.key !== 'all')
    : teamOrder.filter((t) => t.key === state.staffTeamFilter);

  const sections = [];
  for (const grp of groups) {
    const members = activeStaff
      .filter((s) => (s.team || 'none') === grp.key)
      .filter((s) => !q || `${s.name || ''} ${s.email || ''}`.toLowerCase().includes(q))
      .sort((a, b) => {
        const rw = (roleOrder[a.role] ?? 9) - (roleOrder[b.role] ?? 9);
        if (rw !== 0) return rw;
        return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
      });
    if (members.length === 0) continue;

    const tm = TEAM_META[grp.key] || TEAM_META.none;
    const rowsHtml = members.map((s) => {
      const email = String(s.email || '').toLowerCase();
      const flags = getMemberCreativeFlags(s);
      const baseRoleLabel = ROLE_LABELS[s.role] || s.role;
      const isTargetSuperAdmin = s.role === 'admin';
      const crRoleLabel = isTargetSuperAdmin
        ? '총괄 관리자'
        : flags.isCreativeLead
          ? '크리에이티브 LEADER'
          : (flags.isDesign || flags.isVideo)
            ? '크리에이티브 담당자'
            : '타팀 열람·요청자';

      return `
        <div class="staff-toggle-row">
          <div class="staff-toggle-info">
            <span class="uc-team ${tm.cls}">${esc(tm.label)}</span>
            <strong>${esc(s.name)}</strong>
            <span class="badge badge-info">${esc(baseRoleLabel)}</span>
            <span class="badge ${isTargetSuperAdmin || flags.isCreativeLead ? 'badge-artist' : (flags.isDesign || flags.isVideo) ? 'badge-ok' : 'badge-info'}">${crRoleLabel}</span>
            <span style="font-size:11.5px;color:var(--muted);">${esc(email)}</span>
          </div>
          <div class="staff-toggle-controls">
            ${isTargetSuperAdmin ? '<span style="font-size:11.5px;color:var(--muted);font-weight:700;">전체 권한 보유</span>' : `
              <button type="button" class="toggle-chip is-design ${flags.isDesign ? 'is-on' : ''}" data-toggle-part="${esc(email)}__isDesign">
                <span>디자인</span><span class="tc-track"></span>
              </button>
              <button type="button" class="toggle-chip ${flags.isVideo ? 'is-on' : ''}" data-toggle-part="${esc(email)}__isVideo">
                <span>영상</span><span class="tc-track"></span>
              </button>
              ${isSuperAdmin ? `
                <button type="button" class="toggle-chip is-lead ${flags.isCreativeLead ? 'is-on' : ''}" data-toggle-part="${esc(email)}__isCreativeLead">
                  <span>크리에이티브 LEADER</span><span class="tc-track"></span>
                </button>
              ` : ''}
            `}
          </div>
        </div>
      `;
    }).join('');

    sections.push(`
      <div class="team-section-group">
        <div class="team-section-head">
          <span class="uc-team ${tm.cls}">${esc(tm.label)}</span>
          <span style="color:var(--muted);font-size:12px;">${members.length}명</span>
        </div>
        <div class="staff-toggle-list">${rowsHtml}</div>
      </div>
    `);
  }

  $('creativeStaffToggleList').innerHTML = sections.length > 0
    ? sections.join('')
    : '<div class="grouped-empty-state">조건에 맞는 직원이 없습니다.</div>';
}

export function bindBoardsEvents(switchTabFn) {
  // 내 작업 상단 '오늘 할 일' 점프 버튼
  $('myTasksSummaryStrip')?.addEventListener('click', (e) => {
    if (e.target.closest('[data-my-jump-today]')) {
      scrollMyTasksToToday({ behavior: 'smooth', highlight: true, notifyEmpty: true });
    }
  });

  // 크리에이티브 LEADER·관리자 팀원 전체 작업 모아보기 필터
  $('myTasksTeamControls')?.addEventListener('click', (e) => {
    const scopeBtn = e.target.closest('[data-mt-scope]');
    if (scopeBtn) {
      state.myTasksScope = scopeBtn.dataset.mtScope === 'mine' ? 'mine' : 'all';
      if (state.myTasksScope === 'mine') {
        state.myTasksMember = '';
        state.myTasksPart = 'all';
      }
      renderMyTasksTab();
      return;
    }
    const partBtn = e.target.closest('[data-mt-part]');
    if (partBtn) {
      state.myTasksPart = partBtn.dataset.mtPart || 'all';
      state.myTasksMember = '';
      renderMyTasksTab();
      return;
    }
    const statusBtn = e.target.closest('[data-mt-status]');
    if (statusBtn) {
      state.myTasksStatusFilter = statusBtn.dataset.mtStatus || 'all';
      renderMyTasksTab();
      return;
    }
    const memBtn = e.target.closest('[data-mt-member]');
    if (memBtn) {
      state.myTasksMember = memBtn.dataset.mtMember || '';
      renderMyTasksTab();
    }
  });

  // 내 작업 카드 클릭 & 상태 배지 원클릭 전환
  $('myTasksBody')?.addEventListener('click', async (e) => {
    const cycleBtn = e.target.closest('[data-my-cycle-status]');
    if (cycleBtn) {
      e.stopPropagation();
      const user = getEffectiveUser();
      if (!canEditCreativeBoard(user)) return;
      const tid = cycleBtn.dataset.myCycleStatus;
      const task = state.tasks.find((x) => x.id === tid);
      if (!task) return;
      const nextStatus = getNextTaskStatus(task.status);
      await saveCreativeTask(tid, { status: nextStatus });
      const stMeta = getStatusMeta(nextStatus);
      showToast(`상태 변경: ${stMeta.label}`);
      if (nextStatus === 'confirm' || nextStatus === 'revision') {
        const actorEmail = user?.email?.toLowerCase() || '';
        const targets = nextStatus === 'confirm'
          ? getCreativeLeadEmails(actorEmail)
          : [getEmailByStaffName(task.assignee, actorEmail)].filter(Boolean);
        if (targets.length > 0) {
          sendCreativeInAppNotif({
            emails: targets,
            title: nextStatus === 'confirm' ? '컨펌 대기 요청' : '수정 요청',
            body: `[${task.category || ''}] ${task.text} (${user?.name || ''} 변경)`,
            tag: `st-${nextStatus}-${task.id}`,
            taskId: task.id,
          });
        }
      }
      return;
    }
    const card = e.target.closest('[data-open-task-card]');
    if (card) openTaskModal(card.dataset.openTaskCard);
  });

  // 오늘 업무 브리핑 복사 (팀 모아보기/개인 보기 자동 대응)
  $('btnCopyMyCreativeBriefing')?.addEventListener('click', async () => {
    const user = getEffectiveUser();
    if (!user) return;
    const today = getTodayKstStr();
    const weekEnd = getWeekDates(today)[6];
    const { effectiveScope, filtered } = getScopedOpenTasksForMyTab(user);
    const todayItems = filtered.filter((t) => t.date === today || t.dueDate === today);
    const weekItems = filtered.filter((t) => {
      const ref = t.dueDate || (t.isDeadline ? t.date : '');
      return ref && ref <= weekEnd;
    });
    const headOwner = effectiveScope === 'all'
      ? (state.myTasksMember || '크리에이티브 팀 전체')
      : user.name;
    const lines = [`[${formatShortDate(today)} ${headOwner} 크리에이티브 업무 브리핑]`];
    if (todayItems.length > 0) {
      lines.push('\n• 오늘 할 일');
      todayItems.forEach((t) => {
        const who = effectiveScope === 'all' && t.assignee ? `${t.assignee} · ` : '';
        lines.push(`  - ${who}[${t.category}] ${t.text} (${getStatusMeta(t.status).label})`);
      });
    }
    if (weekItems.length > 0) {
      lines.push('\n• 이번주 마감');
      weekItems.forEach((t) => {
        const who = effectiveScope === 'all' && t.assignee ? `${t.assignee} · ` : '';
        lines.push(`  - ${formatShortDate(t.dueDate || t.date)} ${who}[${t.category}] ${t.text}`);
      });
    }
    const ok = await copyTextToClipboard(lines.join('\n'));
    showToast(ok ? '업무 브리핑이 복사되었습니다.' : '복사에 실패했습니다.', ok ? 'default' : 'warn');
  });

  // 요청업무 필터 & 원클릭 배정
  $('tab-requests')?.addEventListener('click', async (e) => {
    const fBtn = e.target.closest('[data-req-filter]');
    if (fBtn) {
      state.reqFilter = fBtn.dataset.reqFilter;
      renderRequestsTab();
      return;
    }
    const qaBtn = e.target.closest('[data-quick-assign-req]');
    if (qaBtn) {
      const [reqId, assigneeName] = qaBtn.dataset.quickAssignReq.split('__');
      const req = state.requests.find((r) => r.id === reqId);
      if (!req) return;
      const user = getEffectiveUser();
      // 담당자의 동일 카테고리 프로젝트가 있으면 연결, 없으면 자동 생성
      let proj = state.projects.find((p) => p.assignee === assigneeName && p.category === req.category && p.part === (req.part || 'design'));
      let projId = proj?.id || '';
      if (!projId) {
        projId = await saveCreativeProject('', {
          assignee: assigneeName,
          category: req.category || '기타',
          part: req.part || 'design',
          title: req.title,
        });
      }
      const taskId = await saveCreativeTask('', {
        projectId: projId,
        assignee: assigneeName,
        part: req.part || 'design',
        category: req.category || '기타',
        date: getTodayKstStr(),
        dueDate: req.dueDate || '',
        text: req.title,
        status: 'working',
        tags: [],
        isDeadline: Boolean(req.dueDate),
      });
      await saveCreativeRequest(reqId, { assignee: assigneeName, status: 'assigned', linkedTaskId: taskId });
      showToast(`${assigneeName} 님 타임라인에 즉시 배정했습니다.`);

      const targetEmail = getEmailByStaffName(assigneeName, user?.email);
      if (targetEmail) {
        sendCreativeInAppNotif({
          emails: [targetEmail],
          title: '새 제작 요청 배정',
          body: `[${req.category}] ${req.title}${req.dueDate ? ` (마감 ${formatShortDate(req.dueDate)})` : ''}`,
          tag: `req-assign-${reqId}`,
          taskId,
        });
      }
      return;
    }
    const doneBtn = e.target.closest('[data-done-req]');
    if (doneBtn) {
      await saveCreativeRequest(doneBtn.dataset.doneReq, { status: 'done' });
      showToast('요청업무를 완료 처리했습니다.');
      return;
    }
    const openCard = e.target.closest('[data-open-req]');
    if (openCard) openRequestModal(openCard.dataset.openReq);
  });

  // 로드맵 셀 클릭 & 기본 생성
  $('roadmapWrap')?.addEventListener('click', async (e) => {
    const user = getEffectiveUser();
    if (!canEditCreativeBoard(user)) return;
    if (e.target.closest('#btnInitRoadmapYear')) {
      await ensureRoadmapYearInitialized(state.roadmapYear);
      showToast(`${state.roadmapYear}년 기본 로드맵이 생성되었습니다.`);
      return;
    }
    const cell = e.target.closest('[data-edit-rm]');
    if (cell) {
      const [y, rowId, colKey, title] = cell.dataset.editRm.split('__');
      const curVal = state.roadmapByYear?.[y]?.rows?.find((r) => r.id === rowId)?.cells?.[colKey] || '';
      openQuickDayModal('roadmap', `${y}__${rowId}__${colKey}`, `${y}년 ${title}`, curVal);
    }
  });

  // 크리에이티브 팀 파트 토글 (스타일리스트 토글 방식)
  $('creativeStaffToggleList')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-toggle-part]');
    if (!btn) return;
    const [email, field] = btn.dataset.togglePart.split('__');
    const staff = state.staffList.find((s) => String(s.email || '').toLowerCase() === email);
    if (!staff) return;
    const current = getMemberCreativeFlags(staff);
    const nextFlags = { ...current, [field]: !current[field] };
    // 팀장 토글을 켜면 기본적으로 디자인도 함께 ON (둘 다 OFF인 경우)
    if (field === 'isCreativeLead' && nextFlags.isCreativeLead && !nextFlags.isDesign && !nextFlags.isVideo) {
      nextFlags.isDesign = true;
    }
    const nextMembers = { ...(state.creativeConfig?.members || {}), [email]: nextFlags };
    await saveCreativeConfigPatch({ members: nextMembers });
    showToast(`${staff.name} 님 설정이 저장되었습니다.`);
  });

  // 팀 필터 칩 & 검색창
  $('teamFilterChips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cr-team-filter]');
    if (!btn) return;
    state.staffTeamFilter = btn.dataset.crTeamFilter || 'all';
    renderTeamSettingsTab();
  });
  $('teamStaffSearch')?.addEventListener('input', (e) => {
    state.staffSearch = e.target.value;
    renderTeamSettingsTab();
  });

  // 실제 구글 시트(2026.12~2027) 전체 데이터 1클릭 이식
  $('btnImportRealSheet')?.addEventListener('click', async () => {
    const ok = await showAppConfirm(
      '[MPMGMUSIC] 2027 Project Plan - Design 시트의 주간캘린더_2612 데이터를 가져올까요?\n\n• 윤주·정근·선호 프로젝트 26건 및 2026.12 전체 업무 73건 (12.24 최신 반영)\n• 주간 비고(12.07~12.21주) · 팀일정 · 연차/반차/대체휴무 · 최신 피드백 댓글\n• 요청업무 5건 및 2027 연간 로드맵',
      { okText: '시트 데이터 가져오기' }
    );
    if (!ok) return;
    const btn = $('btnImportRealSheet');
    if (btn) btn.disabled = true;
    try {
      const res = await importRealDesignSheetData();
      state.anchorDate = '2026-12-21';
      state.mobileSelectedDate = '2026-12-22';
      state.rangeMode = '1m';
      ensureCreativeTasksCoverDate('2026-12-21');
      showToast(`주간캘린더_2612 가져오기 완료! (프로젝트 ${res.projects} · 작업 ${res.tasks} · 요청 ${res.requests})`);
      if (switchTabFn) switchTabFn('timeline');
    } catch (err) {
      showToast(`가져오기 실패: ${err?.message || 'Firestore 규칙을 확인해 주세요.'}`, 'danger', 4500);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // 시트 복사·붙여넣기 가져오기 모달
  let parsedSheetCache = null;
  const refreshSheetPreview = () => {
    const raw = $('siPasteText')?.value || '';
    const ym = $('siYearMonth')?.value || '2027-01';
    const part = $('siDefaultPart')?.value || 'design';
    const box = $('siPreviewBox');
    const commitBtn = $('btnCommitSiPaste');
    if (!raw.trim()) {
      parsedSheetCache = null;
      box?.classList.add('hidden');
      if (commitBtn) commitBtn.disabled = true;
      return;
    }
    const parsed = parseCreativeSheetTsv(raw, ym, part);
    parsedSheetCache = parsed;
    box?.classList.remove('hidden');
    if (parsed.ok) {
      const assignees = Array.from(new Set(parsed.projects.map((p) => p.assignee))).join(', ');
      box.innerHTML = `<strong>인식 성공:</strong> 담당자 [${esc(assignees)}] · 프로젝트 <strong>${parsed.projects.length}건</strong> · 일자별 작업 <strong>${parsed.tasks.length}건</strong>`;
      if (commitBtn) commitBtn.disabled = false;
    } else {
      box.innerHTML = `<span style="color:var(--danger);font-weight:700;">${esc(parsed.error)}</span>`;
      if (commitBtn) commitBtn.disabled = true;
    }
  };

  $('btnOpenSheetPasteModal')?.addEventListener('click', () => {
    $('siYearMonth').value = state.anchorDate.slice(0, 7) || '2027-01';
    $('siPasteText').value = '';
    refreshSheetPreview();
    openModal('sheetImportModal');
  });
  $('siPasteText')?.addEventListener('input', refreshSheetPreview);
  $('siYearMonth')?.addEventListener('change', refreshSheetPreview);
  $('siDefaultPart')?.addEventListener('change', refreshSheetPreview);
  $('btnClearSiPaste')?.addEventListener('click', () => {
    $('siPasteText').value = '';
    refreshSheetPreview();
  });
  $('sheetImportForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!parsedSheetCache?.ok) return;
    await commitParsedSheetImport(parsedSheetCache);
    closeModal('sheetImportModal');
    showToast(`시트 데이터 ${parsedSheetCache.projects.length}개 프로젝트 · ${parsedSheetCache.tasks.length}건 작업이 이식되었습니다.`);
  });

  // 구글 시트 전체 탭 실시간 동기화 모달
  $('btnOpenSheetSyncModal')?.addEventListener('click', () => {
    $('ssWebAppUrl').value = state.creativeConfig?.sheetSyncUrl || '';
    const lastMs = state.creativeConfig?.lastSyncedAtMs || 0;
    $('ssLastSyncInfo').textContent = lastMs
      ? `마지막 전체 동기화: ${formatShortTimestamp(lastMs)}`
      : '아직 실시간 동기화 URL이 등록되지 않았습니다.';
    openModal('sheetSyncModal');
  });

  $('btnCopyCreativeScript')?.addEventListener('click', async () => {
    const ok = await copyTextToClipboard(CREATIVE_APPS_SCRIPT_TEMPLATE);
    showToast(ok ? 'Apps Script 코드가 복사되었습니다. 시트의 확장 프로그램 → Apps Script에 붙여넣으세요.' : '복사에 실패했습니다.', ok ? 'default' : 'warn', 3500);
  });

  $('btnSaveSyncUrl')?.addEventListener('click', async () => {
    const url = ($('ssWebAppUrl')?.value || '').trim();
    await saveCreativeConfigPatch({ sheetSyncUrl: url });
    showToast('시트 동기화 URL이 저장되었습니다.');
  });

  $('sheetSyncForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = ($('ssWebAppUrl')?.value || '').trim();
    const btn = $('btnRunLiveSheetSync');
    if (btn) btn.disabled = true;
    try {
      showToast('구글 시트 전체 탭을 불러오는 중입니다...');
      const res = await runLiveCreativeSheetSync(url);
      closeModal('sheetSyncModal');
      showToast(`전체 ${res.tabs}개 탭 동기화 완료! (프로젝트 ${res.projects} · 작업 ${res.tasks} · 요청 ${res.requests})`, 'default', 4000);
      if (switchTabFn) switchTabFn('timeline');
    } catch (err) {
      showToast(`동기화 실패: ${err?.message || 'URL 및 배포 권한(모든 사용자)을 확인해 주세요.'}`, 'danger', 4800);
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  // [v3.9] 연간 로드맵 마우스 드래그 가로 패닝 + Shift+휠 가로 스크롤
  const rmWrap = $('roadmapWrap');
  if (rmWrap) {
    let rmPan = false;
    let rmMoved = false;
    let rmStartX = 0;
    let rmStartLeft = 0;
    let rmSuppressUntil = 0;
    rmWrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || window.innerWidth <= 960) return;
      if (e.target.closest('button, input, textarea, select, a')) return;
      rmPan = true;
      rmMoved = false;
      rmStartX = e.clientX;
      rmStartLeft = rmWrap.scrollLeft;
    });
    window.addEventListener('mousemove', (e) => {
      if (!rmPan) return;
      const dx = e.clientX - rmStartX;
      if (!rmMoved && Math.abs(dx) > 5) {
        rmMoved = true;
        rmWrap.classList.add('is-panning');
        document.body.classList.add('is-grab-panning');
      }
      if (rmMoved) {
        rmWrap.scrollLeft = rmStartLeft - dx;
      }
    });
    const endRmPan = () => {
      if (!rmPan) return;
      const didMove = rmMoved;
      rmPan = false;
      rmMoved = false;
      rmWrap.classList.remove('is-panning');
      document.body.classList.remove('is-grab-panning');
      if (didMove) rmSuppressUntil = Date.now() + 120;
    };
    window.addEventListener('mouseup', endRmPan);
    window.addEventListener('blur', endRmPan);
    rmWrap.addEventListener('click', (e) => {
      if (Date.now() < rmSuppressUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
    rmWrap.addEventListener('wheel', (e) => {
      if (e.shiftKey && Math.abs(e.deltaY) > 0 && rmWrap.scrollWidth > rmWrap.clientWidth) {
        rmWrap.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
  }
}
