// MPMG MUSIC Creative Calendar v1 — js/notifications.js
import {
  $,
  MNG_TRANSIT_PROXY_URL,
  db,
  doc,
  onSnapshot,
  setDoc,
  state,
} from './firebase-state.js?v=3.7';
import {
  esc,
  formatShortDate,
  formatShortTimestamp,
  getCreativeMembers,
  getDdayDiff,
  getEffectiveUser,
  getMemberCreativeFlags,
  getStatusMeta,
  getTodayKstStr,
  getWeekDates,
  safeDocId,
  shiftDateStr,
  showToast,
} from './utils.js?v=3.7';
import { closeModal, openModal, openTaskModal, showAppConfirm } from './modals.js?v=3.7';

const NOTIF_DOCK_COLLAPSED_KEY = 'mpmg_creative_notif_dock_collapsed_v1';
const DAILY_BRIEFING_KEY_PREFIX = 'mpmg_creative_10am_briefing_v1_';
const DESKTOP_DOCK_MIN_WIDTH = 1120;
const MAX_VISIBLE_POPUPS = 3;

let activeNotifEmail = '';
let notifFilterMode = 'all';
let notifBriefingScope = 'today'; // 'today' | 'week'
let mobileBriefingOpen = false;
let notifBannerDismissedSig = '';
let initialSnapshotDone = false;
let notifServerSynced = false;
let dailyBriefingFallbackTimer = 0;
let knownNotifIds = new Set();
const recentPopupSigMap = new Map();
let dailyTimerId = 0;
let resizeTimerId = 0;
let jumpTabCallback = null;

export function setNotifJumpTabCallback(fn) {
  jumpTabCallback = fn;
}

function isDesktopDockViewport() {
  return window.innerWidth >= DESKTOP_DOCK_MIN_WIDTH;
}

function isDockCollapsed() {
  try { return localStorage.getItem(NOTIF_DOCK_COLLAPSED_KEY) === '1'; } catch (_) { return false; }
}

function setDockCollapsed(val) {
  try { localStorage.setItem(NOTIF_DOCK_COLLAPSED_KEY, val ? '1' : '0'); } catch (_) {}
}

export function isDesktopDockActive() {
  if (!state.staffLoaded) return false;
  const user = getEffectiveUser();
  return Boolean(user && isDesktopDockViewport() && !isDockCollapsed());
}

function msToKstYmd(ms) {
  const n = Number(ms || 0);
  if (!n) return '';
  return new Date(n + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function getNotifMeta(n) {
  const title = String(n?.title || '');
  const body = String(n?.body || '');
  const tag = String(n?.tag || '');
  const txt = `${title} ${body} ${tag}`;
  if (/마감|초과|지연/.test(txt)) return { badge: '마감', tone: 'danger', durationMs: 8000 };
  if (/수정\s*요청|컨펌/.test(txt)) return { badge: '컨펌', tone: 'warn', durationMs: 7500 };
  if (/요청|배정/.test(txt)) return { badge: '요청', tone: 'brand', durationMs: 6500 };
  if (/댓글|피드백/.test(txt)) return { badge: '피드백', tone: 'info', durationMs: 5500 };
  return { badge: '알림', tone: 'info', durationMs: 5000 };
}

function formatNotifTitle(rawTitle, badge) {
  const t = String(rawTitle || '알림').trim();
  const b = String(badge || '').trim();
  if (!t || !b) return t || '알림';
  const re = new RegExp(`^${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s+|\\s*[:·-]\\s*)`);
  return t.replace(re, '').trim() || t;
}

function classifyNotif(n) {
  const txt = `${n?.title || ''} ${n?.body || ''} ${n?.tag || ''}`;
  if (/마감|초과|지연|컨펌|수정/.test(txt)) return 'deadline';
  if (/요청|배정|댓글|피드백/.test(txt)) return 'collab';
  return 'other';
}

// =========================================================
// 리치 인앱 팝업 카드
// =========================================================
function ensurePopupStack() {
  let stack = $('inappNotifPopupStack');
  if (!stack && document.body) {
    stack = document.createElement('div');
    stack.id = 'inappNotifPopupStack';
    stack.className = 'inapp-popup-stack';
    stack.setAttribute('aria-live', 'polite');
    document.body.appendChild(stack);
  }
  return stack;
}

function dismissPopup(card) {
  if (!card || card.dataset.closing === '1') return;
  card.dataset.closing = '1';
  if (card._timer) clearTimeout(card._timer);
  card.classList.add('is-closing');
  setTimeout(() => { try { card.remove(); } catch (_) {} }, 180);
}

export function showRichNotifPopup(opts = {}) {
  const stack = ensurePopupStack();
  if (!stack) return;
  const meta = getNotifMeta(opts);
  const badge = opts.badge || meta.badge;
  const tone = opts.tone || meta.tone;
  const durationMs = Number(opts.durationMs || meta.durationMs) || 5500;
  const title = formatNotifTitle(opts.title || '알림', badge);
  const body = String(opts.body || '');
  const rawTag = String(opts.tag || '');
  const isBriefingLike = /^d0-briefing-/i.test(rawTag) || /브리핑/.test(String(opts.title || ''));
  const dedupSig = isBriefingLike
    ? `briefing|${getTodayKstStr()}`
    : `${rawTag || title}|${body}`;
  const nowMs = Date.now();
  const prevShownAt = recentPopupSigMap.get(dedupSig) || 0;
  if (nowMs - prevShownAt < 60 * 1000) return;
  recentPopupSigMap.set(dedupSig, nowMs);
  if (recentPopupSigMap.size > 40) {
    const firstKey = recentPopupSigMap.keys().next().value;
    if (firstKey !== undefined) recentPopupSigMap.delete(firstKey);
  }
  const taskId = String(opts.taskId || opts.scheduleId || '');
  const notifId = String(opts.id || '');
  const canMarkRead = Boolean(opts.canMarkRead && notifId && !state.impersonateEmail && state.authUser?.email);

  while (stack.children.length >= MAX_VISIBLE_POPUPS) {
    dismissPopup(stack.firstElementChild);
  }

  const card = document.createElement('div');
  card.className = `inapp-popup-card is-${tone}`;
  card.innerHTML = `
    <div class="inapp-popup-head">
      <div class="inapp-popup-head-left">
        <span class="notif-type-badge is-${esc(tone)}">${esc(badge)}</span>
        <span class="inapp-popup-title">${esc(title)}</span>
      </div>
      <button type="button" class="inapp-popup-close" data-popup-close="1" aria-label="닫기">×</button>
    </div>
    ${body ? `<div class="inapp-popup-body">${esc(body)}</div>` : ''}
    <div class="inapp-popup-actions">
      ${canMarkRead ? '<button type="button" class="inapp-popup-btn" data-popup-read="1">읽음</button>' : ''}
      <button type="button" class="inapp-popup-btn is-primary" data-popup-open="1">${taskId ? '작업 보기' : '확인'}</button>
    </div>
  `;

  card.addEventListener('click', (e) => {
    if (e.target.closest('[data-popup-close]')) {
      dismissPopup(card);
      return;
    }
    if (e.target.closest('[data-popup-read]')) {
      dismissPopup(card);
      if (canMarkRead) markNotifsRead(state.authUser.email, [notifId]);
      return;
    }
    if (e.target.closest('[data-popup-open]')) {
      dismissPopup(card);
      if (canMarkRead) markNotifsRead(state.authUser.email, [notifId]);
      if (taskId && state.tasks.some((t) => t.id === taskId)) {
        openTaskModal(taskId);
      } else if (opts.tab && jumpTabCallback) {
        jumpTabCallback(opts.tab);
      } else {
        openNotifCenter();
      }
    }
  });

  stack.appendChild(card);
  card._timer = setTimeout(() => dismissPopup(card), durationMs);
}

// =========================================================
// 크리에이티브 인앱 알림 발송 (worker-v47 /push saveInApp 호환)
// =========================================================
export async function sendCreativeInAppNotif({ emails, title, body, tag = 'creative', taskId = '', url = './' }) {
  const cleanEmails = Array.from(new Set((emails || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)));
  if (cleanEmails.length === 0) return;
  try {
    await fetch(`${MNG_TRANSIT_PROXY_URL}/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        emails: cleanEmails,
        title: `[크리에이티브] ${title}`,
        body,
        tag: `cr-${tag}`,
        scheduleId: taskId,
        url,
        saveInApp: true,
      }),
    });
  } catch (_) {}
}

export function getCreativeLeadEmails(excludeEmail = '') {
  const ex = String(excludeEmail || '').toLowerCase();
  return (state.staffList || [])
    .filter((s) => s && s.active !== false && s.email && s.email.toLowerCase() !== ex && getMemberCreativeFlags(s).isCreativeLead)
    .map((s) => s.email.toLowerCase());
}

export function getEmailByStaffName(name, excludeEmail = '') {
  const ex = String(excludeEmail || '').toLowerCase();
  const found = (state.staffList || []).find((s) => s && s.name === name && s.email && s.email.toLowerCase() !== ex);
  return found ? found.email.toLowerCase() : '';
}

// =========================================================
// 서버 읽음 / 삭제 동기화 (worker-v47 호환)
// =========================================================
async function markNotifsRead(email, ids) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const unique = Array.from(new Set((ids || []).filter(Boolean)));
  if (!cleanEmail || unique.length === 0) return true;

  const idSet = new Set(unique);
  state.notifications = state.notifications.map((n) => (idSet.has(n.id) ? { ...n, read: true } : n));
  updateNotifBadgeUI();

  try {
    const res = await fetch(`${MNG_TRANSIT_PROXY_URL}/notif-read`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail, notifIds: unique }),
    });
    if (res.ok) return true;
  } catch (_) {}

  try {
    const docId = safeDocId(cleanEmail);
    const nextItems = (state.notifications || []).slice(0, 30);
    await setDoc(
      doc(db, 'user_notifications', docId),
      { items: nextItems, updatedAtMs: Date.now(), schemaVersion: 2 },
      { merge: true }
    );
    return true;
  } catch (_) {
    return false;
  }
}

async function clearReadNotifs(email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail) return { ok: false, deleted: 0 };
  const readIds = state.notifications.filter((n) => n.read).map((n) => n.id);
  state.notifications = state.notifications.filter((n) => !n.read);
  updateNotifBadgeUI();

  try {
    const res = await fetch(`${MNG_TRANSIT_PROXY_URL}/notif-clear`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: cleanEmail, mode: 'read' }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data?.ok) return { ok: true, deleted: Number(data.deleted ?? readIds.length) };
  } catch (_) {}

  try {
    const docId = safeDocId(cleanEmail);
    const nextItems = (state.notifications || []).slice(0, 30);
    await setDoc(
      doc(db, 'user_notifications', docId),
      { items: nextItems, updatedAtMs: Date.now(), schemaVersion: 2 },
      { merge: true }
    );
  } catch (_) {}
  return { ok: true, deleted: readIds.length };
}

// =========================================================
// 실시간 알림 구독 + 매일 10:00 마감/업무 브리핑
// =========================================================
export function startCreativeNotifListener() {
  const eff = getEffectiveUser();
  const targetEmail = eff && eff.email ? eff.email.toLowerCase() : '';
  if (targetEmail === activeNotifEmail && state.notifUnsub) {
    updateNotifBadgeUI();
    return;
  }
  stopCreativeNotifListener();
  activeNotifEmail = targetEmail;
  if (!targetEmail) return;
  if (!dailyTimerId) {
    dailyTimerId = setInterval(() => {
      if (document.visibilityState === 'visible') maybeTrigger10AmCreativeBriefing();
    }, 60 * 1000);
  }

  const docId = safeDocId(targetEmail);
  const notifDocRef = doc(db, 'user_notifications', docId);
  state.notifUnsub = onSnapshot(notifDocRef, (snap) => {
    const cutoffMs = Date.now() - 30 * 86400 * 1000;
    const rawItems = snap.exists() && Array.isArray(snap.data()?.items) ? snap.data().items : [];
    const sorted = rawItems
      .filter((it) => it && it.id && (!it.createdAtMs || Number(it.createdAtMs) >= cutoffMs))
      .sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));

    // 동일 날짜 중복 브리핑 태그(d0-briefing-YYYY-MM-DD) 1건으로 정리
    const seenBriefingTags = new Set();
    const list = [];
    for (const it of sorted) {
      const tag = String(it.tag || '');
      if (/^d0-briefing-\d{4}-\d{2}-\d{2}$/.test(tag)) {
        if (seenBriefingTags.has(tag)) continue;
        seenBriefingTags.add(tag);
      }
      list.push(it);
      if (list.length >= 30) break;
    }

    const fromCache = Boolean(snap.metadata?.fromCache);
    if (!fromCache) {
      notifServerSynced = true;
      if (dailyBriefingFallbackTimer) {
        clearTimeout(dailyBriefingFallbackTimer);
        dailyBriefingFallbackTimer = 0;
      }
    } else if (!notifServerSynced && !dailyBriefingFallbackTimer) {
      dailyBriefingFallbackTimer = setTimeout(() => {
        dailyBriefingFallbackTimer = 0;
        notifServerSynced = true;
        maybeTrigger10AmCreativeBriefing();
      }, 2200);
    }

    const todayYmd = getTodayKstStr();
    const todayBriefingKey = `${DAILY_BRIEFING_KEY_PREFIX}${docId}_${todayYmd}`;

    if (initialSnapshotDone && !state.impersonateEmail) {
      const fresh = list.filter((n) => !n.read && !knownNotifIds.has(n.id));
      const filteredFresh = [];
      for (const item of fresh) {
        const isTodayServerBriefing =
          msToKstYmd(item.createdAtMs) === todayYmd &&
          (/^d0-briefing-/.test(String(item.tag || '')) || /브리핑/.test(String(item.title || '')));
        if (isTodayServerBriefing) {
          let alreadyShown = false;
          try { alreadyShown = localStorage.getItem(todayBriefingKey) === '1'; } catch (_) {}
          if (alreadyShown) continue;
          try { localStorage.setItem(todayBriefingKey, '1'); } catch (_) {}
        }
        filteredFresh.push(item);
      }
      filteredFresh.slice(0, 2).forEach((item) => {
        showRichNotifPopup({ ...item, canMarkRead: true });
      });
    }
    knownNotifIds = new Set(list.map((n) => n.id));
    initialSnapshotDone = true;
    state.notifications = list;
    updateNotifBadgeUI();
    if (notifServerSynced) {
      maybeTrigger10AmCreativeBriefing();
    }
  }, () => {});
}

export function stopCreativeNotifListener() {
  if (state.notifUnsub) {
    try { state.notifUnsub(); } catch (_) {}
    state.notifUnsub = null;
  }
  if (dailyTimerId) {
    clearInterval(dailyTimerId);
    dailyTimerId = 0;
  }
  if (dailyBriefingFallbackTimer) {
    clearTimeout(dailyBriefingFallbackTimer);
    dailyBriefingFallbackTimer = 0;
  }
  activeNotifEmail = '';
  initialSnapshotDone = false;
  notifServerSynced = false;
  knownNotifIds = new Set();
  recentPopupSigMap.clear();
  state.notifications = [];
  syncNotifDockLayout({ render: false });
}

export function getCreativeBriefingData(user) {
  const today = getTodayKstStr();
  const weekDates = getWeekDates(today);
  const weekStart = weekDates[0];
  const weekEnd = weekDates[6];
  const myName = user?.name || '';
  const allOpen = (state.tasks || []).filter((t) => t && t.status !== 'done');
  const myTasks = allOpen.filter((t) => t.assignee === myName);

  const todayTasks = myTasks.filter((t) => t.date === today || t.dueDate === today);
  const weekDeadlines = myTasks
    .filter((t) => {
      const ref = t.dueDate || (t.isDeadline ? t.date : '');
      return ref && ref <= weekEnd;
    })
    .sort((a, b) => String(a.dueDate || a.date).localeCompare(String(b.dueDate || b.date)));

  const overdueCount = myTasks.filter((t) => {
    const ref = t.dueDate || (t.isDeadline ? t.date : '');
    return ref && ref < today;
  }).length;

  const confirmTasks = allOpen.filter((t) => t.status === 'confirm' || t.status === 'revision');
  const openRequests = (state.requests || []).filter((r) => r.status === 'open');

  return {
    today,
    weekStart,
    weekEnd,
    todayTasks,
    weekDeadlines,
    overdueCount,
    confirmCount: confirmTasks.length,
    openReqCount: openRequests.length,
  };
}

export function maybeTrigger10AmCreativeBriefing() {
  const user = getEffectiveUser();
  if (!user || state.impersonateEmail || !state.staffLoaded || !state.tasksLoaded) return;
  if (!initialSnapshotDone || !notifServerSynced) return;
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  if (kst.getUTCHours() < 10) return;
  const ymd = kst.toISOString().slice(0, 10);
  const key = `${DAILY_BRIEFING_KEY_PREFIX}${safeDocId(user.email)}_${ymd}`;
  try { if (localStorage.getItem(key) === '1') return; } catch (_) {}

  const hasServerBriefing = (state.notifications || []).some((n) => {
    const nYmd = msToKstYmd(n.createdAtMs);
    return nYmd === ymd && (/^d0-briefing-/.test(String(n.tag || '')) || /브리핑/.test(String(n.title || '')));
  });
  if (hasServerBriefing) {
    try { localStorage.setItem(key, '1'); } catch (_) {}
    return;
  }

  const { todayTasks, weekDeadlines, overdueCount } = getCreativeBriefingData(user);
  if (todayTasks.length === 0 && weekDeadlines.length === 0) return;

  try { localStorage.setItem(key, '1'); } catch (_) {}

  const parts = [];
  if (todayTasks.length > 0) parts.push(`오늘 할 일 ${todayTasks.length}건`);
  if (weekDeadlines.length > 0) parts.push(`이번주 마감 ${weekDeadlines.length}건`);
  if (overdueCount > 0) parts.push(`지연 ${overdueCount}건`);

  showRichNotifPopup({
    badge: '10:00 브리핑',
    tone: overdueCount > 0 ? 'danger' : 'brand',
    title: '오늘 작업 · 마감 브리핑',
    body: `${formatShortDate(ymd)} 기준 ${parts.join(' · ')}이 있습니다.`,
    tab: 'mytasks',
    durationMs: 7500,
  });
}

// =========================================================
// UI 렌더링 (PC 우측 사이드바 + 모바일 한손 하단 도크)
// =========================================================
export function syncNotifDockLayout(opts = {}) {
  const shouldRender = opts.render !== false;
  const workspace = $('appWorkspace');
  const dock = $('notifDock');
  const tabsBar = $('desktopTabsBar');
  const bell = $('btnNotifications');
  const active = isDesktopDockActive();

  workspace?.classList.toggle('has-notif-dock', active);
  tabsBar?.classList.toggle('has-notif-dock', active);
  document.body?.classList.toggle('has-notif-dock', active);
  dock?.classList.toggle('hidden', !active);
  bell?.classList.toggle('is-dock-open', active);

  if (active) {
    if (!$('notifModal')?.classList.contains('hidden')) closeModal('notifModal');
    if (shouldRender) renderNotifSurface('dock');
  }
  renderInappNotifBanner();
}

function renderInappNotifBanner() {
  const banner = $('inappNotifBanner');
  const textEl = $('inappNotifBannerText');
  if (!banner || !textEl) return;
  const user = getEffectiveUser();
  if (!user || window.innerWidth <= 960 || isDesktopDockActive()) {
    banner.classList.add('hidden');
    return;
  }
  const unread = state.notifications.filter((n) => !n.read);
  if (unread.length === 0) {
    banner.classList.add('hidden');
    return;
  }
  const latest = unread[0];
  const sig = `${unread.length}:${latest.id}`;
  if (notifBannerDismissedSig === sig) {
    banner.classList.add('hidden');
    return;
  }
  textEl.innerHTML = `<strong>미확인 알림 ${unread.length}건</strong><span>${esc(latest.title || '알림')} — ${esc(latest.body || '')}</span>`;
  banner.dataset.sig = sig;
  banner.classList.remove('hidden');
}

export function updateNotifBadgeUI() {
  const user = getEffectiveUser();
  const badge = $('notifBadge');
  const dockBadge = $('dockNotifUnreadCount');
  $('btnNotifications')?.classList.toggle('hidden', !user);
  if (!user) {
    badge?.classList.add('hidden');
    dockBadge?.classList.add('hidden');
    syncNotifDockLayout();
    return;
  }
  const unread = state.notifications.filter((n) => !n.read).length;
  if (badge) {
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.classList.toggle('hidden', unread === 0);
  }
  $('btnNotifications')?.classList.toggle('has-unread', unread > 0);
  if (dockBadge) {
    dockBadge.textContent = unread > 99 ? '99+' : String(unread);
    dockBadge.classList.toggle('hidden', unread === 0);
  }
  syncNotifDockLayout({ render: false });
  renderNotifSurfaces();
}

function renderBriefingInto(cardEl, { isDock = true } = {}) {
  if (!cardEl) return;
  const user = getEffectiveUser();
  if (!user) {
    cardEl.classList.add('hidden');
    return;
  }
  const data = getCreativeBriefingData(user);
  const scope = notifBriefingScope === 'week' ? 'week' : 'today';
  const showList = isDock || mobileBriefingOpen;
  const items = scope === 'week' ? data.weekDeadlines : data.todayTasks;

  const statusLinks = [];
  if (data.confirmCount > 0) {
    statusLinks.push(`<button type="button" class="briefing-admin-link is-warn" data-notif-jump="confirm"><span class="briefing-admin-dot"></span>컨펌 ${data.confirmCount} ›</button>`);
  }
  if (data.overdueCount > 0) {
    statusLinks.push(`<button type="button" class="briefing-admin-link is-danger" data-notif-jump="mytasks"><span class="briefing-admin-dot"></span>지연 ${data.overdueCount} ›</button>`);
  }
  const linksHtml = statusLinks.length > 0 ? `<div class="briefing-admin-links">${statusLinks.join('')}</div>` : '';

  let listHtml = '';
  if (showList) {
    if (items.length > 0) {
      listHtml = `<div class="briefing-inline-list">${items.map((t) => {
        const refDate = t.dueDate || t.date;
        const dday = getDdayDiff(refDate);
        const isOverdueItem = dday !== null && dday < 0;
        const isTodayItem = dday === 0 || t.date === data.today;
        const dayCls = isOverdueItem ? 'is-overdue' : isTodayItem ? 'is-today' : '';
        const rowStateCls = isOverdueItem ? 'is-overdue-item' : isTodayItem ? 'is-today-item' : '';
        const dayText = dday === 0 ? '오늘' : isOverdueItem ? `D+${Math.abs(dday)}` : t.date === data.today ? '오늘' : formatShortDate(refDate);
        const st = getStatusMeta(t.status);
        return `
          <button type="button" class="notif-summary-preview ${rowStateCls}" data-notif-open-task="${esc(t.id)}">
            <span class="briefing-inline-day ${dayCls}">${esc(dayText)}</span>
            <span class="notif-summary-preview-text">${esc(t.category ? `[${t.category}] ` : '')}${esc(t.text)}</span>
            <span class="ct-status-pill ${st.cls}" style="pointer-events:none;">${esc(st.label)}</span>
          </button>
        `;
      }).join('')}</div>`;
    } else {
      listHtml = `<div class="briefing-inline-empty">${scope === 'week' ? '이번 주 마감 작업이 없습니다.' : '오늘 배정된 작업이 없습니다.'}</div>`;
    }
  }

  const segHtml = `
    <div class="briefing-seg-group" role="tablist">
      <button type="button" class="briefing-seg-btn ${showList && scope === 'today' ? 'active' : ''}" data-briefing-scope="today" data-briefing-surface="${isDock ? 'dock' : 'modal'}">
        <span>오늘 할 일</span><strong>${data.todayTasks.length}건</strong>
      </button>
      <button type="button" class="briefing-seg-btn ${showList && scope === 'week' ? 'active' : ''}" data-briefing-scope="week" data-briefing-surface="${isDock ? 'dock' : 'modal'}">
        <span>이번주 마감</span><strong>${data.weekDeadlines.length}건</strong>
      </button>
    </div>
  `;

  if (isDock) {
    cardEl.innerHTML = `
      <div class="notif-summary-row">
        <div class="notif-summary-title-wrap">
          <span class="notif-summary-title">업무 브리핑</span>
          <span class="notif-summary-date">${esc(formatShortDate(data.today))}</span>
        </div>
        ${linksHtml}
      </div>
      ${segHtml}
      ${listHtml}
    `;
  } else {
    cardEl.innerHTML = `
      ${listHtml ? `<div class="mobile-briefing-drawer"><div class="mobile-briefing-drawer-head"><span>${scope === 'week' ? '이번주 마감' : '오늘 할 일'} (${items.length}건)</span><button type="button" class="mobile-briefing-close" data-briefing-close="1">접기 ▾</button></div>${listHtml}</div>` : ''}
      <div class="notif-summary-row">
        <div class="notif-summary-title-wrap">
          <span class="notif-summary-title">업무 브리핑</span>
          <span class="notif-summary-date">${esc(formatShortDate(data.today))}</span>
        </div>
        ${linksHtml}
      </div>
      ${segHtml}
    `;
  }
  cardEl.classList.remove('hidden');
}

function renderNotifSurface(target) {
  const isDock = target === 'dock';
  const listEl = $(isDock ? 'dockNotifList' : 'notifList');
  const summaryEl = $(isDock ? 'dockNotifSummaryCard' : 'notifSummaryCard');
  const filterEl = $(isDock ? 'dockNotifFilterBar' : 'notifFilterBar');
  const markAllBtn = $(isDock ? 'btnDockMarkAllNotifRead' : 'btnMarkAllNotifRead');
  const clearBtn = $(isDock ? 'btnDockClearReadNotifs' : 'btnClearReadNotifs');
  if (!listEl) return;

  renderBriefingInto(summaryEl, { isDock });

  const items = state.notifications || [];
  const isImp = Boolean(state.impersonateEmail);
  const unread = items.filter((n) => !n.read);
  const deadline = items.filter((n) => classifyNotif(n) === 'deadline');
  const collab = items.filter((n) => classifyNotif(n) === 'collab');

  markAllBtn?.classList.toggle('hidden', isImp || unread.length === 0);
  clearBtn?.classList.toggle('hidden', isImp || !items.some((n) => n.read));

  const counts = { all: items.length, unread: unread.length, deadline: deadline.length, collab: collab.length };
  const labels = { all: '전체', unread: '미확인', deadline: '마감·컨펌', collab: '요청·댓글' };
  filterEl?.querySelectorAll('[data-notif-filter]').forEach((btn) => {
    const k = btn.dataset.notifFilter;
    btn.classList.toggle('active', k === notifFilterMode);
    btn.textContent = `${labels[k]} ${counts[k] ?? 0}`;
  });

  let filtered = items;
  if (notifFilterMode === 'unread') filtered = unread;
  else if (notifFilterMode === 'deadline') filtered = deadline;
  else if (notifFilterMode === 'collab') filtered = collab;

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="grouped-empty-state">${items.length === 0 ? '도착한 알림이 없습니다.' : '해당 필터에 알림이 없습니다.'}</div>`;
    return;
  }

  const today = getTodayKstStr();
  const yesterday = shiftDateStr(today, -1);
  const buckets = [
    { label: '오늘', list: [] },
    { label: '어제', list: [] },
    { label: '이전', list: [] },
  ];
  for (const n of filtered) {
    const ymd = msToKstYmd(n.createdAtMs);
    if (ymd === today) buckets[0].list.push(n);
    else if (ymd === yesterday) buckets[1].list.push(n);
    else buckets[2].list.push(n);
  }

  const parts = [];
  for (const b of buckets) {
    if (b.list.length === 0) continue;
    parts.push(`<div class="notif-date-group-head">${b.label} (${b.list.length})</div>`);
    for (const n of b.list) {
      const meta = getNotifMeta(n);
      const showCheck = !n.read && !isImp;
      parts.push(`
        <div class="notif-item-row">
          <button type="button" class="notif-item ${n.read ? '' : 'is-unread'}" data-notif-open="${esc(n.id)}" data-notif-task="${esc(n.scheduleId || '')}">
            <div class="notif-item-head">
              <span class="notif-item-title-wrap">
                <span class="notif-type-badge is-${esc(meta.tone)}">${esc(meta.badge)}</span>
                <span class="notif-item-title-text">${esc(formatNotifTitle(n.title || '알림', meta.badge))}</span>
              </span>
              <span class="notif-item-time">${esc(formatShortTimestamp(n.createdAtMs))}</span>
            </div>
            <div class="notif-item-body">${esc(n.body || '')}</div>
          </button>
          ${showCheck ? `<button type="button" class="notif-read-check" data-notif-mark-read="${esc(n.id)}" title="읽음">✓</button>` : ''}
        </div>
      `);
    }
  }
  listEl.innerHTML = parts.join('');
}

export function renderNotifSurfaces() {
  if (isDesktopDockActive()) renderNotifSurface('dock');
  if (!$('notifModal')?.classList.contains('hidden')) renderNotifSurface('modal');
}

function openNotifCenter() {
  if (isDesktopDockViewport()) {
    setDockCollapsed(false);
    syncNotifDockLayout();
    return;
  }
  mobileBriefingOpen = false;
  renderNotifSurface('modal');
  openModal('notifModal');
}

function bindContainer(el) {
  if (!el) return;
  el.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.closest('[data-notif-mark-all]')) {
      const unreadIds = state.notifications.filter((n) => !n.read).map((n) => n.id);
      if (state.authUser?.email && unreadIds.length > 0) {
        await markNotifsRead(state.authUser.email, unreadIds);
        showToast('모든 알림을 읽음 처리했습니다.');
      }
      return;
    }
    if (t.closest('[data-notif-clear-read]')) {
      const cnt = state.notifications.filter((n) => n.read).length;
      if (cnt === 0) return;
      const ok = await showAppConfirm(`읽은 알림 ${cnt}건을 삭제할까요?`, { okText: '삭제', danger: true });
      if (ok && state.authUser?.email) {
        const res = await clearReadNotifs(state.authUser.email);
        showToast(`읽은 알림 ${res.deleted}건을 정리했습니다.`);
      }
      return;
    }
    const fBtn = t.closest('[data-notif-filter]');
    if (fBtn) {
      notifFilterMode = fBtn.dataset.notifFilter || 'all';
      renderNotifSurfaces();
      return;
    }
    const sBtn = t.closest('[data-briefing-scope]');
    if (sBtn) {
      const nextScope = sBtn.dataset.briefingScope === 'week' ? 'week' : 'today';
      if (sBtn.dataset.briefingSurface === 'modal') {
        if (mobileBriefingOpen && notifBriefingScope === nextScope) mobileBriefingOpen = false;
        else { notifBriefingScope = nextScope; mobileBriefingOpen = true; }
      } else {
        notifBriefingScope = nextScope;
      }
      renderNotifSurfaces();
      return;
    }
    if (t.closest('[data-briefing-close]')) {
      mobileBriefingOpen = false;
      renderNotifSurfaces();
      return;
    }
    const jBtn = t.closest('[data-notif-jump]');
    if (jBtn) {
      const act = jBtn.dataset.notifJump;
      if (!$('notifModal')?.classList.contains('hidden')) closeModal('notifModal');
      if (act === 'confirm') {
        state.confirmOnly = true;
        if (jumpTabCallback) jumpTabCallback('timeline');
      } else if (act === 'mytasks' && jumpTabCallback) {
        jumpTabCallback('mytasks');
      }
      return;
    }
    const pBtn = t.closest('[data-notif-open-task]');
    if (pBtn) {
      if (!$('notifModal')?.classList.contains('hidden')) closeModal('notifModal');
      openTaskModal(pBtn.dataset.notifOpenTask);
      return;
    }
    const mBtn = t.closest('[data-notif-mark-read]');
    if (mBtn) {
      e.stopPropagation();
      if (state.authUser?.email) await markNotifsRead(state.authUser.email, [mBtn.dataset.notifMarkRead]);
      return;
    }
    const oBtn = t.closest('[data-notif-open]');
    if (oBtn) {
      if (state.authUser?.email && !state.impersonateEmail) {
        markNotifsRead(state.authUser.email, [oBtn.dataset.notifOpen]);
      }
      const tid = oBtn.dataset.notifTask;
      if (!$('notifModal')?.classList.contains('hidden')) closeModal('notifModal');
      if (tid && state.tasks.some((x) => x.id === tid)) {
        openTaskModal(tid);
      }
    }
  });
}

export function initNotifications() {
  if (!dailyTimerId) {
    dailyTimerId = setInterval(() => {
      if (document.visibilityState === 'visible') maybeTrigger10AmCreativeBriefing();
    }, 60 * 1000);
  }
  $('btnNotifications')?.addEventListener('click', () => {
    if (isDesktopDockViewport()) {
      setDockCollapsed(!isDockCollapsed());
      syncNotifDockLayout();
    } else {
      openNotifCenter();
    }
  });
  $('btnOpenNotifFromBanner')?.addEventListener('click', openNotifCenter);
  $('inappNotifBannerMain')?.addEventListener('click', openNotifCenter);
  $('btnDismissNotifBanner')?.addEventListener('click', () => {
    const b = $('inappNotifBanner');
    if (b) { notifBannerDismissedSig = b.dataset.sig || 'x'; b.classList.add('hidden'); }
  });
  $('btnCollapseNotifDock')?.addEventListener('click', () => {
    setDockCollapsed(true);
    syncNotifDockLayout();
  });
  window.addEventListener('resize', () => {
    if (resizeTimerId) clearTimeout(resizeTimerId);
    resizeTimerId = setTimeout(syncNotifDockLayout, 120);
  });
  bindContainer($('notifDock'));
  bindContainer($('notifModal'));
}
