// MPMG MUSIC Creative Calendar v1 — js/firebase-state.js
import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js';
import {
  getAuth,
  setPersistence,
  browserLocalPersistence,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
  sendPasswordResetEmail,
} from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js';
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  collection,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  onSnapshot,
  writeBatch,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js';

export {
  EmailAuthProvider,
  addDoc,
  browserLocalPersistence,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onAuthStateChanged,
  onSnapshot,
  orderBy,
  query,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  serverTimestamp,
  setDoc,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  updateDoc,
  updatePassword,
  where,
  writeBatch,
};

const firebaseConfig = {
  apiKey: 'AIzaSyBOBRw0tRD7ZCbknSailgFLLXEfdVXi3yw',
  authDomain: 'mpmusicmanagement-schedule.firebaseapp.com',
  projectId: 'mpmusicmanagement-schedule',
  storageBucket: 'mpmusicmanagement-schedule.firebasestorage.app',
  messagingSenderId: '396247659623',
  appId: '1:396247659623:web:2860485fba03146503d0c2',
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export let db;
try {
  db = initializeFirestore(app, {
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  });
} catch (_) {
  db = getFirestore(app);
}

export const APP_VERSION = document.documentElement.dataset.appVersion || '1';
export const COMPANY_EMAIL_DOMAIN = '@mpmg.co.kr';
export const MNG_TRANSIT_PROXY_URL = 'https://mpmg-transit.mpmgmng.workers.dev';
export const THEME_MODE_STORAGE_KEY = 'mpmg_theme_mode_v1';
export const THEME_SUN_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>';
export const THEME_MOON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

export const $ = (id) => document.getElementById(id);

export const TEAM_META = {
  management: { label: '매니지먼트', cls: 'team-management' },
  creative: { label: '크리에이티브', cls: 'team-creative' },
  marketing: { label: '마케팅', cls: 'team-marketing' },
  anr: { label: 'A&R', cls: 'team-anr' },
  none: { label: 'MPMG MUSIC', cls: 'team-mpmgmusic' },
};

// 기존 매니지먼트 앱 아티스트 컬러 + 크리에이티브 전용 구분 컬러

export const ROLE_LABELS = {
  admin: 'ADMIN (총괄)',
  subadmin: 'ADMIN (부관리자)',
  lead: 'LEADER',
  member: '팀원',
  viewer: '열람자',
  manager: 'LEADER',
};

export const SHORT_ROLE_LABELS = {
  admin: '총괄',
  subadmin: '부관리자',
  lead: 'LEADER',
  manager: 'LEADER',
  member: '팀원',
  viewer: '열람자',
};

export const CREATIVE_CATEGORIES = [
  '소란', '쏜애플', '터치드', '라쿠나', 'SURL', '유다빈밴드', '솔루션스',
  '컨파인드 화이트', '임지우', '이준형', 'KIK', 'OurR',
  'VISION', 'WEEK', '바이닐', '내한', '레코드라운지', '기타',
];

export const CATEGORY_THEMES = {
  소란: { accent: '#38bdf8', bg: '#f0f9ff', darkBg: '#0e2234' },
  라쿠나: { accent: '#818cf8', bg: '#eef2ff', darkBg: '#181c38' },
  이준형: { accent: '#60a5fa', bg: '#f3f8ff', darkBg: '#102138' },
  쏜애플: { accent: '#fda4af', darkAccent: '#fb7185', bg: '#fff5f7', darkBg: '#25171e' },
  터치드: { accent: '#dc2626', darkAccent: '#ef4444', bg: '#fee2e2', darkBg: '#461116' },
  SURL: { accent: '#34d399', bg: '#ecfdf5', darkBg: '#0d261f' },
  유다빈밴드: { accent: '#fb923c', bg: '#fff7f0', darkBg: '#2b1b11' },
  솔루션스: { accent: '#fbbf24', bg: '#fffbeb', darkBg: '#29210f' },
  '컨파인드 화이트': { accent: '#94a3b8', bg: '#f6f8fb', darkBg: '#182130' },
  임지우: { accent: '#c084fc', bg: '#faf5ff', darkBg: '#221633' },
  KIK: { accent: '#94a3b8', bg: '#f8fafc', darkBg: '#161f2e' },
  OurR: { accent: '#94a3b8', bg: '#f8fafc', darkBg: '#161f2e' },
  VISION: { accent: '#0ea5e9', bg: '#f0f9ff', darkBg: '#0f2438' },
  WEEK: { accent: '#29298c', darkAccent: '#818cf8', bg: '#ededf9', darkBg: '#1b1d3d' },
  바이닐: { accent: '#8b5cf6', bg: '#f5f3ff', darkBg: '#211838' },
  내한: { accent: '#ec4899', bg: '#fdf2f8', darkBg: '#301428' },
  레코드라운지: { accent: '#14b8a6', bg: '#f0fdfa', darkBg: '#0f2828' },
  기타: { accent: '#64748b', bg: '#f8fafc', darkBg: '#172033' },
};

export const TASK_STATUS_LIST = [
  { key: 'plan', label: '기획·서치', cls: 'st-plan' },
  { key: 'working', label: '작업중', cls: 'st-working' },
  { key: 'shared', label: '시안공유', cls: 'st-shared' },
  { key: 'confirm', label: '컨펌대기', cls: 'st-confirm' },
  { key: 'revision', label: '수정요청', cls: 'st-revision' },
  { key: 'order', label: '발주·납품', cls: 'st-order' },
  { key: 'done', label: '완료', cls: 'st-done' },
];

export const TASK_STATUS_MAP = Object.fromEntries(TASK_STATUS_LIST.map((s) => [s.key, s]));

export const CREATIVE_TAGS = [
  '시안', '발주', '현장제작물', 'MD', '바이닐', '촬영', '편집', '색보정·CG', '티저', '릴스', '최종마감',
];

export const QUICK_TASK_KEYWORDS = [
  { text: '시안 공유', status: 'shared' },
  { text: '디벨롭', status: 'working' },
  { text: '컨펌 대기', status: 'confirm' },
  { text: '발주', status: 'order' },
  { text: '현장제작물', status: 'working' },
  { text: '수정 반영', status: 'working' },
];

export const LEAVE_PRESETS = ['연차', '대체휴무', '오전반차', '오후반차', '오전반반차', '외근·촬영'];

const todayKstInit = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);

export const state = {
  authUser: null,
  impersonateEmail: '',
  staffList: [],
  staffLoaded: false,
  tasksLoaded: false,
  roadmapLoaded: false,
  creativeConfig: {
    members: {}, // { [emailLower]: { isDesign: bool, isVideo: bool, isCreativeLead: bool } }
    notice: '*공지사항* 업무 셀 클릭으로 즉시 추가 · 상태 배지 클릭으로 원클릭 전환',
    sheetSyncUrl: '',
    lastSyncedAtMs: 0,
  },
  projects: [],
  tasks: [],
  teamEvents: {}, // { [dateYmd]: string }
  leaves: {},     // { [`${memberName}__${dateYmd}`]: string }
  requests: [],
  roadmapByYear: {}, // { [year]: { rows: [...] } }
  notifications: [],
  releaseNotes: [],
  releaseLatestVer: '',

  // UI View State
  activeTab: 'timeline',
  rangeMode: '2w', // '1w' | '2w' | '1m'
  viewDensity: 'compact', // 'compact' | 'detail'
  mobileViewMode: 'day', // 'day' | 'project'
  anchorDate: todayKstInit,
  mobileSelectedDate: todayKstInit,
  roadmapYear: Number(todayKstInit.slice(0, 4)) + (todayKstInit.slice(5, 7) === '12' ? 1 : 0),
  partFilter: 'all', // 'all' | 'design' | 'video'
  myOnly: false,
  confirmOnly: false,
  deadlineOnly: false,
  searchQuery: '',
  reqFilter: 'open', // 'open' | 'assigned' | 'done'
  myTasksScope: 'all', // 'all' | 'mine' (팀장·관리자용 전체/내 작업 전환)
  myTasksPart: 'all', // 'all' | 'design' | 'video'
  myTasksMember: '', // '' | 특정 팀원 이름
  myTasksStatusFilter: 'all', // 'all' | 'confirm' | 'urgent'
  roadmapOwnerFilter: 'all',
  staffTeamFilter: 'all',
  staffSearch: '',

  // Accordion & Inline editing & DnD state
  memberExpandOverrides: {}, // { [`${partKey}__${memberName}`]: bool }
  inlineCellKey: '', // `${projectId}__${dateYmd}`
  inlineTaskId: '',
  dragTaskId: '',

  // Subscriptions
  unsubs: [],
  notifUnsub: null,
  taskUnsub: null,
  requestsUnsub: null,
  roadmapUnsub: null,
  subscribedRange: { start: '', end: '' },
};

export const appRuntime = {
  ignoringPopstateCount: 0,
  activeDialogResolver: null,
  activeDialogCancelVal: false,
  taskFormStatus: 'working',
  taskFormTags: [],
  editingCommentIdx: -1,
  projectPickerOwner: 'all',
  projectPickerQuery: '',
};
