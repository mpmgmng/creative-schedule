// MPMG MUSIC Creative Calendar v1 — js/views-timeline.js
import { $, state } from './firebase-state.js?v=2.1';
import {
  buildTimelineColumns,
  canEditCreativeBoard,
  esc,
  formatShortDate,
  getCategoryTheme,
  getCreativeMembers,
  getDdayDiff,
  getEffectiveUser,
  getNextTaskStatus,
  getStatusMeta,
  getTodayKstStr,
  getWeekDates,
  shiftDateStr,
  showToast,
} from './utils.js?v=2.1';
import {
  deleteCreativeTask,
  saveCreativeTask,
  saveProjectWeeklyNote,
} from './data-sync.js?v=2.1';
import {
  getCreativeLeadEmails,
  getEmailByStaffName,
  sendCreativeInAppNotif,
} from './notifications.js?v=2.1';
import {
  openProjectModal,
  openQuickDayModal,
  openTaskModal,
} from './modals.js?v=2.1';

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
    if (state.partFilter !== 'all' && p.part !== state.partFilter) return false;
    if (state.myOnly && user?.name && p.assignee !== user.name) return false;
    return true;
  });

  // 멤버 필터 시 담당자가 크리에이티브 목록에 있는 프로젝트 우선, 목록에 없는 기존 프로젝트 담당자도 보존
  const displayMembers = members.slice();
  const extraOwners = new Set(projects.map((p) => p.assignee).filter((nm) => nm && !memberNames.has(nm)));
  for (const nm of extraOwners) {
    displayMembers.push({ name: nm, flags: { isDesign: true, isVideo: false, isCreativeLead: false } });
  }

  const today = getTodayKstStr();
  let tasks = state.tasks.filter((t) => {
    if (state.partFilter !== 'all' && t.part !== state.partFilter) return false;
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

function renderTaskChipHtml(t, canEdit, today) {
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

  // 인라인 텍스트 수정 모드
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
        <button type="button" class="ct-status-pill ${st.cls}" data-cycle-status="${esc(t.id)}" title="${canEdit ? '클릭하여 상태 변경' : ''}">${esc(st.label)}</button>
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

export function renderTimelineTab() {
  const user = getEffectiveUser();
  if (!user) return;
  const { cols, dates, startDate, endDate } = buildTimelineColumns(state.anchorDate, state.rangeMode);
  const { displayMembers, projects, tasks, canEdit, today } = getFilteredProjectsAndTasks(user);

  // 기간 라벨 & 필터 버튼 상태 동기화
  if (state.rangeMode === '1m') {
    $('periodLabel').textContent = `${state.anchorDate.slice(0, 4)}.${state.anchorDate.slice(5, 7)}`;
  } else {
    $('periodLabel').textContent = `${formatShortDate(startDate)} ~ ${formatShortDate(endDate)}`;
  }
  document.querySelectorAll('[data-range]').forEach((b) => b.classList.toggle('active', b.dataset.range === state.rangeMode));
  document.querySelectorAll('[data-part-filter]').forEach((b) => b.classList.toggle('active', b.dataset.partFilter === state.partFilter));
  $('chipMyOnly')?.classList.toggle('active', state.myOnly);
  $('chipConfirmOnly')?.classList.toggle('active', state.confirmOnly);
  $('chipDeadlineOnly')?.classList.toggle('active', state.deadlineOnly);
  $('btnAddProject')?.classList.toggle('hidden', !canEdit);

  // 운영 펄스 바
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
      <button type="button" class="pulse-item ${confirmCnt > 0 ? 'is-warn' : 'is-ok'} ${state.confirmOnly ? 'is-active' : ''}" data-pulse-cr="confirm">컨펌·수정 <span class="pulse-num">${confirmCnt}건</span></button>
      <button type="button" class="pulse-item ${urgentCnt > 0 ? 'is-danger' : 'is-ok'} ${state.deadlineOnly ? 'is-active' : ''}" data-pulse-cr="deadline">마감 임박(D-3) <span class="pulse-num">${urgentCnt}건</span></button>
      <button type="button" class="pulse-item ${reqCnt > 0 ? 'is-warn' : ''}" data-pulse-cr="requests">요청 대기 <span class="pulse-num">${reqCnt}건</span></button>
    </div>
    <span class="pulse-tip">${canEdit ? '셀 클릭 즉시 추가 · 상태 배지 클릭 전환 · 드래그로 날짜 이동' : '열람·요청 모드 · 작업 클릭으로 피드백 댓글 등록'}</span>
  `;

  // =========================================================
  // 1) 데스크톱 시트형 가로 타임라인 테이블 렌더링
  // =========================================================
  const tasksByKey = new Map();
  for (const t of tasks) {
    const k = `${t.projectId}__${t.date}`;
    if (!tasksByKey.has(k)) tasksByKey.set(k, []);
    tasksByKey.get(k).push(t);
  }

  // 헤더 1행: 팀일정
  const teamEventCells = cols.map((c) => {
    if (c.type === 'note') return `<th class="ct-col-note"></th>`;
    const ev = state.teamEvents?.[c.date] || '';
    return `
      <th class="ct-col-day ${c.isWeekend ? 'is-weekend' : ''} ${c.date === today ? 'is-today' : ''} ${canEdit ? 'ct-team-event-cell' : ''}"
          ${canEdit ? `data-edit-team-event="${esc(c.date)}"` : ''}>
        ${ev ? `<div class="ct-team-event-text">${esc(ev)}</div>` : `<div class="ct-team-event-empty">+ 팀일정</div>`}
      </th>
    `;
  }).join('');

  // 헤더 2행: 날짜 & 요일 & 공지사항
  const dateCells = cols.map((c) => {
    if (c.type === 'note') {
      return `<th class="ct-col-note"><span class="ct-dow">WEEK</span><span class="ct-dom">비고</span></th>`;
    }
    const cls = [
      'ct-col-day',
      c.isWeekend ? 'is-weekend' : '',
      c.isSat ? 'is-sat' : '',
      c.isSun ? 'is-sun' : '',
      c.date === today ? 'is-today' : '',
    ].filter(Boolean).join(' ');
    const domStr = c.dayNum === 1 ? `${c.monthNum}/1` : String(c.dayNum);
    return `<th class="${cls}"><span class="ct-dow">${c.dowLabel}</span><span class="ct-dom">${domStr}</span></th>`;
  }).join('');

  const bodyRows = [];

  if (displayMembers.length === 0 && projects.length === 0) {
    bodyRows.push(`
      <tr>
        <td colspan="${cols.length + 2}">
          <div class="grouped-empty-state">
            아직 등록된 크리에이티브 프로젝트가 없습니다.<br />
            우측 상단 <strong>+ 프로젝트</strong> 버튼으로 시작하거나, <strong>팀 · 파트 설정</strong>에서 디자인/영상 담당자 토글을 켜주세요.
          </div>
        </td>
      </tr>
    `);
  } else {
    for (const member of displayMembers) {
      const mProjects = projects.filter((p) => p.assignee === member.name);
      if (state.myOnly && user?.name && member.name !== user.name) continue;
      if ((state.searchQuery || state.confirmOnly || state.deadlineOnly) && mProjects.length === 0) continue;

      const partBadges = [
        member.flags.isDesign ? '<span class="badge badge-design">디자인</span>' : '',
        member.flags.isVideo ? '<span class="badge badge-video">영상</span>' : '',
      ].filter(Boolean).join('');

      // 담당자 헤더 + 휴무(연차/대체휴무) 행
      const leaveCells = cols.map((c) => {
        if (c.type === 'note') return `<td class="ct-col-note"></td>`;
        const lvKey = `${member.name}__${c.date}`;
        const lv = state.leaves?.[lvKey] || '';
        return `
          <td class="ct-leave-cell" ${canEdit ? `data-edit-leave="${esc(lvKey)}"` : ''}>
            ${lv ? `<span class="ct-leave-badge">${esc(lv)}</span>` : (canEdit ? '<span class="ct-leave-hint">휴무</span>' : '')}
          </td>
        `;
      }).join('');

      bodyRows.push(`
        <tr class="ct-member-row">
          <td colspan="2" class="ct-member-head-cell">
            <div class="ct-member-head-inner">
              <span class="ct-member-name-wrap">
                <span>${esc(member.name)}</span>
                ${partBadges}
              </span>
              ${canEdit ? `<button type="button" class="ct-add-proj-mini" data-add-proj-for="${esc(member.name)}">+ 프로젝트</button>` : ''}
            </div>
          </td>
          ${leaveCells}
        </tr>
      `);

      if (mProjects.length === 0) {
        bodyRows.push(`
          <tr>
            <td colspan="2" class="ct-col-cat" style="color:var(--muted);font-size:11.5px;padding:10px;">등록된 프로젝트 없음</td>
            <td colspan="${cols.length}" style="color:var(--muted);font-size:11.5px;padding:10px;">
              ${canEdit ? `좌측 <strong>+ 프로젝트</strong> 버튼으로 ${esc(member.name)} 님의 프로젝트 행을 추가하세요.` : ''}
            </td>
          </tr>
        `);
        continue;
      }

      for (const proj of mProjects) {
        const theme = getCategoryTheme(proj.category);
        const dayTds = cols.map((c) => {
          if (c.type === 'note') {
            const noteVal = proj.weeklyNotes?.[c.weekKey] || '';
            return `
              <td class="ct-col-note ct-note-cell" ${canEdit ? `data-edit-week-note="${esc(proj.id)}__${esc(c.weekKey)}"` : ''}>
                ${noteVal ? esc(noteVal) : (canEdit ? '<span class="ct-note-placeholder">+ 주간 비고</span>' : '')}
              </td>
            `;
          }

          const cellKey = `${proj.id}__${c.date}`;
          const cellTasks = tasksByKey.get(cellKey) || [];
          const hasLeave = Boolean(state.leaves?.[`${member.name}__${c.date}`]);
          const isAddingHere = canEdit && state.inlineCellKey === cellKey;

          const chipsHtml = cellTasks.map((t) => renderTaskChipHtml(t, canEdit, today)).join('');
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

          return `
            <td class="ct-col-day ct-task-cell ${c.isWeekend ? 'is-weekend' : ''} ${c.date === today ? 'is-today' : ''} ${hasLeave ? 'is-leave-overlay' : ''}"
                data-drop-cell="${esc(cellKey)}">
              <div class="ct-cell-stack">
                ${chipsHtml}
                ${inlineAddHtml}
              </div>
            </td>
          `;
        }).join('');

        bodyRows.push(`
          <tr>
            <td class="ct-col-cat">
              <span class="ct-cat-badge" style="--accent:${theme.accent};--row-bg:${theme.bg};">${esc(proj.category)}</span>
            </td>
            <td class="ct-col-proj">
              <div class="ct-proj-cell-inner" ${canEdit ? `data-edit-project="${esc(proj.id)}"` : ''}>
                <span class="ct-proj-title">${esc(proj.title)}</span>
                <span class="ct-proj-part-tag ${proj.part === 'video' ? 'badge-video' : 'badge-design'}">${proj.part === 'video' ? '영상' : '디자인'}</span>
              </div>
            </td>
            ${dayTds}
          </tr>
        `);
      }
    }
  }

  $('desktopTimelineWrap').innerHTML = `
    <table class="ct-table">
      <thead>
        <tr class="ct-head-team">
          <th colspan="2" class="ct-col-cat ct-team-label">팀일정</th>
          ${teamEventCells}
        </tr>
        <tr class="ct-head-dates">
          <th colspan="2" class="ct-col-cat">
            <div class="ct-notice-box" ${canEdit ? 'data-edit-notice="1"' : ''} title="공지사항 편집">${esc(state.creativeConfig?.notice || '*공지사항*')}</div>
          </th>
          ${dateCells}
        </tr>
      </thead>
      <tbody>
        ${bodyRows.join('')}
      </tbody>
    </table>
  `;

  // 인라인 입력창 자동 포커스
  if (state.inlineCellKey) {
    const ta = document.querySelector(`[data-inline-add-input="${CSS.escape(state.inlineCellKey)}"]`);
    if (ta) ta.focus();
  } else if (state.inlineTaskId) {
    const ta = document.querySelector(`[data-inline-edit-input="${CSS.escape(state.inlineTaskId)}"]`);
    if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
  }

  // =========================================================
  // 2) 모바일 일자별 카드 뷰 렌더링
  // =========================================================
  renderMobileTimeline(displayMembers, projects, tasks, canEdit, today);
}

function renderMobileTimeline(displayMembers, projects, tasks, canEdit, today) {
  const wrap = $('mobileTimelineWrap');
  if (!wrap) return;
  const selDate = state.mobileSelectedDate || today;
  const weekDates = getWeekDates(selDate);
  const dowsKr = ['일', '월', '화', '수', '목', '금', '토'];

  const stripHtml = `
    <div class="m-date-strip">
      ${weekDates.map((ds) => {
        const d = new Date(`${ds}T00:00:00+09:00`);
        const dow = d.getDay();
        const cnt = tasks.filter((t) => t.date === ds).length;
        const cls = [
          ds === selDate ? 'active' : '',
          ds === today ? 'is-today' : '',
          dow === 0 ? 'is-sun' : '',
          dow === 6 ? 'is-sat' : '',
        ].filter(Boolean).join(' ');
        return `
          <button type="button" class="m-date-btn ${cls}" data-m-select-date="${esc(ds)}">
            <span>${dowsKr[dow]}</span>
            <strong>${Number(ds.slice(8, 10))}</strong>
            <span class="m-date-cnt">${cnt > 0 ? `${cnt}건` : '·'}</span>
          </button>
        `;
      }).join('')}
    </div>
  `;

  const teamEv = state.teamEvents?.[selDate] || '';
  const teamBanner = teamEv
    ? `<div class="m-team-event-banner">팀일정 · ${esc(teamEv)}</div>`
    : '';

  const memberCards = [];
  for (const m of displayMembers) {
    const mProjects = projects.filter((p) => p.assignee === m.name);
    const leaveText = state.leaves?.[`${m.name}__${selDate}`] || '';
    const dayProjBlocks = [];

    for (const p of mProjects) {
      const pTasks = tasks.filter((t) => t.projectId === p.id && t.date === selDate);
      if (pTasks.length === 0 && !canEdit) continue;
      const theme = getCategoryTheme(p.category);
      dayProjBlocks.push(`
        <div class="m-proj-group">
          <div class="m-proj-group-head">
            <span class="ct-cat-badge" style="--accent:${theme.accent};--row-bg:${theme.bg};">${esc(p.category)} · ${esc(p.title)}</span>
            ${canEdit ? `<button type="button" class="ct-add-proj-mini" data-quick-open-new-task="${esc(p.id)}__${esc(selDate)}">+ 작업</button>` : ''}
          </div>
          ${pTasks.length > 0
            ? pTasks.map((t) => renderTaskChipHtml(t, canEdit, today)).join('')
            : '<div style="font-size:11.5px;color:var(--muted);padding:2px 4px;">이 날짜 작업 없음</div>'}
        </div>
      `);
    }

    if (dayProjBlocks.length === 0 && !leaveText) continue;
    memberCards.push(`
      <div class="m-member-card">
        <div class="m-member-card-head">
          <span>${esc(m.name)}</span>
          ${leaveText ? `<span class="ct-leave-badge">${esc(leaveText)}</span>` : ''}
        </div>
        <div class="m-member-card-body">
          ${dayProjBlocks.join('')}
        </div>
      </div>
    `);
  }

  wrap.innerHTML = `
    ${stripHtml}
    ${teamBanner}
    ${memberCards.length > 0 ? memberCards.join('') : '<div class="grouped-empty-state">선택한 날짜에 표시할 작업이 없습니다.</div>'}
  `;
}

// =========================================================
// 실시간 인라인 편집 · 상태 원클릭 전환 · 날짜 이동 · 드래그앤드롭 이벤트 바인딩
// =========================================================
async function commitInlineAdd(cellKey, rawText) {
  const text = String(rawText || '').trim();
  state.inlineCellKey = '';
  if (!text) {
    renderTimelineTab();
    return;
  }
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
  if (!text) {
    renderTimelineTab();
    return;
  }
  await saveCreativeTask(taskId, { text });
  showToast('업무 내용이 수정되었습니다.');
}

export function bindTimelineEvents(switchTabFn) {
  const root = $('tab-timeline');
  if (!root) return;

  root.addEventListener('click', async (e) => {
    const t = e.target;
    const user = getEffectiveUser();
    const canEdit = canEditCreativeBoard(user);

    // 펄스 바 빠른 필터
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

    // 모바일 날짜 선택
    const mDateBtn = t.closest('[data-m-select-date]');
    if (mDateBtn) {
      state.mobileSelectedDate = mDateBtn.dataset.mSelectDate;
      renderTimelineTab();
      return;
    }

    // 모바일 "+ 작업" 버튼 -> 작업 모달 오픈
    const qNewBtn = t.closest('[data-quick-open-new-task]');
    if (qNewBtn && canEdit) {
      const [pid, ds] = qNewBtn.dataset.quickOpenNewTask.split('__');
      openTaskModal('', { projectId: pid, date: ds });
      return;
    }

    // 인라인 취소
    if (t.closest('[data-inline-cancel]')) {
      state.inlineCellKey = '';
      state.inlineTaskId = '';
      renderTimelineTab();
      return;
    }

    // 인라인 추가 저장
    const addSaveBtn = t.closest('[data-inline-add-save]');
    if (addSaveBtn) {
      const ck = addSaveBtn.dataset.inlineAddSave;
      const inp = root.querySelector(`[data-inline-add-input="${CSS.escape(ck)}"]`);
      await commitInlineAdd(ck, inp?.value || '');
      return;
    }

    // 인라인 수정 저장
    const editSaveBtn = t.closest('[data-inline-edit-save]');
    if (editSaveBtn) {
      const tid = editSaveBtn.dataset.inlineEditSave;
      const inp = root.querySelector(`[data-inline-edit-input="${CSS.escape(tid)}"]`);
      await commitInlineEdit(tid, inp?.value || '');
      return;
    }

    // 인라인 추가 시작
    const startAddBtn = t.closest('[data-start-inline-add]');
    if (startAddBtn && canEdit) {
      state.inlineTaskId = '';
      state.inlineCellKey = startAddBtn.dataset.startInlineAdd;
      renderTimelineTab();
      return;
    }

    // 인라인 텍스트 수정 시작 (✎ 버튼)
    const startEditBtn = t.closest('[data-start-inline-edit]');
    if (startEditBtn && canEdit) {
      e.stopPropagation();
      state.inlineCellKey = '';
      state.inlineTaskId = startEditBtn.dataset.startInlineEdit;
      renderTimelineTab();
      return;
    }

    // 1클릭 날짜 앞/뒤 이동 (‹ / ›)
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

    // 1클릭 상태 순환 전환
    const cycleBtn = t.closest('[data-cycle-status]');
    if (cycleBtn && canEdit) {
      e.stopPropagation();
      const tid = cycleBtn.dataset.cycleStatus;
      const task = state.tasks.find((x) => x.id === tid);
      if (!task) return;
      const nextStatus = getNextTaskStatus(task.status);
      await saveCreativeTask(tid, { status: nextStatus });
      const stMeta = getStatusMeta(nextStatus);
      showToast(`상태 변경: ${stMeta.label}`);

      // 컨펌대기 / 수정요청 전환 시 관련 담당자·팀장에게 실시간 인앱 알림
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

    // 작업 카드 클릭 -> 상세/피드백 모달 열기
    const chip = t.closest('[data-task-chip]');
    if (chip && !t.closest('.ct-inline-input-wrap')) {
      openTaskModal(chip.dataset.taskChip);
      return;
    }

    // 프로젝트 추가 / 수정
    const addProjBtn = t.closest('[data-add-proj-for]');
    if (addProjBtn && canEdit) {
      openProjectModal('', addProjBtn.dataset.addProjFor);
      return;
    }
    const editProjBtn = t.closest('[data-edit-project]');
    if (editProjBtn && canEdit) {
      openProjectModal(editProjBtn.dataset.editProject);
      return;
    }

    // 팀일정 / 휴무 / 주간비고 / 공지 편집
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
    if (t.closest('[data-edit-notice]') && canEdit) {
      openQuickDayModal('notice', 'notice', '상단 공지사항 수정', state.creativeConfig?.notice || '');
    }
  });

  // 더블클릭 즉시 인라인 텍스트 수정
  root.addEventListener('dblclick', (e) => {
    const dbl = e.target.closest('[data-dbl-edit]');
    if (!dbl || !canEditCreativeBoard(getEffectiveUser())) return;
    e.stopPropagation();
    state.inlineCellKey = '';
    state.inlineTaskId = dbl.dataset.dblEdit;
    renderTimelineTab();
  });

  // 인라인 텍스트영역 Enter 저장 / Esc 취소
  root.addEventListener('keydown', async (e) => {
    const addInp = e.target.closest('[data-inline-add-input]');
    if (addInp) {
      if (e.key === 'Escape') {
        state.inlineCellKey = '';
        renderTimelineTab();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        await commitInlineAdd(addInp.dataset.inlineAddInput, addInp.value);
      }
      return;
    }
    const editInp = e.target.closest('[data-inline-edit-input]');
    if (editInp) {
      if (e.key === 'Escape') {
        state.inlineTaskId = '';
        renderTimelineTab();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        await commitInlineEdit(editInp.dataset.inlineEditInput, editInp.value);
      }
    }
  });

  // HTML5 드래그 앤 드롭 (다른 날짜 / 프로젝트로 1초 이동)
  root.addEventListener('dragstart', (e) => {
    const chip = e.target.closest('[data-task-chip]');
    if (!chip) return;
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
}
