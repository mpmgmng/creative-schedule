// MPMG MUSIC Creative Calendar v1 — js/app.js
import {
  $,
  EmailAuthProvider,
  SHORT_ROLE_LABELS,
  TEAM_META,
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
} from './firebase-state.js?v=3';
import {
  applyThemeMode,
  canEditCreativeBoard,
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
} from './utils.js?v=3';
import {
  checkForAppUpdate,
  ensureCreativeTasksCoverDate,
  setRenderCallback,
  startRealtimeListeners,
  stopRealtimeListeners,
} from './data-sync.js?v=3';
import {
  initNotifications,
  renderNotifSurfaces,
  setNotifJumpTabCallback,
  startCreativeNotifListener,
  updateNotifBadgeUI,
} from './notifications.js?v=3';
import { bindTimelineEvents, hideHoverCard, renderTimelineTab } from './views-timeline.js?v=3';
import {
  bindBoardsEvents,
  renderMyTasksTab,
  renderRequestsTab,
  renderRoadmapTab,
  renderTeamSettingsTab,
} from './views-boards.js?v=3';
import {
  bindModalEvents,
  closeModal,
  openModal,
  openProjectModal,
  openRequestModal,
  openTaskModal,
  showAppConfirm,
} from './modals.js?v=3';

// =========================================================
// 앱 셸 & 탭 렌더링
// =========================================================
function renderImpersonateBar() {
  const real = getRealStaffProfile();
  const bar = $('impersonateBar');
  if (!real || !isAdminRole(real.role)) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const activeEmail = state.impersonateEmail.toLowerCase();
  const roleWeight = { admin: 0, subadmin: 1, lead: 2, manager: 2, member: 3, viewer: 4 };
  const deptOrder = ['creative', 'management', 'marketing', 'anr', 'none'];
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
}

function renderAppShell() {
  const user = getEffectiveUser();
  if (!user) return;
  const crRole = getUserCreativeRole(user);
  const tm = TEAM_META[user.team || 'none'] || TEAM_META.none;
  const roleTag = crRole === 'admin'
    ? '<span class="uc-role-badge role-admin">ADMIN</span>'
    : crRole === 'creative_lead'
      ? '<span class="uc-role-badge role-leader">CREATIVE LEAD</span>'
      : '';

  $('currentUserChip').innerHTML = `<span class="uc-team ${tm.cls}">${esc(tm.label)}</span><span>${esc(user.name)}</span>${roleTag}`;
  renderImpersonateBar();

  const canTeam = canManageCreativeTeam(user);
  const allowed = { timeline: true, mytasks: true, requests: true, roadmap: true, team: canTeam };
  if (!allowed[state.activeTab]) state.activeTab = 'timeline';

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    const t = btn.dataset.tab;
    btn.classList.toggle('hidden', !allowed[t]);
    btn.classList.toggle('active', state.activeTab === t);
  });
  ['timeline', 'mytasks', 'requests', 'roadmap', 'team'].forEach((t) => {
    $(`tab-${t}`)?.classList.toggle('hidden', state.activeTab !== t);
  });

  const openReqCnt = state.requests.filter((r) => r.status === 'open').length;
  const badge = $('tabReqBadge');
  if (badge) {
    badge.textContent = String(openReqCnt);
    badge.classList.toggle('hidden', openReqCnt === 0);
  }
  updateNotifBadgeUI();
}

function renderActiveTab() {
  if (!getEffectiveUser()) return;
  if (state.activeTab === 'timeline') renderTimelineTab();
  else if (state.activeTab === 'mytasks') renderMyTasksTab();
  else if (state.activeTab === 'requests') renderRequestsTab();
  else if (state.activeTab === 'roadmap') renderRoadmapTab();
  else if (state.activeTab === 'team') renderTeamSettingsTab();
  renderNotifSurfaces();
}

function renderAll() {
  renderAppShell();
  renderActiveTab();
}

function switchTab(nextTab) {
  if (!nextTab) return;
  state.activeTab = nextTab;
  renderAll();
  scrollMainToTop('instant');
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

$('loginForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  $('authError').textContent = '';
  const email = normalizeLoginEmail($('loginEmail').value);
  if (!email) {
    $('authError').textContent = '회사 아이디를 입력해 주세요.';
    return;
  }
  try {
    await setPersistence(auth, browserLocalPersistence);
    await signInWithEmailAndPassword(auth, email, $('loginPassword').value);
  } catch (err) {
    $('authError').textContent = `로그인 실패: 아이디 또는 비밀번호를 확인해 주세요. (${err?.code || '오류'})`;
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
  $('accountSubInfo').textContent = `${user.name} · ${user.email}`;
  $('pwCurrent').value = '';
  $('pwNew').value = '';
  $('pwMsg').textContent = '';
  openModal('accountModal');
});

$('passwordChangeForm')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const curUser = auth.currentUser;
  if (!curUser?.email) return;
  try {
    const cred = EmailAuthProvider.credential(curUser.email, $('pwCurrent').value);
    await reauthenticateWithCredential(curUser, cred);
    await updatePassword(curUser, $('pwNew').value);
    $('pwMsg').style.color = 'var(--ok)';
    $('pwMsg').textContent = '비밀번호가 변경되었습니다.';
    $('pwCurrent').value = '';
    $('pwNew').value = '';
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
    state.mobileViewMode = btn.dataset.mobileView === 'day' ? 'day' : 'project';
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
  if (canEditCreativeBoard(user) && state.projects.length > 0) {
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
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) { switchTab(tabBtn.dataset.tab); return; }

  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) { closeModal(closeBtn.dataset.close); return; }

  if (e.target.classList.contains('modal-backdrop') && backdropDownId === e.target.id) {
    closeModal(e.target.id);
    backdropDownId = '';
    return;
  }

  const impBtn = e.target.closest('[data-imp-email]');
  if (impBtn) {
    state.impersonateEmail = impBtn.dataset.impEmail || '';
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
getMainScrollEl()?.addEventListener('scroll', () => { onMainScroll(); hideHoverCard(); }, { passive: true });
$('impersonateChips')?.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
    e.currentTarget.scrollLeft += e.deltaY;
    e.preventDefault();
  }
}, { passive: false });

// 키보드 단축키 (ESC 모달 닫기, T 오늘, / 검색)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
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

onAuthStateChanged(auth, (user) => {
  state.authUser = user;
  state.impersonateEmail = '';
  if (user) {
    $('authScreen').classList.add('hidden');
    $('appScreen').classList.remove('hidden');
    startRealtimeListeners();
  } else {
    stopRealtimeListeners();
    $('appScreen').classList.add('hidden');
    $('authScreen').classList.remove('hidden');
  }
});
