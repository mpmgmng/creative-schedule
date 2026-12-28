// MPMG MUSIC Creative Calendar v3 — js/views-timeline.js
import { $, QUICK_TASK_KEYWORDS, state } from './firebase-state.js?v=10';
import {
  buildTimelineColumns,
  canAccessCreativeWorkTabs,
  canConfirmCreativeTask,
  canEditCreativeBoard,
  esc,
  formatShortDate,
  getCategoryTheme,
  getCreativeMembers,
  getDdayDiff,
  getEffectiveUser,
  getMainScrollEl,
  getNextTaskStatus,
  getStatusMeta,
  getTodayKstStr,
  getWeekDates,
  shiftDateStr,
  showToast,
} from './utils.js?v=10';
import { ensureCreativeTasksCoverDate, importRealDesignSheetData, saveCreativeTask } from './data-sync.js?v=10';
import {
  getCreativeLeadEmails,
  getEmailByStaffName,
  sendCreativeInAppNotif,
} from './notifications.js?v=10';
import {
  applyTaskStatusChange,
  closeStatusPopover,
  openProjectModal,
  openStatusPopover,
  openQuickDayModal,
  openTaskModal,
} from './modals.js?v=10';

let hoverTimer = 0;

function updatePartRailCounts() {
  const allCnt = state.projects.length;
  const designCnt = state.projects.filter((p) => (p.part || 'design') === 'design').length;
  const videoCnt = state.projects.filter((p) => p.part === 'video').length;
  if ($('railCountAll')) $('railCountAll').textContent = String(allCnt);
  if ($('railCountDesign')) $('railCountDesign').textContent = String(designCnt);
  if ($('railCountVideo')) $('railCountVideo').textContent = String(videoCnt);
}

function getFilteredProjectsAndTasks(user) {
  const q = state.searchQuery.trim().toLowerCase();
  const canEdit = canEditCreativeBoard(user);
  const members = getCreativeMembers().filter((m) => {
    if (state.partFilter === 'design') return m.flags.isDesign;
    if (state.partFilter === 'video') return m.flags.isVideo;
    return true;
  });
  const memberNames = new Set(members.map((m) => m.name));

  let projects = state.projects.filter((p) => {
    const part = p.part || 'design';
    if (state.partFilter !== 'all' && part !== state.partFilter) return false;
    if (state.myOnly && user?.name && p.assignee !== user.name) return false;
    return true;
  });

  const displayMembers = members.slice();
  const extraOwners = new Set(projects.map((p) => p.assignee).filter((nm) => nm && !memberNames.has(nm)));
  for (const nm of extraOwners) {
    displayMembers.push({ name: nm, flags: { isDesign: state.partFilter !== 'video', isVideo: state.partFilter === 'video', isCreativeLead: false } });
  }

  const today = getTodayKstStr();
  const tasks = state.tasks.filter((t) => {
    const part = t.part || 'design';
    if (state.partFilter !== 'all' && part !== state.partFilter) return false;
    if (state.myOnly && user?.name && t.assignee !== user.name) return false;
    if (state.confirmOnly && t.status !== 'confirm' && t.status !== 'revision') return false;
    if (state.deadlineOnly) {
      if (t.status === 'done') return false;
      const ref = t.dueDate || (t.isDeadline ? t.date : '');
      const diff = getDdayDiff(ref);
      if (diff === null || diff > 3) return false;
    }
    if (q) {
      const hay = `${t.category || ''} ${t.text || ''} ${t.assignee || ''} ${(t.tags || []).join(' ')}`.toLowerCase();
      const proj = state.projects.find((p) => p.id === t.projectId);
      const projHay = proj ? `${proj.category || ''} ${proj.title || ''}`.toLowerCase() : '';
      if (!hay.includes(q) && !projHay.includes(q)) return false;
    }
    return true;
  });

  if (q || state.confirmOnly || state.deadlineOnly) {
    const activeProjIds = new Set(tasks.map((t) => t.projectId));
    projects = projects.filter((p) => {
      if (activeProjIds.has(p.id)) return true;
      if (q && `${p.category || ''} ${p.title || ''} ${p.assignee || ''}`.toLowerCase().includes(q)) return true;
      return false;
    });
  }

  return { displayMembers, projects, tasks, canEdit, today };
}

function getProjectDeadlineAndProgress(projId, tasksByProjId = null) {
  const pTasks = tasksByProjId
    ? (tasksByProjId.get(projId) || [])
    : state.tasks.filter((t) => t.projectId === projId);
  const total = pTasks.length;
  const done = pTasks.filter((t) => t.status === 'done').length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  const upcomingDeadlines = pTasks
    .filter((t) => t.status !== 'done' && (t.dueDate || t.isDeadline))
    .map((t) => ({ date: t.dueDate || t.date, text: t.text }))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const nextDue = upcomingDeadlines[0] || null;
  const dday = nextDue ? getDdayDiff(nextDue.date) : null;

  // 프로젝트 대표 진행 단계 산출 (병목 우선: 수정요청 > 컨펌대기 > 발주·납품 > 시안공유 > 작업중 > 기획·서치 > 완료)
  const openTasks = pTasks.filter((t) => t.status !== 'done');
  let activeStage = null;
  let hasBottleneck = false;
  if (openTasks.length > 0) {
    const priority = ['revision', 'confirm', 'order', 'shared', 'working', 'plan'];
    const openStatuses = new Set(openTasks.map((t) => t.status || 'working'));
    const hitKey = priority.find((k) => openStatuses.has(k)) || 'working';
    activeStage = getStatusMeta(hitKey);
    hasBottleneck = hitKey === 'revision' || hitKey === 'confirm' || (dday !== null && dday < 0);
  } else if (total > 0) {
    activeStage = getStatusMeta('done');
  }
  return { total, done, pct, nextDue, dday, activeStage, hasBottleneck };
}

function formatNoteChecklistHtml(rawNote) {
  const lines = String(rawNote || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^[\s\-•·*]+/, '').trim())
    .filter(Boolean);
  if (lines.length === 0) return '';
  return `<ul class="ct-note-list">${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
}

function renderDetailTaskChipHtml(t, canEdit) {
  const theme = getCategoryTheme(t.category);
  const st = getStatusMeta(t.status);
  const refDue = t.dueDate || (t.isDeadline ? t.date : '');
  const dday = refDue && t.status !== 'done' ? getDdayDiff(refDue) : null;
  let dueBadge = '';
  if (dday !== null && dday <= 3) {
    const cls = dday < 0 ? 'is-overdue' : dday === 0 ? 'is-today' : '';
    const txt = dday < 0 ? `D+${Math.abs(dday)}` : dday === 0 ? '오늘마감' : `D-${dday}`;
    dueBadge = `<span class="ct-due-mini ${cls}">${txt}</span>`;
  }
  const commentCnt = Array.isArray(t.comments) ? t.comments.length : 0;
  const tagsHtml = (t.tags || []).slice(0, 2).map((tg) => `<span class="ct-tag-mini">${esc(tg)}</span>`).join('');

  if (canEdit && state.inlineTaskId === t.id) {
    return `
      <div class="ct-inline-input-wrap" data-inline-edit-wrap="${esc(t.id)}">
        <textarea class="ct-inline-textarea" data-inline-edit-input="${esc(t.id)}" rows="2">${esc(t.text)}</textarea>
        <div class="ct-inline-actions">
          <span class="ct-inline-hint">Enter 저장 · Esc 취소</span>
          <div class="ct-inline-btns">
            <button type="button" class="ct-inline-cancel" data-inline-cancel="1">취소</button>
            <button type="button" class="ct-inline-save" data-inline-edit-save="${esc(t.id)}">저장</button>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="ct-task-chip ${t.status === 'done' ? 'is-done' : ''} ${t.isDeadline ? 'is-deadline' : ''}"
         style="--accent:${theme.accent};--row-bg:${theme.bg};"
         draggable="${canEdit ? 'true' : 'false'}"
         data-task-chip="${esc(t.id)}">
      <div class="ct-task-top">
        <div class="ct-task-top-left">
          <button type="button" class="ct-status-pill ${st.cls}" ${canEdit ? `data-status-popover="${esc(t.id)}"` : ''} title="${canEdit ? '클릭하여 상태 선택' : ''}">${esc(st.label)}${canEdit ? ' ▾' : ''}</button>
          ${canEdit ? `<button type="button" class="ct-done-quick-btn ${t.status === 'done' ? 'is-done' : ''}" data-toggle-done-task="${esc(t.id)}" title="${t.status === 'done' ? '완료 해제' : '완료 처리'}" aria-label="완료 처리">✓</button>` : ''}
        </div>
        ${canEdit ? `
          <div class="ct-task-hover-tools">
            <button type="button" class="ct-mini-tool" data-shift-task="${esc(t.id)}" data-delta="-1" title="하루 앞으로">‹</button>
            <button type="button" class="ct-mini-tool" data-shift-task="${esc(t.id)}" data-delta="1" title="하루 뒤로">›</button>
            <button type="button" class="ct-mini-tool" data-start-inline-edit="${esc(t.id)}" title="바로 글 수정">✎</button>
          </div>
        ` : ''}
      </div>
      <div class="ct-task-text" data-dbl-edit="${esc(t.id)}">${esc(t.text)}</div>
      ${(dueBadge || tagsHtml || commentCnt > 0) ? `
        <div class="ct-task-meta">
          ${dueBadge}
          ${tagsHtml}
          ${commentCnt > 0 ? `<span class="ct-comment-mini">💬${commentCnt}</span>` : ''}
        </div>
      ` : ''}
    </div>
  `;
}

function renderCompactCellHtml(cellTasks, cellKey, canEdit, isMonthRange) {
  if (cellTasks.length === 0) {
    return canEdit
      ? `<div class="ct-compact-empty-dot" data-compact-add="${esc(cellKey)}">+</div>`
      : '<div class="ct-compact-empty-dot"></div>';
  }
  const maxShow = isMonthRange ? 1 : 2;
  const shown = cellTasks.slice(0, maxShow);
  const rest = cellTasks.length - shown.length;
  const bars = shown.map((t) => {
    const st = getStatusMeta(t.status);
    const shortTxt = String(t.text || '').replace(/\s+/g, ' ').trim();
    const label = isMonthRange ? (t.isDeadline ? '★' : st.label.slice(0, 2)) : shortTxt.slice(0, 5);
    return `
      <div class="ct-compact-bar ${st.cls} ${t.isDeadline ? 'is-deadline' : ''} ${t.status === 'done' ? 'is-done' : ''}"
           data-task-chip="${esc(t.id)}">
        <span class="ct-compact-bar-label">${t.isDeadline && !isMonthRange ? '★' : ''}${esc(label)}</span>
      </div>
    `;
  }).join('');
  return `
    <div class="ct-compact-stack">
      ${bars}
      ${rest > 0 ? `<div class="ct-compact-more">+${rest}</div>` : ''}
    </div>
  `;
}

function isMemberRowExpanded(secKey, memberName, user, hasActiveFilter) {
  if (hasActiveFilter) return true;
  const key = `${secKey}__${memberName}`;
  const overrides = state.memberExpandOverrides || {};
  if (Object.prototype.hasOwnProperty.call(overrides, key)) {
    return Boolean(overrides[key]);
  }
  return Boolean(user?.name && memberName === user.name);
}

export function renderTimelineTab() {
  const user = getEffectiveUser();
  if (!user) return;
  hideHoverCard();
  updatePartRailCounts();

  const prevScrollWrap = $('desktopTimelineWrap');
  const savedScrollLeft = prevScrollWrap ? prevScrollWrap.scrollLeft : 0;
  const savedScrollTop = prevScrollWrap ? prevScrollWrap.scrollTop : 0;

  const isCompact = state.viewDensity !== 'detail';
  const { cols, startDate, endDate } = buildTimelineColumns(state.anchorDate, state.rangeMode);
  const { displayMembers, projects, tasks, canEdit, today } = getFilteredProjectsAndTasks(user);

  $('periodLabel').textContent = state.rangeMode === '1m'
    ? `${state.anchorDate.slice(0, 4)}년 ${Number(state.anchorDate.slice(5, 7))}월`
    : `${formatShortDate(startDate)} ~ ${formatShortDate(endDate)}`;

  document.querySelectorAll('[data-range]').forEach((b) => b.classList.toggle('active', b.dataset.range === state.rangeMode));
  document.querySelectorAll('[data-density]').forEach((b) => b.classList.toggle('active', b.dataset.density === state.viewDensity));
  document.querySelectorAll('[data-part-filter]').forEach((b) => b.classList.toggle('active', b.dataset.partFilter === state.partFilter));
  document.querySelectorAll('[data-mobile-view]').forEach((b) => b.classList.toggle('active', b.dataset.mobileView === state.mobileViewMode));
  const canWorkTabs = canAccessCreativeWorkTabs(user);
  const canConfirm = canConfirmCreativeTask(user);
  if (!canWorkTabs) {
    state.myOnly = false;
    state.confirmOnly = false;
  }
  $('chipMyOnly')?.classList.toggle('hidden', !canWorkTabs);
  $('chipMyOnly')?.classList.toggle('active', state.myOnly);
  $('chipConfirmOnly')?.classList.toggle('hidden', !canWorkTabs);
  $('chipConfirmOnly')?.classList.toggle('active', state.confirmOnly);
  $('chipDeadlineOnly')?.classList.toggle('active', state.deadlineOnly);
  $('btnAddProject')?.classList.toggle('hidden', !canEdit);

  const openTasks = state.tasks.filter((t) => t.status !== 'done');
  const todayCnt = openTasks.filter((t) => t.date === today || t.dueDate === today).length;
  const confirmCnt = openTasks.filter((t) => t.status === 'confirm' || t.status === 'revision').length;
  const urgentCnt = openTasks.filter((t) => {
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    const d = getDdayDiff(ref);
    return d !== null && d <= 3;
  }).length;
  const reqCnt = state.requests.filter((r) => r.status === 'open').length;

  $('creativePulseBar').innerHTML = `
    <div class="pulse-left">
      <button type="button" class="pulse-item" data-pulse-cr="today">오늘 작업 <span class="pulse-num">${todayCnt}건</span></button>
      ${canConfirm ? `<button type="button" class="pulse-item ${confirmCnt > 0 ? 'is-warn' : 'is-ok'} ${state.confirmOnly ? 'is-active' : ''}" data-pulse-cr="confirm">컨펌·수정 <span class="pulse-num">${confirmCnt}건</span></button>` : ''}
      <button type="button" class="pulse-item ${urgentCnt > 0 ? 'is-danger' : 'is-ok'} ${state.deadlineOnly ? 'is-active' : ''}" data-pulse-cr="deadline">마감 임박(D-3) <span class="pulse-num">${urgentCnt}건</span></button>
      ${canWorkTabs ? `<button type="button" class="pulse-item ${reqCnt > 0 ? 'is-warn' : ''}" data-pulse-cr="requests">요청 대기 <span class="pulse-num">${reqCnt}건</span></button>` : ''}
    </div>
    <div class="wf-legend" aria-label="진행 상태 색상 안내">
      <span class="wf-leg-item"><i class="st-plan"></i>기획</span>
      <span class="wf-leg-item"><i class="st-working"></i>작업</span>
      <span class="wf-leg-item"><i class="st-shared"></i>시안</span>
      <span class="wf-leg-item"><i class="st-confirm"></i>컨펌</span>
      <span class="wf-leg-item"><i class="st-revision"></i>수정</span>
      <span class="wf-leg-item"><i class="st-order"></i>발주</span>
      <span class="wf-leg-item"><i class="st-done"></i>완료</span>
    </div>
  `;

  const tasksByKey = new Map();
  for (const t of tasks) {
    const k = `${t.projectId}__${t.date}`;
    if (!tasksByKey.has(k)) tasksByKey.set(k, []);
    tasksByKey.get(k).push(t);
  }
  const tasksByProjId = new Map();
  for (const t of state.tasks) {
    if (!t || !t.projectId) continue;
    let arr = tasksByProjId.get(t.projectId);
    if (!arr) { arr = []; tasksByProjId.set(t.projectId, arr); }
    arr.push(t);
  }

  const teamEventCells = cols.map((c) => {
    if (c.type === 'note') return `<th class="ct-col-note"></th>`;
    const ev = state.teamEvents?.[c.date] || '';
    const evOneLine = ev ? formatHoverOneLine(ev.replace(/^[\s*•·-]+/, '')) : '';
    const inner = isCompact
      ? (ev ? `<span class="ct-compact-team-dot" title="${esc(evOneLine)}">●</span>` : `<span class="ct-team-event-empty">+</span>`)
      : (ev ? `<div class="ct-team-event-text" title="${esc(evOneLine)}">${esc(evOneLine)}</div>` : `<div class="ct-team-event-empty">+ 팀일정</div>`);
    return `
      <th class="ct-col-day ${c.isWeekend ? 'is-weekend' : ''} ${c.date === today ? 'is-today' : ''} ${canEdit ? 'ct-team-event-cell' : ''}"
          ${canEdit ? `data-edit-team-event="${esc(c.date)}"` : ''}
          ${ev ? `data-hover-team="${esc(c.date)}"` : ''}>
        ${inner}
      </th>
    `;
  }).join('');

  const dateCells = cols.map((c) => {
    if (c.type === 'note') {
      return `<th class="ct-col-note"><span class="ct-dow">${isCompact ? '주간' : 'WEEK'}</span><span class="ct-dom">비고</span></th>`;
    }
    const cls = [
      'ct-col-day',
      c.isWeekend ? 'is-weekend' : '',
      c.isSat ? 'is-sat' : '',
      c.isSun ? 'is-sun' : '',
      c.date === today ? 'is-today' : '',
    ].filter(Boolean).join(' ');
    const domStr = c.dayNum === 1 ? `${c.monthNum}.01` : String(c.dayNum);
    return `<th class="${cls}"><span class="ct-dow">${c.dowLabel}</span><span class="ct-dom">${domStr}</span></th>`;
  }).join('');

  const bodyRows = [];
  const renderedMemberKeys = [];
  let expandedMemberCount = 0;

  if (displayMembers.length === 0 && projects.length === 0) {
    bodyRows.push(`
      <tr>
        <td colspan="${cols.length + 2}">
          <div class="grouped-empty-state">
            표시할 크리에이티브 프로젝트가 없습니다.<br />
            우측 상단 <strong>+ 프로젝트</strong> 버튼으로 추가하거나, 아래 버튼으로 <strong>주간캘린더_2612</strong> 시트 데이터를 바로 불러와 검토할 수 있습니다.
            ${canEdit ? '<div style="margin-top:12px;"><button type="button" class="btn btn-primary btn-sm" data-quick-import-2612="1">주간캘린더_2612 시트 데이터 불러오기</button></div>' : ''}
          </div>
        </td>
      </tr>
    `);
  } else {
    const isMonthRange = state.rangeMode === '1m';
    const partSections = state.partFilter === 'all'
      ? [
          { key: 'design', label: '디자인 파트', icon: '✦', cls: 'is-design' },
          { key: 'video', label: '영상 파트', icon: '▶', cls: 'is-video' },
        ]
      : [
          state.partFilter === 'video'
            ? { key: 'video', label: '영상 파트', icon: '▶', cls: 'is-video' }
            : { key: 'design', label: '디자인 파트', icon: '✦', cls: 'is-design' },
        ];

    const hasActiveFilter = Boolean(state.searchQuery || state.confirmOnly || state.deadlineOnly || state.myOnly);

    // 담당자별 · 일자별 작업 맵 (접힌 행 히트맵 도트 & 호버 프리뷰용)
    const memberDayTasksMap = new Map();
    for (const t of tasks) {
      const pPart = t.part || 'design';
      const mk = `${pPart}__${t.assignee}__${t.date}`;
      if (!memberDayTasksMap.has(mk)) memberDayTasksMap.set(mk, []);
      memberDayTasksMap.get(mk).push(t);
    }

    for (const sec of partSections) {
      const secProjects = projects.filter((p) => (p.part || 'design') === sec.key);
      const secMembers = displayMembers.filter((m) => {
        const hasFlag = sec.key === 'video' ? Boolean(m.flags?.isVideo) : Boolean(m.flags?.isDesign);
        const hasSecProj = secProjects.some((p) => p.assignee === m.name);
        return hasFlag || hasSecProj;
      });
      const visibleMembers = secMembers.filter((member) => {
        if (state.myOnly && user?.name && member.name !== user.name) return false;
        const mProjs = secProjects.filter((p) => p.assignee === member.name);
        if (hasActiveFilter && mProjs.length === 0) return false;
        return true;
      });

      if (hasActiveFilter && visibleMembers.length === 0) continue;

      if (state.partFilter === 'all') {
        bodyRows.push(`
          <tr class="ct-part-section-row ${sec.cls}">
            <td colspan="2" class="ct-part-section-head">
              <span class="ct-part-sec-badge ${sec.cls}">${sec.icon} ${sec.label}</span>
              <span class="ct-part-sec-cnt">${secProjects.length}개 프로젝트 · ${visibleMembers.length}명</span>
            </td>
            <td colspan="${cols.length}" class="ct-part-section-track"></td>
          </tr>
        `);
      }

      if (visibleMembers.length === 0) {
        bodyRows.push(`
          <tr>
            <td colspan="${cols.length + 2}" class="ct-part-empty-row">
              ${sec.label}에 등록된 인원·프로젝트가 없습니다.
            </td>
          </tr>
        `);
        continue;
      }

      for (const member of visibleMembers) {
        const mProjects = secProjects.filter((p) => p.assignee === member.name);
        const memberKey = `${sec.key}__${member.name}`;
        const isExpanded = isMemberRowExpanded(sec.key, member.name, user, hasActiveFilter);
        const isMeRow = Boolean(user?.name && member.name === user.name);
        renderedMemberKeys.push(memberKey);
        if (isExpanded) expandedMemberCount++;

        const mProjIdSet = new Set(mProjects.map((p) => p.id));
        const mOpenTasks = tasks.filter((t) => mProjIdSet.has(t.projectId) && t.status !== 'done');
        const mConfirmCnt = mOpenTasks.filter((t) => t.status === 'confirm' || t.status === 'revision').length;
        const mUrgentCnt = mOpenTasks.filter((t) => {
          const ref = t.dueDate || (t.isDeadline ? t.date : '');
          const d = getDdayDiff(ref);
          return d !== null && d <= 3;
        }).length;

        const partBadge = sec.key === 'video'
          ? '<span class="badge badge-video">영상</span>'
          : '<span class="badge badge-design">디자인</span>';

        const summaryBadgesHtml = [
          `<span class="ct-member-stat-pill">${mProjects.length}건</span>`,
          mConfirmCnt > 0 ? `<span class="ct-member-stat-pill is-warn">컨펌 ${mConfirmCnt}</span>` : '',
          mUrgentCnt > 0 ? `<span class="ct-member-stat-pill is-danger">마감 ${mUrgentCnt}</span>` : '',
        ].filter(Boolean).join('');

        const memberDateCells = cols.map((c) => {
          if (c.type === 'note') return `<td class="ct-col-note"></td>`;
          const lvKey = `${member.name}__${c.date}`;
          const lv = state.leaves?.[lvKey] || '';
          const lvDisp = isCompact && lv ? lv.slice(0, 2) : lv;
          const dayItems = !isExpanded ? (memberDayTasksMap.get(`${sec.key}__${member.name}__${c.date}`) || []) : [];

          if (!isExpanded && dayItems.length > 0) {
            const hasDead = dayItems.some((t) => t.isDeadline && t.status !== 'done');
            const dotsHtml = dayItems.slice(0, 3).map((t) => {
              const st = getStatusMeta(t.status);
              return `<span class="ct-heat-dot ${st.cls}"></span>`;
            }).join('');
            const moreHtml = dayItems.length > 3 ? `<span class="ct-heat-more">+${dayItems.length - 3}</span>` : '';
            const lvMini = lv ? `<span class="ct-leave-badge is-mini" ${canEdit ? `data-edit-leave="${esc(lvKey)}"` : ''} title="${esc(lv)}">${esc(lvDisp)}</span>` : '';
            return `
              <td class="ct-leave-cell is-collapsed-heat ${c.isWeekend ? 'is-weekend' : ''} ${c.date === today ? 'is-today' : ''}"
                  data-hover-member-day="${esc(`${sec.key}__${member.name}__${c.date}`)}"
                  data-expand-member-key="${esc(memberKey)}">
                <div class="ct-heat-wrap">
                  ${lvMini}
                  <span class="ct-heat-pill ${hasDead ? 'is-deadline' : ''}">${hasDead ? '<span class="ct-heat-star">★</span>' : ''}${dotsHtml}${moreHtml}</span>
                </div>
              </td>
            `;
          }

          return `
            <td class="ct-leave-cell ${c.isWeekend ? 'is-weekend' : ''} ${c.date === today ? 'is-today' : ''}" ${canEdit ? `data-edit-leave="${esc(lvKey)}"` : ''} ${lv ? `title="${esc(lv)}"` : ''}>
              ${lv ? `<span class="ct-leave-badge">${esc(lvDisp)}</span>` : (canEdit ? '<span class="ct-leave-hint">휴</span>' : '')}
            </td>
          `;
        }).join('');

        bodyRows.push(`
          <tr class="ct-member-row ${sec.cls} ${isExpanded ? 'is-expanded' : 'is-collapsed'} ${isMeRow ? 'is-me-row' : ''}">
            <td colspan="2" class="ct-member-head-cell" data-toggle-member-row="${esc(memberKey)}" title="${isExpanded ? '클릭하여 프로젝트 접기' : '클릭하여 진행 중 프로젝트 펼치기'}">
              <div class="ct-member-head-inner">
                <span class="ct-member-name-wrap">
                  <span class="ct-member-chevron" aria-hidden="true">${isExpanded ? '▾' : '▸'}</span>
                  <span class="ct-member-name">${esc(member.name)}</span>
                  ${partBadge}
                  ${summaryBadgesHtml}
                </span>
                ${canEdit ? `<button type="button" class="ct-add-proj-mini" data-add-proj-for="${esc(member.name)}" data-add-proj-part="${sec.key}">+ 추가</button>` : ''}
              </div>
            </td>
            ${memberDateCells}
          </tr>
        `);

        if (!isExpanded) continue;

        if (mProjects.length === 0) {
          bodyRows.push(`
            <tr>
              <td colspan="2" class="ct-col-cat" style="color:var(--muted);font-size:11px;padding:8px;">프로젝트 없음</td>
              <td colspan="${cols.length}" style="color:var(--muted);font-size:11px;padding:8px;">${canEdit ? '좌측 + 추가 버튼으로 프로젝트 행을 추가하세요.' : ''}</td>
            </tr>
          `);
          continue;
        }

        for (const proj of mProjects) {
          const theme = getCategoryTheme(proj.category);
          const { total, done, pct, dday, activeStage, hasBottleneck } = getProjectDeadlineAndProgress(proj.id, tasksByProjId);
          let ddayBadge = '';
          if (dday !== null) {
            const urgent = dday <= 2;
            const lbl = dday < 0 ? `D+${Math.abs(dday)}` : dday === 0 ? '오늘마감' : `D-${dday}`;
            ddayBadge = `<span class="ct-proj-dday ${urgent ? 'is-urgent' : ''}">${lbl}</span>`;
          }
          const stageBadgeHtml = activeStage
            ? `<span class="ct-proj-stage ${activeStage.cls}">${esc(activeStage.label)}</span>`
            : '';

          const dayTds = cols.map((c) => {
            if (c.type === 'note') {
              const noteVal = proj.weeklyNotes?.[c.weekKey] || '';
              const noteLines = noteVal
                ? String(noteVal).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
                : [];
              const inner = isCompact
                ? (noteVal ? `<span class="ct-compact-note-pin">비${noteLines.length > 1 ? `<sup>${noteLines.length}</sup>` : ''}</span>` : (canEdit ? '<span class="ct-note-placeholder">+</span>' : ''))
                : (noteVal ? formatNoteChecklistHtml(noteVal) : (canEdit ? '<span class="ct-note-placeholder">+ 주간 비고</span>' : ''));
              return `
                <td class="ct-col-note ct-note-cell"
                    ${canEdit ? `data-edit-week-note="${esc(proj.id)}__${esc(c.weekKey)}"` : ''}
                    ${noteVal ? `data-hover-note="${esc(proj.id)}__${esc(c.weekKey)}"` : ''}>
                  ${inner}
                </td>
              `;
            }

            const cellKey = `${proj.id}__${c.date}`;
            const cellTasks = tasksByKey.get(cellKey) || [];
            const hasLeave = Boolean(state.leaves?.[`${member.name}__${c.date}`]);

            let cellBodyHtml = '';
            if (isCompact) {
              cellBodyHtml = renderCompactCellHtml(cellTasks, cellKey, canEdit, isMonthRange);
            } else {
              const isAddingHere = canEdit && state.inlineCellKey === cellKey;
              const chipsHtml = cellTasks.map((t) => renderDetailTaskChipHtml(t, canEdit)).join('');
              const inlineAddHtml = isAddingHere
                ? `
                  <div class="ct-inline-input-wrap" data-inline-add-wrap="${esc(cellKey)}">
                    <textarea class="ct-inline-textarea" data-inline-add-input="${esc(cellKey)}" rows="2" placeholder="업무 입력 후 Enter"></textarea>
                    <div class="ct-inline-actions">
                      <span class="ct-inline-hint">Enter 저장</span>
                      <div class="ct-inline-btns">
                        <button type="button" class="ct-inline-cancel" data-inline-cancel="1">취소</button>
                        <button type="button" class="ct-inline-save" data-inline-add-save="${esc(cellKey)}">추가</button>
                      </div>
                    </div>
                  </div>
                `
                : (canEdit ? `<button type="button" class="ct-cell-add-trigger" data-start-inline-add="${esc(cellKey)}">+ 추가</button>` : '');
              cellBodyHtml = `<div class="ct-cell-stack">${chipsHtml}${inlineAddHtml}</div>`;
            }

            return `
              <td class="ct-col-day ct-task-cell ${c.isWeekend ? 'is-weekend' : ''} ${c.date === today ? 'is-today' : ''} ${hasLeave ? 'is-leave-overlay' : ''}"
                  data-drop-cell="${esc(cellKey)}"
                  data-hover-cell="${esc(cellKey)}">
                ${cellBodyHtml}
              </td>
            `;
          }).join('');

          bodyRows.push(`
            <tr class="ct-proj-row ${hasBottleneck ? 'has-bottleneck' : ''}" style="--row-accent:${theme.accent};--row-bg:${theme.bg};">
              <td class="ct-col-cat">
                <span class="ct-cat-badge" style="--accent:${theme.accent};--row-bg:${theme.bg};">${esc(proj.category)}</span>
              </td>
              <td class="ct-col-proj ${hasBottleneck ? 'has-bottleneck' : ''}" data-hover-proj="${esc(proj.id)}">
                <div class="ct-proj-cell-inner" ${canEdit ? `data-edit-project="${esc(proj.id)}"` : ''}>
                  <span class="ct-proj-title" title="${esc(proj.title)}">${esc(proj.title)}</span>
                  <div class="ct-proj-meta-row">
                    ${stageBadgeHtml}
                    ${ddayBadge}
                    ${total > 0 ? `<span class="ct-proj-prog">${done}/${total}</span>` : ''}
                  </div>
                  ${total > 0 ? `<div class="ct-proj-prog-track"><div class="ct-proj-prog-fill ${pct === 100 ? 'is-done' : ''}" style="width:${pct}%"></div></div>` : ''}
                </div>
              </td>
              ${dayTds}
            </tr>
          `);
        }
      }
    }
  }

  // 상단 '모두 펼치기 / 모두 접기' 버튼 상태 동기화
  const toggleAllBtn = $('btnToggleAllMembers');
  if (toggleAllBtn) {
    const hasRows = renderedMemberKeys.length > 0;
    toggleAllBtn.classList.toggle('hidden', !hasRows);
    const allOpen = hasRows && expandedMemberCount === renderedMemberKeys.length;
    toggleAllBtn.dataset.nextExpandAll = allOpen ? '0' : '1';
    toggleAllBtn.dataset.visibleMemberKeys = renderedMemberKeys.join('|');
    toggleAllBtn.textContent = allOpen ? '모두 접기 ▴' : '모두 펼치기 ▾';
    toggleAllBtn.classList.toggle('active', allOpen);
  }

  const wrapEl = $('desktopTimelineWrap');
  wrapEl.innerHTML = `
    <table class="ct-table ${isCompact ? 'is-compact' : ''} is-range-${state.rangeMode}">
      <thead>
        <tr class="ct-head-team">
          <th colspan="2" class="ct-col-cat ct-team-label">팀일정</th>
          ${teamEventCells}
        </tr>
        <tr class="ct-head-dates">
          <th class="ct-col-cat ct-corner-hdr">구분</th>
          <th class="ct-col-proj ct-corner-hdr">프로젝트</th>
          ${dateCells}
        </tr>
      </thead>
      <tbody>
        ${bodyRows.join('')}
      </tbody>
    </table>
  `;

  if (savedScrollLeft > 0) wrapEl.scrollLeft = savedScrollLeft;
  if (savedScrollTop > 0) wrapEl.scrollTop = savedScrollTop;

  if (state.inlineCellKey) {
    const ta = document.querySelector(`[data-inline-add-input="${CSS.escape(state.inlineCellKey)}"]`);
    if (ta) ta.focus();
  } else if (state.inlineTaskId) {
    const ta = document.querySelector(`[data-inline-edit-input="${CSS.escape(state.inlineTaskId)}"]`);
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }

  renderMobileTimeline(displayMembers, projects, tasks, canEdit, today, user, tasksByProjId);
}

function inferQuickStatusFromText(rawText) {
  const s = String(rawText || '');
  if (/완료|수령완료/.test(s)) return 'done';
  if (/발주|납품/.test(s)) return 'order';
  if (/수정\s*요청/.test(s)) return 'revision';
  if (/컨펌\s*대기|확인\s*필요/.test(s)) return 'confirm';
  if (/시안\s*공유|공유/.test(s)) return 'shared';
  return 'working';
}

function renderMobileTimeline(displayMembers, projects, tasks, canEdit, today, user, tasksByProjId) {
  const wrap = $('mobileTimelineWrap');
  if (!wrap) return;

  const kwChipsHtml = (targetInputAttr) => QUICK_TASK_KEYWORDS.map(
    (kw) => `<button type="button" class="quick-kw-chip" data-inline-kw="${esc(kw.text)}" data-kw-target="${esc(targetInputAttr)}">+ ${esc(kw.text)}</button>`
  ).join('');

  if (state.mobileViewMode !== 'day') {
    if (projects.length === 0) {
      wrap.innerHTML = '<div class="grouped-empty-state">표시할 프로젝트가 없습니다.</div>';
      return;
    }

    const curWeekDates = getWeekDates(today);
    const curWeekKey = curWeekDates[0];
    const monToFri = curWeekDates.slice(0, 5);
    const dowsShort = ['월', '화', '수', '목', '금'];
    const hasActiveFilter = Boolean(state.searchQuery || state.confirmOnly || state.deadlineOnly || state.myOnly);

    // 프로젝트별 날짜 작업 맵 (미니 주간 바 렌더링용)
    const projDayMap = new Map();
    for (const t of tasks) {
      const k = `${t.projectId}__${t.date}`;
      let arr = projDayMap.get(k);
      if (!arr) { arr = []; projDayMap.set(k, arr); }
      arr.push(t);
    }

    // 미리 계산한 D-Day 맵으로 O(P log P) 정렬 최적화
    const projMetaCache = new Map();
    for (const p of projects) {
      projMetaCache.set(p.id, getProjectDeadlineAndProgress(p.id, tasksByProjId));
    }

    const renderProjCard = (proj) => {
      const theme = getCategoryTheme(proj.category);
      const { total, done, pct, dday, activeStage, hasBottleneck } = projMetaCache.get(proj.id) || getProjectDeadlineAndProgress(proj.id, tasksByProjId);
      const mStagePill = activeStage
        ? `<span class="ct-proj-stage ${activeStage.cls}">${esc(activeStage.label)}</span>`
        : '';
      const pTasks = (tasksByProjId ? (tasksByProjId.get(proj.id) || []) : tasks.filter((t) => t.projectId === proj.id))
        .filter((t) => tasks.includes(t))
        .slice()
        .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

      const todayOrRecent = pTasks.filter((t) => t.date === today || (t.date < today && t.status !== 'done')).slice(-2);
      const upcoming = pTasks.filter((t) => t.date > today && t.status !== 'done').slice(0, 3);
      const weekNote = proj.weeklyNotes?.[curWeekKey] || Object.values(proj.weeklyNotes || {}).slice(-1)[0] || '';

      let ddayPill = '';
      if (dday !== null) {
        const urgent = dday <= 2;
        const txt = dday < 0 ? `지연 D+${Math.abs(dday)}` : dday === 0 ? '오늘 마감' : `마감 D-${dday}`;
        ddayPill = `<span class="badge ${urgent ? 'badge-danger' : 'badge-warn'}">${txt}</span>`;
      }

      // 월~금 5칸 미니 주간 타임라인 바
      const miniWeekHtml = `
        <div class="m-po-mini-week" aria-label="이번 주 진행 흐름">
          ${monToFri.map((ds, i) => {
            const list = projDayMap.get(`${proj.id}__${ds}`) || [];
            const hasDead = list.some((t) => t.isDeadline && t.status !== 'done');
            const isT = ds === today;
            const dots = list.slice(0, 3).map((t) => `<span class="m-mw-dot ${getStatusMeta(t.status).cls}"></span>`).join('');
            const openId = (list.find((t) => t.status !== 'done') || list[0])?.id || '';
            return `
              <button type="button" class="m-mw-cell ${isT ? 'is-today' : ''} ${list.length > 0 ? 'has-items' : ''} ${hasDead ? 'is-deadline' : ''}"
                ${openId ? `data-task-chip="${esc(openId)}"` : (canEdit ? `data-quick-open-new-task="${esc(proj.id)}__${esc(ds)}"` : '')}>
                <span class="m-mw-dow">${dowsShort[i]}<em>${Number(ds.slice(8, 10))}</em></span>
                <span class="m-mw-dots">${hasDead ? '<i class="m-mw-star">★</i>' : ''}${dots || '<span class="m-mw-empty"></span>'}</span>
              </button>
            `;
          }).join('')}
        </div>
      `;

      const renderMiniRow = (t) => {
        const st = getStatusMeta(t.status);
        return `
          <div class="m-po-task-item ${t.status === 'done' ? 'is-done' : ''}" data-task-chip="${esc(t.id)}">
            <div class="m-po-task-left">
              <span class="m-po-task-date">${esc(formatShortDate(t.date))}</span>
              <span class="m-po-task-txt">${t.isDeadline ? '★ ' : ''}${esc(t.text)}</span>
            </div>
            <div class="m-po-task-actions">
              <button type="button" class="ct-status-pill ${st.cls}" ${canEdit ? `data-status-popover="${esc(t.id)}"` : ''}>${esc(st.label)}${canEdit ? ' ▾' : ''}</button>
              ${canEdit ? `<button type="button" class="ct-done-quick-btn ${t.status === 'done' ? 'is-done' : ''}" data-toggle-done-task="${esc(t.id)}" aria-label="완료 처리">✓</button>` : ''}
            </div>
          </div>
        `;
      };

      const quickAddHtml = canEdit
        ? `
          <form class="m-quick-add-form" data-m-quick-add-proj="${esc(proj.id)}" data-m-quick-add-date="${esc(today)}">
            <div class="m-qa-input-row">
              <input type="text" class="input m-qa-input" data-qa-input-key="proj_${esc(proj.id)}" placeholder="+ 오늘 업무 바로 입력..." autocomplete="off" />
              <button type="submit" class="btn btn-primary btn-sm m-qa-submit">추가</button>
            </div>
            <div class="quick-kw-row">${kwChipsHtml(`proj_${proj.id}`)}</div>
          </form>
        `
        : '';

      return `
        <div class="m-po-card ${hasBottleneck ? 'has-bottleneck' : ''}" style="--accent:${theme.accent};--row-bg:${theme.bg};">
          <div class="m-po-head">
            <div class="m-po-head-left" ${canEdit ? `data-edit-project="${esc(proj.id)}"` : ''}>
              <div class="m-po-title-line">
                <span class="ct-cat-badge" style="--accent:${theme.accent};--row-bg:var(--surface);">${esc(proj.category)}</span>
                <span class="m-po-title">${esc(proj.title)}</span>
              </div>
              <div class="m-po-owner-line">
                ${mStagePill}
                ${ddayPill}
                ${total > 0 ? `<span>완료 ${done}/${total} (${pct}%)</span>` : ''}
              </div>
            </div>
            ${canEdit ? `<button type="button" class="ct-add-proj-mini" data-quick-open-new-task="${esc(proj.id)}__${esc(today)}">상세 +</button>` : ''}
          </div>
          <div class="m-po-progress-track"><div class="m-po-progress-fill" style="width:${pct}%"></div></div>
          ${miniWeekHtml}
          <div class="m-po-body">
            ${todayOrRecent.length > 0 ? `
              <div>
                <div class="m-po-section-lbl">진행 중 · 오늘</div>
                <div style="display:flex;flex-direction:column;gap:4px;">${todayOrRecent.map(renderMiniRow).join('')}</div>
              </div>
            ` : ''}
            ${upcoming.length > 0 ? `
              <div>
                <div class="m-po-section-lbl">앞으로 할 일</div>
                <div style="display:flex;flex-direction:column;gap:4px;">${upcoming.map(renderMiniRow).join('')}</div>
              </div>
            ` : ''}
            ${todayOrRecent.length === 0 && upcoming.length === 0 ? '<div style="font-size:11.5px;color:var(--muted);">예정된 미완료 작업이 없습니다.</div>' : ''}
            ${weekNote ? `<div class="m-po-note"><div class="m-po-note-head">📌 제작물 · 주간 비고</div>${formatNoteChecklistHtml(weekNote)}</div>` : ''}
            ${quickAddHtml}
          </div>
        </div>
      `;
    };

    const partSections = state.partFilter === 'all'
      ? [
          { key: 'design', label: '디자인 파트', icon: '✦', cls: 'is-design' },
          { key: 'video', label: '영상 파트', icon: '▶', cls: 'is-video' },
        ]
      : [
          state.partFilter === 'video'
            ? { key: 'video', label: '영상 파트', icon: '▶', cls: 'is-video' }
            : { key: 'design', label: '디자인 파트', icon: '✦', cls: 'is-design' },
        ];

    const mRenderedKeys = [];
    let mExpandedCnt = 0;
    const blocks = [];

    for (const sec of partSections) {
      const secProjs = projects.filter((p) => (p.part || 'design') === sec.key);
      if (secProjs.length === 0) continue;

      const secMembers = displayMembers.filter((m) => secProjs.some((p) => p.assignee === m.name));
      if (secMembers.length === 0) continue;

      if (state.partFilter === 'all') {
        blocks.push(`<div class="m-part-section-head ${sec.cls}"><span>${sec.icon} ${sec.label}</span><small>${secProjs.length}개 프로젝트 · ${secMembers.length}명</small></div>`);
      }

      for (const m of secMembers) {
        const mProjs = secProjs
          .filter((p) => p.assignee === m.name)
          .sort((a, b) => {
            const da = projMetaCache.get(a.id)?.dday ?? null;
            const db = projMetaCache.get(b.id)?.dday ?? null;
            const wa = da !== null && da <= 7 ? da : 999;
            const wb = db !== null && db <= 7 ? db : 999;
            if (wa !== wb) return wa - wb;
            return (a.sortOrder || 0) - (b.sortOrder || 0);
          });
        const mKey = `${sec.key}__${m.name}`;
        const isOpen = isMemberRowExpanded(sec.key, m.name, user, hasActiveFilter);
        const isMe = Boolean(user?.name && m.name === user.name);
        mRenderedKeys.push(mKey);
        if (isOpen) mExpandedCnt++;

        const mProjIdSet = new Set(mProjs.map((p) => p.id));
        const mOpenTasks = tasks.filter((t) => mProjIdSet.has(t.projectId) && t.status !== 'done');
        const mConfirmCnt = mOpenTasks.filter((t) => t.status === 'confirm' || t.status === 'revision').length;
        const mUrgentCnt = mOpenTasks.filter((t) => {
          const d = getDdayDiff(t.dueDate || (t.isDeadline ? t.date : ''));
          return d !== null && d <= 3;
        }).length;

        blocks.push(`
          <div class="m-acc-group ${isOpen ? 'is-expanded' : 'is-collapsed'} ${isMe ? 'is-me' : ''}">
            <button type="button" class="m-acc-head" data-toggle-member-row="${esc(mKey)}" aria-expanded="${isOpen ? 'true' : 'false'}">
              <span class="m-acc-head-left">
                <span class="ct-member-chevron" aria-hidden="true">${isOpen ? '▾' : '▸'}</span>
                <strong class="m-acc-name">${esc(m.name)}</strong>
                <span class="ct-member-stat-pill">${mProjs.length}개</span>
                ${mConfirmCnt > 0 ? `<span class="ct-member-stat-pill is-warn">컨펌 ${mConfirmCnt}</span>` : ''}
                ${mUrgentCnt > 0 ? `<span class="ct-member-stat-pill is-danger">마감 ${mUrgentCnt}</span>` : ''}
              </span>
              <span class="m-acc-hint">${isOpen ? '접기' : '펼치기'}</span>
            </button>
            ${isOpen ? `<div class="m-acc-body">${mProjs.map(renderProjCard).join('')}</div>` : ''}
          </div>
        `);
      }
    }

    const allOpenMob = mRenderedKeys.length > 0 && mExpandedCnt === mRenderedKeys.length;
    const mobAccBar = mRenderedKeys.length > 1
      ? `
        <div class="m-acc-toolbar">
          <span class="m-acc-toolbar-info">담당자 ${mRenderedKeys.length}명 중 ${mExpandedCnt}명 펼침</span>
          <button type="button" class="chip m-acc-toggle-all" data-mob-toggle-all="${allOpenMob ? '0' : '1'}" data-visible-member-keys="${esc(mRenderedKeys.join('|'))}">${allOpenMob ? '모두 접기 ▴' : '모두 펼치기 ▾'}</button>
        </div>
      `
      : '';

    wrap.innerHTML = `${mobAccBar}<div class="m-proj-overview-list">${blocks.join('')}</div>`;
    return;
  }

  // 모바일 일자별 집중 뷰 (기본 뷰)
  const selDate = state.mobileSelectedDate || today;
  const weekDates = getWeekDates(selDate);
  const dowsKr = ['일', '월', '화', '수', '목', '금', '토'];

  const stripHtml = `
    <div class="m-date-strip" id="creativeMobileDateStrip">
      ${weekDates.map((ds) => {
        const d = new Date(`${ds}T00:00:00+09:00`);
        const dow = d.getDay();
        const dayList = tasks.filter((t) => t.date === ds);
        const cnt = dayList.length;
        const hasUrgent = dayList.some((t) => t.status === 'revision' || (t.isDeadline && t.status !== 'done'));
        const hasConfirm = dayList.some((t) => t.status === 'confirm');
        const cls = [
          ds === selDate ? 'active' : '',
          ds === today ? 'is-today' : '',
          dow === 0 ? 'is-sun' : '',
          dow === 6 ? 'is-sat' : '',
          cnt === 0 ? 'is-empty' : '',
        ].filter(Boolean).join(' ');
        const dotCls = hasUrgent ? 'is-danger' : hasConfirm ? 'is-warn' : '';
        const metaHtml = cnt > 0
          ? `<span class="m-date-meta">${dotCls ? `<span class="m-date-dot ${dotCls}" aria-hidden="true"></span>` : ''}<span class="m-date-cnt">${cnt}건</span></span>`
          : '<span class="m-date-meta is-empty" aria-hidden="true"></span>';
        return `
          <button type="button" class="m-date-btn ${cls}" data-m-select-date="${esc(ds)}" aria-label="${Number(ds.slice(8, 10))}일 ${dowsKr[dow]}요일 작업 ${cnt}건">
            <span class="m-date-dow">${dowsKr[dow]}</span>
            <span class="m-date-num">${Number(ds.slice(8, 10))}</span>
            ${metaHtml}
          </button>
        `;
      }).join('')}
    </div>
  `;

  const teamEv = state.teamEvents?.[selDate] || '';
  const teamBanner = teamEv ? `<div class="m-team-event-banner">팀일정 · ${esc(teamEv)}</div>` : '';

  // 모바일 일자별 1줄 빠른 입력 바 (본인 프로젝트 우선 선택)
  const myFirstProj = projects.find((p) => user?.name && p.assignee === user.name) || projects[0];
  const dayQuickAddHtml = canEdit && projects.length > 0
    ? `
      <form class="m-day-quick-add" data-m-day-quick-add="${esc(selDate)}">
        <div class="m-day-qa-top">
          <select class="select m-day-qa-proj" data-day-qa-proj="1" aria-label="프로젝트 선택">
            ${projects.map((p) => `<option value="${esc(p.id)}" ${myFirstProj && p.id === myFirstProj.id ? 'selected' : ''}>[${esc(p.assignee)}] ${esc(p.category)} · ${esc(p.title)}</option>`).join('')}
          </select>
        </div>
        <div class="m-qa-input-row">
          <input type="text" class="input m-qa-input" data-qa-input-key="day_quick" placeholder="+ ${esc(formatShortDate(selDate))} 업무 바로 입력..." autocomplete="off" />
          <button type="submit" class="btn btn-primary btn-sm m-qa-submit">추가</button>
        </div>
        <div class="quick-kw-row">${kwChipsHtml('day_quick')}</div>
      </form>
    `
    : '';

  const dayPartSections = state.partFilter === 'all'
    ? [
        { key: 'design', label: '디자인 파트', icon: '✦', cls: 'is-design' },
        { key: 'video', label: '영상 파트', icon: '▶', cls: 'is-video' },
      ]
    : [
        state.partFilter === 'video'
          ? { key: 'video', label: '영상 파트', icon: '▶', cls: 'is-video' }
          : { key: 'design', label: '디자인 파트', icon: '✦', cls: 'is-design' },
      ];

  const memberCards = [];
  for (const sec of dayPartSections) {
    const secProjects = projects.filter((p) => (p.part || 'design') === sec.key);
    const secMembers = displayMembers.filter((m) => (sec.key === 'video' ? m.flags?.isVideo : m.flags?.isDesign) || secProjects.some((p) => p.assignee === m.name));
    const secCards = [];

    for (const m of secMembers) {
      const mProjects = secProjects.filter((p) => p.assignee === m.name);
      const leaveText = state.leaves?.[`${m.name}__${selDate}`] || '';
      const dayProjBlocks = [];

      for (const p of mProjects) {
        const pTasks = tasks.filter((t) => t.projectId === p.id && t.date === selDate);
        if (pTasks.length === 0) continue;
        const theme = getCategoryTheme(p.category);
        dayProjBlocks.push(`
          <div class="m-proj-group">
            <div class="m-proj-group-head">
              <span class="ct-cat-badge" style="--accent:${theme.accent};--row-bg:${theme.bg};">${esc(p.category)} · ${esc(p.title)}</span>
              ${canEdit ? `<button type="button" class="ct-add-proj-mini" data-quick-open-new-task="${esc(p.id)}__${esc(selDate)}">+ 상세</button>` : ''}
            </div>
            ${pTasks.map((t) => renderDetailTaskChipHtml(t, canEdit)).join('')}
          </div>
        `);
      }

      if (dayProjBlocks.length === 0 && !leaveText) continue;
      secCards.push(`
        <div class="m-member-card">
          <div class="m-member-card-head">
            <span>${esc(m.name)}</span>
            ${leaveText ? `<span class="ct-leave-badge">${esc(leaveText)}</span>` : ''}
          </div>
          <div class="m-member-card-body">
            ${dayProjBlocks.join('') || '<div style="font-size:11.5px;color:var(--muted);">휴무일입니다.</div>'}
          </div>
        </div>
      `);
    }

    if (secCards.length > 0) {
      if (state.partFilter === 'all') {
        memberCards.push(`<div class="m-part-section-head ${sec.cls}"><span>${sec.icon} ${sec.label}</span><small>${secCards.length}명</small></div>`);
      }
      memberCards.push(...secCards);
    }
  }

  wrap.innerHTML = `
    ${stripHtml}
    ${teamBanner}
    ${dayQuickAddHtml}
    ${memberCards.length > 0 ? memberCards.join('') : '<div class="grouped-empty-state">선택한 날짜에 등록된 작업이 없습니다.</div>'}
  `;
}

// =========================================================
// 리치 플로팅 호버 프리뷰 카드
// =========================================================
function positionHoverCard(anchorEl) {
  const card = $('ctHoverCard');
  if (!card || !anchorEl) return;
  const rect = anchorEl.getBoundingClientRect();
  card.classList.remove('hidden');
  const cw = card.offsetWidth || 318;
  const ch = card.offsetHeight || 200;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = rect.right + 10;
  if (left + cw > vw - 12) left = rect.left - cw - 10;
  if (left < 12) left = Math.max(12, Math.min(vw - cw - 12, rect.left));

  let top = rect.top - 6;
  if (top + ch > vh - 12) top = vh - ch - 12;
  if (top < 12) top = 12;

  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
}

export function hideHoverCard() {
  if (hoverTimer) {
    clearTimeout(hoverTimer);
    hoverTimer = 0;
  }
  const card = $('ctHoverCard');
  if (card) card.classList.add('hidden');
}

function formatHoverOneLine(raw) {
  return String(raw || '').replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function showCellHoverCard(cellEl, cellKey) {
  const card = $('ctHoverCard');
  if (!card || window.innerWidth < 768) return;
  const [projId, dateStr] = cellKey.split('__');
  const proj = state.projects.find((p) => p.id === projId);
  if (!proj) return;

  const dayTasks = state.tasks.filter((t) => t.projectId === projId && t.date === dateStr);
  const upcomingTasks = state.tasks
    .filter((t) => t.projectId === projId && t.date > dateStr && t.status !== 'done')
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .slice(0, 4);

  const weekKey = getWeekDates(dateStr)[0];
  const weekNote = proj.weeklyNotes?.[weekKey] || '';

  if (dayTasks.length === 0 && upcomingTasks.length === 0 && !weekNote) {
    hideHoverCard();
    return;
  }

  const theme = getCategoryTheme(proj.category);
  card.style.setProperty('--hover-accent', theme.accent);

  const dayHtml = dayTasks.length > 0
    ? `
      <div>
        <div class="ct-hc-sec-title">이 날의 작업 (${dayTasks.length}건)</div>
        <div class="ct-hc-list">
          ${dayTasks.map((t) => {
            const st = getStatusMeta(t.status);
            const cmtCnt = Array.isArray(t.comments) ? t.comments.length : 0;
            const lineTxt = formatHoverOneLine(t.text);
            return `
              <div class="ct-hc-row">
                <span class="ct-status-pill ${st.cls}">${esc(st.label)}</span>
                <span class="ct-hc-row-text">${t.isDeadline ? '<strong style="color:var(--danger);">★ </strong>' : ''}${esc(lineTxt)}</span>
                ${cmtCnt > 0 ? `<span class="ct-comment-mini">💬${cmtCnt}</span>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `
    : `<div class="ct-hc-sec-title" style="font-weight:600;">이 날짜에는 등록된 작업이 없습니다.</div>`;

  const upHtml = upcomingTasks.length > 0
    ? `
      <div>
        <div class="ct-hc-sec-title">앞으로 해야 할 일 · 마감</div>
        <div class="ct-hc-list">
          ${upcomingTasks.map((t) => {
            const dday = getDdayDiff(t.dueDate || t.date);
            const dLbl = dday === 0 ? '오늘' : dday !== null && dday > 0 && dday <= 7 ? `D-${dday}` : formatShortDate(t.date);
            return `
              <div class="ct-hc-upcoming-row">
                <span class="ct-hc-upcoming-date ${t.isDeadline || (dday !== null && dday <= 2) ? 'is-deadline' : ''}">${esc(dLbl)}</span>
                <span class="ct-hc-upcoming-text">${t.isDeadline ? '★ ' : ''}${esc(formatHoverOneLine(t.text))}</span>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `
    : '';

  const noteHtml = weekNote
    ? `<div><div class="ct-hc-sec-title">이번 주 비고 · 제작물</div><div class="ct-hc-note-box">${formatNoteChecklistHtml(weekNote)}</div></div>`
    : '';

  card.innerHTML = `
    <div class="ct-hc-head">
      <div class="ct-hc-head-main">
        <div class="ct-hc-proj">[${esc(proj.category)}] ${esc(formatHoverOneLine(proj.title))}</div>
        <div class="ct-hc-sub">${esc(proj.assignee)} · ${proj.part === 'video' ? '영상' : '디자인'}</div>
      </div>
      <span class="ct-hc-date-pill">${esc(formatShortDate(dateStr))}</span>
    </div>
    ${dayHtml}
    ${upHtml}
    ${noteHtml}
  `;
  positionHoverCard(cellEl);
}

function showProjectHoverCard(el, projId) {
  const card = $('ctHoverCard');
  if (!card || window.innerWidth < 768) return;
  const proj = state.projects.find((p) => p.id === projId);
  if (!proj) return;
  const today = getTodayKstStr();
  const theme = getCategoryTheme(proj.category);
  card.style.setProperty('--hover-accent', theme.accent);

  const pTasks = state.tasks.filter((t) => t.projectId === projId).sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const recentDone = pTasks.filter((t) => t.date <= today).slice(-3);
  const upcoming = pTasks.filter((t) => t.date >= today && t.status !== 'done').slice(0, 4);

  card.innerHTML = `
    <div class="ct-hc-head">
      <div class="ct-hc-head-main">
        <div class="ct-hc-proj">[${esc(proj.category)}] ${esc(formatHoverOneLine(proj.title))}</div>
        <div class="ct-hc-sub">${esc(proj.assignee)} · 총 ${pTasks.length}건 중 ${pTasks.filter((t) => t.status === 'done').length}건 완료</div>
      </div>
      <span class="badge ${proj.part === 'video' ? 'badge-video' : 'badge-design'}">${proj.part === 'video' ? '영상' : '디자인'}</span>
    </div>
    ${recentDone.length > 0 ? `
      <div>
        <div class="ct-hc-sec-title">최근 진행 내역</div>
        <div class="ct-hc-list">
          ${recentDone.map((t) => `<div class="ct-hc-upcoming-row"><span class="ct-hc-upcoming-date">${esc(formatShortDate(t.date))}</span><span class="ct-hc-upcoming-text">${esc(formatHoverOneLine(t.text))}</span></div>`).join('')}
        </div>
      </div>
    ` : ''}
    ${upcoming.length > 0 ? `
      <div>
        <div class="ct-hc-sec-title">앞으로 해야 할 일</div>
        <div class="ct-hc-list">
          ${upcoming.map((t) => `<div class="ct-hc-upcoming-row"><span class="ct-hc-upcoming-date ${t.isDeadline ? 'is-deadline' : ''}">${esc(formatShortDate(t.dueDate || t.date))}</span><span class="ct-hc-upcoming-text">${t.isDeadline ? '★ ' : ''}${esc(formatHoverOneLine(t.text))}</span></div>`).join('')}
        </div>
      </div>
    ` : '<div class="ct-hc-sec-title">예정된 미완료 작업이 없습니다.</div>'}
  `;
  positionHoverCard(el);
}

function showMemberDayHoverCard(el, rawKey) {
  const card = $('ctHoverCard');
  if (!card || window.innerWidth < 768 || !rawKey) return;
  const [partKey, memberName, dateStr] = rawKey.split('__');
  const dayTasks = state.tasks.filter(
    (t) => (t.part || 'design') === partKey && t.assignee === memberName && t.date === dateStr
  );
  if (dayTasks.length === 0) return;

  card.style.setProperty('--hover-accent', partKey === 'video' ? '#2563eb' : '#db2777');
  const rowsHtml = dayTasks.map((t) => {
    const st = getStatusMeta(t.status);
    const cat = t.category ? `[${t.category}] ` : '';
    return `
      <div class="ct-hc-row">
        <span class="ct-status-pill ${st.cls}">${esc(st.label)}</span>
        <span class="ct-hc-row-text">${t.isDeadline ? '<strong style="color:var(--danger);">★ </strong>' : ''}${esc(cat + formatHoverOneLine(t.text))}</span>
      </div>
    `;
  }).join('');

  card.innerHTML = `
    <div class="ct-hc-head">
      <div class="ct-hc-head-main">
        <div class="ct-hc-proj">${esc(memberName)} · ${partKey === 'video' ? '영상' : '디자인'}</div>
        <div class="ct-hc-sub">당일 작업 ${dayTasks.length}건 · 클릭하여 프로젝트 펼치기</div>
      </div>
      <span class="ct-hc-date-pill">${esc(formatShortDate(dateStr))}</span>
    </div>
    <div class="ct-hc-list">${rowsHtml}</div>
  `;
  positionHoverCard(el);
}

function showSimpleHoverCard(el, title, badgeText, bodyText, isNote = false) {
  const card = $('ctHoverCard');
  if (!card || window.innerWidth < 768 || !bodyText) return;
  card.style.setProperty('--hover-accent', isNote ? '#eab308' : '#29298c');
  card.innerHTML = `
    <div class="ct-hc-head">
      <div class="ct-hc-proj">${esc(title)}</div>
      <span class="ct-hc-date-pill">${esc(badgeText)}</span>
    </div>
    <div class="${isNote ? 'ct-hc-note-box' : 'ct-hc-simple-body'}">${esc(bodyText)}</div>
  `;
  positionHoverCard(el);
}

async function commitInlineAdd(cellKey, rawText) {
  const text = String(rawText || '').trim();
  state.inlineCellKey = '';
  if (!text) { renderTimelineTab(); return; }
  const [projId, date] = cellKey.split('__');
  const proj = state.projects.find((p) => p.id === projId);
  if (!proj) return;
  await saveCreativeTask('', {
    projectId: proj.id,
    assignee: proj.assignee,
    part: proj.part || 'design',
    category: proj.category || '기타',
    date,
    dueDate: '',
    text,
    status: 'working',
    tags: [],
    isDeadline: /마감|발주|납품/.test(text),
  });
  showToast('업무가 즉시 추가되었습니다.');
}

async function commitInlineEdit(taskId, rawText) {
  const text = String(rawText || '').trim();
  state.inlineTaskId = '';
  if (!text) { renderTimelineTab(); return; }
  await saveCreativeTask(taskId, { text });
  showToast('업무 내용이 수정되었습니다.');
}

export function bindTimelineEvents(switchTabFn) {
  const root = $('tab-timeline');
  if (!root) return;

  root.addEventListener('pointerover', (e) => {
    if (window.innerWidth < 768 || state.inlineCellKey || state.inlineTaskId) return;
    const cell = e.target.closest('[data-hover-cell]');
    const projEl = e.target.closest('[data-hover-proj]');
    const noteEl = e.target.closest('[data-hover-note]');
    const teamEl = e.target.closest('[data-hover-team]');
    const memDayEl = e.target.closest('[data-hover-member-day]');

    if (!cell && !projEl && !noteEl && !teamEl && !memDayEl) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      if (cell) showCellHoverCard(cell, cell.dataset.hoverCell);
      else if (memDayEl) showMemberDayHoverCard(memDayEl, memDayEl.dataset.hoverMemberDay);
      else if (projEl) showProjectHoverCard(projEl, projEl.dataset.hoverProj);
      else if (noteEl) {
        const [pid, wk] = noteEl.dataset.hoverNote.split('__');
        const p = state.projects.find((x) => x.id === pid);
        if (p?.weeklyNotes?.[wk]) showSimpleHoverCard(noteEl, `[${p.category}] ${p.title}`, '주간 비고', p.weeklyNotes[wk], true);
      } else if (teamEl) {
        const ds = teamEl.dataset.hoverTeam;
        if (state.teamEvents?.[ds]) showSimpleHoverCard(teamEl, '팀일정', formatShortDate(ds), state.teamEvents[ds], false);
      }
    }, 85);
  });

  root.addEventListener('pointerout', (e) => {
    const related = e.relatedTarget;
    if (related && related.closest && related.closest('[data-hover-cell], [data-hover-member-day], [data-hover-proj], [data-hover-note], [data-hover-team]')) {
      return;
    }
    hideHoverCard();
  });

  root.addEventListener('click', async (e) => {
    hideHoverCard();
    const t = e.target;
    const user = getEffectiveUser();
    const canEdit = canEditCreativeBoard(user);

    const qImpBtn = t.closest('[data-quick-import-2612]');
    if (qImpBtn && canEdit) {
      qImpBtn.disabled = true;
      try {
        showToast('주간캘린더_2612 시트 데이터를 불러오는 중...');
        const res = await importRealDesignSheetData();
        state.anchorDate = '2026-12-21';
        state.mobileSelectedDate = '2026-12-22';
        state.rangeMode = '1m';
        ensureCreativeTasksCoverDate('2026-12-21');
        showToast(`주간캘린더_2612 데이터 불러오기 완료! (프로젝트 ${res.projects} · 작업 ${res.tasks} · 요청 ${res.requests})`);
      } catch (err) {
        showToast(`불러오기 실패: ${err?.message || '권한 또는 네트워크 오류'}`, 'danger', 4200);
      } finally {
        qImpBtn.disabled = false;
      }
      return;
    }

    const pBtn = t.closest('[data-pulse-cr]');
    if (pBtn) {
      const act = pBtn.dataset.pulseCr;
      if (act === 'today') {
        state.anchorDate = getTodayKstStr();
        state.mobileSelectedDate = state.anchorDate;
        state.confirmOnly = false;
        state.deadlineOnly = false;
        renderTimelineTab();
      } else if (act === 'confirm') {
        state.confirmOnly = !state.confirmOnly;
        renderTimelineTab();
      } else if (act === 'deadline') {
        state.deadlineOnly = !state.deadlineOnly;
        renderTimelineTab();
      } else if (act === 'requests' && switchTabFn) {
        switchTabFn('requests');
      }
      return;
    }

    const mDateBtn = t.closest('[data-m-select-date]');
    if (mDateBtn) {
      state.mobileSelectedDate = mDateBtn.dataset.mSelectDate;
      state.anchorDate = mDateBtn.dataset.mSelectDate;
      ensureCreativeTasksCoverDate(state.mobileSelectedDate);
      renderTimelineTab();
      return;
    }

    const qNewBtn = t.closest('[data-quick-open-new-task], [data-compact-add]');
    if (qNewBtn && canEdit) {
      const raw = qNewBtn.dataset.quickOpenNewTask || qNewBtn.dataset.compactAdd;
      const [pid, ds] = raw.split('__');
      openTaskModal('', { projectId: pid, date: ds });
      return;
    }

    if (t.closest('[data-inline-cancel]')) {
      state.inlineCellKey = '';
      state.inlineTaskId = '';
      renderTimelineTab();
      return;
    }
    const addSaveBtn = t.closest('[data-inline-add-save]');
    if (addSaveBtn) {
      const ck = addSaveBtn.dataset.inlineAddSave;
      const inp = root.querySelector(`[data-inline-add-input="${CSS.escape(ck)}"]`);
      await commitInlineAdd(ck, inp?.value || '');
      return;
    }
    const editSaveBtn = t.closest('[data-inline-edit-save]');
    if (editSaveBtn) {
      const tid = editSaveBtn.dataset.inlineEditSave;
      const inp = root.querySelector(`[data-inline-edit-input="${CSS.escape(tid)}"]`);
      await commitInlineEdit(tid, inp?.value || '');
      return;
    }
    const startAddBtn = t.closest('[data-start-inline-add]');
    if (startAddBtn && canEdit) {
      state.inlineTaskId = '';
      state.inlineCellKey = startAddBtn.dataset.startInlineAdd;
      renderTimelineTab();
      return;
    }
    const startEditBtn = t.closest('[data-start-inline-edit]');
    if (startEditBtn && canEdit) {
      e.stopPropagation();
      state.inlineCellKey = '';
      state.inlineTaskId = startEditBtn.dataset.startInlineEdit;
      renderTimelineTab();
      return;
    }

    const shiftBtn = t.closest('[data-shift-task]');
    if (shiftBtn && canEdit) {
      e.stopPropagation();
      const tid = shiftBtn.dataset.shiftTask;
      const delta = Number(shiftBtn.dataset.delta || 0);
      const task = state.tasks.find((x) => x.id === tid);
      if (task && delta) {
        const nextDate = shiftDateStr(task.date, delta);
        await saveCreativeTask(tid, { date: nextDate });
        showToast(`${formatShortDate(nextDate)}로 이동했습니다.`);
      }
      return;
    }

    const statusPopBtn = t.closest('[data-status-popover]');
    if (statusPopBtn && canEdit) {
      e.stopPropagation();
      openStatusPopover(statusPopBtn, statusPopBtn.dataset.statusPopover);
      return;
    }

    const doneQuickBtn = t.closest('[data-toggle-done-task]');
    if (doneQuickBtn && canEdit) {
      e.stopPropagation();
      const tid = doneQuickBtn.dataset.toggleDoneTask;
      const task = state.tasks.find((x) => x.id === tid);
      if (!task) return;
      await applyTaskStatusChange(tid, task.status === 'done' ? 'working' : 'done');
      return;
    }

    const mobToggleAll = t.closest('[data-mob-toggle-all]');
    if (mobToggleAll) {
      const expand = mobToggleAll.dataset.mobToggleAll === '1';
      const keys = String(mobToggleAll.dataset.visibleMemberKeys || '').split('|').filter(Boolean);
      if (!state.memberExpandOverrides || typeof state.memberExpandOverrides !== 'object') {
        state.memberExpandOverrides = {};
      }
      for (const k of keys) state.memberExpandOverrides[k] = expand;
      renderTimelineTab();
      return;
    }

    const kwBtn = t.closest('[data-inline-kw]');
    if (kwBtn) {
      e.stopPropagation();
      const kw = kwBtn.dataset.inlineKw || '';
      const key = kwBtn.dataset.kwTarget || '';
      const inp = key ? root.querySelector(`[data-qa-input-key="${CSS.escape(key)}"]`) : null;
      if (inp && kw) {
        const cur = inp.value.trim();
        inp.value = cur ? (cur.includes(kw) ? cur : `${cur} ${kw}`) : kw;
        inp.focus();
      }
      return;
    }

    const chip = t.closest('[data-task-chip]');
    if (chip && !t.closest('.ct-inline-input-wrap')) {
      openTaskModal(chip.dataset.taskChip);
      return;
    }

    const compactCell = t.closest('.ct-table.is-compact [data-drop-cell]');
    if (compactCell) {
      const [pid, ds] = compactCell.dataset.dropCell.split('__');
      const cellList = state.tasks.filter((x) => x.projectId === pid && x.date === ds);
      const preferred = cellList.find((x) => x.status !== 'done') || cellList[0];
      if (preferred) openTaskModal(preferred.id);
      else if (canEdit) openTaskModal('', { projectId: pid, date: ds });
      return;
    }

    // [v10] PC 상세 뷰: 빈 날짜 셀 아무 곳이나 1클릭 시 바로 인라인 타이핑 입력창 열기
    const detailEmptyCell = t.closest('.ct-table:not(.is-compact) [data-drop-cell]');
    if (detailEmptyCell && canEdit && !t.closest('.ct-task-chip, .ct-inline-input-wrap, button, textarea, input')) {
      const ck = detailEmptyCell.dataset.dropCell;
      if (ck && state.inlineCellKey !== ck) {
        state.inlineTaskId = '';
        state.inlineCellKey = ck;
        renderTimelineTab();
      }
      return;
    }

    const toggleAllBtn = t.closest('#btnToggleAllMembers');
    if (toggleAllBtn) {
      const expand = toggleAllBtn.dataset.nextExpandAll === '1';
      const keys = String(toggleAllBtn.dataset.visibleMemberKeys || '').split('|').filter(Boolean);
      if (!state.memberExpandOverrides || typeof state.memberExpandOverrides !== 'object') {
        state.memberExpandOverrides = {};
      }
      for (const k of keys) state.memberExpandOverrides[k] = expand;
      renderTimelineTab();
      return;
    }

    const addProjBtn = t.closest('[data-add-proj-for]');
    if (addProjBtn && canEdit) {
      e.stopPropagation();
      openProjectModal('', addProjBtn.dataset.addProjFor, addProjBtn.dataset.addProjPart || '');
      return;
    }

    const toggleMemCell = t.closest('[data-toggle-member-row]');
    if (toggleMemCell) {
      const key = toggleMemCell.dataset.toggleMemberRow;
      if (key) {
        if (!state.memberExpandOverrides || typeof state.memberExpandOverrides !== 'object') {
          state.memberExpandOverrides = {};
        }
        const hostEl = toggleMemCell.closest('.ct-member-row, .m-acc-group');
        const currentlyExpanded = Boolean(hostEl?.classList.contains('is-expanded'));
        state.memberExpandOverrides[key] = !currentlyExpanded;
        renderTimelineTab();
      }
      return;
    }

    const lvCellDirect = t.closest('[data-edit-leave]');
    if (lvCellDirect && canEdit && t.closest('.ct-leave-badge.is-mini')) {
      e.stopPropagation();
      const lk = lvCellDirect.dataset.editLeave;
      const [nm, ds] = lk.split('__');
      openQuickDayModal('leave', lk, `${nm} · ${formatShortDate(ds)} 휴무`, state.leaves?.[lk] || '');
      return;
    }

    const expandHeatCell = t.closest('[data-expand-member-key]');
    if (expandHeatCell) {
      const key = expandHeatCell.dataset.expandMemberKey;
      if (key) {
        if (!state.memberExpandOverrides || typeof state.memberExpandOverrides !== 'object') {
          state.memberExpandOverrides = {};
        }
        state.memberExpandOverrides[key] = true;
        renderTimelineTab();
      }
      return;
    }
    const editProjBtn = t.closest('[data-edit-project]');
    if (editProjBtn && canEdit) { openProjectModal(editProjBtn.dataset.editProject); return; }

    const teamEvCell = t.closest('[data-edit-team-event]');
    if (teamEvCell && canEdit) {
      const ds = teamEvCell.dataset.editTeamEvent;
      openQuickDayModal('teamEvent', ds, `${formatShortDate(ds)} 팀일정`, state.teamEvents?.[ds] || '');
      return;
    }
    const lvCell = t.closest('[data-edit-leave]');
    if (lvCell && canEdit) {
      const lk = lvCell.dataset.editLeave;
      const [nm, ds] = lk.split('__');
      openQuickDayModal('leave', lk, `${nm} · ${formatShortDate(ds)} 휴무`, state.leaves?.[lk] || '');
      return;
    }
    const wnCell = t.closest('[data-edit-week-note]');
    if (wnCell && canEdit) {
      const key = wnCell.dataset.editWeekNote;
      const [pid, wk] = key.split('__');
      const proj = state.projects.find((p) => p.id === pid);
      openQuickDayModal('weekNote', key, `${proj?.title || ''} · 주간 비고`, proj?.weeklyNotes?.[wk] || '');
      return;
    }

  });


  // [v10] 모바일 1줄 빠른 입력 바(프로젝트 카드 & 일자별 뷰) 즉시 저장
  root.addEventListener('submit', async (e) => {
    const projForm = e.target.closest('[data-m-quick-add-proj]');
    const dayForm = e.target.closest('[data-m-day-quick-add]');
    if (!projForm && !dayForm) return;
    e.preventDefault();
    if (!canEditCreativeBoard(getEffectiveUser())) return;

    const formEl = projForm || dayForm;
    const inp = formEl.querySelector('.m-qa-input');
    const text = String(inp?.value || '').trim();
    if (!text) return;

    const projId = projForm
      ? projForm.dataset.mQuickAddProj
      : (formEl.querySelector('[data-day-qa-proj]')?.value || '');
    const dateStr = projForm
      ? projForm.dataset.mQuickAddDate
      : dayForm.dataset.mDayQuickAdd;
    const proj = state.projects.find((p) => p.id === projId);
    if (!proj || !dateStr) return;

    const submitBtn = formEl.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    try {
      await saveCreativeTask('', {
        projectId: proj.id,
        assignee: proj.assignee,
        part: proj.part || 'design',
        category: proj.category || '기타',
        date: dateStr,
        dueDate: '',
        text,
        status: inferQuickStatusFromText(text),
        tags: [],
        isDeadline: /최종\s*마감|발주|납품/.test(text),
      });
      if (inp) inp.value = '';
      showToast('업무가 즉시 추가되었습니다.');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  root.addEventListener('dblclick', (e) => {
    const dbl = e.target.closest('[data-dbl-edit]');
    if (!dbl || !canEditCreativeBoard(getEffectiveUser())) return;
    e.stopPropagation();
    state.inlineCellKey = '';
    state.inlineTaskId = dbl.dataset.dblEdit;
    renderTimelineTab();
  });

  root.addEventListener('keydown', async (e) => {
    const addInp = e.target.closest('[data-inline-add-input]');
    if (addInp) {
      if (e.key === 'Escape') { state.inlineCellKey = ''; renderTimelineTab(); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); await commitInlineAdd(addInp.dataset.inlineAddInput, addInp.value); }
      return;
    }
    const editInp = e.target.closest('[data-inline-edit-input]');
    if (editInp) {
      if (e.key === 'Escape') { state.inlineTaskId = ''; renderTimelineTab(); }
      else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); await commitInlineEdit(editInp.dataset.inlineEditInput, editInp.value); }
    }
  });

  root.addEventListener('dragstart', (e) => {
    const chip = e.target.closest('[data-task-chip]');
    if (!chip) return;
    hideHoverCard();
    state.dragTaskId = chip.dataset.taskChip;
    e.dataTransfer?.setData('text/plain', state.dragTaskId);
  });
  root.addEventListener('dragover', (e) => {
    const cell = e.target.closest('[data-drop-cell]');
    if (!cell || !state.dragTaskId) return;
    e.preventDefault();
    cell.classList.add('is-drag-over');
  });
  root.addEventListener('dragleave', (e) => {
    const cell = e.target.closest('[data-drop-cell]');
    if (cell) cell.classList.remove('is-drag-over');
  });
  root.addEventListener('drop', async (e) => {
    const cell = e.target.closest('[data-drop-cell]');
    if (!cell) return;
    cell.classList.remove('is-drag-over');
    e.preventDefault();
    const tid = state.dragTaskId;
    state.dragTaskId = '';
    if (!tid || !canEditCreativeBoard(getEffectiveUser())) return;
    const [nextProjId, nextDate] = cell.dataset.dropCell.split('__');
    const proj = state.projects.find((p) => p.id === nextProjId);
    if (!proj) return;
    await saveCreativeTask(tid, {
      projectId: proj.id,
      assignee: proj.assignee,
      part: proj.part || 'design',
      category: proj.category || '기타',
      date: nextDate,
    });
    showToast(`${proj.assignee} · ${formatShortDate(nextDate)}로 이동했습니다.`);
  });

  // [v3.9] PC 프로젝트 캘린더 마우스 드래그 가로/세로 패닝(Grab & Pan) + Shift+휠 가로 스크롤
  const panWrap = $('desktopTimelineWrap');
  if (panWrap) {
    let panActive = false;
    let panMoved = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;
    let suppressClickUntil = 0;

    panWrap.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || window.innerWidth <= 960) return;
      if (state.inlineCellKey || state.inlineTaskId) return;
      if (e.target.closest('button, input, textarea, select, a, [draggable="true"], .ct-inline-input-wrap')) return;
      panActive = true;
      panMoved = false;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = panWrap.scrollLeft;
      const canPanWrapY = panWrap.scrollHeight > panWrap.clientHeight + 4;
      const mainEl = getMainScrollEl();
      startTop = canPanWrapY ? panWrap.scrollTop : (mainEl ? mainEl.scrollTop : 0);
    });

    window.addEventListener('mousemove', (e) => {
      if (!panActive) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!panMoved && Math.hypot(dx, dy) > 5) {
        panMoved = true;
        panWrap.classList.add('is-panning');
        document.body.classList.add('is-grab-panning');
        hideHoverCard();
      }
      if (panMoved) {
        panWrap.scrollLeft = startLeft - dx;
        if (panWrap.scrollHeight > panWrap.clientHeight + 4) {
          panWrap.scrollTop = startTop - dy;
        } else {
          const mainEl = getMainScrollEl();
          if (mainEl) mainEl.scrollTop = startTop - dy;
        }
      }
    });

    const endPan = () => {
      if (!panActive) return;
      const didMove = panMoved;
      panActive = false;
      panMoved = false;
      panWrap.classList.remove('is-panning');
      document.body.classList.remove('is-grab-panning');
      if (didMove) {
        suppressClickUntil = Date.now() + 120;
      }
    };
    window.addEventListener('mouseup', endPan);
    window.addEventListener('blur', endPan);

    panWrap.addEventListener('click', (e) => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);

    panWrap.addEventListener('scroll', () => { hideHoverCard(); closeStatusPopover(); }, { passive: true });
    panWrap.addEventListener('wheel', (e) => {
      if (e.shiftKey && Math.abs(e.deltaY) > 0 && panWrap.scrollWidth > panWrap.clientWidth) {
        panWrap.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    }, { passive: false });
  }
}
