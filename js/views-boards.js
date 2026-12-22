// MPMG MUSIC Creative Calendar v1 — js/views-boards.js
import { $, TEAM_META, state } from './firebase-state.js?v=1';
import {
  canEditCreativeBoard,
  canManageCreativeTeam,
  copyTextToClipboard,
  esc,
  formatShortDate,
  getCategoryTheme,
  getCreativeMembers,
  getDdayDiff,
  getEffectiveUser,
  getMemberCreativeFlags,
  getStatusMeta,
  getTodayKstStr,
  showToast,
} from './utils.js?v=1';
import {
  ensureRoadmapYearInitialized,
  saveCreativeConfigPatch,
  saveCreativeProject,
  saveCreativeRequest,
  saveCreativeTask,
  seedCreativeSheetSample,
} from './data-sync.js?v=1';
import {
  getCreativeBriefingData,
  getEmailByStaffName,
  sendCreativeInAppNotif,
} from './notifications.js?v=1';
import {
  openQuickDayModal,
  openRequestModal,
  openTaskModal,
  showAppConfirm,
} from './modals.js?v=1';

// =========================================================
// 탭 2: 내 작업 · 마감 관리
// =========================================================
export function renderMyTasksTab() {
  const user = getEffectiveUser();
  if (!user) return;
  const data = getCreativeBriefingData(user);
  const myOpen = state.tasks
    .filter((t) => t.assignee === user.name && t.status !== 'done')
    .sort((a, b) => String(a.dueDate || a.date).localeCompare(String(b.dueDate || b.date)));

  $('myTasksTitle').textContent = `${user.name} 님 작업 · 마감`;
  $('myTasksCountBadge').textContent = `진행 ${myOpen.length}건`;

  $('myTasksSummaryStrip').innerHTML = `
    <div class="my-summary-card is-highlight">
      <span class="my-sum-label">오늘 할 일</span>
      <span class="my-sum-value">${data.todayTasks.length}건</span>
      <span class="my-sum-sub">${formatShortDate(data.today)}</span>
    </div>
    <div class="my-summary-card ${data.overdueCount > 0 ? 'is-danger' : 'is-warn'}">
      <span class="my-sum-label">이번주 마감</span>
      <span class="my-sum-value">${data.weekDeadlines.length}건</span>
      <span class="my-sum-sub">${data.overdueCount > 0 ? `지연 ${data.overdueCount}건 포함` : '마감 일정 정상'}</span>
    </div>
    <div class="my-summary-card">
      <span class="my-sum-label">팀 컨펌 대기</span>
      <span class="my-sum-value">${data.confirmCount}건</span>
      <span class="my-sum-sub">요청 대기 ${data.openReqCount}건</span>
    </div>
  `;

  const renderRow = (t) => {
    const theme = getCategoryTheme(t.category);
    const st = getStatusMeta(t.status);
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    const dday = ref ? getDdayDiff(ref) : null;
    const ddayTag = dday !== null
      ? `<span class="badge ${dday <= 0 ? 'badge-danger' : dday <= 3 ? 'badge-warn' : 'badge-info'}">${dday < 0 ? `D+${Math.abs(dday)}` : dday === 0 ? '오늘 마감' : `D-${dday}`}</span>`
      : '';
    return `
      <div class="board-item-card" style="--accent:${theme.accent};--row-bg:${theme.bg};" data-open-task-card="${esc(t.id)}">
        <div class="board-item-main">
          <div class="board-item-title">${esc(t.category ? `[${t.category}] ` : '')}${esc(t.text)}</div>
          <div class="board-item-sub">
            <span>작업일 ${esc(formatShortDate(t.date))}</span>
            ${t.dueDate ? `<span>· 마감 ${esc(formatShortDate(t.dueDate))}</span>` : ''}
            ${ddayTag}
          </div>
        </div>
        <div class="board-item-actions">
          <span class="ct-status-pill ${st.cls}">${esc(st.label)}</span>
        </div>
      </div>
    `;
  };

  const urgentList = myOpen.filter((t) => {
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    const d = getDdayDiff(ref);
    return d !== null && d <= 3;
  });
  const restList = myOpen.filter((t) => !urgentList.includes(t));

  $('myTasksBody').innerHTML = myOpen.length === 0
    ? '<div class="grouped-empty-state">진행 중인 배정 작업이 없습니다.</div>'
    : `
      ${urgentList.length > 0 ? `<div class="board-section-title">마감 임박 · 지연 (${urgentList.length})</div><div class="board-card-list">${urgentList.map(renderRow).join('')}</div>` : ''}
      ${restList.length > 0 ? `<div class="board-section-title">진행 중 작업 (${restList.length})</div><div class="board-card-list">${restList.map(renderRow).join('')}</div>` : ''}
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
  const members = (state.staffList || [])
    .filter((s) => s && s.active !== false && s.role !== 'admin')
    .slice()
    .sort((a, b) => {
      const aCr = a.team === 'creative' ? 0 : 1;
      const bCr = b.team === 'creative' ? 0 : 1;
      if (aCr !== bCr) return aCr - bCr;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });

  $('creativeStaffToggleList').innerHTML = members.map((s) => {
    const email = String(s.email || '').toLowerCase();
    const flags = getMemberCreativeFlags(s);
    const tm = TEAM_META[s.team || 'none'] || TEAM_META.none;
    const roleDesc = flags.isCreativeLead
      ? '크리에이티브 팀장'
      : (flags.isDesign || flags.isVideo)
        ? '크리에이티브 담당자'
        : '타팀 열람·요청자';

    return `
      <div class="staff-toggle-row">
        <div class="staff-toggle-info">
          <span class="uc-team ${tm.cls}">${esc(tm.label)}</span>
          <strong>${esc(s.name)}</strong>
          <span style="font-size:11.5px;color:var(--muted);">${esc(email)}</span>
          <span class="badge ${flags.isCreativeLead ? 'badge-artist' : (flags.isDesign || flags.isVideo) ? 'badge-ok' : 'badge-info'}">${roleDesc}</span>
        </div>
        <div class="staff-toggle-controls">
          <button type="button" class="toggle-chip is-design ${flags.isDesign ? 'is-on' : ''}" data-toggle-part="${esc(email)}__isDesign">
            <span>디자인</span><span class="tc-track"></span>
          </button>
          <button type="button" class="toggle-chip ${flags.isVideo ? 'is-on' : ''}" data-toggle-part="${esc(email)}__isVideo">
            <span>영상</span><span class="tc-track"></span>
          </button>
          ${isSuperAdmin ? `
            <button type="button" class="toggle-chip is-lead ${flags.isCreativeLead ? 'is-on' : ''}" data-toggle-part="${esc(email)}__isCreativeLead">
              <span>크리 팀장</span><span class="tc-track"></span>
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }).join('');
}

export function bindBoardsEvents() {
  // 내 작업 카드 클릭
  $('myTasksBody')?.addEventListener('click', (e) => {
    const card = e.target.closest('[data-open-task-card]');
    if (card) openTaskModal(card.dataset.openTaskCard);
  });

  // 오늘 내 업무 복사
  $('btnCopyMyCreativeBriefing')?.addEventListener('click', async () => {
    const user = getEffectiveUser();
    if (!user) return;
    const data = getCreativeBriefingData(user);
    const lines = [`[${formatShortDate(data.today)} ${user.name} 크리에이티브 업무 브리핑]`];
    if (data.todayTasks.length > 0) {
      lines.push('\n• 오늘 할 일');
      data.todayTasks.forEach((t) => lines.push(`  - [${t.category}] ${t.text} (${getStatusMeta(t.status).label})`));
    }
    if (data.weekDeadlines.length > 0) {
      lines.push('\n• 이번주 마감');
      data.weekDeadlines.forEach((t) => lines.push(`  - ${formatShortDate(t.dueDate || t.date)} [${t.category}] ${t.text}`));
    }
    const ok = await copyTextToClipboard(lines.join('\n'));
    showToast(ok ? '오늘 업무 브리핑이 복사되었습니다.' : '복사에 실패했습니다.', ok ? 'default' : 'warn');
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

  // 시트 예시 데이터 불러오기
  $('btnSeedSampleData')?.addEventListener('click', async () => {
    const ok = await showAppConfirm('2026.12 프로젝트 플랜 시트 양식의 예시 프로젝트 5건과 작업을 불러올까요?', { okText: '불러오기' });
    if (!ok) return;
    await seedCreativeSheetSample();
    showToast('시트 기본 예시가 캘린더에 반영되었습니다.');
  });
}
