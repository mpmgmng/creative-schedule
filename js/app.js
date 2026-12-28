// MPMG MUSIC Creative Calendar v1 — js/app.js
import {
  $,
  EmailAuthProvider,
  SHORT_ROLE_LABELS,
  TEAM_META,
  appRuntime,
  auth,
  browserLocalPersistence,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  state,
  updatePassword,
} from './firebase-state.js?v=10';
import {
  applyThemeMode,
  canAccessCreativeWorkTabs,
  canEditCreativeBoard,
  canViewAllCreativeTeamTasks,
  canManageCreativeTeam,
  esc,
  getEffectiveUser,
  getMainScrollEl,
  getRealStaffProfile,
  getStoredThemeMode,
  getTodayKstStr,
  getUserCreativeRole,
  isAdminRole,
  isDarkThemeActive,
  normalizeLoginEmail,
  scrollMainToTop,
  shiftDateStr,
  showToast,
} from './utils.js?v=10';
import {
  checkForAppUpdate,
  ensureCreativeRequestsSubscribed,
  ensureCreativeRoadmapSubscribed,
  ensureCreativeTasksCoverDate,
  setRenderCallback,
  startRealtimeListeners,
  stopRealtimeListeners,
} from './data-sync.js?v=10';
import {
  initNotifications,
  renderNotifSurfaces,
  setNotifJumpTabCallback,
  startCreativeNotifListener,
  updateNotifBadgeUI,
  updateReleaseBadgeUI,
} from './notifications.js?v=10';
import { bindTimelineEvents, hideHoverCard, renderTimelineTab } from './views-timeline.js?v=10';
import {
  bindBoardsEvents,
  renderMyTasksTab,
  renderRequestsTab,
  renderRoadmapTab,
  renderTeamSettingsTab,
} from './views-boards.js?v=10';
import {
  bindModalEvents,
  closeModal,
  closeStatusPopover,
  getTopOpenModal,
  openModal,
  openProjectModal,
  openRequestModal,
  openTaskModal,
  showAppConfirm,
} from './modals.js?v=10';

// =========================================================
// 앱 셸 & 탭 렌더링
// =========================================================
function renderImpersonateBar() {
  const real = getRealStaffProfile();
  const bar = $('impersonateBar');
  if (!real || !isAdminRole(real.role)) {
    bar.classList.add('hidden');
    $('btnMobileImpersonate')?.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const activeEmail = state.impersonateEmail.toLowerCase();
  const roleWeight = { admin: 0, subadmin: 1, lead: 2, manager: 2, member: 3, viewer: 4 };
  const deptOrder = ['management', 'creative', 'marketing', 'anr', 'none'];
  const candidates = state.staffList
    .filter((s) => s && s.active !== false && s.email && s.email.toLowerCase() !== real.email.toLowerCase() && (real.role === 'admin' || s.role !== 'admin'))
    .slice()
    .sort((a, b) => {
      const rw = (roleWeight[a.role] ?? 9) - (roleWeight[b.role] ?? 9);
      if (rw !== 0) return rw;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });

  const renderChip = (s) => {
    const tMeta = TEAM_META[s.team || 'none'];
    const dot = tMeta ? `<span class="chip-team-dot ${tMeta.cls}"></span>` : '';
    const rLbl = SHORT_ROLE_LABELS[s.role] || s.role;
    const em = s.email.toLowerCase();
    const tip = tMeta ? `${tMeta.label} · ${s.name} (${rLbl})` : `${s.name} (${rLbl})`;
    return `<button type="button" class="imp-chip ${activeEmail === em ? 'active' : ''}" data-imp-email="${esc(em)}" title="${esc(tip)}">${dot}${esc(s.name)} · ${esc(rLbl)}</button>`;
  };

  const picked = new Set();
  const parts = [
    `<button type="button" class="imp-chip ${!activeEmail ? 'active' : ''}" data-imp-email="">본인 · ${esc(SHORT_ROLE_LABELS[real.role] || '관리자')}</button>`,
  ];

  if (real.role === 'admin') {
    const subs = candidates.filter((s) => s.role === 'subadmin');
    if (subs.length > 0) {
      parts.push('<span class="imp-divider" aria-hidden="true"></span>');
      subs.forEach((sa) => { picked.add(sa.email.toLowerCase()); parts.push(renderChip(sa)); });
    }
  }

  for (const deptKey of deptOrder) {
    const members = candidates.filter((s) => (s.team || 'none') === deptKey && !picked.has(s.email.toLowerCase()));
    if (members.length > 0) {
      parts.push('<span class="imp-divider" aria-hidden="true"></span>');
      members.forEach((m) => { picked.add(m.email.toLowerCase()); parts.push(renderChip(m)); });
    }
  }

  const rest = candidates.filter((s) => !picked.has(s.email.toLowerCase()));
  if (rest.length > 0) {
    parts.push('<span class="imp-divider" aria-hidden="true"></span>');
    rest.forEach((m) => parts.push(renderChip(m)));
  }

  $('impersonateChips').innerHTML = parts.join('');
  syncMobileImpersonateUI(real, candidates);
}

function renderImpersonateModalBody(searchText = '') {
  const real = getRealStaffProfile();
  const body = $('impersonateModalBody');
  if (!real || !isAdminRole(real.role) || !body) return;

  const q = String(searchText || '').trim().toLowerCase();
  const roleWeight = { admin: 0, subadmin: 1, lead: 2, manager: 2, member: 3, viewer: 4 };
  const deptOrder = [
    { key: 'subadmin', label: '부관리자' },
    { key: 'management', label: '매니지먼트' },
    { key: 'creative', label: '크리에이티브' },
    { key: 'marketing', label: '마케팅' },
    { key: 'anr', label: 'A&R' },
    { key: 'none', label: 'MPMG MUSIC' },
  ];

  const candidates = state.staffList
    .filter((s) => s && s.active !== false && s.email && s.email.toLowerCase() !== real.email.toLowerCase() && (real.role === 'admin' || s.role !== 'admin'))
    .filter((s) => !q || `${s.name || ''} ${s.email || ''} ${TEAM_META[s.team || 'none']?.label || ''}`.toLowerCase().includes(q))
    .slice()
    .sort((a, b) => {
      const rw = (roleWeight[a.role] ?? 9) - (roleWeight[b.role] ?? 9);
      if (rw !== 0) return rw;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });

  const activeEmail = state.impersonateEmail.toLowerCase();
  const used = new Set();
  const groupsHtml = [];

  for (const grp of deptOrder) {
    let list = [];
    if (grp.key === 'subadmin') {
      if (real.role !== 'admin') continue;
      list = candidates.filter((s) => s.role === 'subadmin');
    } else {
      list = candidates.filter((s) => !used.has(s.email.toLowerCase()) && (s.team || 'none') === grp.key);
    }
    if (list.length === 0) continue;
    list.forEach((s) => used.add(s.email.toLowerCase()));
    const tMeta = TEAM_META[grp.key];
    const dot = tMeta ? `<span class="chip-team-dot ${tMeta.cls}"></span>` : '';
    groupsHtml.push(`
      <div class="imp-modal-group">
        <div class="imp-modal-group-head">${dot}<span>${esc(grp.label)}</span><span class="imp-modal-cnt">${list.length}</span></div>
        <div class="imp-modal-grid">
          ${list.map((s) => {
            const rLbl = SHORT_ROLE_LABELS[s.role] || s.role;
            const em = s.email.toLowerCase();
            return `<button type="button" class="imp-modal-item ${activeEmail === em ? 'active' : ''}" data-imp-email="${esc(em)}"><span>${esc(s.name)}</span><small>${esc(rLbl)}</small></button>`;
          }).join('')}
        </div>
      </div>
    `);
  }

  $('btnResetImpersonate')?.classList.toggle('btn-primary', !activeEmail);
  body.innerHTML = groupsHtml.length > 0
    ? groupsHtml.join('')
    : '<div class="grouped-empty-state">검색 결과가 없습니다.</div>';
}

function syncMobileImpersonateUI(real, candidates) {
  const mBtn = $('btnMobileImpersonate');
  if (mBtn) {
    const canImp = Boolean(real && isAdminRole(real.role));
    mBtn.classList.toggle('hidden', !canImp);
    if (canImp) {
      const target = state.impersonateEmail
        ? candidates.find((s) => s.email.toLowerCase() === state.impersonateEmail.toLowerCase())
        : null;
      mBtn.classList.toggle('is-active', Boolean(target));
      mBtn.textContent = target ? `시점·${target.name}` : '시점';
    }
  }
  if (!$('impersonateModal')?.classList.contains('hidden')) {
    renderImpersonateModalBody($('impModalSearch')?.value || '');
  }
}

function renderAppShell() {
  const user = getEffectiveUser();
  if (!user) return;
  const crRole = getUserCreativeRole(user);
  const tm = TEAM_META[user.team || 'none'] || null;
  const teamHtml = tm ? `<span class="uc-team ${tm.cls}">${esc(tm.label)}</span>` : '';
  const roleTag = isAdminRole(user.role)
    ? '<span class="uc-role-badge role-admin">ADMIN</span>'
    : (user.role === 'lead' || user.role === 'manager' || crRole === 'creative_lead')
      ? '<span class="uc-role-badge role-leader">LEADER</span>'
      : '';

  const chipEl = $('currentUserChip');
  if (chipEl) {
    chipEl.classList.toggle('has-team', Boolean(tm));
    chipEl.classList.toggle('has-role', Boolean(roleTag));
    chipEl.innerHTML = `${teamHtml}<span class="uc-name">${esc(user.name)}</span>${roleTag}`;
  }
  renderImpersonateBar();

  const canWorkTabs = canAccessCreativeWorkTabs(user);
  const canTeam = canManageCreativeTeam(user);
  const canAllTeamTasks = canViewAllCreativeTeamTasks(user);
  const allowed = { timeline: true, mytasks: canWorkTabs, requests: canWorkTabs, roadmap: true, team: canTeam };
  if (!allowed[state.activeTab]) state.activeTab = 'timeline';

  // 크리에이티브 LEADER·관리자는 팀원 전체 작업 모아보기 라벨로 표시
  const isPureAdmin = isAdminRole(user.role);
  const deskMyTab = document.querySelector('#desktopTabs [data-tab="mytasks"]');
  const mobMyTab = document.querySelector('#mobileTabs [data-tab="mytasks"]');
  if (deskMyTab) deskMyTab.textContent = canAllTeamTasks ? (isPureAdmin ? '팀 작업 · 마감' : '팀 · 내 작업') : '내 작업 · 마감';
  if (mobMyTab) mobMyTab.textContent = canAllTeamTasks ? (isPureAdmin ? '팀 작업' : '내 작업') : '내 작업';

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    const t = btn.dataset.tab;
    btn.classList.toggle('hidden', !allowed[t]);
    btn.classList.toggle('active', state.activeTab === t);
  });
  ['timeline', 'mytasks', 'requests', 'roadmap', 'team'].forEach((t) => {
    $(`tab-${t}`)?.classList.toggle('hidden', state.activeTab !== t);
  });
  // [v10] PC 프로젝트 캘린더 단일 스크롤 잠금 (바깥 .main 이중 스크롤 완전 제거)
  getMainScrollEl()?.classList.toggle('is-timeline-locked', state.activeTab === 'timeline');

  const openReqCnt = state.requests.filter((r) => r.status === 'open').length;
  const badge = $('tabReqBadge');
  if (badge) {
    badge.textContent = String(openReqCnt);
    badge.classList.toggle('hidden', openReqCnt === 0);
  }
  const fabEl = $('fabQuickAdd');
  const fabLbl = $('fabQuickAddLabel');
  if (fabEl) {
    const showFab = state.activeTab === 'timeline' || state.activeTab === 'mytasks' || state.activeTab === 'requests';
    fabEl.classList.toggle('hidden', !showFab);
    if (fabLbl) {
      const isTaskAction = state.activeTab !== 'requests' && canEditCreativeBoard(user) && state.projects.length > 0;
      fabLbl.textContent = isTaskAction ? '작업' : '요청';
      fabEl.setAttribute('aria-label', isTaskAction ? '작업 등록' : '업무 요청');
    }
  }
  updateNotifBadgeUI();
  updateReleaseBadgeUI();
}

function renderActiveTab(opts = {}) {
  if (!getEffectiveUser()) return;
  if (state.activeTab === 'timeline') renderTimelineTab();
  else if (state.activeTab === 'mytasks') renderMyTasksTab();
  else if (state.activeTab === 'requests') {
    ensureCreativeRequestsSubscribed();
    renderRequestsTab();
  } else if (state.activeTab === 'roadmap') {
    ensureCreativeRoadmapSubscribed();
    renderRoadmapTab();
  } else if (state.activeTab === 'team') renderTeamSettingsTab();
  if (opts.renderNotifs !== false) {
    renderNotifSurfaces();
  }
}

function renderAll() {
  renderAppShell();
  renderActiveTab({ renderNotifs: false });
}

function buildNavHistoryState() {
  return {
    tab: state.activeTab,
    rangeMode: state.rangeMode,
    viewDensity: state.viewDensity,
    mobileViewMode: state.mobileViewMode,
    anchorDate: state.anchorDate,
    mobileSelectedDate: state.mobileSelectedDate,
    partFilter: state.partFilter,
    reqFilter: state.reqFilter,
  };
}

function pushNavHistory() {
  try {
    history.pushState(buildNavHistoryState(), '');
  } catch (_) {}
}

function getVisibleTabOrder() {
  const selector = window.innerWidth <= 960 ? '#mobileTabs [data-tab]' : '#desktopTabs [data-tab]';
  const list = Array.from(document.querySelectorAll(selector))
    .filter((btn) => !btn.classList.contains('hidden'))
    .map((btn) => btn.dataset.tab);
  if (list.length > 0) return list;
  return Array.from(document.querySelectorAll('#desktopTabs [data-tab]'))
    .filter((btn) => !btn.classList.contains('hidden'))
    .map((btn) => btn.dataset.tab);
}

function switchTab(nextTab, pushHistory = true, dirHint = null) {
  closeStatusPopover();
  if (!nextTab) return;
  if (state.activeTab === nextTab) {
    scrollMainToTop('smooth');
    return;
  }
  const order = getVisibleTabOrder();
  const prevIdx = order.indexOf(state.activeTab);
  const nextIdx = order.indexOf(nextTab);
  const animClass =
    dirHint === 'next'
      ? 'tab-enter-right'
      : dirHint === 'prev'
        ? 'tab-enter-left'
        : prevIdx !== -1 && nextIdx !== -1
          ? nextIdx > prevIdx
            ? 'tab-enter-right'
            : 'tab-enter-left'
          : 'tab-enter-fade';

  state.activeTab = nextTab;
  if (pushHistory) {
    pushNavHistory();
  }
  renderAll();
  scrollMainToTop('auto');

  const nextSec = $(`tab-${nextTab}`);
  if (nextSec) {
    nextSec.classList.remove('tab-enter-right', 'tab-enter-left', 'tab-enter-fade');
    void nextSec.offsetWidth;
    nextSec.classList.add(animClass);
  }
}

// =========================================================
// 로그인 / 로그아웃 / 내 계정
// =========================================================
function syncLoginInputsUI() {
  const emailVal = $('loginEmail')?.value || '';
  const pwVal = $('loginPassword')?.value || '';
  $('loginIdWrap')?.classList.toggle('has-at', emailVal.includes('@'));
  $('btnClearLoginEmail')?.classList.toggle('hidden', emailVal.length === 0);
  $('btnClearLoginPassword')?.classList.toggle('hidden', pwVal.length === 0);
}
$('loginEmail')?.addEventListener('input', syncLoginInputsUI);
$('loginEmail')?.addEventListener('change', syncLoginInputsUI);
$('loginPassword')?.addEventListener('input', syncLoginInputsUI);
$('loginPassword')?.addEventListener('change', syncLoginInputsUI);
$('btnClearLoginEmail')?.addEventListener('click', () => {
  $('loginEmail').value = '';
  syncLoginInputsUI();
  $('loginEmail').focus();
});
$('btnClearLoginPassword')?.addEventListener('click', () => {
  $('loginPassword').value = '';
  syncLoginInputsUI();
  $('loginPassword').focus();
});
syncLoginInputsUI();

let isLoggingInNow = false;

$('loginForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isLoggingInNow) return;
  const errEl = $('authError');
  const submitBtn = e.currentTarget?.querySelector('button[type="submit"]');
  if (errEl) {
    errEl.style.color = '';
    errEl.textContent = '';
  }
  const email = normalizeLoginEmail($('loginEmail').value);
  if (!email) {
    if (errEl) errEl.textContent = '회사 아이디를 입력해 주세요.';
    return;
  }
  isLoggingInNow = true;
  if (submitBtn) submitBtn.disabled = true;
  try {
    await setPersistence(auth, browserLocalPersistence);
    await signInWithEmailAndPassword(auth, email, $('loginPassword').value);
  } catch (err) {
    if (errEl) {
      errEl.style.color = 'var(--danger)';
      errEl.textContent = `로그인 실패: 아이디 또는 비밀번호를 확인해 주세요. (${err?.code || '오류'})`;
    }
  } finally {
    isLoggingInNow = false;
    if (submitBtn) submitBtn.disabled = false;
  }
});

$('btnResetPassword')?.addEventListener('click', async () => {
  const email = normalizeLoginEmail($('loginEmail').value);
  if (!email) {
    $('authError').textContent = '먼저 회사 아이디를 입력해 주세요.';
    return;
  }
  try {
    await sendPasswordResetEmail(auth, email);
    $('authError').style.color = 'var(--ok)';
    $('authError').textContent = `${email}로 비밀번호 재설정 메일을 보냈습니다.`;
  } catch (err) {
    $('authError').style.color = 'var(--danger)';
    $('authError').textContent = `재설정 메일 발송 실패 (${err?.code || '오류'})`;
  }
});

$('btnLogout')?.addEventListener('click', async () => {
  const ok = await showAppConfirm('로그아웃하시겠습니까?', { okText: '로그아웃', danger: true });
  if (ok) signOut(auth);
});

$('currentUserChip')?.addEventListener('click', () => {
  const user = getEffectiveUser();
  if (!user) return;
  if ($('myName')) $('myName').value = user.name || '';
  if ($('myEmail')) $('myEmail').value = user.email || '';
  $('pwCurrent').value = '';
  $('pwNew').value = '';
  if ($('pwConfirm')) $('pwConfirm').value = '';
  $('pwMsg').textContent = '';
  openModal('accountModal');
});

$('passwordChangeForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const curUser = auth.currentUser;
  if (!curUser?.email) return;
  const newPw = $('pwNew').value;
  const confirmPw = $('pwConfirm')?.value ?? newPw;
  if (newPw.length < 6) {
    $('pwMsg').style.color = 'var(--danger)';
    $('pwMsg').textContent = '새 비밀번호는 6자 이상 입력해 주세요.';
    return;
  }
  if (newPw !== confirmPw) {
    $('pwMsg').style.color = 'var(--danger)';
    $('pwMsg').textContent = '새 비밀번호와 확인 입력이 일치하지 않습니다.';
    return;
  }
  try {
    const cred = EmailAuthProvider.credential(curUser.email, $('pwCurrent').value);
    await reauthenticateWithCredential(curUser, cred);
    await updatePassword(curUser, newPw);
    $('pwMsg').style.color = 'var(--ok)';
    $('pwMsg').textContent = '비밀번호가 변경되었습니다.';
    $('pwCurrent').value = '';
    $('pwNew').value = '';
    if ($('pwConfirm')) $('pwConfirm').value = '';
  } catch (err) {
    $('pwMsg').style.color = 'var(--danger)';
    $('pwMsg').textContent = `변경 실패: 현재 비밀번호를 확인해 주세요. (${err?.code || '오류'})`;
  }
});

// =========================================================
// 타임라인 상단 컨트롤 · 탭 · 전역 이벤트
// =========================================================
$('brandScrollTop')?.addEventListener('click', () => scrollMainToTop('smooth'));

const shiftAnchorPeriod = (dir) => {
  if (state.rangeMode === '1w') {
    state.anchorDate = shiftDateStr(state.anchorDate, dir * 7);
    state.mobileSelectedDate = state.anchorDate;
  } else if (state.rangeMode === '2w') {
    state.anchorDate = shiftDateStr(state.anchorDate, dir * 14);
    state.mobileSelectedDate = state.anchorDate;
  } else {
    const y = Number(state.anchorDate.slice(0, 4));
    const m = Number(state.anchorDate.slice(5, 7));
    const d = new Date(y, m - 1 + dir, 1);
    state.anchorDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    state.mobileSelectedDate = state.anchorDate;
  }
  pushNavHistory();
  ensureCreativeTasksCoverDate(state.anchorDate);
  renderTimelineTab();
};

$('btnPrevPeriod')?.addEventListener('click', () => shiftAnchorPeriod(-1));
$('btnNextPeriod')?.addEventListener('click', () => shiftAnchorPeriod(1));
$('btnJumpToday')?.addEventListener('click', () => {
  state.anchorDate = getTodayKstStr();
  state.mobileSelectedDate = state.anchorDate;
  ensureCreativeTasksCoverDate(state.anchorDate);
  renderTimelineTab();
});

document.querySelectorAll('[data-range]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.rangeMode = btn.dataset.range;
    renderTimelineTab();
  });
});

document.querySelectorAll('[data-part-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.partFilter = btn.dataset.partFilter;
    renderTimelineTab();
  });
});

document.querySelectorAll('[data-density]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.viewDensity = btn.dataset.density === 'detail' ? 'detail' : 'compact';
    state.inlineCellKey = '';
    state.inlineTaskId = '';
    renderTimelineTab();
  });
});

document.querySelectorAll('[data-mobile-view]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const nextMode = btn.dataset.mobileView === 'day' ? 'day' : 'project';
    if (state.mobileViewMode !== nextMode) {
      state.mobileViewMode = nextMode;
      pushNavHistory();
    }
    renderTimelineTab();
  });
});

$('chipMyOnly')?.addEventListener('click', () => { state.myOnly = !state.myOnly; renderTimelineTab(); });
$('chipConfirmOnly')?.addEventListener('click', () => { state.confirmOnly = !state.confirmOnly; renderTimelineTab(); });
$('chipDeadlineOnly')?.addEventListener('click', () => { state.deadlineOnly = !state.deadlineOnly; renderTimelineTab(); });

let searchTimer = 0;
$('timelineSearch')?.addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.searchQuery = e.target.value;
    renderTimelineTab();
  }, 140);
});

$('btnAddProject')?.addEventListener('click', () => openProjectModal());
$('btnQuickRequest')?.addEventListener('click', () => openRequestModal());
$('btnNewRequest')?.addEventListener('click', () => openRequestModal());
$('fabQuickAdd')?.addEventListener('click', () => {
  const user = getEffectiveUser();
  if (state.activeTab !== 'requests' && canEditCreativeBoard(user) && state.projects.length > 0) {
    openTaskModal('', { date: state.mobileSelectedDate || getTodayKstStr() });
  } else {
    openRequestModal();
  }
});

$('btnPrevRoadmapYear')?.addEventListener('click', () => { state.roadmapYear--; renderRoadmapTab(); });
$('btnNextRoadmapYear')?.addEventListener('click', () => { state.roadmapYear++; renderRoadmapTab(); });

// 전역 클릭 위임 (탭, 모달 닫기, 시점 전환)
let backdropDownId = '';
document.addEventListener('pointerdown', (e) => {
  backdropDownId = e.target?.classList?.contains('modal-backdrop') ? e.target.id : '';
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('#ctStatusPopover, [data-status-popover]')) {
    closeStatusPopover();
  }
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { switchTab(tabBtn.dataset.tab); return; }

  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) { closeModal(closeBtn.dataset.close); return; }

  if (e.target.classList.contains('modal-backdrop') && backdropDownId === e.target.id) {
    closeModal(e.target.id);
    backdropDownId = '';
    return;
  }

  const appSwitch = e.target.closest('[data-app-switch]');
  if (appSwitch) {
    e.preventDefault();
    const targetPath = appSwitch.dataset.appSwitch || appSwitch.getAttribute('href');
    if (targetPath) {
      try {
        const dest = new URL(targetPath, window.location.origin).href;
        window.location.assign(dest);
      } catch (_) {
        window.location.assign(targetPath);
      }
    }
    return;
  }

  const impBtn = e.target.closest('[data-imp-email]');
  if (impBtn) {
    state.impersonateEmail = impBtn.dataset.impEmail || '';
    state.memberExpandOverrides = {};
    state.myTasksMember = '';
    state.myTasksStatusFilter = 'all';
    closeStatusPopover();
    if (!$('impersonateModal')?.classList.contains('hidden')) {
      closeModal('impersonateModal');
    }
    startCreativeNotifListener();
    renderAll();
  }
});

// 스크롤 시 상단 스티키 그림자 동기화
const onMainScroll = () => {
  const mainEl = getMainScrollEl();
  const scrolled = mainEl ? mainEl.scrollTop > 4 : false;
  $('desktopTabsBar')?.classList.toggle('is-stuck', scrolled);
  document.querySelectorAll('.sched-sticky-bar, .tab-sticky-head').forEach((el) => {
    el.classList.toggle('is-stuck', scrolled);
  });
};
getMainScrollEl()?.addEventListener('scroll', () => { onMainScroll(); hideHoverCard(); closeStatusPopover(); }, { passive: true });
$('impersonateChips')?.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.currentTarget.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

// 키보드 단축키 (ESC 모달 닫기, T 오늘, / 검색)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('ctStatusPopover')?.classList.contains('hidden')) {
      closeStatusPopover();
      return;
    }
    const modals = Array.from(document.querySelectorAll('.modal-backdrop:not(.hidden)'));
    if (modals.length > 0) closeModal(modals[modals.length - 1].id);
    return;
  }
  const tag = (e.target?.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (e.key.toLowerCase() === 't' && state.activeTab === 'timeline') {
    $('btnJumpToday')?.click();
  } else if (e.key === '/' && state.activeTab === 'timeline') {
    e.preventDefault();
    $('timelineSearch')?.focus();
  }
});

// 테마 이벤트
applyThemeMode(getStoredThemeMode(), { persist: false });
const toggleQuickTheme = () => {
  const next = isDarkThemeActive() ? 'light' : 'dark';
  applyThemeMode(next, { persist: true });
  renderActiveTab();
  showToast(next === 'dark' ? '다크 모드로 전환했습니다.' : '라이트 모드로 전환했습니다.');
};
$('btnThemeToggle')?.addEventListener('click', toggleQuickTheme);
$('btnAuthThemeToggle')?.addEventListener('click', toggleQuickTheme);
document.querySelectorAll('[data-theme-mode-opt]').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyThemeMode(btn.dataset.themeModeOpt, { persist: true });
    renderActiveTab();
  });
});

// 모듈 콜백 & 부팅
setRenderCallback(renderAll);
setNotifJumpTabCallback(switchTab);
bindTimelineEvents(switchTab);
bindBoardsEvents(switchTab);
bindModalEvents();
initNotifications();
checkForAppUpdate(true);

// [v3.2] 모바일 시점 전환 팝업 열기 & 실시간 검색
$('btnMobileImpersonate')?.addEventListener('click', () => {
  const inp = $('impModalSearch');
  if (inp) inp.value = '';
  renderImpersonateModalBody('');
  openModal('impersonateModal');
});
$('impModalSearch')?.addEventListener('input', (e) => {
  renderImpersonateModalBody(e.target.value);
});

onAuthStateChanged(auth, (user) => {
  state.authUser = user;
  state.impersonateEmail = '';
  if (user) {
    try {
      history.replaceState(buildNavHistoryState(), '', window.location.pathname);
    } catch (_) {}
    $('authScreen').classList.add('hidden');
    $('appScreen').classList.remove('hidden');
    document.body.classList.add('app-shell-active');
    startRealtimeListeners();
  } else {
    stopRealtimeListeners();
    document.body.classList.remove('app-shell-active');
    $('appScreen').classList.add('hidden');
    $('authScreen').classList.remove('hidden');
  }
});

// [v3.4] 모바일 바텀시트 최상단/백드롭 스와이프 닫기 (매니지먼트 v68 동일 제스처)
function bindBottomSheetPullClose(backdropId, scrollBodySelector) {
  const backdrop = $(backdropId);
  const sheet = backdrop?.querySelector('.modal');
  if (!backdrop || !sheet) return;

  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let canDrag = false;
  let dragging = false;
  let currentDy = 0;
  let startedOnBackdrop = false;

  const resetSheetStyle = (animate = false) => {
    if (animate) {
      sheet.style.transition = 'transform 0.2s cubic-bezier(0.22, 1, 0.36, 1)';
      sheet.style.transform = 'translate3d(0, 0, 0)';
      backdrop.style.backgroundColor = '';
      setTimeout(() => {
        sheet.style.transition = '';
        sheet.style.transform = '';
      }, 210);
    } else {
      sheet.style.transition = '';
      sheet.style.transform = '';
      backdrop.style.backgroundColor = '';
    }
  };

  backdrop.addEventListener('touchstart', (e) => {
    if (window.innerWidth > 960 || e.touches.length !== 1) {
      canDrag = false;
      dragging = false;
      return;
    }
    startedOnBackdrop = !e.target.closest('.modal');
    const scrollEl = scrollBodySelector ? sheet.querySelector(scrollBodySelector) : sheet;
    const touchedHandleOrHead = Boolean(e.target.closest('.sheet-handle, .modal-head'));
    const atVeryTop = !scrollEl || scrollEl.scrollTop <= 1;
    canDrag = startedOnBackdrop || touchedHandleOrHead || atVeryTop;
    dragging = false;
    currentDy = 0;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    startTime = Date.now();
  }, { passive: true });

  backdrop.addEventListener('touchmove', (e) => {
    if (!canDrag || window.innerWidth > 960 || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;

    if (!dragging) {
      if (dy < -6) { canDrag = false; return; }
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) { canDrag = false; return; }
      if (dy > 6 && dy > Math.abs(dx) * 1.1) {
        const scrollEl = scrollBodySelector ? sheet.querySelector(scrollBodySelector) : sheet;
        const touchedHandleOrHead = Boolean(e.target.closest('.sheet-handle, .modal-head'));
        if (!startedOnBackdrop && !touchedHandleOrHead && scrollEl && scrollEl.scrollTop > 1) {
          canDrag = false;
          return;
        }
        dragging = true;
        backdropDownId = '';
        sheet.style.transition = 'none';
      } else {
        return;
      }
    }

    if (e.cancelable) e.preventDefault();
    currentDy = Math.max(0, dy);
    sheet.style.transform = `translate3d(0, ${currentDy}px, 0)`;
    const sheetH = Math.max(180, sheet.offsetHeight || 260);
    const ratio = Math.min(currentDy / Math.max(220, sheetH), 0.78);
    const alpha = Math.max(0.1, 0.48 * (1 - ratio));
    backdrop.style.backgroundColor = `rgba(15, 23, 42, ${alpha.toFixed(3)})`;
  }, { passive: false });

  const finishDrag = () => {
    if (!dragging) { canDrag = false; return; }
    const elapsed = Date.now() - startTime;
    const dy = currentDy;
    const sheetH = Math.max(160, sheet.offsetHeight || 240);
    const closeThreshold = Math.min(64, Math.max(32, Math.round(sheetH * 0.18)));
    const quickFlick = dy >= 20 && elapsed < 300;
    dragging = false;
    canDrag = false;
    currentDy = 0;

    if (dy >= closeThreshold || quickFlick) {
      sheet.style.transition = 'transform 0.16s ease-out';
      sheet.style.transform = 'translate3d(0, 100%, 0)';
      backdrop.style.backgroundColor = 'rgba(15, 23, 42, 0)';
      setTimeout(() => { closeModal(backdropId); }, 155);
    } else {
      resetSheetStyle(true);
    }
  };

  backdrop.addEventListener('touchend', finishDrag, { passive: true });
  backdrop.addEventListener('touchcancel', () => {
    if (dragging) {
      dragging = false;
      canDrag = false;
      currentDy = 0;
      resetSheetStyle(true);
    }
  }, { passive: true });
}

bindBottomSheetPullClose('impersonateModal', '.imp-modal-body');
bindBottomSheetPullClose('notifModal', '.notif-list');
bindBottomSheetPullClose('quickDayModal', null);
bindBottomSheetPullClose('accountModal', null);
bindBottomSheetPullClose('requestModal', null);
bindBottomSheetPullClose('releaseNotesModal', '.rn-list');

// [v3.4] 모바일 스크롤 중 반투명 글래스 FAB 자동 페이드 (매니지먼트 v68 통일)
(() => {
  let fabFadeTimer = 0;
  const triggerFabScrollDim = () => {
    if (window.innerWidth > 960) return;
    const fab = $('fabQuickAdd');
    if (!fab || fab.classList.contains('hidden')) return;
    fab.classList.add('is-scrolling');
    if (fabFadeTimer) clearTimeout(fabFadeTimer);
    fabFadeTimer = setTimeout(() => {
      fabFadeTimer = 0;
      fab.classList.remove('is-scrolling');
    }, 550);
  };
  getMainScrollEl()?.addEventListener('scroll', triggerFabScrollDim, { passive: true });
})();

// [v3.5] 뒤로가기(popstate) 완전 대응: 모달 닫기 -> 인라인 입력 취소 -> 이전 탭/기간/보기 복원
window.addEventListener('popstate', (e) => {
  if (appRuntime.ignoringPopstateCount > 0) {
    appRuntime.ignoringPopstateCount--;
    return;
  }
  const topModal = getTopOpenModal();
  if (topModal) {
    closeModal(topModal.id, true);
    return;
  }
  if (state.inlineCellKey || state.inlineTaskId) {
    state.inlineCellKey = '';
    state.inlineTaskId = '';
    renderTimelineTab();
    return;
  }
  const st = e.state;
  if (st && st.tab) {
    if (st.rangeMode) state.rangeMode = st.rangeMode;
    if (st.viewDensity) state.viewDensity = st.viewDensity;
    if (st.mobileViewMode) state.mobileViewMode = st.mobileViewMode;
    if (st.anchorDate) state.anchorDate = st.anchorDate;
    if (st.mobileSelectedDate) state.mobileSelectedDate = st.mobileSelectedDate;
    if (st.partFilter) state.partFilter = st.partFilter;
    if (st.reqFilter) state.reqFilter = st.reqFilter;
    state.activeTab = st.tab;
    ensureCreativeTasksCoverDate(state.anchorDate);
    renderAll();
    return;
  }
  if (state.activeTab !== 'timeline') {
    state.activeTab = 'timeline';
    renderAll();
    try { history.replaceState(buildNavHistoryState(), '', window.location.pathname); } catch (_) {}
  }
});

// [v9] 모바일 좌우 무한 순환 탭 스와이프 (로드맵·가로칩 경계 자동 통과 + 일자별 7일 스트립 주 이동)
(() => {
  let sx = 0;
  let sy = 0;
  let st = 0;
  let ignore = false;
  let inDateStrip = false;
  let hScrollerEl = null;
  let hStartScrollLeft = 0;

  const findActiveHScroller = (target) => {
    if (!target || typeof target.closest !== 'function') return null;
    let cur = target;
    while (cur && cur !== document.body) {
      if (cur.scrollWidth > cur.clientWidth + 6) {
        const ov = getComputedStyle(cur).overflowX;
        if (ov === 'auto' || ov === 'scroll') return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  };

  document.addEventListener('touchstart', (e) => {
    if (window.innerWidth > 960 || e.touches.length !== 1) {
      ignore = true;
      st = 0;
      return;
    }
    if (document.body.classList.contains('modal-open') || $('appScreen')?.classList.contains('hidden')) {
      ignore = true;
      st = 0;
      return;
    }
    const tx = e.touches[0].clientX;
    if (tx <= 24 || tx >= window.innerWidth - 24) {
      ignore = true;
      st = 0;
      return;
    }
    if (e.target?.closest?.('input, select, textarea, .modal-backdrop')) {
      ignore = true;
      st = 0;
      return;
    }
    inDateStrip = Boolean(e.target?.closest?.('.m-date-strip'));
    hScrollerEl = inDateStrip ? null : findActiveHScroller(e.target);
    hStartScrollLeft = hScrollerEl ? hScrollerEl.scrollLeft : 0;
    ignore = false;
    sx = tx;
    sy = e.touches[0].clientY;
    st = Date.now();
  }, { passive: true });

  document.addEventListener('touchcancel', () => {
    ignore = true;
    st = 0;
    hScrollerEl = null;
  }, { passive: true });

  document.addEventListener('touchend', (e) => {
    if (ignore || !st || window.innerWidth > 960 || e.changedTouches.length !== 1) return;
    if (document.body.classList.contains('modal-open')) return;
    const dt = Date.now() - st;
    const dx = e.changedTouches[0].clientX - sx;
    const dy = e.changedTouches[0].clientY - sy;
    const scroller = hScrollerEl;
    const startLeft = hStartScrollLeft;
    st = 0;
    hScrollerEl = null;

    if (inDateStrip) {
      if (dt < 550 && Math.abs(dx) >= 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        const nextDate = shiftDateStr(state.mobileSelectedDate || getTodayKstStr(), dx < 0 ? 7 : -7);
        state.mobileSelectedDate = nextDate;
        state.anchorDate = nextDate;
        ensureCreativeTasksCoverDate(nextDate);
        renderTimelineTab();
      }
      return;
    }

    if (dt < 720 && Math.abs(dx) > 52 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      // 가로 스크롤 영역(로드맵 표, 필터 칩 등)에서는 실제 가로 스크롤이 일어났으면 존중하고,
      // 이미 좌/우 끝자락에 닿아 더 스크롤되지 않는 방향이면 자연스럽게 이전/다음 탭으로 순환 전환!
      if (scroller) {
        const maxLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
        const didScrollH = Math.abs(scroller.scrollLeft - startLeft) > 6;
        const atLeftEdge = startLeft <= 3 && scroller.scrollLeft <= 3;
        const atRightEdge = startLeft >= maxLeft - 3 && scroller.scrollLeft >= maxLeft - 3;
        if (didScrollH) return;
        if (dx < 0 && !atRightEdge) return;
        if (dx > 0 && !atLeftEdge) return;
      }

      const order = getVisibleTabOrder();
      if (order.length <= 1) return;
      const idx = order.indexOf(state.activeTab);
      if (idx === -1) return;
      if (dx < 0) {
        const nextIdx = (idx + 1) % order.length;
        switchTab(order[nextIdx], true, 'next');
      } else {
        const prevIdx = (idx - 1 + order.length) % order.length;
        switchTab(order[prevIdx], true, 'prev');
      }
    }
  }, { passive: true });
})();
