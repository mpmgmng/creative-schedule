// MPMG MUSIC Creative Calendar v1 — js/data-sync.js
import {
  APP_VERSION,
  addDoc,
  collection,
  db,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  state,
  updateDoc,
  where,
  writeBatch,
} from './firebase-state.js?v=1';
import {
  getCreativeMembers,
  getEffectiveUser,
  getTodayKstStr,
  shiftDateStr,
  showToast,
} from './utils.js?v=1';
import { startCreativeNotifListener, stopCreativeNotifListener } from './notifications.js?v=1';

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
  const startStr = shiftDateStr(centerDate, -60);
  const endStr = shiftDateStr(centerDate, 100);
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
    }
    scheduleRender();
  });

  // 2) 크리에이티브 팀 파트 토글 & 공지 설정
  const unsubConfig = onSnapshot(doc(db, 'app_settings', 'creative_config'), (snap) => {
    const data = snap.exists() ? snap.data() : {};
    state.creativeConfig = {
      members: data.members && typeof data.members === 'object' ? data.members : {},
      notice: data.notice || '*공지사항* 업무 셀 클릭으로 즉시 추가 · 상태 배지 클릭으로 원클릭 전환',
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

  // 5) 요청업무 리스트
  const unsubRequests = onSnapshot(
    query(collection(db, 'creative_requests'), orderBy('createdAtMs', 'desc')),
    (snap) => {
      state.requests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      scheduleRender();
    }
  );

  // 6) 연간/반기 로드맵
  const unsubRoadmap = onSnapshot(doc(db, 'app_settings', 'creative_roadmap'), (snap) => {
    const data = snap.exists() ? snap.data() : {};
    state.roadmapByYear = data.byYear && typeof data.byYear === 'object' ? data.byYear : {};
    scheduleRender();
  });

  state.unsubs = [unsubStaff, unsubConfig, unsubProjects, unsubMeta, unsubRequests, unsubRoadmap];

  // 7) 5개월 슬라이딩 창 작업 목록 구독
  subscribeCreativeTasksWindow(state.anchorDate || getTodayKstStr());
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
  state.subscribedRange = { start: '', end: '' };
  state.staffLoaded = false;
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

// 시트 양식 기본 예시 데이터 1클릭 시드 (테스트 및 빠른 온보딩용)
export async function seedCreativeSheetSample() {
  const members = getCreativeMembers();
  const m1 = members[0]?.name || '윤주';
  const m2 = members[1]?.name || m1;
  const m3 = members[2]?.name || m1;
  const today = getTodayKstStr();
  const d1 = shiftDateStr(today, 1);
  const d2 = shiftDateStr(today, 2);
  const d3 = shiftDateStr(today, 3);
  const now = Date.now();
  const batch = writeBatch(db);

  const sampleProjects = [
    { id: 'seed_p1', assignee: m1, category: '솔루션스', part: 'design', title: "콘서트 'Hyperscope'", weeklyNotes: { [shiftDateStr(today, -(new Date(`${today}T00:00:00+09:00`).getDay() === 0 ? 6 : new Date(`${today}T00:00:00+09:00`).getDay() - 1))]: '- MD 티셔츠 (~월말)\n- 현장제작물 (LED 백릿, 현수막, POP)' }, sortOrder: 1 },
    { id: 'seed_p2', assignee: m1, category: '라쿠나', part: 'design', title: "콘서트 'dream: anemoia'", weeklyNotes: {}, sortOrder: 2 },
    { id: 'seed_p3', assignee: m2, category: '터치드', part: 'design', title: 'HIGHLIGHT V', weeklyNotes: {}, sortOrder: 3 },
    { id: 'seed_p4', assignee: m2, category: '소란', part: 'video', title: 'SSCC2027 티저·현장 영상', weeklyNotes: {}, sortOrder: 4 },
    { id: 'seed_p5', assignee: m3, category: '쏜애플', part: 'design', title: "콘서트 '디오라마'", weeklyNotes: {}, sortOrder: 5 },
  ];

  for (const p of sampleProjects) {
    const { id, ...rest } = p;
    batch.set(doc(db, 'creative_projects', id), { ...rest, createdAtMs: now, updatedAtMs: now });
  }

  const sampleTasks = [
    { id: 'seed_t1', projectId: 'seed_p1', assignee: m1, part: 'design', category: '솔루션스', date: today, dueDate: d2, text: 'MD 티셔츠 디자인 2차 시안 공유', status: 'shared', tags: ['MD', '시안'], isDeadline: false },
    { id: 'seed_t2', projectId: 'seed_p2', assignee: m1, part: 'design', category: '라쿠나', date: d1, dueDate: d1, text: '포스터 최종 마감 및 발주', status: 'confirm', tags: ['발주', '최종마감'], isDeadline: true },
    { id: 'seed_t3', projectId: 'seed_p3', assignee: m2, part: 'design', category: '터치드', date: today, dueDate: d3, text: '핀버튼 · 현장제작물 디자인', status: 'working', tags: ['현장제작물'], isDeadline: false },
    { id: 'seed_t4', projectId: 'seed_p4', assignee: m2, part: 'video', category: '소란', date: d2, dueDate: d2, text: '티저 1차 컷편집 · 색보정 공유', status: 'working', tags: ['편집', '티저'], isDeadline: true },
    { id: 'seed_t5', projectId: 'seed_p5', assignee: m3, part: 'design', category: '쏜애플', date: today, dueDate: d1, text: '포토매틱 프레임 · 스티커 2종 발주', status: 'order', tags: ['발주'], isDeadline: true },
  ];

  for (const t of sampleTasks) {
    const { id, ...rest } = t;
    batch.set(doc(db, 'creative_tasks', id), { ...rest, comments: [], createdAtMs: now, updatedAtMs: now });
  }

  batch.set(
    doc(db, 'app_settings', 'creative_calendar_meta'),
    {
      teamEvents: {
        ...(state.teamEvents || {}),
        [today]: '16:00 크리에이티브팀 주간 회의',
        [d2]: '15:00 MPMG WEEK 2027 회의',
      },
      leaves: state.leaves || {},
      updatedAtMs: now,
    },
    { merge: true }
  );

  await batch.commit();
}
