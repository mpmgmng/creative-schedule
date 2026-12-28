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
  writeBatch,
} from './firebase-state.js?v=10';
import {
  getCreativeMembers,
  canAccessCreativeWorkTabs,
  getEffectiveUser,
  getRealStaffProfile,
  isAdminRole,
  getTodayKstStr,
  shiftDateStr,
  showToast,
} from './utils.js?v=10';
import { maybeTrigger10AmCreativeBriefing, startCreativeNotifListener, stopCreativeNotifListener } from './notifications.js?v=10';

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
function resolveStaffRealName(shortName) {
  const clean = String(shortName || '').trim();
  if (!clean) return '';
  const list = (state.staffList || []).filter((s) => s && s.active !== false);
  const exact = list.find((s) => s.name === clean);
  if (exact) return exact.name;
  const ends = list.find((s) => String(s.name || '').endsWith(clean));
  if (ends) return ends.name;
  const inc = list.find((s) => String(s.name || '').includes(clean));
  return inc ? inc.name : clean;
}

function findStaffEmailByRealName(name) {
  const hit = (state.staffList || []).find((s) => s && s.active !== false && s.name === name && s.email);
  return hit ? String(hit.email).toLowerCase() : '';
}

export async function importRealDesignSheetData() {
  const nYoonju = resolveStaffRealName('윤주');
  const nJeonggeun = resolveStaffRealName('정근');
  const nSunho = resolveStaffRealName('선호');
  const now = Date.now();
  const batch = writeBatch(db);

  // 1) 매칭된 디자인 담당자 3인의 디자인 토글 자동 ON (기존 설정 보존)
  const nextMembers = { ...(state.creativeConfig?.members || {}) };
  for (const [shortKey, realName] of [['윤주', nYoonju], ['정근', nJeonggeun], ['선호', nSunho]]) {
    const em = findStaffEmailByRealName(realName);
    if (em) {
      const prev = nextMembers[em] || {};
      nextMembers[em] = {
        isDesign: true,
        isVideo: Boolean(prev.isVideo),
        isCreativeLead: Boolean(prev.isCreativeLead) || shortKey === '선호',
      };
    }
  }
  batch.set(
    doc(db, 'app_settings', 'creative_config'),
    {
      members: nextMembers,
      notice: '*공지사항* 주간캘린더_2612 실제 데이터 반영 완료 · 셀 클릭 즉시 수정',
      updatedAtMs: now,
    },
    { merge: true }
  );

  // 2) 실제 시트 프로젝트 행 (윤주 7 + 정근 11 + 선호 8 = 26개 실제 행, 12.21 주간 비고 최신 반영)
  const projects = [
    // 윤주
    {
      id: 'sh_p_yj_sol', assignee: nYoonju, category: '솔루션스', part: 'design', title: "콘서트 'Hyperscope'", sortOrder: 1,
      weeklyNotes: {
        '2026-12-07': '- MD 티셔츠 (~12월 말)',
        '2026-12-14': 'MD 티셔츠 (~12월 말)\n현장제작물 (LED 백릿, 현수막, POP) 제작 필요',
        '2026-12-21': '티셔츠 추가 시안제작\nMD 공지 이미지 제작',
      },
    },
    {
      id: 'sh_p_yj_lcn', assignee: nYoonju, category: '라쿠나', part: 'design', title: "콘서트 'dream: anemoia'", sortOrder: 2,
      weeklyNotes: {
        '2026-12-14': '아트워크 촬영: 12/21 오후 3시 라운지M (w/강산M)',
        '2026-12-21': '상세페이지, 플라이어 디자인',
      },
    },
    {
      id: 'sh_p_yj_vis', assignee: nYoonju, category: 'VISION', part: 'design', title: 'VISION TAIPEI, TOKYO', sortOrder: 3,
      weeklyNotes: {
        '2026-12-07': '- 홍보키트 포장용 스티커 (~12/17)\n- 홍보키트 수첩 (~12/17)\n- 홍보키트 볼펜 (~12/17)',
        '2026-12-14': '타이페이/도쿄 - 타임테이블 이미지 제작 필요\n관계자 배포용 실물 초대장 제작 필요',
        '2026-12-21': '초대장 디자인\n화요일 오전 당일판으로 성원 퀵 발송',
      },
    },
    { id: 'sh_p_yj_wk', assignee: nYoonju, category: 'WEEK', part: 'design', title: 'MPMGWEEK2027', sortOrder: 4, weeklyNotes: {} },
    {
      id: 'sh_p_yj_vn', assignee: nYoonju, category: '바이닐', part: 'design', title: '명절 선물 상자', sortOrder: 5,
      weeklyNotes: {
        '2026-12-21': '시안확정, 발주파일 제작',
      },
    },
    { id: 'sh_p_yj_re', assignee: nYoonju, category: '기타', part: 'design', title: '재발주(Lacuna)', sortOrder: 6, weeklyNotes: {} },
    { id: 'sh_p_yj_etc', assignee: nYoonju, category: '기타', part: 'design', title: '안전교육 · 카다판 · 회의록', sortOrder: 7, weeklyNotes: {} },

    // 정근
    {
      id: 'sh_p_jg_tcd', assignee: nJeonggeun, category: '터치드', part: 'design', title: 'HIGHLIGHT V', sortOrder: 11,
      weeklyNotes: {
        '2026-12-07': 'POP, X배너, 리카르도 배너 등 제작 필요',
        '2026-12-14': '핀버튼, X배너 제작 필요',
      },
    },
    {
      id: 'sh_p_jg_imz', assignee: nJeonggeun, category: '임지우', part: 'design', title: "You're Invited", sortOrder: 12,
      weeklyNotes: { '2026-12-07': 'POP, 리카르도 배너 제작 필요' },
    },
    { id: 'sh_p_jg_srn', assignee: nJeonggeun, category: '소란', part: 'design', title: 'SSCC2027 / 멘트페스타 v.1', sortOrder: 13, weeklyNotes: {} },
    { id: 'sh_p_jg_srn2', assignee: nJeonggeun, category: '소란', part: 'design', title: '슬로건 리뉴얼', sortOrder: 14, weeklyNotes: {} },
    {
      id: 'sh_p_jg_min', assignee: nJeonggeun, category: '내한', part: 'design', title: '미나미', sortOrder: 15,
      weeklyNotes: { '2026-12-07': 'POP, 외벽현수막, 포토월 제작 필요' },
    },
    {
      id: 'sh_p_jg_qtt', assignee: nJeonggeun, category: '바이닐', part: 'design', title: 'Q the trumpet / RLM Vol.32', sortOrder: 16,
      weeklyNotes: { '2026-12-07': '스티커 제작 필요', '2026-12-14': '스티커 제작 필요 · 오탈자 컨펌 대기' },
    },
    { id: 'sh_p_jg_rl', assignee: nJeonggeun, category: '레코드라운지', part: 'design', title: '카다판 게시물', sortOrder: 17, weeklyNotes: {} },
    { id: 'sh_p_jg_wk', assignee: nJeonggeun, category: 'WEEK', part: 'design', title: 'MPMGWEEK2027', sortOrder: 18, weeklyNotes: {} },
    { id: 'sh_p_jg_surl', assignee: nJeonggeun, category: '기타', part: 'design', title: '재발주(SURL)', sortOrder: 19, weeklyNotes: {} },
    { id: 'sh_p_jg_web', assignee: nJeonggeun, category: '기타', part: 'design', title: 'MPMG CREATIVE WEB / MPMG WEB', sortOrder: 20, weeklyNotes: {} },
    { id: 'sh_p_jg_cal', assignee: nJeonggeun, category: '기타', part: 'design', title: '캘린더 시트 · 카다판 부스 · EPK', sortOrder: 21, weeklyNotes: {} },

    // 선호
    {
      id: 'sh_p_sh_thap', assignee: nSunho, category: '쏜애플', part: 'design', title: "콘서트 '디오라마'", sortOrder: 31,
      weeklyNotes: { '2026-12-14': '차주 현장제작물 진행 (12/29 드림애드)\n포토매틱 프레임 시안 (12/22)' },
    },
    { id: 'sh_p_sh_sol', assignee: nSunho, category: '솔루션스', part: 'design', title: "정규 '문명'", sortOrder: 32, weeklyNotes: {} },
    { id: 'sh_p_sh_tcd', assignee: nSunho, category: '터치드', part: 'design', title: 'HIGHLIGHT V - 스카프', sortOrder: 33, weeklyNotes: {} },
    { id: 'sh_p_sh_int', assignee: nSunho, category: '내한', part: 'design', title: '셰본X쏜애플', sortOrder: 34, weeklyNotes: {} },
    { id: 'sh_p_sh_ft', assignee: nSunho, category: '바이닐', part: 'design', title: 'FT아일랜드', sortOrder: 35, weeklyNotes: {} },
    { id: 'sh_p_sh_ydb', assignee: nSunho, category: '바이닐', part: 'design', title: '유다빈밴드', sortOrder: 36, weeklyNotes: {} },
    { id: 'sh_p_sh_etc', assignee: nSunho, category: '기타', part: 'design', title: '신보교체 · 명함 · 공홈가이드 · 카다판', sortOrder: 37, weeklyNotes: {} },
    { id: 'sh_p_sh_ops', assignee: nSunho, category: '기타', part: 'design', title: '팀운영 · 회의일정', sortOrder: 38, weeklyNotes: {} },
  ];

  for (const p of projects) {
    const { id, ...rest } = p;
    batch.set(doc(db, 'creative_projects', id), { ...rest, createdAtMs: now, updatedAtMs: now });
  }

  // 3) 주간캘린더_2612 실제 일자별 업무 & 최신 시트 댓글 전량 이식 (73건)
  const cmt = (author, text, iso) => ({
    author,
    email: '',
    text,
    createdAtMs: new Date(iso).getTime(),
  });

  const tasks = [
    // 윤주 — 솔루션스 콘서트 'Hyperscope'
    { id: 'sh_t_01', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-09', text: '홍보용 투명 포토카드 디자인 공유 후 컨펌 완료\nMD 티셔츠 그래픽 디자인 · 머플러 최종확인', status: 'done', tags: ['MD', '시안'], isDeadline: false, comments: [cmt(nYoonju, '오늘 전달 예정', '2026-12-09T08:13:08Z')] },
    { id: 'sh_t_02', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-10', text: '홍보용 투명 포토카드 발주', status: 'order', tags: ['발주'], isDeadline: true, comments: [] },
    { id: 'sh_t_03', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-11', text: 'MD 티셔츠 그래픽 디자인', status: 'working', tags: ['MD'], isDeadline: false, comments: [] },
    { id: 'sh_t_04', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-14', text: 'MD 라이트 키링 헤더택 수령완료\n투명 포카 출고일 조정', status: 'done', tags: ['MD'], isDeadline: false, comments: [] },
    { id: 'sh_t_05', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-15', text: 'MD 티셔츠 디자인', status: 'working', tags: ['MD'], isDeadline: false, comments: [] },
    { id: 'sh_t_06', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-16', text: 'MD 티셔츠 디자인 시안 공유', status: 'shared', tags: ['MD', '시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_07', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-17', text: 'MD 티셔츠 디자인 디벨롭', status: 'working', tags: ['MD'], isDeadline: false, comments: [] },
    { id: 'sh_t_08', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-18', text: 'MD 티셔츠 디자인 디벨롭', status: 'working', tags: ['MD'], isDeadline: false, comments: [] },
    { id: 'sh_t_09', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-21', text: 'MD 티셔츠 디자인 디벨롭\n솔루션스 MD 상세 이미지 촬영', status: 'working', tags: ['MD', '촬영'], isDeadline: false, comments: [] },
    { id: 'sh_t_10', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-22', dueDate: '2026-12-31', text: 'MD 티셔츠 디자인 2차 공유\n플라이어 추가발주', status: 'shared', tags: ['MD', '발주'], isDeadline: false, comments: [] },
    { id: 'sh_t_55', projectId: 'sh_p_yj_sol', assignee: nYoonju, part: 'design', category: '솔루션스', date: '2026-12-23', dueDate: '2026-12-31', text: '아티 컨펌 대기중', status: 'confirm', tags: ['MD'], isDeadline: false, comments: [] },

    // 윤주 — 라쿠나 콘서트 'dream: anemoia'
    { id: 'sh_t_11', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-09', text: '레퍼런스 서치 / 컨셉 논의 · 1차 기획안 작업', status: 'plan', tags: ['시안'], isDeadline: false, comments: [cmt(nYoonju, '공연의 컨셉이 정해진것이 없음...', '2026-12-09T08:14:04Z')] },
    { id: 'sh_t_12', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-10', text: '1차 기획안 작업', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_13', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-11', text: '1차 기획안 공유', status: 'shared', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_14', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-14', text: '아트워크 제작 계획 디벨롭, 공유 · 재료 구매', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_15', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-15', text: '아트워크 (집) 전개도 제작', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_16', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-16', text: '*인더페이퍼 직출 · 종이구매, 인쇄물 제작 · 아트워크 제작', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_17', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-17', text: '아트워크 제작 · 촬영용 트리전구 구매', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_18', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-18', text: '아트워크 제작 · 전체 미니어쳐 제작 · 추가 물품 구매', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_19', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-20', text: '전체 미니어쳐 완성', status: 'done', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_20', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-21', text: '15:00 포스터 아트워크 촬영 · 사진 셀렉 / 보정', status: 'working', tags: ['촬영'], isDeadline: false, comments: [] },
    { id: 'sh_t_21', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-22', text: '포스터 디자인', status: 'working', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_22', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-23', dueDate: '2026-12-24', text: '포스터 1차 시안 공유', status: 'shared', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_23', projectId: 'sh_p_yj_lcn', assignee: nYoonju, part: 'design', category: '라쿠나', date: '2026-12-24', dueDate: '2026-12-24', text: '포스터 디벨롭, 최종안 확정\n플라이어 견적 공유', status: 'done', tags: ['최종마감', '발주'], isDeadline: true, comments: [] },

    // 윤주 — VISION TAIPEI, TOKYO
    { id: 'sh_t_56', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-09', text: '카드/카드팩 제작중', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_24', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-14', dueDate: '2026-12-17', text: '홍보키트 수첩 디자인 진행 후 공유 · 볼펜 작업', status: 'shared', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_25', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-15', text: '홍보키트 볼펜 발주파일 공유 · TCG 수령', status: 'order', tags: ['발주'], isDeadline: false, comments: [] },
    { id: 'sh_t_57', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-16', text: '*15:00 회의', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_26', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-17', dueDate: '2026-12-17', text: '홍보키트 스티커 디자인 시안 공유 · 수첩 파일 공유', status: 'shared', tags: ['발주'], isDeadline: true, comments: [] },
    { id: 'sh_t_27', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-18', text: '홍보키트 스티커 발주', status: 'order', tags: ['발주'], isDeadline: true, comments: [] },
    { id: 'sh_t_28', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-23', text: '도쿄/타이페이 타임테이블 이미지 제작', status: 'working', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_29', projectId: 'sh_p_yj_vis', assignee: nYoonju, part: 'design', category: 'VISION', date: '2026-12-24', text: '도쿄/타이페이 타임테이블 이미지 공유', status: 'shared', tags: ['시안'], isDeadline: false, comments: [] },

    // 윤주 — WEEK MPMGWEEK2027
    { id: 'sh_t_58', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-09', text: '키비주얼 에셋 스케치', status: 'plan', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_59', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-10', text: '키비주얼 에셋 스케치\n*15:00 WEEK 회의', status: 'working', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_60', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-14', text: '4시 회의', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_30', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-16', text: 'WEEK 키비주얼 에셋 디벨롭', status: 'working', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_31', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-17', text: '에셋 공유, WEEK 회의 준비 · *15:00 회의', status: 'shared', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_32', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-22', text: '17:00 회의 w/ 콘마팀', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_61', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-23', text: '회의록 정리 · 노션 일정 정리', status: 'done', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_62', projectId: 'sh_p_yj_wk', assignee: nYoonju, part: 'design', category: 'WEEK', date: '2026-12-24', text: '15:00 WEEK 회의', status: 'working', tags: [], isDeadline: false, comments: [] },

    // 윤주 — 바이닐 명절 선물 상자
    { id: 'sh_t_33', projectId: 'sh_p_yj_vn', assignee: nYoonju, part: 'design', category: '바이닐', date: '2026-12-21', dueDate: '2026-12-31', text: '레퍼런스 서치', status: 'plan', tags: ['바이닐'], isDeadline: false, comments: [] },
    { id: 'sh_t_34', projectId: 'sh_p_yj_vn', assignee: nYoonju, part: 'design', category: '바이닐', date: '2026-12-22', dueDate: '2026-12-31', text: '선물상자 디자인', status: 'working', tags: ['바이닐', '시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_63', projectId: 'sh_p_yj_vn', assignee: nYoonju, part: 'design', category: '바이닐', date: '2026-12-23', dueDate: '2026-12-31', text: '선물상자 디자인', status: 'working', tags: ['바이닐', '시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_64', projectId: 'sh_p_yj_vn', assignee: nYoonju, part: 'design', category: '바이닐', date: '2026-12-24', dueDate: '2026-12-31', text: '선물상자 디자인 공유', status: 'shared', tags: ['바이닐', '시안'], isDeadline: false, comments: [] },

    // 윤주 — 기타 재발주(Lacuna)
    { id: 'sh_t_65', projectId: 'sh_p_yj_re', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-09', text: '재발주건 이미지 수정 후 공유 완료', status: 'done', tags: ['발주'], isDeadline: false, comments: [] },
    { id: 'sh_t_66', projectId: 'sh_p_yj_re', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-10', text: '재발주 건 수정사항 수정', status: 'working', tags: ['발주'], isDeadline: false, comments: [] },
    { id: 'sh_t_67', projectId: 'sh_p_yj_re', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-11', text: '서버 업로드', status: 'done', tags: ['발주'], isDeadline: false, comments: [] },
    { id: 'sh_t_68', projectId: 'sh_p_yj_re', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-15', text: '재발주 파일 교정', status: 'working', tags: ['발주'], isDeadline: false, comments: [] },
    { id: 'sh_t_69', projectId: 'sh_p_yj_re', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-16', text: '수정요청, 서버 재업로드', status: 'revision', tags: ['발주'], isDeadline: false, comments: [] },

    // 윤주 — 기타 안전교육 · 카다판 · 회의록
    { id: 'sh_t_70', projectId: 'sh_p_yj_etc', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-11', text: '안전교육 수강중', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_71', projectId: 'sh_p_yj_etc', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-14', text: '안전교육 수강중', status: 'working', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_72', projectId: 'sh_p_yj_etc', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-15', text: '안전교육 수강완료', status: 'done', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_73', projectId: 'sh_p_yj_etc', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-18', text: '디자인팀 회의록 작성', status: 'done', tags: [], isDeadline: false, comments: [] },
    { id: 'sh_t_35', projectId: 'sh_p_yj_etc', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-21', text: '카다판 제작물 (스티커) 디자인', status: 'working', tags: ['현장제작물'], isDeadline: false, comments: [] },
    { id: 'sh_t_36', projectId: 'sh_p_yj_etc', assignee: nYoonju, part: 'design', category: '기타', date: '2026-12-22', text: '카다판 제작물 발주', status: 'order', tags: ['발주'], isDeadline: true, comments: [] },

    // 정근 — 주요 실제 프로젝트 업무 + 12.24 최신 댓글 반영
    { id: 'sh_t_37', projectId: 'sh_p_jg_tcd', assignee: nJeonggeun, part: 'design', category: '터치드', date: '2026-12-17', text: '아티스트와 함께 반다나 샘플 확인 · 수정', status: 'confirm', tags: ['MD'], isDeadline: false, comments: [cmt(nJeonggeun, '색대비 더 강하게', '2026-12-17T08:41:01Z')] },
    { id: 'sh_t_38', projectId: 'sh_p_jg_tcd', assignee: nJeonggeun, part: 'design', category: '터치드', date: '2026-12-22', text: '핀버튼 · 현장제작물 디자인', status: 'working', tags: ['현장제작물', 'MD'], isDeadline: false, comments: [] },
    { id: 'sh_t_39', projectId: 'sh_p_jg_imz', assignee: nJeonggeun, part: 'design', category: '임지우', date: '2026-12-14', text: '어드벤트 캘린더 발주 및 결재문서 상신', status: 'order', tags: ['발주'], isDeadline: true, comments: [cmt(nJeonggeun, '포스터 두 장 겹치는 방식으로 제작하기로 다시 번복되었습니다.', '2026-12-14T05:35:28Z')] },
    { id: 'sh_t_40', projectId: 'sh_p_jg_imz', assignee: nJeonggeun, part: 'design', category: '임지우', date: '2026-12-23', text: '증정품 엽서 발주 · 무대 LED 이미지 공유', status: 'order', tags: ['발주', '현장제작물'], isDeadline: true, comments: [] },
    { id: 'sh_t_41', projectId: 'sh_p_jg_srn', assignee: nJeonggeun, part: 'design', category: '소란', date: '2026-12-18', text: 'SSCC2027 KV 컨펌완료 · 포스터 이미지 공유', status: 'shared', tags: ['시안'], isDeadline: false, comments: [cmt(nJeonggeun, 'WWDC 컨셉으로 변경 · 검은색 메인, 흰색 서브로 둘 다 사용', '2026-12-18T08:32:20Z')] },
    { id: 'sh_t_42', projectId: 'sh_p_jg_srn', assignee: nJeonggeun, part: 'design', category: '소란', date: '2026-12-24', text: 'SSCC2027 상세페이지 작업 · 구름아래소극장 약도 추가', status: 'working', tags: ['시안'], isDeadline: false, comments: [cmt(nJeonggeun, '구름아래소극장 약도 · 하단에 투명 오브제 하나 추가', '2026-12-24T01:09:36Z'), cmt(nSunho, '약도 파일 있긴 할텐데..', '2026-12-23T13:30:55Z')] },
    { id: 'sh_t_43', projectId: 'sh_p_jg_qtt', assignee: nJeonggeun, part: 'design', category: '바이닐', date: '2026-12-18', dueDate: '2026-12-24', text: 'QTT 발주파일 작성 · 원고 검수 · 오탈자 컨펌 대기 중', status: 'confirm', tags: ['바이닐', '발주'], isDeadline: true, comments: [cmt(nJeonggeun, '오탈자 아티스트 확인 필요', '2026-12-24T09:53:22Z'), cmt(nJeonggeun, 'Q THE TRUMPET, BEEP만 손글씨 다른 스타일 / 라벨 배경 흰색 통일', '2026-12-16T09:37:37Z')] },
    { id: 'sh_t_44', projectId: 'sh_p_jg_wk', assignee: nJeonggeun, part: 'design', category: 'WEEK', date: '2026-12-22', text: '17:00 회의 w/ 콘마팀 · 티징포스터 제작', status: 'working', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_45', projectId: 'sh_p_jg_web', assignee: nJeonggeun, part: 'design', category: '기타', date: '2026-12-18', text: 'MPMG CREATIVE WEB 프로토타입 공유 · 피드백 반영', status: 'shared', tags: [], isDeadline: false, comments: [cmt(nJeonggeun, '피드백 정리', '2026-12-24T09:54:11Z'), cmt(nJeonggeun, '갤러리 큐레이션 필터 · 컨택트 상단 이동 · 표지 디자인 컨셉 필요', '2026-12-18T01:05:45Z')] },
    { id: 'sh_t_46', projectId: 'sh_p_jg_cal', assignee: nJeonggeun, part: 'design', category: '기타', date: '2026-12-23', text: '카다판 MPMG 부스 · EPK 작업', status: 'working', tags: ['현장제작물'], isDeadline: false, comments: [] },

    // 선호 — 주요 실제 프로젝트 업무 + 시트 댓글
    { id: 'sh_t_47', projectId: 'sh_p_sh_thap', assignee: nSunho, part: 'design', category: '쏜애플', date: '2026-12-17', text: '포스터 샘플 수령 · MD 연력 발주파일 준비', status: 'order', tags: ['MD', '발주'], isDeadline: false, comments: [cmt(nSunho, 'PET 출력물 세로 영역 흐림', '2026-12-17T04:47:37Z')] },
    { id: 'sh_t_48', projectId: 'sh_p_sh_thap', assignee: nSunho, part: 'design', category: '쏜애플', date: '2026-12-22', dueDate: '2026-12-29', text: '스티커 2종 디자인·발주 · 포토매틱 프레임 시안 및 UI전달', status: 'order', tags: ['발주', '현장제작물'], isDeadline: true, comments: [] },
    { id: 'sh_t_49', projectId: 'sh_p_sh_thap', assignee: nSunho, part: 'design', category: '쏜애플', date: '2026-12-29', dueDate: '2026-12-29', text: '현장 제작물 최종 납품 (드림애드)', status: 'confirm', tags: ['현장제작물', '최종마감'], isDeadline: true, comments: [] },
    { id: 'sh_t_50', projectId: 'sh_p_sh_sol', assignee: nSunho, part: 'design', category: '솔루션스', date: '2026-12-22', text: "정규 '문명' 비주얼 플랜 제작 · 비주얼 기획안 작성", status: 'working', tags: ['시안'], isDeadline: false, comments: [] },
    { id: 'sh_t_51', projectId: 'sh_p_sh_tcd', assignee: nSunho, part: 'design', category: '터치드', date: '2026-12-22', text: '스카프 브랜드카드 발주·상신 · 샘플 재수령 및 업체 소통', status: 'order', tags: ['MD', '발주'], isDeadline: false, comments: [] },
    { id: 'sh_t_52', projectId: 'sh_p_sh_int', assignee: nSunho, part: 'design', category: '내한', date: '2026-12-22', text: '셰본X쏜애플 상세페이지 수정 · 공유', status: 'confirm', tags: ['시안'], isDeadline: false, comments: [cmt(nSunho, '상세, 배리에이션. 내용 대기중', '2026-12-22T06:18:44Z')] },
    { id: 'sh_t_53', projectId: 'sh_p_sh_ft', assignee: nSunho, part: 'design', category: '바이닐', date: '2026-12-22', text: 'FT아일랜드 바이닐 디자인 피드백 반영 및 전달', status: 'shared', tags: ['바이닐'], isDeadline: false, comments: [] },
    { id: 'sh_t_54', projectId: 'sh_p_sh_ydb', assignee: nSunho, part: 'design', category: '바이닐', date: '2026-12-23', dueDate: '2027-01-15', text: '유다빈밴드 바이닐 라벨 발주파일 작업 (~1/15)', status: 'working', tags: ['바이닐', '발주'], isDeadline: false, comments: [] },
  ];

  for (const t of tasks) {
    const { id, ...rest } = t;
    batch.set(doc(db, 'creative_tasks', id), { ...rest, createdAtMs: now, updatedAtMs: now });
  }

  // 4) 실제 팀일정 + 실제 연차·반차·대체휴무 (2026.12 & 2027.01 최신 반영)
  const mergedTeamEvents = {
    ...(state.teamEvents || {}),
    '2026-12-09': '16:00 디자인팀 회의',
    '2026-12-14': '* 11:00 MAGI 강의 | 라운지M',
    '2026-12-17': '* 15:00 2027 WEEK 회의\n* 17:00 디자인팀 회의 | 미니파크',
    '2026-12-18': '* 바이닐 제작파트 회식',
    '2026-12-22': '* 10:30 12월 타운홀 미팅',
    '2026-12-24': '* 팀회의 17:00',
  };
  const mergedLeaves = {
    ...(state.leaves || {}),
    [`${nYoonju}__2026-12-28`]: '오후반차',
    [`${nYoonju}__2027-01-21`]: '대체휴무',
    [`${nYoonju}__2027-01-22`]: '연차',
    [`${nJeonggeun}__2026-12-28`]: '연차',
    [`${nJeonggeun}__2026-12-31`]: '대체휴무',
    [`${nSunho}__2026-12-28`]: '대체휴무',
  };
  batch.set(
    doc(db, 'app_settings', 'creative_calendar_meta'),
    { teamEvents: mergedTeamEvents, leaves: mergedLeaves, updatedAtMs: now },
    { merge: true }
  );

  // 5) 실제 요청업무 리스트 5건
  const reqs = [
    { id: 'sh_r_1', category: '레코드라운지', part: 'design', title: '명절 선물 상자 디자인', dueDate: '2026-12-31', assignee: nYoonju, status: 'assigned', requesterName: '시트 이식', note: '2026.12 시트 요청업무 (~12/31)' },
    { id: 'sh_r_2', category: '임지우', part: 'design', title: 'EPK 업데이트', dueDate: '', assignee: nJeonggeun, status: 'assigned', requesterName: '시트 이식', note: '2026.12 시트 요청업무' },
    { id: 'sh_r_3', category: '내한', part: 'design', title: 'FEU', dueDate: '', assignee: nSunho, status: 'assigned', requesterName: '시트 이식', note: '2026.12 시트 요청업무' },
    { id: 'sh_r_4', category: '레코드라운지', part: 'design', title: '유다빈밴드 1집 바이닐 리이슈', dueDate: '', assignee: nSunho, status: 'assigned', requesterName: '시트 이식', note: '2026.12 시트 요청업무' },
    { id: 'sh_r_5', category: '유다빈밴드', part: 'design', title: '유다빈밴드 1집 CD 재발매', dueDate: '', assignee: '', status: 'open', requesterName: '시트 이식', note: '담당자 배정 대기' },
  ];
  for (const r of reqs) {
    const { id, ...rest } = r;
    batch.set(doc(db, 'creative_requests', id), { ...rest, createdAtMs: now, updatedAtMs: now });
  }

  // 6) 실제 2027 연간 로드맵 (2027상반기_261130 시트)
  const roadmap2027 = {
    rows: [
      { id: 'rm_2027_1', owner: nYoonju, artist: '솔루션스', cells: { m1: '솔루션스 Hyperscope (1/16-17)', pivot: '하반기 변동 가능성 염두' } },
      { id: 'rm_2027_2', owner: nJeonggeun, artist: '소란', cells: { m6: '소란 정규 (6월)', m8: '소란 멘트페스타 (8월)' } },
      { id: 'rm_2027_3', owner: nYoonju, artist: 'WEEK', cells: { m3: 'MPMG WEEK 2027 (3월)' } },
      { id: 'rm_2027_4', owner: nJeonggeun, artist: '임지우', cells: { m4: '임지우 버스킹 (4월)', m6: '임지우 DS (6월)', m9: '임지우 DS (9월)', m12: '임지우 DS (12월) / 단콘' } },
      { id: 'rm_2027_5', owner: nYoonju, artist: '라쿠나', cells: { m2: '라쿠나 dream:anemoia (2/27-28)', m7: '라쿠나 여름콘서트', m11: '라쿠나 Dream (11월)' } },
      { id: 'rm_2027_6', owner: nSunho, artist: '터치드', cells: { m7: '터치드 투어 (7월)', m12: '터치드 하라 VI (12월)' } },
      { id: 'rm_2027_7', owner: nYoonju, artist: 'VISION', cells: { m2: 'VISION 2027 (1/30, 2/12)' } },
      { id: 'rm_2027_8', owner: nSunho, artist: '기타', cells: { pivot: '6개월 리뷰 및 진행상황 점검 · 프로젝트 재분배' } },
    ],
  };
  batch.set(
    doc(db, 'app_settings', 'creative_roadmap'),
    { byYear: { ...(state.roadmapByYear || {}), 2027: roadmap2027 }, updatedAtMs: now },
    { merge: true }
  );

  await batch.commit();
  return { projects: projects.length, tasks: tasks.length, requests: reqs.length };
}

// =========================================================
// [v2] 구글 시트 TSV 붙여넣기 파서 & 일괄 이식기
// =========================================================
export function parseCreativeSheetTsv(rawText, yearMonth, defaultPart = 'design') {
  const [yStr, mStr] = String(yearMonth || '2027-01').split('-');
  const year = Number(yStr) || 2027;
  const month = Number(mStr) || 1;
  const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n').map((l) => l.split('\t'));

  // 날짜 행 자동 탐지 (1, 2, 3... 숫자가 5개 이상 들어있는 행)
  let dateRowIdx = -1;
  let colMap = new Map(); // colIdx -> { type: 'day'|'note', date?: 'YYYY-MM-DD', weekKey?: 'YYYY-MM-DD' }
  for (let r = 0; r < Math.min(lines.length, 8); r++) {
    const row = lines[r];
    let numHits = 0;
    for (let c = 0; c < row.length; c++) {
      const cell = row[c].trim();
      if (/^(?:[1-9]|[12]\d|3[01])$/.test(cell)) numHits++;
    }
    if (numHits >= 5) {
      dateRowIdx = r;
      const dowRow = r > 0 ? lines[r - 1] : [];
      let lastDate = '';
      for (let c = 0; c < row.length; c++) {
        const cell = row[c].trim();
        const hdr = (dowRow[c] || '').trim();
        if (hdr === '비고' || cell === '비고') {
          if (lastDate) {
            const d = new Date(`${lastDate}T00:00:00+09:00`);
            const dow = d.getDay();
            const diff = dow === 0 ? -6 : 1 - dow;
            const wk = shiftDateStr(lastDate, diff);
            colMap.set(c, { type: 'note', weekKey: wk });
          }
          continue;
        }
        const mDay = cell.match(/^(\d{1,2})\/(\d{1,2})$/);
        if (mDay) {
          const mm = Number(mDay[1]);
          const dd = Number(mDay[2]);
          let yy = year;
          if (month === 1 && mm === 12) yy = year - 1;
          else if (month === 12 && mm === 1) yy = year + 1;
          lastDate = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
          colMap.set(c, { type: 'day', date: lastDate });
        } else if (/^(?:[1-9]|[12]\d|3[01])$/.test(cell)) {
          lastDate = `${year}-${String(month).padStart(2, '0')}-${String(Number(cell)).padStart(2, '0')}`;
          colMap.set(c, { type: 'day', date: lastDate });
        }
      }
      break;
    }
  }

  if (dateRowIdx === -1 || colMap.size === 0) {
    return { ok: false, error: '날짜 헤더 행(1, 2, 3...)을 찾지 못했습니다. 날짜 행부터 복사해 붙여넣어 주세요.', projects: [], tasks: [] };
  }

  // 좌측 구분/프로젝트 시작 열 탐지 (첫 날짜 열 - 2)
  const firstDateCol = Math.min(...Array.from(colMap.keys()));
  const catCol = Math.max(0, firstDateCol - 2);
  const projCol = Math.max(1, firstDateCol - 1);

  const projects = [];
  const tasks = [];
  let currentAssignee = '';

  for (let r = dateRowIdx + 1; r < lines.length; r++) {
    const row = lines[r];
    const cVal = (row[catCol] || '').trim();
    const pVal = (row[projCol] || '').trim();
    if (!cVal && !pVal) continue;
    if (/요청업무/.test(cVal)) break;

    // 담당자 구분 행: catCol에 이름만 있고 projCol이 비어 있는 경우
    const hasDayContent = Array.from(colMap.keys()).some((ci) => (row[ci] || '').trim().length > 0);
    if (cVal && !pVal && !hasDayContent && cVal.length <= 5) {
      currentAssignee = resolveStaffRealName(cVal);
      continue;
    }
    if (!currentAssignee) currentAssignee = resolveStaffRealName('크리에이티브');

    const projTitle = pVal || cVal;
    const category = pVal ? cVal : '기타';
    const projId = `imp_${yearMonth.replace('-', '')}_${projects.length + 1}`;
    const weeklyNotes = {};

    for (const [ci, meta] of colMap.entries()) {
      const txt = (row[ci] || '').trim();
      if (!txt) continue;
      if (meta.type === 'note') {
        weeklyNotes[meta.weekKey] = txt;
      } else if (meta.type === 'day') {
        tasks.push({
          projectId: projId,
          assignee: currentAssignee,
          part: defaultPart,
          category,
          date: meta.date,
          dueDate: '',
          text: txt,
          status: /완료|수령완료/.test(txt) ? 'done' : /발주/.test(txt) ? 'order' : /컨펌\s*대기/.test(txt) ? 'confirm' : /공유/.test(txt) ? 'shared' : 'working',
          tags: [],
          isDeadline: /마감|발주/.test(txt),
        });
      }
    }

    projects.push({
      id: projId,
      assignee: currentAssignee,
      category,
      part: defaultPart,
      title: projTitle,
      weeklyNotes,
    });
  }

  return { ok: projects.length > 0, error: projects.length === 0 ? '파싱된 프로젝트 행이 없습니다.' : '', projects, tasks };
}

export async function commitParsedSheetImport(parsed) {
  if (!parsed?.ok) return;
  const now = Date.now();
  const writes = [];
  parsed.projects.forEach((p, idx) => {
    const { id, ...rest } = p;
    writes.push({ col: 'creative_projects', id, data: { ...rest, sortOrder: state.projects.length + idx + 1, createdAtMs: now, updatedAtMs: now } });
  });
  parsed.tasks.forEach((t, idx) => {
    writes.push({ col: 'creative_tasks', id: `${t.projectId}_${t.date}_${idx}`, data: { ...t, comments: [], createdAtMs: now, updatedAtMs: now } });
  });
  for (let i = 0; i < writes.length; i += 400) {
    const batch = writeBatch(db);
    writes.slice(i, i + 400).forEach((w) => batch.set(doc(db, w.col, w.id), w.data));
    await batch.commit();
  }
}

// =========================================================
// [v3] 구글 시트 전체 탭 실시간 동기화용 Apps Script 템플릿 & Fetch 파서
// =========================================================
export const CREATIVE_APPS_SCRIPT_TEMPLATE = `// [MPMGMUSIC] 2027 Project Plan - Design 전체 탭 JSON 웹앱 (크리에이티브 캘린더 연동)
function doGet(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var out = { ok: true, title: ss.getName(), syncedAtMs: Date.now(), calendarTabs: [], roadmapTabs: [] };

  sheets.forEach(function(sh) {
    var name = sh.getName();
    var lastRow = sh.getLastRow();
    var lastCol = sh.getLastColumn();
    if (lastRow < 2 || lastCol < 2) return;

    var values = sh.getRange(1, 1, lastRow, lastCol).getDisplayValues();
    var merged = [];
    sh.getRange(1, 1, lastRow, lastCol).getMergedRanges().forEach(function(mr) {
      merged.push({
        r1: mr.getRow() - 1,
        r2: mr.getLastRow() - 1,
        c1: mr.getColumn() - 1,
        c2: mr.getLastColumn() - 1,
        val: mr.getDisplayValue()
      });
    });

    if (/주간캘린더|캘린더/i.test(name)) {
      out.calendarTabs.push({ name: name, values: values, merged: merged });
    } else if (/상반기|하반기|로드맵|202\\d/i.test(name)) {
      out.roadmapTabs.push({ name: name, values: values });
    }
  });

  return ContentService
    .createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}`;

function expandMergedValues(values, merged) {
  const grid = (values || []).map((r) => (r || []).slice());
  for (const m of (merged || [])) {
    const val = String(m.val || '').trim();
    if (!val) continue;
    for (let r = m.r1; r <= m.r2 && r < grid.length; r++) {
      for (let c = m.c1; c <= m.c2 && c < grid[r].length; c++) {
        if (!String(grid[r][c] || '').trim()) grid[r][c] = val;
      }
    }
  }
  return grid;
}

export async function runLiveCreativeSheetSync(webAppUrl) {
  const url = String(webAppUrl || '').trim();
  if (!/^https:\/\/script\.google\.com\//i.test(url)) {
    throw new Error('올바른 Google Apps Script 웹앱 URL(https://script.google.com/...)을 입력해 주세요.');
  }
  const res = await fetch(`${url}${url.includes('?') ? '&' : '?'}_ts=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`시트 응답 오류 (HTTP ${res.status})`);
  const payload = await res.json();
  if (!payload || !payload.ok) throw new Error('시트 데이터 형식이 올바르지 않습니다.');

  const now = Date.now();
  const projectMap = new Map();
  const tasksOut = [];
  const teamEventsOut = { ...(state.teamEvents || {}) };
  const leavesOut = { ...(state.leaves || {}) };
  const requestsOut = [];
  const roadmapByYearOut = { ...(state.roadmapByYear || {}) };

  const leaveRe = /^(?:\*?\s*)?(?:연차|대체휴무|오전반차|오후반차|오전반반차|반차|휴가|병가|외근)/;

  for (const tab of (payload.calendarTabs || [])) {
    const mYm = String(tab.name || '').match(/(\d{2})(\d{2})/);
    const grid = expandMergedValues(tab.values, tab.merged);

    let tabYear = mYm ? 2000 + Number(mYm[1]) : 2026;
    let tabMonth = mYm ? Number(mYm[2]) : 12;
    for (let r = 0; r < Math.min(4, grid.length); r++) {
      for (let c = 0; c < Math.min(4, grid[r].length); c++) {
        const ymHit = String(grid[r][c] || '').match(/(20\d{2})[.\-/](\d{1,2})/);
        if (ymHit) {
          tabYear = Number(ymHit[1]);
          tabMonth = Number(ymHit[2]);
          break;
        }
      }
    }

    let dateRowIdx = -1;
    const colMap = new Map();
    for (let r = 0; r < Math.min(6, grid.length); r++) {
      let numHits = 0;
      for (let c = 0; c < grid[r].length; c++) {
        const v = String(grid[r][c] || '').trim();
        if (/^(?:[1-9]|[12]\d|3[01])$/.test(v)) numHits++;
      }
      if (numHits >= 5) {
        dateRowIdx = r;
        const dowRow = r > 0 ? grid[r - 1] : [];
        let lastDate = '';
        for (let c = 0; c < grid[r].length; c++) {
          const cell = String(grid[r][c] || '').trim();
          const hdr = String(dowRow[c] || '').trim();
          if (hdr === '비고' || cell === '비고') {
            if (lastDate) {
              const d = new Date(`${lastDate}T00:00:00+09:00`);
              const dow = d.getDay();
              const wk = shiftDateStr(lastDate, dow === 0 ? -6 : 1 - dow);
              colMap.set(c, { type: 'note', weekKey: wk });
            }
            continue;
          }
          const mSlash = cell.match(/^(\d{1,2})\/(\d{1,2})$/);
          if (mSlash) {
            const mm = Number(mSlash[1]);
            const dd = Number(mSlash[2]);
            let yy = tabYear;
            if (tabMonth === 1 && mm === 12) yy = tabYear - 1;
            else if (tabMonth === 12 && mm === 1) yy = tabYear + 1;
            lastDate = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
            colMap.set(c, { type: 'day', date: lastDate, isOverflow: mm !== tabMonth });
          } else if (/^(?:[1-9]|[12]\d|3[01])$/.test(cell)) {
            lastDate = `${tabYear}-${String(tabMonth).padStart(2, '0')}-${String(Number(cell)).padStart(2, '0')}`;
            colMap.set(c, { type: 'day', date: lastDate, isOverflow: false });
          }
        }
        break;
      }
    }
    if (dateRowIdx === -1 || colMap.size === 0) continue;

    for (let r = 0; r < dateRowIdx; r++) {
      if (grid[r].some((v) => String(v || '').includes('팀일정'))) {
        for (const [ci, meta] of colMap.entries()) {
          if (meta.type !== 'day' || meta.isOverflow) continue;
          const ev = String(grid[r][ci] || '').trim();
          if (ev) teamEventsOut[meta.date] = ev;
        }
      }
    }

    const firstDateCol = Math.min(...Array.from(colMap.keys()));
    const catCol = Math.max(0, firstDateCol - 2);
    const projCol = Math.max(1, firstDateCol - 1);

    let currentAssignee = '';
    let inRequestSection = false;

    for (let r = dateRowIdx + 1; r < grid.length; r++) {
      const row = grid[r];
      const cVal = String(row[catCol] || '').trim();
      const pVal = String(row[projCol] || '').trim();

      if (/요청업무/.test(cVal) || /요청업무/.test(pVal)) {
        inRequestSection = true;
        continue;
      }
      if (inRequestSection) {
        if (!cVal && !pVal) continue;
        const mOwner = pVal.match(/[-–]\s*([가-힣]{2,4})\s*$/);
        const reqAssignee = mOwner ? resolveStaffRealName(mOwner[1]) : '';
        const cleanTitle = pVal.replace(/\n?\s*[-–]\s*[가-힣]{2,4}\s*$/, '').trim();
        requestsOut.push({
          id: `sync_req_${requestsOut.length + 1}`,
          category: cVal || '기타',
          part: 'design',
          title: cleanTitle || cVal,
          dueDate: '',
          assignee: reqAssignee,
          status: reqAssignee ? 'assigned' : 'open',
          requesterName: '시트 동기화',
          note: `${tab.name} 요청업무`,
        });
        continue;
      }

      if (!cVal && !pVal) continue;

      const hasAnyData = Array.from(colMap.keys()).some((ci) => String(row[ci] || '').trim().length > 0);
      if (cVal && !pVal && !hasAnyData && cVal.length <= 5 && !['기타', '회의일정', '팀운영'].includes(cVal)) {
        currentAssignee = resolveStaffRealName(cVal);
        continue;
      }
      if (!currentAssignee) continue;

      const category = pVal ? cVal : (cVal || '기타');
      const projTitle = pVal || cVal;
      const pKey = `${currentAssignee}__${category}__${projTitle}`;
      if (!projectMap.has(pKey)) {
        const cleanId = `sync_p_${projectMap.size + 1}_${tabYear}`;
        projectMap.set(pKey, {
          id: cleanId,
          assignee: currentAssignee,
          category,
          part: /영상|티저|릴스|편집|MV/i.test(projTitle) ? 'video' : 'design',
          title: projTitle,
          weeklyNotes: {},
          sortOrder: projectMap.size + 1,
        });
      }
      const projObj = projectMap.get(pKey);

      for (const [ci, meta] of colMap.entries()) {
        const rawTxt = String(row[ci] || '').trim();
        if (!rawTxt) continue;
        if (meta.type === 'note') {
          projObj.weeklyNotes[meta.weekKey] = rawTxt;
        } else if (meta.type === 'day' && !meta.isOverflow) {
          if (leaveRe.test(rawTxt) && rawTxt.length <= 28) {
            leavesOut[`${currentAssignee}__${meta.date}`] = rawTxt.replace(/\*/g, '').trim();
            continue;
          }
          const dueHit = rawTxt.match(/~?\s*(\d{1,2})\/(\d{1,2})/);
          let inferredDue = '';
          if (dueHit) {
            const dm = Number(dueHit[1]);
            const dd = Number(dueHit[2]);
            let dy = tabYear;
            if (tabMonth === 12 && dm === 1) dy = tabYear + 1;
            inferredDue = `${dy}-${String(dm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
          }
          tasksOut.push({
            id: `sync_t_${projObj.id}_${meta.date}`,
            projectId: projObj.id,
            assignee: currentAssignee,
            part: projObj.part,
            category: projObj.category,
            date: meta.date,
            dueDate: inferredDue,
            text: rawTxt,
            status: /완료|수령완료/.test(rawTxt) ? 'done' : /발주/.test(rawTxt) ? 'order' : /컨펌\s*대기|확인\s*필요/.test(rawTxt) ? 'confirm' : /수정\s*요청/.test(rawTxt) ? 'revision' : /공유/.test(rawTxt) ? 'shared' : 'working',
            tags: [],
            isDeadline: /최종\s*마감|발주|납품/.test(rawTxt),
          });
        }
      }
    }
  }

  for (const rtab of (payload.roadmapTabs || [])) {
    const yHit = String(rtab.name || '').match(/(20\d{2})/);
    const rmYear = yHit ? Number(yHit[1]) : 2027;
    const rows = [];
    const grid = rtab.values || [];
    let hdrRow = -1;
    const monthColMap = {};
    for (let r = 0; r < Math.min(5, grid.length); r++) {
      if (grid[r].some((v) => String(v || '').trim() === '1월')) {
        hdrRow = r;
        grid[r].forEach((v, c) => {
          const s = String(v || '').trim();
          const mNum = s.match(/^(\d{1,2})월$/);
          if (mNum && c > 0) {
            const num = Number(mNum[1]);
            if (num === 12 && c <= 2) return;
            monthColMap[`m${num}`] = c;
          } else if (s.includes('분기점')) {
            monthColMap.pivot = c;
          }
        });
        break;
      }
    }
    if (hdrRow !== -1) {
      let curOwner = '';
      for (let r = hdrRow + 1; r < grid.length; r++) {
        const first = String(grid[r][0] || '').trim();
        if (!first) continue;
        const hasMonthVal = Object.values(monthColMap).some((ci) => String(grid[r][ci] || '').trim().length > 0);
        if (!hasMonthVal && first.length <= 4) {
          curOwner = resolveStaffRealName(first);
          continue;
        }
        const cells = {};
        for (const [k, ci] of Object.entries(monthColMap)) {
          const val = String(grid[r][ci] || '').trim();
          if (val) cells[k] = val;
        }
        if (Object.keys(cells).length > 0) {
          rows.push({
            id: `rm_${rmYear}_${rows.length + 1}`,
            owner: curOwner || '크리에이티브',
            artist: first,
            cells,
          });
        }
      }
      if (rows.length > 0) roadmapByYearOut[rmYear] = { rows };
    }
  }

  const ops = [];
  for (const p of projectMap.values()) {
    const { id, ...rest } = p;
    ops.push({ col: 'creative_projects', id, data: { ...rest, createdAtMs: now, updatedAtMs: now } });
  }
  const existingTaskById = new Map((state.tasks || []).map((x) => [x.id, x]));
  const statusRank = { plan: 0, working: 1, shared: 2, confirm: 3, revision: 4, order: 5, done: 6 };
  for (const t of tasksOut) {
    const { id, ...rest } = t;
    const prev = existingTaskById.get(id);
    const preservedComments = Array.isArray(prev?.comments) ? prev.comments : [];
    const preservedTags = Array.isArray(prev?.tags) && prev.tags.length > 0 ? prev.tags : (rest.tags || []);
    const prevStatus = prev?.status || '';
    const nextStatus =
      prevStatus && (statusRank[prevStatus] ?? 0) > (statusRank[rest.status] ?? 0)
        ? prevStatus
        : rest.status;
    ops.push({
      col: 'creative_tasks',
      id,
      data: {
        ...rest,
        status: nextStatus,
        tags: preservedTags,
        comments: preservedComments,
        dueDate: prev?.dueDate || rest.dueDate || '',
        createdAtMs: prev?.createdAtMs || now,
        updatedAtMs: now,
      },
    });
  }
  for (const rq of requestsOut) {
    const { id, ...rest } = rq;
    ops.push({ col: 'creative_requests', id, data: { ...rest, createdAtMs: now, updatedAtMs: now } });
  }

  for (let i = 0; i < ops.length; i += 380) {
    const batch = writeBatch(db);
    ops.slice(i, i + 380).forEach((o) => batch.set(doc(db, o.col, o.id), o.data, { merge: true }));
    await batch.commit();
  }

  const metaBatch = writeBatch(db);
  metaBatch.set(doc(db, 'app_settings', 'creative_calendar_meta'), { teamEvents: teamEventsOut, leaves: leavesOut, updatedAtMs: now }, { merge: true });
  metaBatch.set(doc(db, 'app_settings', 'creative_roadmap'), { byYear: roadmapByYearOut, updatedAtMs: now }, { merge: true });
  metaBatch.set(doc(db, 'app_settings', 'creative_config'), { sheetSyncUrl: url, lastSyncedAtMs: now, updatedAtMs: now }, { merge: true });
  await metaBatch.commit();

  return {
    tabs: (payload.calendarTabs || []).length,
    projects: projectMap.size,
    tasks: tasksOut.length,
    requests: requestsOut.length,
  };
}
