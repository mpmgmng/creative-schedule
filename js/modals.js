// MPMG MUSIC Creative Calendar v1 — js/modals.js
import {
  $,
  CREATIVE_CATEGORIES,
  CREATIVE_TAGS,
  QUICK_TASK_KEYWORDS,
  LEAVE_PRESETS,
  TASK_STATUS_LIST,
  appRuntime,
  state,
} from './firebase-state.js?v=12';
import {
  canEditCreativeBoard,
  canConfirmCreativeTask,
  canManageCreativeTeam,
  getCategoryTheme,
  esc,
  formatShortDate,
  formatShortTimestamp,
  getCreativeMembers,
  getEffectiveUser,
  getStatusMeta,
  getTodayKstStr,
  shiftDateStr,
  showToast,
} from './utils.js?v=12';
import {
  deleteCreativeProject,
  deleteCreativeRequest,
  deleteCreativeTask,
  saveCalendarMetaField,
  saveCreativeConfigPatch,
  saveCreativeProject,
  saveCreativeRequest,
  saveCreativeTask,
  saveProjectWeeklyNote,
  saveRoadmapCell,
} from './data-sync.js?v=12';
import {
  getCreativeLeadEmails,
  getEmailByStaffName,
  sendCreativeInAppNotif,
} from './notifications.js?v=12';

export function getTopOpenModal() {
  const openList = Array.from(document.querySelectorAll('.modal-backdrop:not(.hidden)'));
  return openList.length > 0 ? openList[openList.length - 1] : null;
}

export function openModal(id) {
  closeStatusPopover();
  const el = $(id);
  if (!el || !el.classList.contains('hidden')) return;
  el.classList.remove('hidden');
  document.body.classList.add('modal-open');
  try {
    history.pushState({ modalId: id, tab: state.activeTab }, '');
  } catch (_) {}
}

export function closeModal(id, fromPopstate = false) {
  const el = $(id);
  if (!el || el.classList.contains('hidden')) return;
  const sheet = el.querySelector('.modal');
  if (sheet) {
    sheet.style.transform = '';
    sheet.style.transition = '';
  }
  el.style.backgroundColor = '';
  el.classList.add('hidden');
  const anyOpen = document.querySelector('.modal-backdrop:not(.hidden)') !== null;
  document.body.classList.toggle('modal-open', anyOpen);
  if (!fromPopstate && history.state?.modalId === id) {
    appRuntime.ignoringPopstateCount++;
    try { history.back(); } catch (_) {}
  }
  if (id === 'appDialogModal' && appRuntime.activeDialogResolver) {
    const res = appRuntime.activeDialogResolver;
    appRuntime.activeDialogResolver = null;
    res(appRuntime.activeDialogCancelVal);
  }
}

export function showAppConfirm(message, { title = 'MPMG MUSIC 크리에이티브', okText = '확인', cancelText = '취소', danger = false } = {}) {
  return new Promise((resolve) => {
    appRuntime.activeDialogResolver = resolve;
    appRuntime.activeDialogCancelVal = false;
    $('appDialogTitle').textContent = title;
    $('appDialogMessage').textContent = message;
    const okBtn = $('appDialogOk');
    okBtn.textContent = okText;
    okBtn.classList.toggle('btn-danger', danger);
    okBtn.classList.toggle('btn-primary', !danger);
    $('appDialogCancel').textContent = cancelText;
    openModal('appDialogModal');
  });
}

function renderTaskFormPills(canEdit) {
  const curIdx = Math.max(0, TASK_STATUS_LIST.findIndex((s) => s.key === appRuntime.taskFormStatus));
  const statusEl = $('tfStatusPills');
  if (statusEl) {
    statusEl.classList.add('workflow-stepper');
    statusEl.innerHTML = TASK_STATUS_LIST.map((s, idx) => {
      const isActive = appRuntime.taskFormStatus === s.key;
      const isPassed = idx < curIdx && appRuntime.taskFormStatus !== 'revision';
      return `
        <button type="button" class="wf-step-btn ${s.cls} ${isActive ? 'is-active' : ''} ${isPassed ? 'is-passed' : ''}" data-pick-status="${s.key}" ${canEdit ? '' : 'disabled'}>
          <span class="wf-step-num">${isPassed ? '✓' : idx + 1}</span>
          <span class="wf-step-lbl">${esc(s.label)}</span>
        </button>
      `;
    }).join('');
  }

  const tagSet = new Set(appRuntime.taskFormTags || []);
  $('tfTagPills').innerHTML = CREATIVE_TAGS.map((tg) => `
    <button type="button" class="pick-pill ${tagSet.has(tg) ? 'active' : ''}" data-pick-tag="${esc(tg)}" ${canEdit ? '' : 'disabled'}>${esc(tg)}</button>
  `).join('');

  const kwEl = $('tfQuickKeywords');
  if (kwEl) {
    kwEl.classList.toggle('hidden', !canEdit);
    kwEl.innerHTML = canEdit
      ? QUICK_TASK_KEYWORDS.map((kw) => `<button type="button" class="quick-kw-chip" data-modal-kw="${esc(kw.text)}" data-modal-kw-status="${esc(kw.status)}">+ ${esc(kw.text)}</button>`).join('')
      : '';
  }
}

function canModifyComment(comment, user) {
  if (!user || !comment) return false;
  if (canConfirmCreativeTask(user)) return true;
  const userEmail = String(user.email || '').trim().toLowerCase();
  const cmtEmail = String(comment.email || '').trim().toLowerCase();
  if (userEmail && cmtEmail && userEmail === cmtEmail) return true;
  if (!cmtEmail && user.name && comment.author && user.name === comment.author) return true;
  return false;
}

function renderTaskComments(task) {
  const listEl = $('tfCommentList');
  if (!listEl) return;
  const user = getEffectiveUser();
  const rawList = Array.isArray(task?.comments) ? task.comments : [];
  $('tfCommentCount').textContent = String(rawList.length);
  if (rawList.length === 0) {
    listEl.innerHTML = '<div style="font-size:11.5px;color:var(--muted);text-align:center;padding:24px 8px;">등록된 피드백·컨펌 기록이 없습니다.</div>';
    return;
  }

  // 최신 댓글이 상단 입력창 바로 아래에 보이도록 역순 정렬 (원본 인덱스 유지)
  const indexed = rawList
    .map((c, origIdx) => ({ c, origIdx }))
    .sort((a, b) => Number(b.c?.createdAtMs || 0) - Number(a.c?.createdAtMs || 0) || b.origIdx - a.origIdx);

  listEl.innerHTML = indexed.map(({ c, origIdx }) => {
    const canMod = canModifyComment(c, user);
    const isEditing = canMod && appRuntime.editingCommentIdx === origIdx;
    const editedTag = c.editedAtMs ? ' <span class="cmt-edited-tag">(수정됨)</span>' : '';

    if (isEditing) {
      return `
        <div class="comment-bubble is-editing" data-cmt-idx="${origIdx}">
          <div class="comment-meta">
            <span>${esc(c.author || '')}</span>
            <span>${esc(formatShortTimestamp(c.createdAtMs))}</span>
          </div>
          <textarea class="textarea cmt-edit-textarea" data-cmt-edit-input="${origIdx}" rows="2">${esc(c.text || '')}</textarea>
          <div class="cmt-edit-actions">
            <button type="button" class="btn btn-sm cmt-mini-btn" data-cmt-cancel-edit="1">취소</button>
            <button type="button" class="btn btn-primary btn-sm cmt-mini-btn" data-cmt-save-edit="${origIdx}">저장</button>
          </div>
        </div>
      `;
    }

    return `
      <div class="comment-bubble" data-cmt-idx="${origIdx}">
        <div class="comment-meta">
          <span class="cmt-author-wrap">${esc(c.author || '')}${editedTag}</span>
          <span class="cmt-meta-right">
            <span>${esc(formatShortTimestamp(c.createdAtMs))}</span>
            ${canMod ? `
              <button type="button" class="cmt-act-btn" data-cmt-edit="${origIdx}">수정</button>
              <button type="button" class="cmt-act-btn is-danger" data-cmt-del="${origIdx}">삭제</button>
            ` : ''}
          </span>
        </div>
        <div class="comment-text">${esc(c.text || '')}</div>
      </div>
    `;
  }).join('');

  if (appRuntime.editingCommentIdx >= 0) {
    const editTa = listEl.querySelector(`[data-cmt-edit-input="${appRuntime.editingCommentIdx}"]`);
    if (editTa) {
      editTa.focus();
      editTa.setSelectionRange(editTa.value.length, editTa.value.length);
    }
  }
}

// [v11] 담당자 · 프로젝트 검색형 피커 렌더러
function closeProjectPickerDropdown() {
  $('tfProjectDropdown')?.classList.add('hidden');
  $('tfProjectTrigger')?.setAttribute('aria-expanded', 'false');
}

function updateSelectedProjectDisplay(projId) {
  const hiddenInp = $('tfProject');
  const disp = $('tfProjectDisplay');
  const proj = state.projects.find((p) => p.id === projId) || state.projects[0] || null;
  if (hiddenInp) hiddenInp.value = proj?.id || '';
  if (!disp) return;
  if (!proj) {
    disp.innerHTML = '<span style="color:var(--muted);">등록된 프로젝트가 없습니다</span>';
    return;
  }
  const theme = getCategoryTheme(proj.category);
  const partCls = proj.part === 'video' ? 'badge-video' : 'badge-design';
  const partLbl = proj.part === 'video' ? '영상' : '디자인';
  disp.innerHTML = `
    <span class="pp-dot" style="background:${theme.accent};"></span>
    <span class="pp-owner">${esc(proj.assignee)}</span>
    <span class="badge ${partCls}" style="height:17px;padding:0 5px;font-size:10px;">${partLbl}</span>
    <span class="pp-title">[${esc(proj.category)}] ${esc(proj.title)}</span>
  `;
}

function renderProjectPickerList() {
  const chipsEl = $('tfProjectOwnerChips');
  const optsEl = $('tfProjectOptions');
  if (!chipsEl || !optsEl) return;

  const selectedId = $('tfProject')?.value || '';
  const owners = Array.from(new Set((state.projects || []).map((p) => p.assignee).filter(Boolean)));
  const curOwner = appRuntime.projectPickerOwner || 'all';
  const q = String(appRuntime.projectPickerQuery || '').trim().toLowerCase();

  chipsEl.innerHTML = `
    <button type="button" class="pp-owner-chip ${curOwner === 'all' ? 'active' : ''}" data-pp-owner="all">전체 (${state.projects.length})</button>
    ${owners.map((nm) => {
      const cnt = state.projects.filter((p) => p.assignee === nm).length;
      return `<button type="button" class="pp-owner-chip ${curOwner === nm ? 'active' : ''}" data-pp-owner="${esc(nm)}">${esc(nm)} (${cnt})</button>`;
    }).join('')}
  `;

  const filtered = (state.projects || []).filter((p) => {
    if (curOwner !== 'all' && p.assignee !== curOwner) return false;
    if (q) {
      const hay = `${p.assignee || ''} ${p.category || ''} ${p.title || ''} ${p.part === 'video' ? '영상' : '디자인'}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    optsEl.innerHTML = '<div class="pp-empty">일치하는 프로젝트가 없습니다.</div>';
    return;
  }

  optsEl.innerHTML = filtered.map((p) => {
    const theme = getCategoryTheme(p.category);
    const isSel = p.id === selectedId;
    const partCls = p.part === 'video' ? 'badge-video' : 'badge-design';
    const partLbl = p.part === 'video' ? '영상' : '디자인';
    return `
      <button type="button" class="pp-opt-item ${isSel ? 'is-selected' : ''}" data-pp-select="${esc(p.id)}" style="--accent:${theme.accent};--row-bg:${theme.bg};">
        <span class="pp-dot" style="background:${theme.accent};"></span>
        <span class="pp-opt-main">
          <span class="pp-opt-top">
            <strong class="pp-opt-cat">[${esc(p.category)}]</strong>
            <span class="pp-opt-title">${esc(p.title)}</span>
          </span>
          <span class="pp-opt-sub">${esc(p.assignee)} · <span class="badge ${partCls}" style="height:15px;padding:0 4px;font-size:9.5px;">${partLbl}</span></span>
        </span>
        ${isSel ? '<span class="pp-opt-check">✓</span>' : ''}
      </button>
    `;
  }).join('');
}

export function openTaskModal(taskId = '', preset = {}) {
  const user = getEffectiveUser();
  if (!user) return;
  const canEdit = canEditCreativeBoard(user);
  const existing = taskId ? state.tasks.find((t) => t.id === taskId) : null;

  appRuntime.editingCommentIdx = -1;
  appRuntime.projectPickerQuery = '';
  const initialProjId = existing?.projectId || preset.projectId || (state.projects.find((p) => p.assignee === user.name)?.id || state.projects[0]?.id || '');
  const initialProj = state.projects.find((p) => p.id === initialProjId);
  appRuntime.projectPickerOwner = initialProj?.assignee || 'all';

  $('tfId').value = existing?.id || '';
  $('taskModalHeading').textContent = existing ? '작업 상세 · 수정' : '새 작업 등록';
  $('taskModalSub').textContent = existing
    ? `${existing.assignee || ''} · 마지막 수정 ${formatShortTimestamp(existing.updatedAtMs || existing.createdAtMs)}`
    : '타임라인에 새 제작 업무를 추가합니다.';

  updateSelectedProjectDisplay(initialProjId);
  closeProjectPickerDropdown();
  if ($('tfProjectSearch')) $('tfProjectSearch').value = '';
  if ($('tfProjectTrigger')) $('tfProjectTrigger').disabled = !canEdit;

  $('tfDate').value = existing?.date || preset.date || getTodayKstStr();
  $('tfDueDate').value = existing?.dueDate || '';
  $('tfText').value = existing?.text || '';
  $('tfIsDeadline').checked = Boolean(existing?.isDeadline);

  appRuntime.taskFormStatus = existing?.status || 'working';
  appRuntime.taskFormTags = Array.isArray(existing?.tags) ? existing.tags.slice() : [];
  renderTaskFormPills(canEdit);
  renderTaskComments(existing);

  [$('tfDate'), $('tfDueDate'), $('tfText'), $('tfIsDeadline')].forEach((el) => {
    if (el) el.disabled = !canEdit;
  });
  $('btnSaveTask').classList.toggle('hidden', !canEdit);
  $('btnDeleteTask').classList.toggle('hidden', !(canEdit && existing));
  $('btnDuplicateNextDay').classList.toggle('hidden', !(canEdit && existing));
  $('tfCommentInput').value = '';

  openModal('taskModal');
}

export function openProjectModal(projId = '', presetAssignee = '', presetPart = '') {
  const existing = projId ? state.projects.find((p) => p.id === projId) : null;
  const members = getCreativeMembers();
  const user = getEffectiveUser();
  const names = Array.from(new Set([
    ...members.map((m) => m.name),
    ...(existing?.assignee ? [existing.assignee] : []),
    ...(presetAssignee ? [presetAssignee] : []),
    ...(user?.name ? [user.name] : []),
  ]));

  $('pfAssignee').innerHTML = names.map((nm) => `<option value="${esc(nm)}">${esc(nm)}</option>`).join('');
  $('pfCategory').innerHTML = CREATIVE_CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');

  $('pfId').value = existing?.id || '';
  $('projectModalTitle').textContent = existing ? '프로젝트 수정' : '새 프로젝트 행 추가';
  $('pfAssignee').value = existing?.assignee || presetAssignee || names[0] || '';
  $('pfCategory').value = existing?.category || '소란';
  $('pfPart').value = existing?.part || presetPart || 'design';
  $('pfTitle').value = existing?.title || '';
  $('btnDeleteProject').classList.toggle('hidden', !existing);
  openModal('projectModal');
}

export function openRequestModal(reqId = '') {
  const user = getEffectiveUser();
  const isManager = canManageCreativeTeam(user);
  const existing = reqId ? state.requests.find((r) => r.id === reqId) : null;
  const members = getCreativeMembers();

  $('rfCategory').innerHTML = CREATIVE_CATEGORIES.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  $('rfAssignee').innerHTML = `<option value="">미배정 (대기)</option>` + members.map((m) => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('');

  $('rfId').value = existing?.id || '';
  $('requestModalTitle').textContent = existing ? '요청업무 상세 · 수정' : '제작 요청 등록';
  $('rfCategory').value = existing?.category || '소란';
  $('rfPart').value = existing?.part || 'design';
  $('rfTitle').value = existing?.title || '';
  $('rfDueDate').value = existing?.dueDate || '';
  $('rfAssignee').value = existing?.assignee || '';
  $('rfNote').value = existing?.note || '';

  $('rfAssignWrap').classList.toggle('hidden', !isManager);
  $('btnDeleteRequest').classList.toggle('hidden', !(existing && (isManager || existing.requesterEmail === user?.email?.toLowerCase())));
  openModal('requestModal');
}

export function openQuickDayModal(mode, key, title, currentValue = '') {
  $('qdMode').value = mode;
  $('qdKey').value = key;
  $('quickDayTitle').textContent = title;
  $('qdText').value = currentValue;

  const presetsEl = $('qdLeavePresets');
  if (mode === 'leave') {
    presetsEl.classList.remove('hidden');
    presetsEl.innerHTML = LEAVE_PRESETS.map((lv) => `<button type="button" class="pick-pill" data-pick-leave="${esc(lv)}">${esc(lv)}</button>`).join('');
  } else {
    presetsEl.classList.add('hidden');
    presetsEl.innerHTML = '';
  }
  openModal('quickDayModal');
  $('qdText')?.focus();
}

export function bindModalEvents() {
  // 다이얼로그 확인/취소
  $('appDialogOk')?.addEventListener('click', () => {
    const res = appRuntime.activeDialogResolver;
    appRuntime.activeDialogResolver = null;
    closeModal('appDialogModal');
    if (res) res(true);
  });
  $('appDialogCancel')?.addEventListener('click', () => closeModal('appDialogModal'));
  $('appDialogCloseX')?.addEventListener('click', () => closeModal('appDialogModal'));

  // 상태/태그 선택 피커
  $('tfStatusPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-status]');
    if (!btn || btn.disabled) return;
    appRuntime.taskFormStatus = btn.dataset.pickStatus;
    renderTaskFormPills(true);
  });
  $('tfTagPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-tag]');
    if (!btn || btn.disabled) return;
    const tg = btn.dataset.pickTag;
    const set = new Set(appRuntime.taskFormTags || []);
    if (set.has(tg)) set.delete(tg); else set.add(tg);
    appRuntime.taskFormTags = Array.from(set);
    renderTaskFormPills(true);
  });

  // 작업 저장
  $('taskForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = getEffectiveUser();
    if (!canEditCreativeBoard(user)) return;
    const id = $('tfId').value;
    const projId = $('tfProject').value;
    const proj = state.projects.find((p) => p.id === projId);
    if (!proj) { showToast('프로젝트를 먼저 선택해 주세요.', 'warn'); return; }

    const prevTask = id ? state.tasks.find((t) => t.id === id) : null;
    const nextStatus = appRuntime.taskFormStatus || 'working';
    const text = $('tfText').value.trim();
    const dueDate = $('tfDueDate').value;

    const savedId = await saveCreativeTask(id, {
      projectId: proj.id,
      assignee: proj.assignee,
      part: proj.part || 'design',
      category: proj.category || '기타',
      date: $('tfDate').value,
      dueDate,
      text,
      status: nextStatus,
      tags: appRuntime.taskFormTags || [],
      isDeadline: $('tfIsDeadline').checked,
    });
    closeModal('taskModal');
    showToast(id ? '작업이 수정되었습니다.' : '새 작업이 등록되었습니다.');

    // 상태가 컨펌대기/수정요청으로 바뀐 경우 실시간 인앱 알림
    if (prevTask?.status !== nextStatus && (nextStatus === 'confirm' || nextStatus === 'revision')) {
      const actorEmail = user?.email?.toLowerCase() || '';
      const targets = nextStatus === 'confirm'
        ? getCreativeLeadEmails(actorEmail)
        : [getEmailByStaffName(proj.assignee, actorEmail)].filter(Boolean);
      if (targets.length > 0) {
        sendCreativeInAppNotif({
          emails: targets,
          title: nextStatus === 'confirm' ? '컨펌 대기 요청' : '수정 요청',
          body: `[${proj.category}] ${text} (${user?.name || ''})`,
          tag: `st-${nextStatus}-${savedId}`,
          taskId: savedId,
        });
      }
    }
  });

  // 작업 삭제 / 다음날 복사
  $('btnDeleteTask')?.addEventListener('click', async () => {
    const id = $('tfId').value;
    if (!id) return;
    const ok = await showAppConfirm('이 작업을 삭제할까요?', { okText: '삭제', danger: true });
    if (!ok) return;
    await deleteCreativeTask(id);
    closeModal('taskModal');
    showToast('작업이 삭제되었습니다.');
  });

  $('btnDuplicateNextDay')?.addEventListener('click', async () => {
    const id = $('tfId').value;
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return;
    const nextDate = shiftDateStr(task.date, 1);
    await saveCreativeTask('', {
      projectId: task.projectId,
      assignee: task.assignee,
      part: task.part,
      category: task.category,
      date: nextDate,
      dueDate: task.dueDate || '',
      text: task.text,
      status: task.status === 'done' ? 'working' : task.status,
      tags: task.tags || [],
      isDeadline: Boolean(task.isDeadline),
    });
    closeModal('taskModal');
    showToast(`${formatShortDate(nextDate)}로 복사되었습니다.`);
  });

  // 작업 피드백 댓글 추가 (전 직원 가능 — 타팀 피드백 소통)
  const submitComment = async () => {
    const taskId = $('tfId').value;
    const input = $('tfCommentInput');
    const text = input.value.trim();
    if (!taskId || !text) {
      if (!taskId) showToast('작업을 먼저 저장한 뒤 댓글을 달 수 있습니다.', 'warn');
      return;
    }
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    const user = getEffectiveUser();
    const nextComments = [
      ...(Array.isArray(task.comments) ? task.comments : []),
      { author: user?.name || '', email: user?.email?.toLowerCase() || '', text, createdAtMs: Date.now() },
    ];
    await saveCreativeTask(taskId, { comments: nextComments });
    input.value = '';
    renderTaskComments({ ...task, comments: nextComments });

    const actorEmail = user?.email?.toLowerCase() || '';
    const recipients = new Set([
      getEmailByStaffName(task.assignee, actorEmail),
      ...nextComments.map((c) => c.email).filter((em) => em && em !== actorEmail),
    ].filter(Boolean));
    if (recipients.size > 0) {
      sendCreativeInAppNotif({
        emails: Array.from(recipients),
        title: '피드백 댓글 등록',
        body: `[${task.category}] ${user?.name || ''}: ${text.slice(0, 60)}`,
        tag: `cmt-${taskId}-${Date.now()}`,
        taskId,
      });
    }
  };
  $('btnAddTaskComment')?.addEventListener('click', submitComment);
  $('tfCommentInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitComment(); }
  });

  // [v11] 피드백 댓글 수정 / 삭제 핸들러
  const saveEditedComment = async (origIdx) => {
    const taskId = $('tfId')?.value;
    const task = state.tasks.find((t) => t.id === taskId);
    const user = getEffectiveUser();
    if (!task || !Array.isArray(task.comments) || !task.comments[origIdx]) return;
    if (!canModifyComment(task.comments[origIdx], user)) return;

    const inp = $('tfCommentList')?.querySelector(`[data-cmt-edit-input="${origIdx}"]`);
    const nextText = String(inp?.value || '').trim();
    if (!nextText) {
      showToast('내용을 입력해 주세요.', 'warn');
      return;
    }
    const nextComments = task.comments.map((c, idx) =>
      idx === origIdx ? { ...c, text: nextText, editedAtMs: Date.now() } : c
    );
    appRuntime.editingCommentIdx = -1;
    await saveCreativeTask(taskId, { comments: nextComments });
    renderTaskComments({ ...task, comments: nextComments });
    showToast('피드백이 수정되었습니다.');
  };

  $('tfCommentList')?.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-cmt-edit]');
    if (editBtn) {
      const idx = Number(editBtn.dataset.cmtEdit);
      const task = state.tasks.find((t) => t.id === $('tfId')?.value);
      if (!task || !canModifyComment(task.comments?.[idx], getEffectiveUser())) return;
      appRuntime.editingCommentIdx = idx;
      renderTaskComments(task);
      return;
    }
    if (e.target.closest('[data-cmt-cancel-edit]')) {
      appRuntime.editingCommentIdx = -1;
      const task = state.tasks.find((t) => t.id === $('tfId')?.value);
      renderTaskComments(task);
      return;
    }
    const saveBtn = e.target.closest('[data-cmt-save-edit]');
    if (saveBtn) {
      await saveEditedComment(Number(saveBtn.dataset.cmtSaveEdit));
      return;
    }
    const delBtn = e.target.closest('[data-cmt-del]');
    if (delBtn) {
      const idx = Number(delBtn.dataset.cmtDel);
      const taskId = $('tfId')?.value;
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task || !Array.isArray(task.comments) || !task.comments[idx]) return;
      if (!canModifyComment(task.comments[idx], getEffectiveUser())) return;
      const ok = await showAppConfirm('이 피드백 기록을 삭제할까요?', { okText: '삭제', danger: true });
      if (!ok) return;
      const nextComments = task.comments.filter((_, i) => i !== idx);
      appRuntime.editingCommentIdx = -1;
      await saveCreativeTask(taskId, { comments: nextComments });
      renderTaskComments({ ...task, comments: nextComments });
      showToast('피드백이 삭제되었습니다.');
    }
  });

  $('tfCommentList')?.addEventListener('keydown', async (e) => {
    const ta = e.target.closest('[data-cmt-edit-input]');
    if (!ta) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      appRuntime.editingCommentIdx = -1;
      const task = state.tasks.find((t) => t.id === $('tfId')?.value);
      renderTaskComments(task);
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      await saveEditedComment(Number(ta.dataset.cmtEditInput));
    }
  });

  // [v11] 담당자 · 프로젝트 검색형 피커 이벤트
  $('tfProjectTrigger')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const dd = $('tfProjectDropdown');
    if (!dd || $('tfProjectTrigger')?.disabled) return;
    const willOpen = dd.classList.contains('hidden');
    if (willOpen) {
      renderProjectPickerList();
      dd.classList.remove('hidden');
      $('tfProjectTrigger')?.setAttribute('aria-expanded', 'true');
      $('tfProjectSearch')?.focus();
    } else {
      closeProjectPickerDropdown();
    }
  });
  $('tfProjectSearch')?.addEventListener('input', (e) => {
    appRuntime.projectPickerQuery = e.target.value;
    if (e.target.value.trim()) appRuntime.projectPickerOwner = 'all';
    renderProjectPickerList();
  });
  $('tfProjectOwnerChips')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pp-owner]');
    if (!btn) return;
    appRuntime.projectPickerOwner = btn.dataset.ppOwner || 'all';
    renderProjectPickerList();
  });
  $('tfProjectOptions')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pp-select]');
    if (!btn) return;
    updateSelectedProjectDisplay(btn.dataset.ppSelect);
    closeProjectPickerDropdown();
  });
  $('taskModal')?.addEventListener('click', (e) => {
    if (!e.target.closest('#tfProjectPicker')) {
      closeProjectPickerDropdown();
    }
  });

  // 프로젝트 저장 / 삭제
  $('projectForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('pfId').value;
    await saveCreativeProject(id, {
      assignee: $('pfAssignee').value,
      category: $('pfCategory').value,
      part: $('pfPart').value,
      title: $('pfTitle').value.trim(),
    });
    closeModal('projectModal');
    showToast(id ? '프로젝트가 수정되었습니다.' : '새 프로젝트 행이 추가되었습니다.');
  });
  $('btnDeleteProject')?.addEventListener('click', async () => {
    const id = $('pfId').value;
    if (!id) return;
    const ok = await showAppConfirm('이 프로젝트 행을 삭제할까요?\n(기존 작업 내역은 보존되지만 타임라인 행에서 숨겨집니다.)', { okText: '삭제', danger: true });
    if (!ok) return;
    await deleteCreativeProject(id);
    closeModal('projectModal');
    showToast('프로젝트가 삭제되었습니다.');
  });

  // 요청업무 저장 / 삭제
  $('requestForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const user = getEffectiveUser();
    const id = $('rfId').value;
    const assignee = $('rfAssignee').value || '';
    const category = $('rfCategory').value;
    const title = $('rfTitle').value.trim();
    const part = $('rfPart').value;
    const dueDate = $('rfDueDate').value;

    const savedId = await saveCreativeRequest(id, {
      category,
      part,
      title,
      dueDate,
      assignee,
      note: $('rfNote').value.trim(),
      status: assignee ? 'assigned' : 'open',
      requesterName: user?.name || '',
      requesterEmail: user?.email?.toLowerCase() || '',
    });
    closeModal('requestModal');
    showToast(id ? '요청이 수정되었습니다.' : '제작 요청이 등록되었습니다.');

    // 신규 요청 등록 -> 크리에이티브 팀장에게 인앱 알림
    if (!id) {
      const leads = getCreativeLeadEmails(user?.email);
      if (leads.length > 0) {
        sendCreativeInAppNotif({
          emails: leads,
          title: '새 제작 요청 도착',
          body: `[${category} · ${part === 'video' ? '영상' : '디자인'}] ${title} (${user?.name || ''} 요청)`,
          tag: `req-new-${savedId}`,
        });
      }
    }
  });
  $('btnDeleteRequest')?.addEventListener('click', async () => {
    const id = $('rfId').value;
    if (!id) return;
    const ok = await showAppConfirm('이 요청업무를 삭제할까요?', { okText: '삭제', danger: true });
    if (!ok) return;
    await deleteCreativeRequest(id);
    closeModal('requestModal');
    showToast('요청업무가 삭제되었습니다.');
  });

  // 간편 편집 모달 (팀일정 / 휴무 / 주간비고 / 공지 / 로드맵)
  $('qdLeavePresets')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-leave]');
    if (btn) $('qdText').value = btn.dataset.pickLeave;
  });
  const saveQuickDay = async (val) => {
    const mode = $('qdMode').value;
    const key = $('qdKey').value;
    if (mode === 'teamEvent') await saveCalendarMetaField('teamEvent', key, val);
    else if (mode === 'leave') await saveCalendarMetaField('leave', key, val);
    else if (mode === 'weekNote') {
      const [pid, wk] = key.split('__');
      await saveProjectWeeklyNote(pid, wk, val);
    } else if (mode === 'notice') {
      await saveCreativeConfigPatch({ notice: val || '*공지사항*' });
    } else if (mode === 'roadmap') {
      const [y, rowId, colKey] = key.split('__');
      await saveRoadmapCell(Number(y), rowId, colKey, val);
    }
    closeModal('quickDayModal');
    showToast('저장되었습니다.');
  };
  $('quickDayForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    await saveQuickDay($('qdText').value);
  });
  $('btnClearQuickDay')?.addEventListener('click', () => saveQuickDay(''));

  // [v10] 작업 모달 내 반복 키워드 원탭 입력 칩
  $('tfQuickKeywords')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-modal-kw]');
    if (!btn) return;
    const kw = btn.dataset.modalKw || '';
    const sugStatus = btn.dataset.modalKwStatus || '';
    const ta = $('tfText');
    if (ta && kw) {
      const cur = ta.value.trim();
      ta.value = cur ? (cur.includes(kw) ? cur : `${cur} ${kw}`) : kw;
      ta.focus();
    }
    if (sugStatus && !$('tfId')?.value) {
      appRuntime.taskFormStatus = sugStatus;
      renderTaskFormPills(true);
    }
  });

  // [v10] 전역 진행 상태 즉시 선택 팝오버 클릭 & 외부 닫기
  $('ctStatusPopover')?.addEventListener('click', async (e) => {
    e.stopPropagation();
    const pick = e.target.closest('[data-sp-pick]');
    if (!pick || !activePopoverTaskId) return;
    const tid = activePopoverTaskId;
    const nextStatus = pick.dataset.spPick;
    closeStatusPopover();
    await applyTaskStatusChange(tid, nextStatus);
  });
}

// =========================================================
// [v10] 공용 1-클릭 진행 상태 즉시 선택 팝오버 & 원탭 완료 전환
// =========================================================
let activePopoverTaskId = '';
let activePopoverAnchor = null;

export function closeStatusPopover() {
  const pop = $('ctStatusPopover');
  if (pop) {
    pop.classList.add('hidden');
    pop.innerHTML = '';
  }
  activePopoverTaskId = '';
  activePopoverAnchor = null;
}

export async function applyTaskStatusChange(taskId, nextStatus) {
  const user = getEffectiveUser();
  if (!canEditCreativeBoard(user)) return;
  const task = state.tasks.find((x) => x.id === taskId);
  if (!task || !nextStatus) return;
  if (task.status === nextStatus) return;

  await saveCreativeTask(taskId, { status: nextStatus });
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
}

export function openStatusPopover(anchorEl, taskId) {
  const user = getEffectiveUser();
  if (!anchorEl || !taskId || !canEditCreativeBoard(user)) return;
  const pop = $('ctStatusPopover');
  if (!pop) return;

  if (!pop.classList.contains('hidden') && activePopoverTaskId === taskId && activePopoverAnchor === anchorEl) {
    closeStatusPopover();
    return;
  }

  const task = state.tasks.find((x) => x.id === taskId);
  if (!task) return;
  activePopoverTaskId = taskId;
  activePopoverAnchor = anchorEl;

  pop.innerHTML = `
    <div class="ct-sp-head">진행 상태 변경</div>
    <div class="ct-sp-list">
      ${TASK_STATUS_LIST.map((s) => `
        <button type="button" class="ct-sp-item ${s.cls} ${task.status === s.key ? 'is-current' : ''}" data-sp-pick="${esc(s.key)}">
          <span class="ct-sp-dot ${s.cls}"></span>
          <span class="ct-sp-label">${esc(s.label)}</span>
          ${task.status === s.key ? '<span class="ct-sp-check">✓</span>' : ''}
        </button>
      `).join('')}
    </div>
  `;
  pop.classList.remove('hidden');

  const rect = anchorEl.getBoundingClientRect();
  const pw = pop.offsetWidth || 148;
  const ph = pop.offsetHeight || 220;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let left = rect.left;
  if (left + pw > vw - 10) left = Math.max(10, rect.right - pw);
  if (left < 10) left = 10;

  let top = rect.bottom + 6;
  if (top + ph > vh - 12) top = Math.max(10, rect.top - ph - 6);

  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}
