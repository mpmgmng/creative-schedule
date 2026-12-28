// MPMG MUSIC Creative Calendar v1 — js/utils.js
import {
  $,
  CATEGORY_THEMES,
  COMPANY_EMAIL_DOMAIN,
  TASK_STATUS_LIST,
  TASK_STATUS_MAP,
  THEME_MODE_STORAGE_KEY,
  THEME_MOON_SVG,
  THEME_SUN_SVG,
  state,
} from './firebase-state.js?v=12';

export function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getTodayKstStr() {
  return new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function shiftDateStr(dateStr, deltaDays) {
  const d = new Date(`${dateStr}T00:00:00+09:00`);
  d.setDate(d.getDate() + deltaDays);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function getMondayOfWeek(dateStr) {
  const d = new Date(`${dateStr}T00:00:00+09:00`);
  const dow = d.getDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  return shiftDateStr(dateStr, diff);
}

export function getWeekDates(dateStr) {
  const mon = getMondayOfWeek(dateStr);
  return Array.from({ length: 7 }, (_, i) => shiftDateStr(mon, i));
}

export function getDdayDiff(dateStr) {
  if (!dateStr) return null;
  const today = new Date(`${getTodayKstStr()}T00:00:00+09:00`);
  const target = new Date(`${dateStr}T00:00:00+09:00`);
  return Math.round((target - today) / 86400000);
}

export function formatShortDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(`${dateStr}T00:00:00+09:00`);
  const dows = ['일', '월', '화', '수', '목', '금', '토'];
  return `${Number(dateStr.slice(5, 7))}.${pad2(Number(dateStr.slice(8, 10)))} (${dows[d.getDay()]})`;
}

export function formatShortDateDot(dateStr) {
  return formatShortDate(dateStr);
}

export function formatDateRangeDot(startStr, endStr) {
  if (!startStr || !endStr) return '';
  const [, sm, sd] = startStr.split('-');
  const [, em, ed] = endStr.split('-');
  return `${Number(sm)}.${pad2(Number(sd))} ~ ${Number(em)}.${pad2(Number(ed))}`;
}

export function formatShortTimestamp(ms) {
  const n = Number(ms || 0);
  if (!n) return '';
  const d = new Date(n + 9 * 60 * 60 * 1000);
  const mm = pad2(d.getUTCMonth() + 1);
  const dd = pad2(d.getUTCDate());
  const hh = pad2(d.getUTCHours());
  const mi = pad2(d.getUTCMinutes());
  return `${mm}.${dd} ${hh}:${mi}`;
}

export function safeDocId(email) {
  return String(email || '').trim().toLowerCase().replace(/[^a-z0-9@._-]/g, '_');
}

export function normalizeLoginEmail(raw) {
  const val = String(raw || '').trim().replace(/\s+/g, '');
  if (!val) return '';
  return (val.includes('@') ? val : `${val}${COMPANY_EMAIL_DOMAIN}`).toLowerCase();
}

export function isDarkThemeActive() {
  return document.documentElement.dataset.theme === 'dark';
}

export function getStoredThemeMode() {
  try {
    const v = localStorage.getItem(THEME_MODE_STORAGE_KEY) || 'system';
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
  } catch (_) {
    return 'system';
  }
}

export function resolveEffectiveTheme(mode) {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  const prefersDark = Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
  return prefersDark ? 'dark' : 'light';
}

export function repaintLoginInputs() {
  try {
    const targets = [$('loginIdWrap'), $('loginPwWrap'), $('loginEmail'), $('loginPassword')].filter(Boolean);
    targets.forEach((el) => {
      const prev = el.style.display;
      el.style.display = 'none';
      void el.offsetHeight;
      el.style.display = prev;
    });
  } catch (_) {}
}

export function applyThemeMode(mode, { persist = true } = {}) {
  const safeMode = mode === 'light' || mode === 'dark' || mode === 'system' ? mode : 'system';
  const resolved = resolveEffectiveTheme(safeMode);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = safeMode;
  const meta = $('metaThemeColor');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0b1120' : '#29298c');
  if (persist) {
    try { localStorage.setItem(THEME_MODE_STORAGE_KEY, safeMode); } catch (_) {}
  }
  const icon = resolved === 'dark' ? THEME_SUN_SVG : THEME_MOON_SVG;
  const tip = resolved === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환';
  for (const id of ['btnThemeToggle', 'btnAuthThemeToggle']) {
    const btn = $(id);
    if (btn) {
      btn.innerHTML = icon;
      btn.title = tip;
      btn.setAttribute('aria-label', tip);
    }
  }
  document.querySelectorAll('[data-theme-mode-opt]').forEach((el) => {
    el.classList.toggle('active', el.dataset.themeModeOpt === safeMode);
  });
  repaintLoginInputs();
  return resolved;
}

export function getCategoryTheme(category) {
  const base = CATEGORY_THEMES[category] || CATEGORY_THEMES['기타'];
  const dark = isDarkThemeActive();
  return {
    accent: dark ? (base.darkAccent || base.accent) : base.accent,
    bg: dark ? base.darkBg : base.bg,
  };
}

// =========================================================
// 권한 & 크리에이티브 파트 토글 판별 (스타일리스트 토글 방식 계승)
// =========================================================
export function getMemberCreativeFlags(staff) {
  if (!staff) return { isDesign: false, isVideo: false, isCreativeLead: false };
  const email = String(staff.email || '').trim().toLowerCase();
  const cfg = state.creativeConfig?.members?.[email];
  if (cfg && typeof cfg === 'object') {
    return {
      isDesign: Boolean(cfg.isDesign),
      isVideo: Boolean(cfg.isVideo),
      isCreativeLead: Boolean(cfg.isCreativeLead),
    };
  }
  // 초기 설정 전 기본값: 기존 staff의 team === 'creative' 인원은 자동 디자인 ON, 팀장은 크리에이티브 팀장 ON
  const isCreativeTeam = String(staff.team || '').toLowerCase() === 'creative';
  const isLead = staff.role === 'lead' || staff.role === 'manager';
  return {
    isDesign: isCreativeTeam,
    isVideo: false,
    isCreativeLead: isCreativeTeam && isLead,
  };
}

export function getRealStaffProfile() {
  if (!state.authUser?.email) return null;
  const email = state.authUser.email.toLowerCase();
  const found = state.staffList.find((s) => String(s.email || '').toLowerCase() === email);
  if (found) return found;
  return {
    name: email.split('@')[0],
    email,
    team: 'none',
    role: 'viewer',
  };
}

export function getEffectiveUser() {
  const real = getRealStaffProfile();
  if (!real) return null;
  if (isAdminRole(real.role) && state.impersonateEmail) {
    const target = state.staffList.find((s) => String(s.email || '').toLowerCase() === state.impersonateEmail.toLowerCase());
    if (target) return target;
  }
  return real;
}

export function isAdminRole(role) {
  return role === 'admin' || role === 'subadmin';
}

export function getUserCreativeRole(user) {
  if (!user) return 'requester';
  if (user.role === 'admin') return 'admin';
  const flags = getMemberCreativeFlags(user);
  if (flags.isCreativeLead) return 'creative_lead';
  if (flags.isDesign || flags.isVideo) return 'creator';
  return 'requester';
}

export function canConfirmCreativeTask(user) {
  if (!user) return false;
  if (isAdminRole(user.role)) return true;
  return getMemberCreativeFlags(user).isCreativeLead;
}

export function canEditCreativeBoard(user) {
  if (!user) return false;
  if (isAdminRole(user.role)) return true;
  const flags = getMemberCreativeFlags(user);
  return flags.isDesign || flags.isVideo || flags.isCreativeLead;
}

export function canAccessCreativeWorkTabs(user) {
  // 내 작업·마감 및 요청업무 탭: 디자이너·영상 담당자, 크리에이티브 LEADER, 총괄/부관리자만 접근 (타팀 및 타팀 팀장 제외)
  return canEditCreativeBoard(user);
}

export function canViewAllCreativeTeamTasks(user) {
  // 팀원 전체 작업 모아보기: 크리에이티브 LEADER 및 관리자(총괄·부관리자) 전원
  return canConfirmCreativeTask(user);
}

export function canManageCreativeTeam(user) {
  if (!user) return false;
  return canConfirmCreativeTask(user);
}

export function getTeamSettingsManageScope(user) {
  if (!user) return { canDesign: false, canVideo: false, canLead: false, label: '' };
  if (user.role === 'admin') {
    return { canDesign: true, canVideo: true, canLead: true, label: '디자인 · 영상 · LEADER 설정' };
  }
  if (user.role === 'subadmin') {
    return { canDesign: true, canVideo: true, canLead: false, label: '디자인 · 영상 설정' };
  }
  const flags = getMemberCreativeFlags(user);
  if (!flags.isCreativeLead) {
    return { canDesign: false, canVideo: false, canLead: false, label: '' };
  }
  const canDesign = Boolean(flags.isDesign || !flags.isVideo);
  const canVideo = Boolean(flags.isVideo);
  if (canDesign && canVideo) {
    return { canDesign: true, canVideo: true, canLead: false, label: '디자인 · 영상 설정' };
  }
  if (canVideo) {
    return { canDesign: false, canVideo: true, canLead: false, label: '영상 파트 전용 설정' };
  }
  return { canDesign: true, canVideo: false, canLead: false, label: '디자인 파트 전용 설정' };
}

export function getCreativeMembers() {
  const active = (state.staffList || []).filter((s) => s && s.active !== false && s.role !== 'admin');
  return active
    .map((s) => ({ ...s, flags: getMemberCreativeFlags(s) }))
    .filter((s) => s.flags.isDesign || s.flags.isVideo)
    .sort((a, b) => {
      if (a.flags.isCreativeLead !== b.flags.isCreativeLead) return a.flags.isCreativeLead ? -1 : 1;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });
}

// =========================================================
// 타임라인 칼럼 빌더 (시트 양식: MON~FRI + [비고] + SAT~SUN)
// =========================================================
export function buildTimelineColumns(anchorDate, rangeMode) {
  const dowsEn = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  let startDate;
  let totalDays;

  if (rangeMode === '1w') {
    startDate = getMondayOfWeek(anchorDate);
    totalDays = 7;
  } else if (rangeMode === '2w') {
    startDate = getMondayOfWeek(anchorDate);
    totalDays = 14;
  } else {
    // 월간: 해당 월 1일이 속한 주 월요일 ~ 말일이 속한 주 일요일 (시트 월간 연속 뷰)
    const y = Number(anchorDate.slice(0, 4));
    const m = Number(anchorDate.slice(5, 7));
    const firstDay = `${y}-${pad2(m)}-01`;
    const lastDayNum = new Date(y, m, 0).getDate();
    const lastDay = `${y}-${pad2(m)}-${pad2(lastDayNum)}`;
    startDate = getMondayOfWeek(firstDay);
    const endMon = getMondayOfWeek(lastDay);
    const endSun = shiftDateStr(endMon, 6);
    const d1 = new Date(`${startDate}T00:00:00+09:00`);
    const d2 = new Date(`${endSun}T00:00:00+09:00`);
    totalDays = Math.round((d2 - d1) / 86400000) + 1;
  }

  const cols = [];
  const dates = [];
  for (let i = 0; i < totalDays; i++) {
    const ds = shiftDateStr(startDate, i);
    dates.push(ds);
    const d = new Date(`${ds}T00:00:00+09:00`);
    const dow = d.getDay();
    const weekKey = getMondayOfWeek(ds);
    cols.push({
      type: 'day',
      date: ds,
      weekKey,
      dow,
      dowLabel: dowsEn[dow],
      dayNum: Number(ds.slice(8, 10)),
      monthNum: Number(ds.slice(5, 7)),
      isSat: dow === 6,
      isSun: dow === 0,
      isWeekend: dow === 0 || dow === 6,
    });
    // 매주 금요일(dow === 5) 바로 다음에 주간 '비고' 열 삽입 (시트 양식 그대로!)
    if (dow === 5) {
      cols.push({
        type: 'note',
        weekKey,
        label: '비고',
      });
    }
  }
  return { cols, dates, startDate: dates[0], endDate: dates[dates.length - 1] };
}

export function getNextTaskStatus(currentKey) {
  const idx = TASK_STATUS_LIST.findIndex((s) => s.key === currentKey);
  const nextIdx = idx === -1 ? 1 : (idx + 1) % TASK_STATUS_LIST.length;
  return TASK_STATUS_LIST[nextIdx].key;
}

export function getStatusMeta(key) {
  return TASK_STATUS_MAP[key] || TASK_STATUS_MAP.working;
}

export function getMainScrollEl() {
  return document.querySelector('#appScreen .main') || document.querySelector('.main');
}

export function scrollMainToTop(behavior = 'smooth') {
  const el = getMainScrollEl();
  if (el) {
    try { el.scrollTo({ top: 0, behavior }); } catch (_) { el.scrollTop = 0; }
  }
}

let toastTimer = 0;
export function showToast(msg, tone = 'default', durationMs = 2600) {
  const el = $('toastBanner');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('is-warn', 'is-danger', 'show');
  if (tone === 'warn') el.classList.add('is-warn');
  if (tone === 'danger') el.classList.add('is-danger');
  void el.offsetHeight;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), durationMs);
}

export async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
