// MPMG MUSIC Creative Calendar v1 — js/data-sync.js
import {
  APP_VERSION,
  addDoc,
  collection,
  db,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  state,
  updateDoc,
  where,
} from './firebase-state.js?v=11';
import {
  getCreativeMembers,
  canAccessCreativeWorkTabs,
  getEffectiveUser,
  getRealStaffProfile,
  isAdminRole,
  getTodayKstStr,
  shiftDateStr,
  showToast,
} from './utils.js?v=11';
import { maybeTrigger10AmCreativeBriefing, startCreativeNotifListener, stopCreativeNotifListener } from './notifications.js?v=11';

let renderCallback = null;
let renderFrame = 0;
let lastUpdateCheckAt = 0;
let baselinePageSig = '';

export function setRenderCallback(fn) {
  renderCallback = fn;
}

export function scheduleRender() {
  if (renderFrame || !renderCallback) return;
  renderFrame = requestAnimationFrame(() => {
    renderFrame = 0;
    if (state.staffLoaded && getEffectiveUser()) {
      renderCallback();
    }
  });
}

// 경량 HEAD 버전 체크 (무료 플랜 최적화)
export async function checkForAppUpdate(force = false) {
  if (!/^https?:$/i.test(window.location.protocol)) return false;
  const now = Date.now();
  if (!force && now - lastUpdateCheckAt < 600000) return false;
  lastUpdateCheckAt = now;
  try {
    const baseUrl = window.location.href.split('#')[0].split('?')[0];
    const headRes = await fetch(`${baseUrl}?_vchk=${now}`, { method: 'HEAD', cache: 'no-store' });
    if (!headRes.ok) return false;
    const sig = headRes.headers.get('etag') || headRes.headers.get('last-modified') || '';
    if (sig) {
      if (!baselinePageSig) {
        baselinePageSig = sig;
        return false;
      }
      if (sig === baselinePageSig) return false;
    } else if (!force) {
      return false;
    }
    const res = await fetch(`${baseUrl}?_vchk=${now}`, { cache: 'no-store' });
    if (!res.ok) return false;
    const text = await res.text();
    const m = text.match(/data-app-version="([^"]+)"/);
    if (m && m[1] && m[1] !== APP_VERSION) {
      showToast('새 버전이 업데이트되어 새로고침합니다...');
      setTimeout(() => window.location.reload(), 900);
      return true;
    }
  } catch (_) {}
  return false;
}

export function subscribeCreativeTasksWindow(centerDate) {
  // [v10] 무료 서버 읽기 최적화: 기본 5.5개월(-45일~+120일) 슬라이딩 창 구독 (날짜 이동 시 자동 확장)
  const startStr = shiftDateStr(centerDate, -45);
  const endStr = shiftDateStr(centerDate, 120);
  if (
    state.taskUnsub &&
    state.subscribedRange.start &&
    startStr >= state.subscribedRange.start &&
    endStr <= state.subscribedRange.end
  ) {
    return;
  }
  if (state.taskUnsub) {
    try { state.taskUnsub(); } catch (_) {}
    state.taskUnsub = null;
  }
  state.subscribedRange = { start: startStr, end: endStr };
  const qTasks = query(
    collection(db, 'creative_tasks'),
    where('date', '>=', startStr),
    where('date', '<=', endStr),
    orderBy('date', 'asc')
  );
  state.taskUnsub = onSnapshot(qTasks, (snap) => {
    state.tasks = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    state.tasksLoaded = true;
    maybeTrigger10AmCreativeBriefing();
    scheduleRender();
  }, (err) => {
    console.warn('creative_tasks 구독 오류:', err?.message);
  });
}

export function ensureCreativeTasksCoverDate(dateStr) {
  if (!dateStr) return;
  if (
    !state.subscribedRange.start ||
    dateStr < state.subscribedRange.start ||
    dateStr > state.subscribedRange.end
  ) {
    subscribeCreativeTasksWindow(dateStr);
  }
}

export function startRealtimeListeners() {
  stopRealtimeListeners();

  // 1) 기존 회사 직원 명단 (읽기 전용 공유)
  const unsubStaff = onSnapshot(doc(db, 'app_settings', 'staff'), (snap) => {
    const data = snap.exists() ? snap.data() : {};
    state.staffList = Array.isArray(data.members) ? data.members : [];
    const wasLoaded = state.staffLoaded;
    state.staffLoaded = true;
    if (!wasLoaded) {
      startCreativeNotifListener();
      ensureCreativeRequestsSubscribed();
    }
    scheduleRender();
  });

  // 2) 크리에이티브 팀 파트 토글 & 공지 설정
  const unsubConfig = onSnapshot(doc(db, 'app_settings', 'creative_config'), (snap) => {
    const data = snap.exists() ? snap.data() : {};
    state.creativeConfig = {
      members: data.members && typeof data.members === 'object' ? data.members : {},
      notice: data.notice || '*공지사항* 업무 셀 클릭으로 즉시 추가 · 상태 배지 클릭으로 원클릭 전환',
      sheetSyncUrl: data.sheetSyncUrl || '',
      lastSyncedAtMs: Number(data.lastSyncedAtMs || 0),
    };
    scheduleRender();
  });

  // 3) 프로젝트 행 목록
  const unsubProjects = onSnapshot(collection(db, 'creative_projects'), (snap) => {
    state.projects = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || String(a.createdAtMs || 0).localeCompare(String(b.createdAtMs || 0)));
    scheduleRender();
  });

  // 4) 상단 팀일정 & 담당자 휴무(연차/대체휴무)
  const unsubMeta = onSnapshot(doc(db, 'app_settings', 'creative_calendar_meta'), (snap) => {
    const data = snap.exists() ? snap.data() : {};
    state.teamEvents = data.teamEvents && typeof data.teamEvents === 'object' ? data.teamEvents : {};
    state.leaves = data.leaves && typeof data.leaves === 'object' ? data.leaves : {};
    scheduleRender();
  });

  state.unsubs = [unsubStaff, unsubConfig, unsubProjects, unsubMeta];

  // 5) 5개월 슬라이딩 창 작업 목록 구독
  subscribeCreativeTasksWindow(state.anchorDate || getTodayKstStr());
}

// [v5] 무료 서버 읽기 최적화: 요청업무는 크리에이티브·관리자 권한일 때만 구독
export function ensureCreativeRequestsSubscribed() {
  if (state.requestsUnsub || !state.authUser) return;
  const real = getRealStaffProfile();
  const eff = getEffectiveUser();
  if (!isAdminRole(real?.role) && !canAccessCreativeWorkTabs(eff) && !canAccessCreativeWorkTabs(real)) return;
  state.requestsUnsub = onSnapshot(
    query(collection(db, 'creative_requests'), orderBy('createdAtMs', 'desc'), limit(120)),
    (snap) => {
      state.requests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      scheduleRender();
    }
  );
}

// [v5] 무료 서버 읽기 최적화: 연간 로드맵은 로드맵 탭 최초 진입 시 지연 구독
export function ensureCreativeRoadmapSubscribed() {
  if (state.roadmapUnsub || !state.authUser) return;
  state.roadmapUnsub = onSnapshot(doc(db, 'app_settings', 'creative_roadmap'), (snap) => {
    const data = snap.exists() ? snap.data() : {};
    state.roadmapByYear = data.byYear && typeof data.byYear === 'object' ? data.byYear : {};
    state.roadmapLoaded = true;
    scheduleRender();
  });
}

export function stopRealtimeListeners() {
  if (renderFrame) {
    cancelAnimationFrame(renderFrame);
    renderFrame = 0;
  }
  for (const u of state.unsubs) {
    try { u(); } catch (_) {}
  }
  state.unsubs = [];
  if (state.taskUnsub) {
    try { state.taskUnsub(); } catch (_) {}
    state.taskUnsub = null;
  }
  if (state.requestsUnsub) {
    try { state.requestsUnsub(); } catch (_) {}
    state.requestsUnsub = null;
  }
  if (state.roadmapUnsub) {
    try { state.roadmapUnsub(); } catch (_) {}
    state.roadmapUnsub = null;
  }
  state.subscribedRange = { start: '', end: '' };
  state.staffLoaded = false;
  state.tasksLoaded = false;
  state.roadmapLoaded = false;

  // [v3.4] 로그아웃→재로그인 시 새로고침과 100% 동일한 초기 상태 보장 (매니지먼트 v68 통일)
  const todayStr = getTodayKstStr();
  state.staffList = [];
  state.creativeConfig = {
    members: {},
    notice: '*공지사항* 업무 셀 클릭으로 즉시 추가 · 상태 배지 클릭으로 원클릭 전환',
    sheetSyncUrl: '',
    lastSyncedAtMs: 0,
  };
  state.projects = [];
  state.tasks = [];
  state.teamEvents = {};
  state.leaves = {};
  state.requests = [];
  state.roadmapByYear = {};
  state.notifications = [];

  state.activeTab = 'timeline';
  state.rangeMode = '2w';
  state.viewDensity = 'compact';
  state.mobileViewMode = 'day';
  state.anchorDate = todayStr;
  state.mobileSelectedDate = todayStr;
  state.roadmapYear = Number(todayStr.slice(0, 4)) + (todayStr.slice(5, 7) === '12' ? 1 : 0);
  state.partFilter = 'all';
  state.myOnly = false;
  state.confirmOnly = false;
  state.deadlineOnly = false;
  state.searchQuery = '';
  state.reqFilter = 'open';
  state.myTasksScope = 'all';
  state.myTasksPart = 'all';
  state.myTasksMember = '';
  state.myTasksStatusFilter = 'all';
  state.releaseNotes = [];
  state.releaseLatestVer = '';
  state.roadmapOwnerFilter = 'all';
  state.staffTeamFilter = 'all';
  state.staffSearch = '';
  state.memberExpandOverrides = {};
  state.inlineCellKey = '';
  state.inlineTaskId = '';
  state.dragTaskId = '';

  const tlSearch = document.getElementById('timelineSearch');
  if (tlSearch) tlSearch.value = '';
  const stfSearch = document.getElementById('teamStaffSearch');
  if (stfSearch) stfSearch.value = '';
  const impSearch = document.getElementById('impModalSearch');
  if (impSearch) impSearch.value = '';

  stopCreativeNotifListener();
}

// =========================================================
// Firestore CRUD 헬퍼 (실시간 낙관적 UI + 쓰기)
// =========================================================
export async function saveCreativeTask(taskId, payload) {
  const now = Date.now();
  const user = getEffectiveUser();
  const clean = {
    ...payload,
    updatedBy: user?.name || '',
    updatedAtMs: now,
  };
  if (taskId) {
    await updateDoc(doc(db, 'creative_tasks', taskId), clean);
    return taskId;
  }
  const ref = await addDoc(collection(db, 'creative_tasks'), {
    ...clean,
    comments: [],
    createdBy: user?.name || '',
    createdAtMs: now,
  });
  return ref.id;
}

export async function deleteCreativeTask(taskId) {
  await deleteDoc(doc(db, 'creative_tasks', taskId));
}

export async function saveCreativeProject(projId, payload) {
  const now = Date.now();
  if (projId) {
    await updateDoc(doc(db, 'creative_projects', projId), { ...payload, updatedAtMs: now });
    return projId;
  }
  const ref = await addDoc(collection(db, 'creative_projects'), {
    ...payload,
    weeklyNotes: {},
    sortOrder: state.projects.length + 1,
    createdAtMs: now,
    updatedAtMs: now,
  });
  return ref.id;
}

export async function deleteCreativeProject(projId) {
  await deleteDoc(doc(db, 'creative_projects', projId));
}

export async function saveProjectWeeklyNote(projId, weekKey, text) {
  const proj = state.projects.find((p) => p.id === projId);
  if (!proj) return;
  const nextNotes = { ...(proj.weeklyNotes || {}) };
  const clean = String(text || '').trim();
  if (clean) nextNotes[weekKey] = clean;
  else delete nextNotes[weekKey];
  await updateDoc(doc(db, 'creative_projects', projId), {
    weeklyNotes: nextNotes,
    updatedAtMs: Date.now(),
  });
}

export async function saveCalendarMetaField(kind, key, value) {
  const nextTeamEvents = { ...(state.teamEvents || {}) };
  const nextLeaves = { ...(state.leaves || {}) };
  const clean = String(value || '').trim();
  if (kind === 'teamEvent') {
    if (clean) nextTeamEvents[key] = clean;
    else delete nextTeamEvents[key];
  } else if (kind === 'leave') {
    if (clean) nextLeaves[key] = clean;
    else delete nextLeaves[key];
  }
  await setDoc(
    doc(db, 'app_settings', 'creative_calendar_meta'),
    { teamEvents: nextTeamEvents, leaves: nextLeaves, updatedAtMs: Date.now() },
    { merge: true }
  );
}

export async function saveCreativeConfigPatch(patch) {
  await setDoc(
    doc(db, 'app_settings', 'creative_config'),
    { ...state.creativeConfig, ...patch, updatedAtMs: Date.now() },
    { merge: true }
  );
}

export async function saveCreativeRequest(reqId, payload) {
  const now = Date.now();
  if (reqId) {
    await updateDoc(doc(db, 'creative_requests', reqId), { ...payload, updatedAtMs: now });
    return reqId;
  }
  const ref = await addDoc(collection(db, 'creative_requests'), {
    ...payload,
    createdAtMs: now,
    updatedAtMs: now,
  });
  return ref.id;
}

export async function deleteCreativeRequest(reqId) {
  await deleteDoc(doc(db, 'creative_requests', reqId));
}

export async function saveRoadmapCell(year, rowId, colKey, value) {
  const byYear = { ...(state.roadmapByYear || {}) };
  const yearObj = byYear[year] ? { ...byYear[year], rows: (byYear[year].rows || []).map((r) => ({ ...r, cells: { ...(r.cells || {}) } })) } : { rows: [] };
  const row = yearObj.rows.find((r) => r.id === rowId);
  if (!row) return;
  const clean = String(value || '').trim();
  if (clean) row.cells[colKey] = clean;
  else delete row.cells[colKey];
  byYear[year] = yearObj;
  await setDoc(doc(db, 'app_settings', 'creative_roadmap'), { byYear, updatedAtMs: Date.now() }, { merge: true });
}

export async function ensureRoadmapYearInitialized(year) {
  if (state.roadmapByYear?.[year]?.rows?.length > 0) return;
  const members = getCreativeMembers();
  const defaultRows = [];
  const sampleMap = [
    { artist: '솔루션스', cells: { m1: "솔루션스 Hyperscope (1/16-17)" } },
    { artist: '라쿠나', cells: { m2: "라쿠나 dream:anemoia (2/27-28)", m7: '라쿠나 여름콘서트', m11: '라쿠나 Dream (11월)' } },
    { artist: '소란', cells: { m6: '소란 정규(6월)', m8: '소란 멘트페스타 (8월)' } },
    { artist: '터치드', cells: { m7: '터치드 투어 (7월)', m12: '터치드 하라 VI (12월)' } },
    { artist: '임지우', cells: { m4: '임지우 버스킹 (4월)', m6: '임지우 DS (6월)', m9: '임지우 DS (9월)', m12: '임지우 DS (12월) / 단콘' } },
    { artist: 'WEEK', cells: { m3: 'MPMG WEEK 2027 (3월)' } },
    { artist: 'VISION', cells: { m2: 'VISION 2027 (1/30, 2/12)' } },
    { artist: '기타', cells: { pivot: '6개월 리뷰 및 프로젝트 재분배 점검' } },
  ];
  const fallbackOwner = members[0]?.name || '크리에이티브';
  sampleMap.forEach((row, idx) => {
    defaultRows.push({
      id: `rm_${year}_${idx + 1}`,
      owner: members[idx % Math.max(1, members.length)]?.name || fallbackOwner,
      artist: row.artist,
      cells: row.cells,
    });
  });
  const byYear = { ...(state.roadmapByYear || {}), [year]: { rows: defaultRows } };
  await setDoc(doc(db, 'app_settings', 'creative_roadmap'), { byYear, updatedAtMs: Date.now() }, { merge: true });
}

// =========================================================
// [v2] 실제 구글 시트 ([MPMGMUSIC] 2027 Project Plan - Design) 데이터 일괄 이식
// =========================================================
