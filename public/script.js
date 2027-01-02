(() => {
  'use strict';

  const VIEW_META = {
    dashboard: { title: 'Tổng quan', subtitle: 'Việc hôm nay, tiến độ và thời gian đã ghi' },
    tasks: { title: 'Công việc', subtitle: 'Danh sách công việc, lọc và công việc con' },
    calendar: { title: 'Lịch', subtitle: 'Xem theo tháng hoặc tuần, bấm ngày để thêm việc' },
    timer: { title: 'Pomodoro', subtitle: 'Đếm giờ tập trung và ghi thời gian làm việc' },
    statistics: { title: 'Thống kê', subtitle: 'Tổng hợp 7 ngày gần nhất' },
    reports: { title: 'Báo cáo', subtitle: 'Lọc theo ngày, xuất CSV hoặc in PDF' },
    notifications: { title: 'Thông báo', subtitle: 'Nhắc hạn, giao việc và hoàn thành Pomodoro' },
    users: { title: 'Thành viên', subtitle: 'Tài khoản, vai trò và trạng thái truy cập' },
    profile: { title: 'Hồ sơ', subtitle: 'Thông tin tài khoản và mật khẩu' },
    settings: { title: 'Cài đặt', subtitle: 'Nhắc việc, Pomodoro và giao diện' }
  };

  const STATUS_LABELS = {
    pending: 'Chờ xử lý',
    doing: 'Đang làm',
    done: 'Hoàn thành'
  };

  const PRIORITY_LABELS = {
    high: 'Cao',
    medium: 'Trung bình',
    low: 'Thấp'
  };

  const RING_CIRCUMFERENCE = 2 * Math.PI * 96; // 603.1857

  const state = {
    user: null,
    settings: {
      reminder_enabled: true,
      reminder_minutes: 5,
      popup_enabled: true,
      pomodoro_work: 25,
      pomodoro_short_break: 5,
      pomodoro_long_break: 15,
      pomodoro_auto_switch: true,
      pomodoro_sound: true
    },
    currentView: 'dashboard',
    tasks: [],
    allTasksForSelect: [],
    categories: [],
    assignees: [],
    dashboardData: null,
    notifications: [],
    unreadCount: 0,
    notifFilter: 'all',
    lastReportData: null,
    modalSubtasks: [],
    editingTaskReadOnly: false,
    pendingImportData: null,
    pendingDayDate: null,
    confirmCallback: null,
    lastFocusedEl: null,
    calMode: 'month',
    calRefDate: new Date(),
    notifPollTimer: null,
    pomo: {
      phase: 'work', // work | short | long
      status: 'idle', // idle | running | paused
      remainingSeconds: 25 * 60,
      totalSeconds: 25 * 60,
      endTimeMs: null,
      sessionKey: null,
      workSessionsDoneInCycle: 0,
      intervalId: null
    },
    tracker: {
      status: 'idle', // idle | running | paused
      elapsedSeconds: 0,
      accumulatedSeconds: 0,
      startedAtMs: null,
      sessionKey: null,
      type: 'work',
      intervalId: null
    }
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  function getTodayStr(dateObj = new Date()) {
    return `${dateObj.getFullYear()}-${pad(dateObj.getMonth() + 1)}-${pad(dateObj.getDate())}`;
  }

  function getCurrentTimeStr(dateObj = new Date()) {
    return `${pad(dateObj.getHours())}:${pad(dateObj.getMinutes())}`;
  }

  function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }

  function formatMmSs(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${pad(mins)}:${pad(secs)}`;
  }

  function formatDateVi(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr || '--';
    const [y, m, d] = dateStr.split('-');
    return `${d}/${m}/${y}`;
  }

  function showToast(message, type = 'success') {
    const container = $('toastContainer');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const icon = type === 'error'
      ? 'fa-circle-exclamation'
      : type === 'warning'
        ? 'fa-triangle-exclamation'
        : 'fa-circle-check';
    toast.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i><span>${escapeHtml(message)}</span>`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.25s ease';
      setTimeout(() => toast.remove(), 260);
    }, 3200);
  }

  async function api(url, options = {}) {
    const config = {
      method: options.method || 'GET',
      credentials: 'same-origin',
      headers: { ...(options.headers || {}) }
    };
    if (options.body !== undefined) {
      config.headers['Content-Type'] = 'application/json';
      config.body = JSON.stringify(options.body);
    }

    const res = await fetch(url, config);
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();

    if (!res.ok) {
      if (res.status === 401 && !url.startsWith('/api/auth/login') && !url.startsWith('/api/auth/register') && !url.startsWith('/api/auth/me')) {
        handleUnauthorized();
      }
      const errMsg = (data && typeof data === 'object' && data.error) ? data.error : 'Có lỗi xảy ra, vui lòng thử lại.';
      throw new Error(errMsg);
    }
    return data;
  }

  function generateSessionKey(prefix) {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return `${prefix}_${window.crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function getTimerStorageKey() {
    return state.user ? `timeflow_timers_${state.user.id}` : null;
  }

  function persistTimerState() {
    const key = getTimerStorageKey();
    if (!key) return;
    try {
      const payload = {
        pomo: {
          phase: state.pomo.phase,
          status: state.pomo.status,
          remainingSeconds: state.pomo.remainingSeconds,
          totalSeconds: state.pomo.totalSeconds,
          endTimeMs: state.pomo.endTimeMs,
          sessionKey: state.pomo.sessionKey,
          workSessionsDoneInCycle: state.pomo.workSessionsDoneInCycle,
          taskId: $('pomodoroTaskSelect')?.value || ''
        },
        tracker: {
          status: state.tracker.status,
          elapsedSeconds: state.tracker.elapsedSeconds,
          accumulatedSeconds: state.tracker.accumulatedSeconds,
          startedAtMs: state.tracker.startedAtMs,
          sessionKey: state.tracker.sessionKey,
          type: state.tracker.type,
          taskId: $('trackerTaskSelect')?.value || ''
        }
      };
      localStorage.setItem(key, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }

  function applyTimerSnapshot(saved) {
    if (!saved || typeof saved !== 'object') return false;

    if (saved.pomo) {
      const p = saved.pomo;
      if (state.pomo.intervalId) {
        clearInterval(state.pomo.intervalId);
        state.pomo.intervalId = null;
      }
      state.pomo.phase = ['work', 'short', 'long'].includes(p.phase) ? p.phase : 'work';
      state.pomo.totalSeconds = Number(p.totalSeconds) || getPhaseDurationSeconds(state.pomo.phase);
      state.pomo.sessionKey = p.sessionKey || null;
      state.pomo.workSessionsDoneInCycle = Number(p.workSessionsDoneInCycle) || 0;
      if ($('pomodoroTaskSelect') && p.taskId !== undefined) {
        $('pomodoroTaskSelect').value = String(p.taskId || '');
      }

      if (p.status === 'running' && p.endTimeMs) {
        state.pomo.endTimeMs = Number(p.endTimeMs);
        state.pomo.remainingSeconds = Math.max(0, Math.ceil((state.pomo.endTimeMs - Date.now()) / 1000));
        state.pomo.status = 'running';
        if (state.pomo.remainingSeconds > 0) {
          startPomodoroInterval();
        }
      } else if (p.status === 'paused') {
        state.pomo.status = 'paused';
        state.pomo.endTimeMs = null;
        state.pomo.remainingSeconds = Math.max(0, Number(p.remainingSeconds) || state.pomo.totalSeconds);
      } else {
        state.pomo.status = 'idle';
        state.pomo.endTimeMs = null;
        state.pomo.remainingSeconds = getPhaseDurationSeconds(state.pomo.phase);
      }
      updatePomodoroUI();
    }

    if (saved.tracker) {
      const t = saved.tracker;
      if (state.tracker.intervalId) {
        clearInterval(state.tracker.intervalId);
        state.tracker.intervalId = null;
      }
      state.tracker.type = t.type === 'break' ? 'break' : 'work';
      state.tracker.sessionKey = t.sessionKey || null;
      if ($('trackerModeSelect')) $('trackerModeSelect').value = state.tracker.type;
      if ($('trackerTaskSelect') && t.taskId !== undefined) {
        $('trackerTaskSelect').value = String(t.taskId || '');
      }

      if (t.status === 'running' && t.startedAtMs) {
        state.tracker.startedAtMs = Number(t.startedAtMs);
        state.tracker.accumulatedSeconds = Math.max(0, Number(t.accumulatedSeconds) || 0);
        state.tracker.elapsedSeconds = state.tracker.accumulatedSeconds + Math.max(0, Math.floor((Date.now() - state.tracker.startedAtMs) / 1000));
        state.tracker.status = 'running';
        startTrackerInterval();
      } else if (t.status === 'paused') {
        state.tracker.status = 'paused';
        state.tracker.startedAtMs = null;
        state.tracker.accumulatedSeconds = Math.max(0, Number(t.accumulatedSeconds) || Number(t.elapsedSeconds) || 0);
        state.tracker.elapsedSeconds = state.tracker.accumulatedSeconds;
      } else {
        state.tracker.status = 'idle';
        state.tracker.startedAtMs = null;
        state.tracker.accumulatedSeconds = 0;
        state.tracker.elapsedSeconds = 0;
      }
      updateTrackerUI();
    }
    return true;
  }

  function restoreTimerState() {
    const key = getTimerStorageKey();
    if (!key) return false;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return false;
      const saved = JSON.parse(raw);
      applyTimerSnapshot(saved);
      if (state.pomo.status === 'running' && state.pomo.remainingSeconds <= 0) {
        finishPomodoroPhase();
      }
      return true;
    } catch {
      return false;
    }
  }

  function resetAllUserState() {
    // B4: Clear timers & cached data so nothing leaks between accounts on the same tab
    state.pomo.phase = 'work';
    state.pomo.status = 'idle';
    state.pomo.endTimeMs = null;
    state.pomo.sessionKey = null;
    state.pomo.workSessionsDoneInCycle = 0;
    state.pomo.totalSeconds = getPhaseDurationSeconds('work');
    state.pomo.remainingSeconds = state.pomo.totalSeconds;

    state.tracker.status = 'idle';
    state.tracker.elapsedSeconds = 0;
    state.tracker.accumulatedSeconds = 0;
    state.tracker.startedAtMs = null;
    state.tracker.sessionKey = null;
    state.tracker.type = 'work';

    state.tasks = [];
    state.allTasksForSelect = [];
    state.categories = [];
    state.assignees = [];
    state.dashboardData = null;
    state.notifications = [];
    state.unreadCount = 0;
    state.lastReportData = null;
    state.adminUsersCache = [];

    if ($('pomodoroTaskSelect')) $('pomodoroTaskSelect').innerHTML = '<option value="">-- Không gắn công việc --</option>';
    if ($('trackerTaskSelect')) $('trackerTaskSelect').innerHTML = '<option value="">-- Không gắn công việc --</option>';
    if ($('trackerModeSelect')) $('trackerModeSelect').value = 'work';
    if ($('taskList')) $('taskList').innerHTML = '';
    if ($('searchInput')) $('searchInput').value = '';
    updatePomodoroUI();
    updateTrackerUI();
    renderNotificationBadges();
  }

  function handleUnauthorized() {
    stopAllTimers();
    state.user = null;
    resetAllUserState();
    $('appShell').classList.add('hidden');
    $('authView').classList.remove('hidden');
  }

  function stopAllTimers() {
    if (state.pomo.intervalId) {
      clearInterval(state.pomo.intervalId);
      state.pomo.intervalId = null;
    }
    if (state.tracker.intervalId) {
      clearInterval(state.tracker.intervalId);
      state.tracker.intervalId = null;
    }
    if (state.notifPollTimer) {
      clearInterval(state.notifPollTimer);
      state.notifPollTimer = null;
    }
  }

  /* =========================
     Theme & Sidebar Prefs
     ========================= */
  function applyTheme(isDark) {
    document.body.classList.toggle('dark', isDark);
    localStorage.setItem('timeflow_theme', isDark ? 'dark' : 'light');
    const toggleBtn = $('themeToggle');
    if (toggleBtn) {
      toggleBtn.innerHTML = isDark
        ? '<i class="fa-solid fa-sun" aria-hidden="true"></i><span>Chế độ sáng</span>'
        : '<i class="fa-solid fa-moon" aria-hidden="true"></i><span>Chế độ tối</span>';
    }
    const settingToggle = $('settingDarkMode');
    if (settingToggle) settingToggle.checked = isDark;
    if (state.dashboardData && state.currentView === 'statistics') {
      renderStatisticsCharts();
    }
  }

  function applySidebarCollapsed(collapsed) {
    $('sidebar').classList.toggle('collapsed', collapsed);
    $('sidebarCollapse').setAttribute('aria-expanded', String(!collapsed));
    localStorage.setItem('timeflow_sidebar_collapsed', collapsed ? '1' : '0');
    const settingToggle = $('settingSidebarCollapsed');
    if (settingToggle) settingToggle.checked = collapsed;
  }

  function closeMobileSidebar() {
    $('sidebar').classList.remove('mobile-open');
    $('sidebarBackdrop').classList.add('hidden');
    $('menuToggle').setAttribute('aria-expanded', 'false');
  }

  /* =========================
     Modals & Confirm Dialog
     ========================= */
  function getFocusableElements(container) {
    return Array.from(
      container.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')
    ).filter((el) => el.offsetParent !== null);
  }

  function openModal(id) {
    const modal = $(id);
    if (!modal) return;
    if (!document.querySelector('.modal-overlay:not(.hidden)')) {
      state.lastFocusedEl = document.activeElement;
    }
    modal.classList.remove('hidden');
    requestAnimationFrame(() => {
      const focusables = getFocusableElements(modal);
      if (focusables.length) focusables[0].focus();
    });
  }

  function closeModal(id) {
    const modal = $(id);
    if (!modal) return;
    modal.classList.add('hidden');
    if (!document.querySelector('.modal-overlay:not(.hidden)') && state.lastFocusedEl && typeof state.lastFocusedEl.focus === 'function') {
      state.lastFocusedEl.focus();
      state.lastFocusedEl = null;
    }
  }

  function showConfirm(title, message, onConfirm) {
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;
    state.confirmCallback = onConfirm;
    openModal('confirmModal');
  }

  /* =========================
     Auth & User Session
     ========================= */
  function renderUserChrome() {
    if (!state.user) return;
    const isAdmin = state.user.role === 'admin';
    const initial = (state.user.name || 'U').trim().charAt(0).toUpperCase();

    $('userAvatar').textContent = initial;
    $('userName').textContent = state.user.name;
    $('userEmail').textContent = state.user.email;
    $('sidebarRoleLabel').textContent = isAdmin ? 'Quản trị nhóm' : 'Cá nhân';

    $('profileAvatar').textContent = initial;
    $('profileDisplayName').textContent = state.user.name;
    $('profileDisplayEmail').textContent = state.user.email;
    $('profileRoleBadge').textContent = isAdmin ? 'Admin' : 'User';
    $('profileNameInput').value = state.user.name;
    $('profileEmailInput').value = state.user.email;

    document.querySelectorAll('.admin-only').forEach((el) => {
      el.classList.toggle('hidden', !isAdmin);
    });
    $('dashboardScopeLabel').textContent = isAdmin ? 'Hôm nay của nhóm' : 'Hôm nay của bạn';
  }

  async function initSession() {
    try {
      const data = await api('/api/auth/me');
      state.user = data.user;
      state.settings = data.settings;
      await enterApp();
    } catch {
      $('authView').classList.remove('hidden');
      $('appShell').classList.add('hidden');
    }
  }

  async function enterApp() {
    $('authView').classList.add('hidden');
    $('appShell').classList.remove('hidden');
    renderUserChrome();
    applySettingsToUI();
    stopAllTimers();
    resetAllUserState();

    await Promise.all([
      loadAssignees(),
      loadCategories(),
      loadAllTasksForSelect(),
      loadDashboard(),
      loadNotifications(false)
    ]);

    if (!restoreTimerState()) {
      resetPomodoroToPhase('work', false);
      updateTrackerUI();
    }

    const hashView = window.location.hash.replace('#', '').trim();
    const initialView = VIEW_META[hashView] && (hashView !== 'users' || state.user.role === 'admin')
      ? hashView
      : 'dashboard';
    navigateTo(initialView);

    if (state.notifPollTimer) clearInterval(state.notifPollTimer);
    state.notifPollTimer = setInterval(() => loadNotifications(true), 60000);
  }

  /* =========================
     Navigation (SPA)
     ========================= */
  function navigateTo(viewName) {
    if (!VIEW_META[viewName]) viewName = 'dashboard';
    if (viewName === 'users' && state.user?.role !== 'admin') {
      viewName = 'dashboard';
    }
    state.currentView = viewName;
    if (window.location.hash !== `#${viewName}`) {
      history.replaceState(null, '', `#${viewName}`);
    }

    document.querySelectorAll('.nav-link').forEach((link) => {
      const isActive = link.dataset.view === viewName;
      link.classList.toggle('active', isActive);
      if (isActive) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    document.querySelectorAll('.view').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.viewPanel === viewName);
    });

    $('pageTitle').textContent = VIEW_META[viewName].title;
    $('pageSubtitle').textContent = VIEW_META[viewName].subtitle;
    closeMobileSidebar();

    if (viewName === 'dashboard') {
      loadDashboard();
    } else if (viewName === 'tasks') {
      loadTasks();
    } else if (viewName === 'calendar') {
      loadAllTasksForSelect().then(renderCalendar);
    } else if (viewName === 'timer') {
      loadAllTasksForSelect().then(populateTaskSelects);
      loadRecentLogs();
      loadDashboard();
    } else if (viewName === 'statistics') {
      loadDashboard().then(renderStatisticsCharts);
    } else if (viewName === 'reports') {
      loadReports();
    } else if (viewName === 'notifications') {
      loadNotifications(false);
    } else if (viewName === 'users') {
      loadUsers();
    } else if (viewName === 'settings') {
      updateBrowserNotifStatus();
      applySettingsToUI();
    }
  }

  /* =========================
     Data Loaders
     ========================= */
  async function loadAssignees() {
    try {
      const data = await api('/api/users/assignees');
      state.assignees = data.users || [];
      const filterEl = $('filterAssignee');
      if (filterEl) {
        const current = filterEl.value || 'all';
        filterEl.innerHTML = '<option value="all">Tất cả thành viên</option>' +
          state.assignees.map((u) => `<option value="${u.id}">${escapeHtml(u.name)}${u.is_active ? '' : ' (Đã khóa)'}</option>`).join('');
        filterEl.value = current;
      }
      populateTaskAssigneeSelect();
    } catch (e) {
      console.error(e);
    }
  }

  function populateTaskAssigneeSelect(selectedId = null, selectedLabel = null) {
    const sel = $('taskAssignee');
    if (!sel || !state.user) return;
    if (state.user.role === 'admin') {
      sel.disabled = false;
      sel.innerHTML = state.assignees.map((u) =>
        `<option value="${u.id}">${escapeHtml(u.name)} (${escapeHtml(u.role)})</option>`
      ).join('');
      const targetId = selectedId ? String(selectedId) : String(state.user.id);
      if (targetId && ![...sel.options].some((o) => o.value === targetId)) {
        const opt = document.createElement('option');
        opt.value = targetId;
        opt.textContent = selectedLabel ? `${selectedLabel}` : `Thành viên #${targetId}`;
        sel.appendChild(opt);
      }
      sel.value = targetId;
    } else {
      const targetId = selectedId ? String(selectedId) : String(state.user.id);
      sel.innerHTML = `<option value="${targetId}">${escapeHtml(selectedLabel || state.user.name)}${targetId === String(state.user.id) ? ' (Bạn)' : ''}</option>`;
      sel.value = targetId;
      sel.disabled = true;
    }
  }

  async function loadCategories() {
    try {
      const data = await api('/api/tasks/categories');
      state.categories = data.categories || [];
      const filterEl = $('filterCategory');
      const prev = filterEl.value || 'all';
      filterEl.innerHTML = '<option value="all">Tất cả danh mục</option>' +
        state.categories.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
      if ([...filterEl.options].some((o) => o.value === prev)) {
        filterEl.value = prev;
      }

      const dl = $('categoryOptions');
      dl.innerHTML = state.categories.map((c) => `<option value="${escapeHtml(c)}"></option>`).join('');
    } catch (e) {
      console.error(e);
    }
  }

  async function loadAllTasksForSelect() {
    try {
      const data = await api(`/api/tasks?client_now=${encodeURIComponent(new Date().toISOString())}`);
      state.allTasksForSelect = data.tasks || [];
      populateTaskSelects();
      renderDashboardUpcoming();
    } catch (e) {
      console.error(e);
    }
  }

  function populateTaskSelects() {
    const options = '<option value="">-- Không gắn công việc --</option>' +
      state.allTasksForSelect.map((t) =>
        `<option value="${t.id}">[${escapeHtml(STATUS_LABELS[t.status] || t.status)}] ${escapeHtml(t.title)}</option>`
      ).join('');

    const pomoSel = $('pomodoroTaskSelect');
    const prevPomo = pomoSel.value;
    pomoSel.innerHTML = options;
    if (prevPomo && [...pomoSel.options].some((o) => o.value === prevPomo)) pomoSel.value = prevPomo;

    const trackSel = $('trackerTaskSelect');
    const prevTrack = trackSel.value;
    trackSel.innerHTML = options;
    if (prevTrack && [...trackSel.options].some((o) => o.value === prevTrack)) trackSel.value = prevTrack;
  }

  async function loadDashboard() {
    try {
      const data = await api(`/api/stats/dashboard?today=${encodeURIComponent(getTodayStr())}`);
      state.dashboardData = data;
      renderDashboard();
      if (state.currentView === 'statistics') {
        renderStatisticsCharts();
      }
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function renderDashboard() {
    const data = state.dashboardData;
    if (!data) return;
    const s = data.summary;

    $('totalTasks').textContent = s.total_tasks;
    $('totalTasksSub').textContent = data.scope === 'team' ? 'Cả nhóm' : 'Của bạn';
    $('doneTasks').textContent = s.done_tasks;
    $('doneTasksSub').textContent = `${s.done_today} hôm nay`;
    $('progressTasks').textContent = s.doing_tasks;
    $('pendingTasksSub').textContent = `${s.pending_tasks} đang chờ`;
    $('overdueTasks').textContent = s.overdue_tasks;
    $('metricOverdueCell').classList.toggle('has-overdue', s.overdue_tasks > 0);
    $('todayWorkTime').textContent = formatDuration(s.today_work_seconds);
    $('todayBreakSub').textContent = `Nghỉ: ${formatDuration(s.today_break_seconds)}`;
    $('chartValue').textContent = `${s.completion_rate}%`;
    $('onTimeRateSub').textContent = `Đúng hạn: ${s.on_time_rate}%`;

    const briefEl = $('todayBriefText');
    if (briefEl) {
      const todayStr = getTodayStr();
      const dueToday = state.allTasksForSelect.filter(
        (t) => t.status !== 'done' && !t.is_overdue && t.start_date <= todayStr && t.end_date >= todayStr
      ).length;
      if (dueToday === 0 && s.overdue_tasks === 0) {
        briefEl.textContent = 'Không có việc nào đến hạn hôm nay hoặc quá hạn.';
      } else {
        const parts = [`${dueToday} việc cần làm hôm nay`];
        if (s.overdue_tasks > 0) parts.push(`<strong class="text-danger">${s.overdue_tasks} việc quá hạn</strong>`);
        briefEl.innerHTML = parts.join(' · ');
      }
    }

    $('chartValueCenter').textContent = `${s.completion_rate}%`;
    $('dashOnTimeTag').textContent = `Đúng hạn: ${s.on_time_rate}%`;
    $('legendDone').textContent = s.done_tasks;
    $('legendDoing').textContent = s.doing_tasks;
    $('legendPending').textContent = s.pending_tasks;
    $('legendOverdue').textContent = s.overdue_tasks;

    $('progressText').textContent = `${s.completion_rate}% hoàn thành (${s.done_tasks}/${s.total_tasks})`;
    $('progressBar').style.width = `${s.completion_rate}%`;
    $('workTrackedChartText').textContent = formatDuration(s.today_work_seconds);
    $('restTrackedChartText').textContent = formatDuration(s.today_break_seconds);

    // Sync timer view totals
    $('workTrackedText').textContent = formatDuration(s.today_work_seconds);
    $('restTrackedText').textContent = formatDuration(s.today_break_seconds);
    $('sessionCount').textContent = s.pomodoro_sessions;

    // Donut gradient
    const donut = $('donutChart');
    if (s.total_tasks > 0) {
      const doneDeg = (s.done_tasks / s.total_tasks) * 360;
      const doingDeg = (s.doing_tasks / s.total_tasks) * 360;
      const pendingDeg = (s.pending_tasks / s.total_tasks) * 360;
      const d1 = doneDeg;
      const d2 = d1 + doingDeg;
      const d3 = d2 + pendingDeg;
      donut.style.background = `conic-gradient(
        var(--success) 0deg ${d1}deg,
        var(--primary) ${d1}deg ${d2}deg,
        var(--border-strong) ${d2}deg ${d3}deg,
        var(--danger) ${d3}deg 360deg
      )`;
    } else {
      donut.style.background = 'conic-gradient(var(--surface-hover) 0deg 360deg)';
    }

    // Mini bars (7-day work duration)
    const series = data.daily_series || [];
    const maxWork = Math.max(60, ...series.map((d) => d.work_seconds));
    $('dashboardMiniBars').innerHTML = series.map((d) => {
      const pct = Math.round((d.work_seconds / maxWork) * 100);
      return `
        <div class="mini-bar-col" title="${d.label}: ${formatDuration(d.work_seconds)}">
          <div class="mini-bar-track">
            <div class="mini-bar-fill" style="height: ${d.work_seconds > 0 ? Math.max(8, pct) : 2}%"></div>
          </div>
          <span class="mini-bar-label">${escapeHtml(d.label)}</span>
        </div>
      `;
    }).join('');

    // Sparklines removed per minimal hierarchy redesign

    // Stats view KPIs
    $('statCompletionRate').textContent = `${s.completion_rate}%`;
    $('statCompletionDetail').textContent = `${s.done_tasks} / ${s.total_tasks} công việc`;
    $('statOnTimeRate').textContent = `${s.on_time_rate}%`;
    $('statOnTimeDetail').textContent = `${s.on_time_done_tasks} / ${s.done_tasks} đã hoàn thành`;
    const weekWork = series.reduce((sum, d) => sum + d.work_seconds, 0);
    const weekBreak = series.reduce((sum, d) => sum + d.break_seconds, 0);
    $('statWeekWork').textContent = formatDuration(weekWork);
    $('statWeekBreak').textContent = `Nghỉ: ${formatDuration(weekBreak)}`;
    $('statPomoCount').textContent = s.pomodoro_sessions;
  }

  function renderDashboardUpcoming() {
    const container = $('dashboardUpcomingList');
    if (state.dashboardData) {
      const todayStr = getTodayStr();
      const s = state.dashboardData.summary;
      const dueToday = state.allTasksForSelect.filter(
        (t) => t.status !== 'done' && !t.is_overdue && t.start_date <= todayStr && t.end_date >= todayStr
      ).length;
      const briefEl = $('todayBriefText');
      if (briefEl) {
        if (dueToday === 0 && s.overdue_tasks === 0) {
          briefEl.textContent = 'Không có việc nào đến hạn hôm nay hoặc quá hạn.';
        } else {
          const parts = [`${dueToday} việc cần làm hôm nay`];
          if (s.overdue_tasks > 0) parts.push(`<strong class="text-danger">${s.overdue_tasks} việc quá hạn</strong>`);
          briefEl.innerHTML = parts.join(' · ');
        }
      }
    }
    const items = state.allTasksForSelect
      .filter((t) => t.status !== 'done')
      .slice(0, 5);

    if (!items.length) {
      container.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-clipboard" aria-hidden="true"></i>
          <strong>Chưa có công việc nào đang chờ</strong>
          <span>Bấm “Thêm công việc” ở góc phải để bắt đầu.</span>
        </div>
      `;
      return;
    }

    container.innerHTML = items.map((t) => `
      <div class="compact-item">
        <div class="compact-item-main">
          <strong>${escapeHtml(t.title)}</strong>
          <small>${formatDateVi(t.end_date)} ${escapeHtml(t.end_time)} • ${escapeHtml(t.assignee_name)}</small>
        </div>
        <div class="badges-row">
          ${t.is_overdue ? '<span class="pill pill-overdue">Quá hạn</span>' : `<span class="pill pill-${t.priority}">${PRIORITY_LABELS[t.priority]}</span>`}
        </div>
      </div>
    `).join('');
  }

  /* =========================
     Canvas Charts (Pure JS)
     ========================= */
  function setupHiDPICanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(100, Math.round(rect.width || canvas.width));
    const h = Math.max(40, Math.round(rect.height || canvas.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function drawSparkline(id, values, color) {
    const canvas = $(id);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!values || !values.length) return;

    const max = Math.max(1, ...values);
    const min = Math.min(0, ...values);
    const range = Math.max(1, max - min);
    const step = values.length > 1 ? (w - 6) / (values.length - 1) : 0;

    ctx.beginPath();
    values.forEach((v, idx) => {
      const x = 3 + idx * step;
      const y = h - 4 - ((v - min) / range) * (h - 8);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  function renderStatisticsCharts() {
    if (!state.dashboardData) return;
    const isDark = document.body.classList.contains('dark');
    const textColor = isDark ? '#98aba6' : '#50615e';
    const gridColor = isDark ? '#2a3b38' : '#dce3e1';
    const series = state.dashboardData.daily_series || [];

    // 1. Weekly Work / Break grouped bar chart
    const timeCanvas = $('weeklyTimeCanvas');
    if (timeCanvas) {
      const { ctx, w, h } = setupHiDPICanvas(timeCanvas);
      ctx.clearRect(0, 0, w, h);
      const padL = 46;
      const padR = 16;
      const padT = 18;
      const padB = 34;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;
      const maxMin = Math.max(30, ...series.map((d) => Math.max(d.work_seconds, d.break_seconds) / 60));

      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.font = '11px Inter, sans-serif';
      ctx.fillStyle = textColor;
      for (let i = 0; i <= 4; i += 1) {
        const y = padT + (plotH / 4) * i;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        const labelVal = Math.round(maxMin * (1 - i / 4));
        ctx.textAlign = 'right';
        ctx.fillText(`${labelVal}p`, padL - 6, y + 4);
      }

      const groupW = plotW / Math.max(1, series.length);
      const barW = Math.min(20, groupW * 0.3);
      series.forEach((d, idx) => {
        const cx = padL + groupW * idx + groupW / 2;
        const workH = ((d.work_seconds / 60) / maxMin) * plotH;
        const breakH = ((d.break_seconds / 60) / maxMin) * plotH;

        ctx.fillStyle = isDark ? '#2dd4bf' : '#0f766e';
        ctx.fillRect(cx - barW - 2, padT + plotH - workH, barW, workH);

        ctx.fillStyle = isDark ? '#c88d32' : '#9a6316';
        ctx.fillRect(cx + 2, padT + plotH - breakH, barW, breakH);

        ctx.fillStyle = textColor;
        ctx.textAlign = 'center';
        ctx.fillText(d.label, cx, h - 12);
      });
    }

    // 2. Priority distribution horizontal bar chart
    const prioCanvas = $('priorityChartCanvas');
    if (prioCanvas) {
      const { ctx, w, h } = setupHiDPICanvas(prioCanvas);
      ctx.clearRect(0, 0, w, h);
      const pb = state.dashboardData.priority_breakdown || { high: 0, medium: 0, low: 0 };
      const rows = [
        { label: 'Ưu tiên cao', value: pb.high, color: isDark ? '#c43227' : '#b42318' },
        { label: 'Trung bình', value: pb.medium, color: isDark ? '#c88d32' : '#9a6316' },
        { label: 'Ưu tiên thấp', value: pb.low, color: isDark ? '#50615e' : '#7b8c88' }
      ];
      const maxVal = Math.max(1, ...rows.map((r) => r.value));
      const padL = 108;
      const padR = 46;
      const rowH = (h - 40) / rows.length;

      rows.forEach((r, idx) => {
        const y = 24 + idx * rowH + rowH / 2;
        const barMaxW = w - padL - padR;
        const barW = (r.value / maxVal) * barMaxW;

        ctx.fillStyle = textColor;
        ctx.font = '13px Inter, sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(r.label, padL - 14, y + 5);

        ctx.fillStyle = gridColor;
        ctx.fillRect(padL, y - 12, barMaxW, 24);

        ctx.fillStyle = r.color;
        ctx.fillRect(padL, y - 12, barW, 24);

        ctx.fillStyle = isDark ? '#e6eeec' : '#14211f';
        ctx.textAlign = 'left';
        ctx.font = '600 13px Inter, sans-serif';
        ctx.fillText(String(r.value), padL + barMaxW + 10, y + 5);
      });
    }

    // 3. Performance trend line chart
    const trendCanvas = $('perfTrendCanvas');
    if (trendCanvas) {
      const { ctx, w, h } = setupHiDPICanvas(trendCanvas);
      ctx.clearRect(0, 0, w, h);
      const padL = 46;
      const padR = 20;
      const padT = 18;
      const padB = 34;
      const plotW = w - padL - padR;
      const plotH = h - padT - padB;

      ctx.strokeStyle = gridColor;
      ctx.font = '11px Inter, sans-serif';
      ctx.fillStyle = textColor;
      [0, 25, 50, 75, 100].forEach((val) => {
        const y = padT + plotH - (val / 100) * plotH;
        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(w - padR, y);
        ctx.stroke();
        ctx.textAlign = 'right';
        ctx.fillText(`${val}%`, padL - 8, y + 4);
      });

      const step = series.length > 1 ? plotW / (series.length - 1) : 0;
      const pts = series.map((d, idx) => ({
        x: padL + idx * step,
        y: padT + plotH - (d.performance / 100) * plotH,
        label: d.label,
        val: d.performance
      }));

      if (pts.length) {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, padT + plotH);
        pts.forEach((p) => ctx.lineTo(p.x, p.y));
        ctx.lineTo(pts[pts.length - 1].x, padT + plotH);
        ctx.closePath();
        ctx.fillStyle = isDark ? 'rgba(45, 212, 191, 0.14)' : 'rgba(15, 118, 110, 0.10)';
        ctx.fill();

        ctx.beginPath();
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.strokeStyle = isDark ? '#2dd4bf' : '#0f766e';
        ctx.lineWidth = 2.5;
        ctx.stroke();

        pts.forEach((p) => {
          ctx.beginPath();
          ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
          ctx.fillStyle = isDark ? '#2dd4bf' : '#0f766e';
          ctx.fill();
          ctx.fillStyle = textColor;
          ctx.textAlign = 'center';
          ctx.fillText(p.label, p.x, h - 12);
        });
      }
    }
  }

  /* =========================
     Tasks & Subtasks
     ========================= */
  async function loadTasks() {
    const params = new URLSearchParams({
      search: $('searchInput').value.trim(),
      status: $('filterStatus').value,
      priority: $('filterPriority').value,
      category: $('filterCategory').value,
      assignee_id: $('filterAssignee').value || 'all',
      client_now: new Date().toISOString()
    });

    try {
      const data = await api(`/api/tasks?${params.toString()}`);
      state.tasks = data.tasks || [];
      renderTasks();
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function renderTasks() {
    const list = $('taskList');
    $('taskListMeta').textContent = `Hiển thị ${state.tasks.length} công việc`;

    if (!state.tasks.length) {
      list.innerHTML = `
        <div class="empty-state">
          <i class="fa-solid fa-inbox" aria-hidden="true"></i>
          <strong>Không có công việc nào</strong>
          <span>Hãy thử thay đổi bộ lọc hoặc tạo công việc mới.</span>
          <button class="primary-btn" type="button" id="emptyAddTaskBtn">Thêm công việc</button>
        </div>
      `;
      const btn = $('emptyAddTaskBtn');
      if (btn) btn.addEventListener('click', () => openTaskModal());
      return;
    }

    list.innerHTML = state.tasks.map((t) => {
      const subDone = t.subtasks.filter((s) => s.is_done).length;
      const subTotal = t.subtasks.length;
      const subHtml = subTotal > 0 ? `
        <div class="subtasks-box">
          <div class="subtasks-header">
            <span><i class="fa-solid fa-list-check" aria-hidden="true"></i> Công việc con</span>
            <span>${subDone}/${subTotal} hoàn thành</span>
          </div>
          <div class="subtask-items">
            ${t.subtasks.map((s) => `
              <label class="subtask-row ${s.is_done ? 'done' : ''}">
                <input type="checkbox" ${s.is_done ? 'checked' : ''} data-sub-toggle="${t.id}:${s.id}" />
                <span>${escapeHtml(s.title)}</span>
              </label>
            `).join('')}
          </div>
        </div>
      ` : '';

      return `
        <article class="task-card-item ${t.is_overdue ? 'overdue' : ''} ${t.status === 'done' ? 'done' : ''}">
          <div class="task-head">
            <div class="task-title-wrap">
              <div class="task-title">${escapeHtml(t.title)}</div>
              <div class="badges-row">
                <span class="pill pill-cat">${escapeHtml(t.category)}</span>
                <span class="pill pill-${t.priority}">Ưu tiên ${PRIORITY_LABELS[t.priority]}</span>
                ${t.is_overdue ? '<span class="pill pill-overdue"><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> Quá hạn</span>' : ''}
              </div>
            </div>
            <div class="task-actions">
              <select class="task-status-select" data-quick-status="${t.id}" aria-label="Đổi trạng thái cho ${escapeHtml(t.title)}">
                <option value="pending" ${t.status === 'pending' ? 'selected' : ''}>Chờ xử lý</option>
                <option value="doing" ${t.status === 'doing' ? 'selected' : ''}>Đang làm</option>
                <option value="done" ${t.status === 'done' ? 'selected' : ''}>Hoàn thành</option>
              </select>
              <button class="icon-btn" type="button" data-edit-task="${t.id}" title="Chỉnh sửa" aria-label="Chỉnh sửa ${escapeHtml(t.title)}">
                <i class="fa-regular fa-pen-to-square" aria-hidden="true"></i>
              </button>
              ${(state.user?.role === 'admin' || t.created_by === state.user?.id) ? `
              <button class="icon-btn" type="button" data-delete-task="${t.id}" title="Xóa" aria-label="Xóa ${escapeHtml(t.title)}">
                <i class="fa-regular fa-trash-can" aria-hidden="true"></i>
              </button>` : ''}
            </div>
          </div>

          <div class="task-meta">
            <span><i class="fa-regular fa-calendar" aria-hidden="true"></i> ${formatDateVi(t.start_date)} ${escapeHtml(t.start_time)} → ${formatDateVi(t.end_date)} ${escapeHtml(t.end_time)}</span>
            <span><i class="fa-regular fa-user" aria-hidden="true"></i> ${escapeHtml(t.assignee_name)}</span>
          </div>

          ${t.note ? `<p class="task-note">${escapeHtml(t.note)}</p>` : ''}
          ${subHtml}
        </article>
      `;
    }).join('');
  }

  async function openTaskModal(task = null, presetDate = null) {
    $('taskFormError').classList.add('hidden');
    $('taskForm').reset();

    // B1: Refresh assignee list for Admin so newly registered members always appear
    if (state.user?.role === 'admin') {
      await loadAssignees();
    }

    const setReadOnlyFields = (readOnly) => {
      state.editingTaskReadOnly = readOnly;
      $('taskAssigneeReadOnlyNote').classList.toggle('hidden', !readOnly);
      ['taskName', 'taskCategory', 'taskPriority', 'taskStart', 'taskEnd', 'taskTimeStart', 'taskTimeEnd', 'taskNote', 'newSubtaskInput', 'addSubtaskModalBtn'].forEach((id) => {
        $(id).disabled = readOnly;
      });
    };

    if (task) {
      const canEditDetails = state.user?.role === 'admin' || task.created_by === state.user?.id;
      $('taskModalTitle').textContent = canEditDetails ? 'Chỉnh sửa công việc' : 'Cập nhật trạng thái công việc';
      $('taskId').value = task.id;
      $('taskName').value = task.title;
      $('taskCategory').value = task.category;
      $('taskPriority').value = task.priority;
      $('taskStatus').value = task.status;
      $('taskStart').value = task.start_date;
      $('taskEnd').value = task.end_date;
      $('taskTimeStart').value = task.start_time;
      $('taskTimeEnd').value = task.end_time;
      $('taskNote').value = task.note || '';
      populateTaskAssigneeSelect(task.assignee_id, task.assignee_name);
      state.modalSubtasks = (task.subtasks || []).map((s) => ({ title: s.title, is_done: Boolean(s.is_done) }));
      setReadOnlyFields(!canEditDetails);
    } else {
      setReadOnlyFields(false);
      // Item 10: If adding for today from Calendar, start from current time (+1h, rolling over at 23:xx);
      // for other dates keep 09:00 -> 10:00
      let startDt;
      if (presetDate && presetDate !== getTodayStr()) {
        const [y, m, d] = presetDate.split('-').map(Number);
        startDt = new Date(y, m - 1, d, 9, 0, 0, 0);
      } else {
        startDt = new Date();
      }
      const endDt = new Date(startDt.getTime() + 60 * 60 * 1000);

      $('taskModalTitle').textContent = 'Thêm công việc mới';
      $('taskId').value = '';
      $('taskPriority').value = 'medium';
      $('taskStatus').value = 'pending';
      $('taskStart').value = getTodayStr(startDt);
      $('taskEnd').value = getTodayStr(endDt);
      $('taskTimeStart').value = getCurrentTimeStr(startDt);
      $('taskTimeEnd').value = getCurrentTimeStr(endDt);
      populateTaskAssigneeSelect(state.user?.id, state.user?.name);
      state.modalSubtasks = [];
    }
    renderModalSubtasks();
    openModal('taskModal');
  }

  function renderModalSubtasks() {
    const list = $('modalSubtaskList');
    if (!state.modalSubtasks.length) {
      list.innerHTML = '';
      return;
    }
    list.innerHTML = state.modalSubtasks.map((s, idx) => `
      <li class="modal-subtask-item">
        <input type="checkbox" ${s.is_done ? 'checked' : ''} data-modal-sub-check="${idx}" aria-label="Đánh dấu hoàn thành ${escapeHtml(s.title)}" />
        <span>${escapeHtml(s.title)}</span>
        ${state.editingTaskReadOnly ? '' : `
        <button type="button" class="icon-btn" data-modal-sub-del="${idx}" title="Xóa mục con" aria-label="Xóa công việc con ${escapeHtml(s.title)}">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>`}
      </li>
    `).join('');
  }

  function addModalSubtask() {
    const input = $('newSubtaskInput');
    const title = input.value.trim();
    if (!title) return;
    state.modalSubtasks.push({ title, is_done: false });
    input.value = '';
    renderModalSubtasks();
  }

  async function saveTaskForm(e) {
    e.preventDefault();
    const errEl = $('taskFormError');
    errEl.classList.add('hidden');

    const startDate = $('taskStart').value;
    const endDate = $('taskEnd').value;
    const startTime = $('taskTimeStart').value;
    const endTime = $('taskTimeEnd').value;

    if (`${endDate}T${endTime}` < `${startDate}T${startTime}`) {
      errEl.textContent = 'Thời gian kết thúc không được nhỏ hơn thời gian bắt đầu.';
      errEl.classList.remove('hidden');
      return;
    }

    const payload = state.editingTaskReadOnly
      ? {
          status: $('taskStatus').value,
          subtasks: state.modalSubtasks
        }
      : {
          title: $('taskName').value.trim(),
          category: $('taskCategory').value.trim(),
          priority: $('taskPriority').value,
          status: $('taskStatus').value,
          start_date: startDate,
          end_date: endDate,
          start_time: startTime,
          end_time: endTime,
          note: $('taskNote').value.trim(),
          subtasks: state.modalSubtasks
        };
    if (!state.editingTaskReadOnly && state.user?.role === 'admin' && $('taskAssignee').value) {
      payload.assignee_id = Number($('taskAssignee').value);
    }

    const taskId = $('taskId').value;
    try {
      if (taskId) {
        await api(`/api/tasks/${taskId}`, { method: 'PUT', body: payload });
        showToast('Đã cập nhật công việc.');
      } else {
        await api('/api/tasks', { method: 'POST', body: payload });
        showToast('Đã thêm công việc mới.');
      }
      closeModal('taskModal');
      await Promise.all([loadCategories(), loadAllTasksForSelect(), loadTasks(), loadDashboard(), loadNotifications(false)]);
      if (state.currentView === 'calendar') renderCalendar();
      if (state.currentView === 'reports') loadReports();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('hidden');
    }
  }

  /* =========================
     Calendar (Month & Week)
     ========================= */
  function startOfWeekMonday(dateObj) {
    const d = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
    const day = d.getDay();
    const diff = (day === 0 ? -6 : 1 - day);
    d.setDate(d.getDate() + diff);
    return d;
  }

  function renderCalendar() {
    const grid = $('calendarGrid');
    const todayStr = getTodayStr();
    const ref = state.calRefDate;
    const isWeek = state.calMode === 'week';
    grid.classList.toggle('week-mode', isWeek);

    let cells = [];
    if (isWeek) {
      const start = startOfWeekMonday(ref);
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      $('calTitle').textContent = `${pad(start.getDate())}/${pad(start.getMonth() + 1)} – ${pad(end.getDate())}/${pad(end.getMonth() + 1)}/${end.getFullYear()}`;
      for (let i = 0; i < 7; i += 1) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        cells.push({ date: d, otherMonth: false });
      }
    } else {
      const year = ref.getFullYear();
      const month = ref.getMonth();
      $('calTitle').textContent = `Tháng ${month + 1} / ${year}`;
      const firstOfMonth = new Date(year, month, 1);
      const start = startOfWeekMonday(firstOfMonth);
      for (let i = 0; i < 42; i += 1) {
        const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
        cells.push({ date: d, otherMonth: d.getMonth() !== month });
      }
    }

    const maxShow = isWeek ? 8 : 3;
    grid.innerHTML = cells.map(({ date, otherMonth }) => {
      const dStr = getTodayStr(date);
      const dayTasks = state.allTasksForSelect.filter((t) => t.start_date <= dStr && t.end_date >= dStr);
      const shown = dayTasks.slice(0, maxShow);
      const extra = dayTasks.length - shown.length;

      return `
        <div class="cal-cell ${otherMonth ? 'other-month' : ''} ${dStr === todayStr ? 'today' : ''}" data-cal-day="${dStr}" role="button" tabindex="0" aria-label="Ngày ${formatDateVi(dStr)}, ${dayTasks.length} công việc">
          <div class="cal-day-num">
            <span>${date.getDate()}</span>
            ${dayTasks.length ? `<small class="muted-text">${dayTasks.length}</small>` : ''}
          </div>
          ${shown.map((t) => `
            <div class="cal-event priority-${t.priority} ${t.status === 'done' ? 'is-done' : ''}" title="${escapeHtml(t.title)} (${t.start_time}-${t.end_time})">
              ${escapeHtml(t.title)}
            </div>
          `).join('')}
          ${extra > 0 ? `<div class="cal-more">+${extra} việc khác</div>` : ''}
        </div>
      `;
    }).join('');
  }

  function openDayModal(dateStr) {
    state.pendingDayDate = dateStr;
    $('dayModalTitle').textContent = `Công việc ngày ${formatDateVi(dateStr)}`;
    const dayTasks = state.allTasksForSelect.filter((t) => t.start_date <= dateStr && t.end_date >= dateStr);
    const list = $('dayModalList');

    if (!dayTasks.length) {
      list.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-calendar-plus" aria-hidden="true"></i>
          <strong>Chưa có công việc trong ngày này</strong>
        </div>
      `;
    } else {
      list.innerHTML = dayTasks.map((t) => `
        <div class="compact-item">
          <div class="compact-item-main">
            <strong>${escapeHtml(t.title)}</strong>
            <small>${escapeHtml(t.start_time)} – ${escapeHtml(t.end_time)} • ${escapeHtml(t.category)} • ${escapeHtml(t.assignee_name)}</small>
          </div>
          <div class="badges-row">
            <span class="pill pill-${t.priority}">${PRIORITY_LABELS[t.priority]}</span>
            <button class="icon-btn" type="button" data-day-edit="${t.id}" title="Sửa" aria-label="Chỉnh sửa ${escapeHtml(t.title)}"><i class="fa-regular fa-pen-to-square" aria-hidden="true"></i></button>
          </div>
        </div>
      `).join('');
    }
    openModal('dayModal');
  }

  /* =========================
     Pomodoro & Time Tracker
     ========================= */
  function getPhaseDurationSeconds(phase) {
    if (phase === 'short') return (Number(state.settings.pomodoro_short_break) || 5) * 60;
    if (phase === 'long') return (Number(state.settings.pomodoro_long_break) || 15) * 60;
    return (Number(state.settings.pomodoro_work) || 25) * 60;
  }

  function getPhaseLabel(phase) {
    if (phase === 'short') return `${state.settings.pomodoro_short_break} phút nghỉ ngắn`;
    if (phase === 'long') return `${state.settings.pomodoro_long_break} phút nghỉ dài`;
    return `${state.settings.pomodoro_work} phút làm việc`;
  }

  function updatePomodoroUI() {
    $('timerDisplay').textContent = formatMmSs(state.pomo.remainingSeconds);
    $('pomodoroMode').textContent = getPhaseLabel(state.pomo.phase);
    const ratio = state.pomo.totalSeconds > 0
      ? Math.max(0, Math.min(1, state.pomo.remainingSeconds / state.pomo.totalSeconds))
      : 0;
    const circle = $('timerProgressCircle');
    circle.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratio));
    circle.classList.toggle('is-break', state.pomo.phase !== 'work');

    document.querySelectorAll('[data-pomo-phase]').forEach((btn) => {
      const active = btn.dataset.pomoPhase === state.pomo.phase;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const st = state.pomo.status;
    $('timerStateLabel').textContent = st === 'running' ? 'Đang chạy' : st === 'paused' ? 'Tạm dừng' : 'Sẵn sàng';
    $('startTimer').disabled = st !== 'idle';
    $('pauseTimer').disabled = st !== 'running';
    $('resumeTimer').disabled = st !== 'paused';
  }

  function resetPomodoroToPhase(phase, keepStopped = true, customSessionKey = null) {
    if (keepStopped && state.pomo.intervalId) {
      clearInterval(state.pomo.intervalId);
      state.pomo.intervalId = null;
    }
    state.pomo.phase = phase;
    state.pomo.totalSeconds = getPhaseDurationSeconds(phase);
    state.pomo.remainingSeconds = state.pomo.totalSeconds;
    state.pomo.endTimeMs = null;
    state.pomo.sessionKey = customSessionKey;
    state.pomo.status = 'idle';
    updatePomodoroUI();
    persistTimerState();
  }

  function playChime() {
    if (!state.settings.pomodoro_sound) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = new AudioCtx();
      const notes = [523.25, 659.25, 783.99];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.16);
        gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + i * 0.16 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.16 + 0.38);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.16);
        osc.stop(ctx.currentTime + i * 0.16 + 0.4);
      });
    } catch {
      // Ignore if audio context blocked
    }
  }

  function showBrowserNotification(title, body) {
    if (!state.settings.popup_enabled) return;
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body });
      } catch {
        // Ignore
      }
    }
  }

  async function finishPomodoroPhase() {
    if (state.pomo.intervalId) {
      clearInterval(state.pomo.intervalId);
      state.pomo.intervalId = null;
    }
    const finishedPhase = state.pomo.phase;
    const duration = state.pomo.totalSeconds;
    const sessionKey = state.pomo.sessionKey || generateSessionKey('pomo');
    const logType = finishedPhase === 'work' ? 'work' : 'break';
    const taskId = $('pomodoroTaskSelect').value ? Number($('pomodoroTaskSelect').value) : null;
    state.pomo.endTimeMs = null;

    let isDuplicate = false;
    try {
      const res = await api('/api/time-logs', {
        method: 'POST',
        body: {
          type: logType,
          source: 'pomodoro',
          duration_seconds: duration,
          log_date: getTodayStr(),
          task_id: taskId,
          session_key: sessionKey,
          notify: true
        }
      });
      isDuplicate = Boolean(res?.duplicate);
      if (!isDuplicate) {
        playChime();
        const doneTitle = finishedPhase === 'work' ? 'Hoàn thành phiên Pomodoro!' : 'Kết thúc giờ nghỉ!';
        const doneMsg = finishedPhase === 'work' ? 'Hãy nghỉ ngơi một chút.' : 'Sẵn sàng quay lại tập trung nhé!';
        showToast(doneTitle, 'success');
        showBrowserNotification(doneTitle, doneMsg);
      }
      await Promise.all([loadDashboard(), loadRecentLogs(), loadNotifications(false)]);
    } catch (e) {
      showToast(e.message, 'error');
    }

    // If another tab already switched to the next session, adopt its snapshot instead of generating a new key
    if (isDuplicate) {
      const key = getTimerStorageKey();
      const raw = key ? localStorage.getItem(key) : null;
      if (raw) {
        try {
          applyTimerSnapshot(JSON.parse(raw));
          return;
        } catch {
          // Fall through
        }
      }
    }

    let nextPhase = 'work';
    if (finishedPhase === 'work') {
      state.pomo.workSessionsDoneInCycle += 1;
      nextPhase = (state.pomo.workSessionsDoneInCycle % 4 === 0) ? 'long' : 'short';
    }

    const nextSessionKey = `${sessionKey}_next`;
    resetPomodoroToPhase(nextPhase, true, nextSessionKey);
    if (state.settings.pomodoro_auto_switch) {
      startPomodoro();
    }
  }

  function syncPomodoroTick() {
    if (state.pomo.status !== 'running' || !state.pomo.endTimeMs) return;
    const remaining = Math.max(0, Math.ceil((state.pomo.endTimeMs - Date.now()) / 1000));
    state.pomo.remainingSeconds = remaining;
    updatePomodoroUI();
    if (remaining <= 0) {
      finishPomodoroPhase();
    }
  }

  function startPomodoroInterval() {
    if (state.pomo.intervalId) clearInterval(state.pomo.intervalId);
    state.pomo.intervalId = setInterval(syncPomodoroTick, 500);
  }

  function startPomodoro() {
    if (state.pomo.status === 'running' && state.pomo.intervalId) return;
    if (!state.pomo.sessionKey) {
      state.pomo.sessionKey = generateSessionKey('pomo');
    }
    state.pomo.status = 'running';
    state.pomo.endTimeMs = Date.now() + state.pomo.remainingSeconds * 1000;
    updatePomodoroUI();
    persistTimerState();
    startPomodoroInterval();
  }

  function pausePomodoro() {
    if (state.pomo.status !== 'running') return;
    if (state.pomo.endTimeMs) {
      state.pomo.remainingSeconds = Math.max(0, Math.ceil((state.pomo.endTimeMs - Date.now()) / 1000));
    }
    if (state.pomo.intervalId) {
      clearInterval(state.pomo.intervalId);
      state.pomo.intervalId = null;
    }
    state.pomo.endTimeMs = null;
    state.pomo.status = 'paused';
    updatePomodoroUI();
    persistTimerState();
  }

  // Quick Time Tracker
  function updateTrackerUI() {
    $('trackerDisplay').textContent = formatDuration(state.tracker.elapsedSeconds);
    const st = state.tracker.status;
    $('trackerStatusTag').textContent = st === 'running'
      ? (state.tracker.type === 'work' ? 'Đang làm việc' : 'Đang nghỉ')
      : st === 'paused' ? 'Tạm dừng' : 'Chưa chạy';
    $('trackStart').disabled = st !== 'idle';
    $('trackPause').disabled = st !== 'running';
    $('trackResume').disabled = st !== 'paused';
    $('trackStop').disabled = st === 'idle';
    $('trackerModeSelect').disabled = st !== 'idle';
  }

  function syncTrackerTick() {
    if (state.tracker.status !== 'running' || !state.tracker.startedAtMs) return;
    state.tracker.elapsedSeconds = state.tracker.accumulatedSeconds + Math.max(0, Math.floor((Date.now() - state.tracker.startedAtMs) / 1000));
    $('trackerDisplay').textContent = formatDuration(state.tracker.elapsedSeconds);
  }

  function startTrackerInterval() {
    if (state.tracker.intervalId) clearInterval(state.tracker.intervalId);
    state.tracker.intervalId = setInterval(syncTrackerTick, 500);
  }

  function resetTrackerToIdle() {
    if (state.tracker.intervalId) {
      clearInterval(state.tracker.intervalId);
      state.tracker.intervalId = null;
    }
    state.tracker.status = 'idle';
    state.tracker.elapsedSeconds = 0;
    state.tracker.accumulatedSeconds = 0;
    state.tracker.startedAtMs = null;
    state.tracker.sessionKey = null;
    updateTrackerUI();
    persistTimerState();
  }

  function startTracker() {
    if (state.tracker.status === 'running' && state.tracker.intervalId) return;
    if (state.tracker.status === 'idle') {
      state.tracker.type = $('trackerModeSelect').value;
      state.tracker.accumulatedSeconds = 0;
      state.tracker.elapsedSeconds = 0;
      state.tracker.sessionKey = generateSessionKey('trk');
    } else if (!state.tracker.sessionKey) {
      state.tracker.sessionKey = generateSessionKey('trk');
    }
    state.tracker.startedAtMs = Date.now();
    state.tracker.status = 'running';
    updateTrackerUI();
    persistTimerState();
    startTrackerInterval();
  }

  function pauseTracker() {
    if (state.tracker.status !== 'running') return;
    syncTrackerTick();
    state.tracker.accumulatedSeconds = state.tracker.elapsedSeconds;
    state.tracker.startedAtMs = null;
    if (state.tracker.intervalId) {
      clearInterval(state.tracker.intervalId);
      state.tracker.intervalId = null;
    }
    state.tracker.status = 'paused';
    updateTrackerUI();
    persistTimerState();
  }

  async function saveTrackerDuration(durationSeconds) {
    const type = state.tracker.type;
    const taskId = $('trackerTaskSelect').value ? Number($('trackerTaskSelect').value) : null;
    const sessionKey = state.tracker.sessionKey || generateSessionKey('trk');

    // Keep state paused until server confirms success so network/API failures never lose counted time (item 4)
    const res = await api('/api/time-logs', {
      method: 'POST',
      body: {
        type,
        source: 'tracker',
        duration_seconds: durationSeconds,
        log_date: getTodayStr(),
        task_id: taskId,
        session_key: sessionKey
      }
    });
    resetTrackerToIdle();
    if (!res?.duplicate) {
      showToast(`Đã lưu ${formatDuration(durationSeconds)} (${type === 'work' ? 'Làm việc' : 'Nghỉ'}).`);
    }
    await Promise.all([loadDashboard(), loadRecentLogs()]);
  }

  async function stopTracker() {
    if (state.tracker.status === 'running') {
      pauseTracker();
    }
    const elapsed = state.tracker.elapsedSeconds;

    if (elapsed < 1) {
      resetTrackerToIdle();
      showToast('Phiên quá ngắn để lưu.', 'warning');
      return;
    }

    // Item 4: If session exceeded 24 hours, ask user for real duration to save or let them discard
    if (elapsed > 86400) {
      $('overLimitError').classList.add('hidden');
      $('overLimitMessage').textContent = `Đồng hồ đang ghi nhận ${formatDuration(elapsed)} (vượt quá giới hạn 24 giờ mỗi phiên). Hãy nhập thời lượng làm việc thực tế để lưu hoặc chọn bỏ phiên.`;
      $('overLimitHours').value = '8';
      $('overLimitMinutes').value = '0';
      openModal('overLimitModal');
      return;
    }

    try {
      await saveTrackerDuration(elapsed);
    } catch (e) {
      // Keep paused time intact on failure so user can retry!
      showToast(`Không lưu được phiên: ${e.message}. Thời gian đã đếm vẫn được giữ nguyên.`, 'error');
    }
  }

  async function loadRecentLogs() {
    try {
      const data = await api('/api/time-logs');
      const logs = data.logs || [];
      const body = $('recentLogsBody');
      if (!logs.length) {
        body.innerHTML = '<tr><td colspan="7" class="muted-text" style="text-align:center;padding:24px;">Chưa có phiên thời gian nào được lưu.</td></tr>';
        return;
      }
      body.innerHTML = logs.slice(0, 30).map((l) => `
        <tr>
          <td>${formatDateVi(l.log_date)}</td>
          <td><span class="pill pill-neutral">${l.source === 'pomodoro' ? 'Pomodoro' : 'Đếm nhanh'}</span></td>
          <td><span class="pill ${l.type === 'work' ? 'pill-cat' : 'pill-medium'}">${l.type === 'work' ? 'Làm việc' : 'Nghỉ'}</span></td>
          <td>${escapeHtml(l.task_title || '—')}</td>
          <td><strong>${formatDuration(l.duration_seconds)}</strong></td>
          <td>${escapeHtml(l.user_name)}</td>
          <td class="no-print">
            <button class="icon-btn" type="button" data-del-log="${l.id}" title="Xóa" aria-label="Xóa phiên thời gian ngày ${formatDateVi(l.log_date)}"><i class="fa-regular fa-trash-can" aria-hidden="true"></i></button>
          </td>
        </tr>
      `).join('');
    } catch (e) {
      console.error(e);
    }
  }

  /* =========================
     Reports & CSV Export
     ========================= */
  async function loadReports() {
    const range = $('reportRange').value;
    const params = new URLSearchParams({ range, today: getTodayStr() });
    if (range === 'custom') {
      if ($('reportStartDate').value) params.set('start_date', $('reportStartDate').value);
      if ($('reportEndDate').value) params.set('end_date', $('reportEndDate').value);
    }
    try {
      const data = await api(`/api/stats/reports?${params.toString()}`);
      state.lastReportData = data;
      renderReports(data);
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function renderReports(data) {
    const s = data.summary;
    $('reportPeriodText').textContent = `Kỳ báo cáo: ${formatDateVi(data.start_date)} – ${formatDateVi(data.end_date)} (${data.scope === 'team' ? 'Toàn nhóm' : 'Cá nhân'})`;
    $('repTotalTasks').textContent = s.total_tasks;
    $('repDoneOverdue').textContent = `${s.done_tasks} / ${s.overdue_tasks}`;
    $('repRates').textContent = `${s.completion_rate}% (${s.on_time_rate}%)`;
    $('repTimes').textContent = `${formatDuration(s.work_seconds)} / ${formatDuration(s.break_seconds)}`;

    const teamSection = $('teamReportSection');
    if (state.user?.role === 'admin' && data.team_breakdown?.length) {
      teamSection.classList.remove('hidden');
      $('teamReportBody').innerHTML = data.team_breakdown.map((m) => `
        <tr>
          <td><strong>${escapeHtml(m.name)}</strong><br/><small class="muted-text">${escapeHtml(m.email)}</small></td>
          <td>${m.role === 'admin' ? 'Admin' : 'User'}</td>
          <td>${m.total_tasks}</td>
          <td>${m.done_tasks}</td>
          <td>${m.overdue_tasks}</td>
          <td>${m.completion_rate}%</td>
          <td>${formatDuration(m.work_seconds)}</td>
        </tr>
      `).join('');
    } else {
      teamSection.classList.add('hidden');
    }

    const tbody = $('reportTasksBody');
    if (!data.tasks?.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted-text" style="text-align:center;padding:24px;">Không có công việc nào trong khoảng thời gian này.</td></tr>';
      return;
    }

    tbody.innerHTML = data.tasks.map((t) => `
      <tr>
        <td><strong>${escapeHtml(t.title)}</strong></td>
        <td>${escapeHtml(t.category)}</td>
        <td>${PRIORITY_LABELS[t.priority]}</td>
        <td>${t.is_overdue ? 'Quá hạn' : STATUS_LABELS[t.status]}</td>
        <td>${formatDateVi(t.start_date)} ${escapeHtml(t.start_time)}</td>
        <td>${formatDateVi(t.end_date)} ${escapeHtml(t.end_time)}</td>
        <td>${escapeHtml(t.assignee_name)}</td>
      </tr>
    `).join('');
  }

  function exportReportCsv() {
    const data = state.lastReportData;
    if (!data) return;
    const csvCell = (val) => {
      let s = String(val ?? '');
      // A5: Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
      if (/^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      return `"${s.replace(/"/g, '""')}"`;
    };

    const lines = [
      ['Báo cáo TimeFlow', `${data.start_date} đến ${data.end_date}`].map(csvCell).join(','),
      ['Tổng công việc', 'Hoàn thành', 'Quá hạn', 'Tỉ lệ hoàn thành (%)', 'Đúng hạn (%)', 'Giờ làm', 'Giờ nghỉ'].map(csvCell).join(','),
      [
        data.summary.total_tasks,
        data.summary.done_tasks,
        data.summary.overdue_tasks,
        data.summary.completion_rate,
        data.summary.on_time_rate,
        formatDuration(data.summary.work_seconds),
        formatDuration(data.summary.break_seconds)
      ].map(csvCell).join(','),
      '',
      ['Tên công việc', 'Danh mục', 'Ưu tiên', 'Trạng thái', 'Bắt đầu', 'Hạn chót', 'Người thực hiện', 'Ghi chú'].map(csvCell).join(',')
    ];

    (data.tasks || []).forEach((t) => {
      lines.push([
        t.title,
        t.category,
        PRIORITY_LABELS[t.priority],
        t.is_overdue ? 'Quá hạn' : STATUS_LABELS[t.status],
        `${t.start_date} ${t.start_time}`,
        `${t.end_date} ${t.end_time}`,
        t.assignee_name,
        t.note
      ].map(csvCell).join(','));
    });

    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `timeflow-report-${data.start_date}-to-${data.end_date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Đã xuất file CSV (hỗ trợ tiếng Việt trên Excel).');
  }

  /* =========================
     Notifications
     ========================= */
  async function loadNotifications(notifyBrowserOnNew = false) {
    try {
      const data = await api(`/api/notifications?client_now=${encodeURIComponent(new Date().toISOString())}`);
      state.notifications = data.notifications || [];
      state.unreadCount = data.unread_count || 0;
      renderNotificationBadges();
      renderNotifications();
      renderDashboardNotifications();

      if (notifyBrowserOnNew && Array.isArray(data.newly_created) && data.newly_created.length > 0) {
        data.newly_created.slice(0, 2).forEach((n) => {
          showToast(n.title, n.type === 'overdue' ? 'error' : 'warning');
          showBrowserNotification(n.title, 'Mở TimeFlow để xem chi tiết công việc.');
        });
      }
    } catch (e) {
      console.error(e);
    }
  }

  function renderNotificationBadges() {
    const show = state.unreadCount > 0;
    const text = state.unreadCount > 99 ? '99+' : String(state.unreadCount);
    ['navNotifBadge', 'topbarNotifBadge'].forEach((id) => {
      const el = $(id);
      el.textContent = text;
      el.classList.toggle('hidden', !show);
    });
  }

  function getNotifIcon(type) {
    if (type === 'assigned') return 'fa-user-check';
    if (type === 'due_soon') return 'fa-clock';
    if (type === 'overdue') return 'fa-triangle-exclamation';
    if (type === 'pomodoro') return 'fa-hourglass-end';
    return 'fa-bell';
  }

  function renderDashboardNotifications() {
    const list = $('dashboardNotifList');
    const items = state.notifications.slice(0, 4);
    if (!items.length) {
      list.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-bell-slash" aria-hidden="true"></i>
          <strong>Chưa có thông báo mới</strong>
        </div>
      `;
      return;
    }
    list.innerHTML = items.map((n) => `
      <div class="compact-item">
        <div class="compact-item-main">
          <strong>${escapeHtml(n.title)}</strong>
          <small>${escapeHtml(n.message)}</small>
        </div>
        ${n.is_read ? '' : '<span class="pill pill-cat">Mới</span>'}
      </div>
    `).join('');
  }

  function renderNotifications() {
    const list = $('notificationList');
    const filtered = state.notifFilter === 'unread'
      ? state.notifications.filter((n) => !n.is_read)
      : state.notifications;

    if (!filtered.length) {
      list.innerHTML = `
        <div class="empty-state">
          <i class="fa-regular fa-bell" aria-hidden="true"></i>
          <strong>Không có thông báo nào</strong>
        </div>
      `;
      return;
    }

    list.innerHTML = filtered.map((n) => `
      <div class="notification-item ${n.is_read ? '' : 'unread'}">
        <div class="notif-icon ${escapeHtml(n.type)}">
          <i class="fa-solid ${getNotifIcon(n.type)}" aria-hidden="true"></i>
        </div>
        <div class="notif-content">
          <strong>${escapeHtml(n.title)}</strong>
          <p>${escapeHtml(n.message)}</p>
          <small>${escapeHtml(n.created_at)}</small>
        </div>
        <div class="notif-actions">
          ${n.is_read ? '' : `<button class="icon-btn" type="button" data-read-notif="${n.id}" title="Đánh dấu đã đọc" aria-label="Đánh dấu đã đọc thông báo ${escapeHtml(n.title)}"><i class="fa-solid fa-check" aria-hidden="true"></i></button>`}
          <button class="icon-btn" type="button" data-del-notif="${n.id}" title="Xóa" aria-label="Xóa thông báo ${escapeHtml(n.title)}"><i class="fa-regular fa-trash-can" aria-hidden="true"></i></button>
        </div>
      </div>
    `).join('');
  }

  /* =========================
     Users (Admin)
     ========================= */
  async function loadUsers() {
    if (state.user?.role !== 'admin') return;
    try {
      const data = await api('/api/users');
      const users = data.users || [];
      const tbody = $('usersTableBody');
      tbody.innerHTML = users.map((u) => {
        const isSelf = u.id === state.user.id;
        return `
          <tr>
            <td><strong>${escapeHtml(u.name)}</strong>${isSelf ? ' <span class="pill pill-cat">Bạn</span>' : ''}</td>
            <td>${escapeHtml(u.email)}</td>
            <td>
              <select class="task-status-select" data-user-role="${u.id}" aria-label="Vai trò của ${escapeHtml(u.name)}" ${isSelf ? 'disabled' : ''}>
                <option value="user" ${u.role === 'user' ? 'selected' : ''}>User</option>
                <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Admin</option>
              </select>
            </td>
            <td>
              <span class="pill ${u.is_active ? 'pill-done' : 'pill-high'}">
                ${u.is_active ? 'Hoạt động' : 'Đã khóa'}
              </span>
            </td>
            <td>${u.done_count || 0} / ${u.assigned_count || 0}</td>
            <td>
              <div class="task-actions">
                <button class="icon-btn" type="button" data-edit-user="${u.id}" title="Sửa" aria-label="Chỉnh sửa thành viên ${escapeHtml(u.name)}"><i class="fa-regular fa-pen-to-square" aria-hidden="true"></i></button>
                ${isSelf ? '' : `
                  <button class="ghost-btn" type="button" data-toggle-user="${u.id}:${u.is_active ? 0 : 1}" aria-label="${u.is_active ? 'Khóa' : 'Mở khóa'} tài khoản ${escapeHtml(u.name)}">
                    ${u.is_active ? 'Khóa' : 'Mở khóa'}
                  </button>
                `}
              </div>
            </td>
          </tr>
        `;
      }).join('');
      state.adminUsersCache = users;
    } catch (e) {
      showToast(e.message, 'error');
    }
  }

  function openUserModal(user = null) {
    $('userFormError').classList.add('hidden');
    $('userForm').reset();
    if (user) {
      $('userModalTitle').textContent = 'Chỉnh sửa thành viên';
      $('editUserId').value = user.id;
      $('editUserName').value = user.name;
      $('editUserEmail').value = user.email;
      $('editUserRole').value = user.role;
      $('editUserRole').disabled = user.id === state.user.id;
      $('editUserPassword').required = false;
      $('editUserPasswordLabel').textContent = 'Mật khẩu mới (để trống nếu giữ nguyên)';
    } else {
      $('userModalTitle').textContent = 'Thêm thành viên mới';
      $('editUserId').value = '';
      $('editUserRole').value = 'user';
      $('editUserRole').disabled = false;
      $('editUserPassword').required = true;
      $('editUserPasswordLabel').textContent = 'Mật khẩu *';
    }
    openModal('userModal');
  }

  /* =========================
     Settings
     ========================= */
  function applySettingsToUI() {
    const s = state.settings;
    $('settingReminderEnabled').checked = Boolean(s.reminder_enabled);
    $('settingReminderMinutes').value = s.reminder_minutes ?? 5;
    $('settingPopupEnabled').checked = Boolean(s.popup_enabled);
    $('settingPomoWork').value = s.pomodoro_work ?? 25;
    $('settingPomoShort').value = s.pomodoro_short_break ?? 5;
    $('settingPomoLong').value = s.pomodoro_long_break ?? 15;
    $('settingPomoAutoSwitch').checked = Boolean(s.pomodoro_auto_switch);
    $('settingPomoSound').checked = Boolean(s.pomodoro_sound);
    $('settingDarkMode').checked = document.body.classList.contains('dark');
    $('settingSidebarCollapsed').checked = $('sidebar').classList.contains('collapsed');
    updateBrowserNotifStatus();
  }

  function updateBrowserNotifStatus() {
    const el = $('browserNotifStatus');
    if (!('Notification' in window)) {
      el.textContent = 'Trình duyệt không hỗ trợ Web Notification API.';
      return;
    }
    if (Notification.permission === 'granted') el.textContent = 'Trạng thái: Đã cấp quyền.';
    else if (Notification.permission === 'denied') el.textContent = 'Trạng thái: Đã bị chặn trong cài đặt trình duyệt.';
    else el.textContent = 'Trạng thái: Chưa cấp quyền.';
  }

  /* =========================
     Clock
     ========================= */
  function startClock() {
    const tick = () => {
      const now = new Date();
      $('clock').textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
      $('clockDate').textContent = now.toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' });
    };
    tick();
    setInterval(tick, 1000);
  }

  /* =========================
     Event Bindings
     ========================= */
  function bindEvents() {
    // Theme & sidebar
    applyTheme(localStorage.getItem('timeflow_theme') === 'dark');
    applySidebarCollapsed(localStorage.getItem('timeflow_sidebar_collapsed') === '1');

    $('themeToggle').addEventListener('click', () => applyTheme(!document.body.classList.contains('dark')));
    $('settingDarkMode').addEventListener('change', (e) => applyTheme(e.target.checked));
    $('sidebarCollapse').addEventListener('click', () => applySidebarCollapsed(!$('sidebar').classList.contains('collapsed')));
    $('settingSidebarCollapsed').addEventListener('change', (e) => applySidebarCollapsed(e.target.checked));

    $('menuToggle').addEventListener('click', () => {
      $('sidebar').classList.add('mobile-open');
      $('sidebarBackdrop').classList.remove('hidden');
      $('menuToggle').setAttribute('aria-expanded', 'true');
    });
    $('sidebarBackdrop').addEventListener('click', closeMobileSidebar);

    // Auth tabs
    document.querySelectorAll('[data-auth-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const mode = tab.dataset.authTab;
        document.querySelectorAll('[data-auth-tab]').forEach((t) => {
          const active = t === tab;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        $('loginForm').classList.toggle('hidden', mode !== 'login');
        $('registerForm').classList.toggle('hidden', mode !== 'register');
        $('loginError').classList.add('hidden');
        $('registerError').classList.add('hidden');
      });
    });

    $('loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('loginError').classList.add('hidden');
      try {
        const data = await api('/api/auth/login', {
          method: 'POST',
          body: {
            email: $('loginEmail').value.trim(),
            password: $('loginPassword').value
          }
        });
        state.user = data.user;
        state.settings = data.settings;
        showToast(`Chào mừng ${state.user.name}!`);
        await enterApp();
      } catch (err) {
        $('loginError').textContent = err.message;
        $('loginError').classList.remove('hidden');
      }
    });

    $('registerForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('registerError').classList.add('hidden');
      try {
        const data = await api('/api/auth/register', {
          method: 'POST',
          body: {
            name: $('registerName').value.trim(),
            email: $('registerEmail').value.trim(),
            password: $('registerPassword').value
          }
        });
        state.user = data.user;
        state.settings = data.settings;
        showToast('Đăng ký thành công!');
        await enterApp();
      } catch (err) {
        $('registerError').textContent = err.message;
        $('registerError').classList.remove('hidden');
      }
    });

    $('logoutBtn').addEventListener('click', async () => {
      // Item 8: Pause any running timer and save paused snapshot before logging out
      let pausedAny = false;
      if (state.pomo.status === 'running') {
        pausePomodoro();
        pausedAny = true;
      }
      if (state.tracker.status === 'running') {
        pauseTracker();
        pausedAny = true;
      }
      try {
        await api('/api/auth/logout', { method: 'POST' });
      } finally {
        handleUnauthorized();
        showToast(pausedAny ? 'Đã tạm dừng đồng hồ và đăng xuất.' : 'Đã đăng xuất.');
      }
    });

    // SPA navigation
    $('sidebarMenu').addEventListener('click', (e) => {
      const link = e.target.closest('.nav-link');
      if (!link) return;
      e.preventDefault();
      navigateTo(link.dataset.view);
    });

    document.addEventListener('click', (e) => {
      const gotoBtn = e.target.closest('[data-goto]');
      if (gotoBtn) navigateTo(gotoBtn.dataset.goto);

      const closeBtn = e.target.closest('[data-close-modal]');
      if (closeBtn) closeModal(closeBtn.dataset.closeModal);

      if (e.target.classList.contains('modal-overlay') && e.target.id) {
        closeModal(e.target.id);
      }
    });

    // Global keyboard support: Escape closes modal/drawer & Tab traps focus inside open modal
    document.addEventListener('keydown', (e) => {
      const openModals = Array.from(document.querySelectorAll('.modal-overlay:not(.hidden)'));
      const activeModal = openModals.length ? openModals[openModals.length - 1] : null;

      if (e.key === 'Escape') {
        if (activeModal && activeModal.id) {
          e.preventDefault();
          closeModal(activeModal.id);
        } else if ($('sidebar').classList.contains('mobile-open')) {
          e.preventDefault();
          closeMobileSidebar();
          $('menuToggle').focus();
        }
        return;
      }

      if (e.key === 'Tab' && activeModal) {
        const focusables = getFocusableElements(activeModal);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    });

    $('userChip').addEventListener('click', () => navigateTo('profile'));
    $('userChip').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        navigateTo('profile');
      }
    });
    $('topbarNotifBtn').addEventListener('click', () => navigateTo('notifications'));
    $('heroReportBtn').addEventListener('click', () => navigateTo('reports'));
    $('heroStartWorkBtn').addEventListener('click', () => {
      navigateTo('timer');
      if (state.tracker.status === 'idle') {
        $('trackerModeSelect').value = 'work';
        startTracker();
      } else if (state.tracker.status === 'paused') {
        startTracker();
      }
    });

    // Topbar search
    let searchTimer = null;
    $('searchInput').addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (state.currentView !== 'tasks') navigateTo('tasks');
        else loadTasks();
      }, 220);
    });

    // Modal confirm
    $('confirmCancelBtn').addEventListener('click', () => {
      state.confirmCallback = null;
      closeModal('confirmModal');
    });
    $('confirmOkBtn').addEventListener('click', async () => {
      const cb = state.confirmCallback;
      state.confirmCallback = null;
      closeModal('confirmModal');
      if (cb) await cb();
    });

    // Tasks events
    $('openAddTaskBtn').addEventListener('click', () => openTaskModal());
    $('taskForm').addEventListener('submit', saveTaskForm);
    $('addSubtaskModalBtn').addEventListener('click', addModalSubtask);
    $('newSubtaskInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addModalSubtask();
      }
    });

    $('modalSubtaskList').addEventListener('change', (e) => {
      const idx = e.target.dataset.modalSubCheck;
      if (idx !== undefined) state.modalSubtasks[Number(idx)].is_done = e.target.checked;
    });
    $('modalSubtaskList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-modal-sub-del]');
      if (!btn) return;
      state.modalSubtasks.splice(Number(btn.dataset.modalSubDel), 1);
      renderModalSubtasks();
    });

    ['filterStatus', 'filterPriority', 'filterCategory', 'filterAssignee'].forEach((id) => {
      $(id).addEventListener('change', loadTasks);
    });
    $('resetFiltersBtn').addEventListener('click', () => {
      $('searchInput').value = '';
      $('filterStatus').value = 'all';
      $('filterPriority').value = 'all';
      $('filterCategory').value = 'all';
      $('filterAssignee').value = 'all';
      loadTasks();
    });

    $('taskList').addEventListener('change', async (e) => {
      const quickStatusId = e.target.dataset.quickStatus;
      if (quickStatusId) {
        try {
          await api(`/api/tasks/${quickStatusId}/status`, { method: 'PATCH', body: { status: e.target.value } });
          showToast('Đã cập nhật trạng thái.');
          await Promise.all([loadTasks(), loadAllTasksForSelect(), loadDashboard()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const subKey = e.target.dataset.subToggle;
      if (subKey) {
        const [taskId, subId] = subKey.split(':');
        try {
          await api(`/api/tasks/${taskId}/subtasks/${subId}`, {
            method: 'PATCH',
            body: { is_done: e.target.checked }
          });
          await Promise.all([loadTasks(), loadAllTasksForSelect()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    $('taskList').addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-task]');
      if (editBtn) {
        const task = state.tasks.find((t) => t.id === Number(editBtn.dataset.editTask));
        if (task) openTaskModal(task);
        return;
      }
      const delBtn = e.target.closest('[data-delete-task]');
      if (delBtn) {
        const taskId = Number(delBtn.dataset.deleteTask);
        showConfirm('Xóa công việc', 'Bạn có chắc chắn muốn xóa công việc này và toàn bộ công việc con?', async () => {
          try {
            await api(`/api/tasks/${taskId}`, { method: 'DELETE' });
            showToast('Đã xóa công việc.');
            await Promise.all([loadCategories(), loadTasks(), loadAllTasksForSelect(), loadDashboard()]);
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }
    });

    // Storage actions (Export / Import / Clear)
    $('exportJsonBtn').addEventListener('click', () => {
      window.location.href = '/api/storage/export';
      showToast('Đang tải file sao lưu JSON...');
    });

    $('importJsonBtn').addEventListener('click', () => $('importFileInput').click());
    $('importFileInput').addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          state.pendingImportData = parsed;
          const tCount = Array.isArray(parsed) ? parsed.length : (Array.isArray(parsed.tasks) ? parsed.tasks.length : 0);
          const lCount = Array.isArray(parsed.time_logs) ? parsed.time_logs.length : 0;
          const existingCount = state.dashboardData?.summary?.total_tasks ?? state.allTasksForSelect.length;
          $('importSummaryText').textContent = `File “${file.name}” chứa ${tCount} công việc và ${lCount} phiên thời gian. (Hiện có ${existingCount} công việc trên hệ thống — nếu chọn Ghi đè sẽ xóa toàn bộ ${existingCount} công việc đó.)`;
          openModal('importModal');
        } catch {
          showToast('File JSON không hợp lệ hoặc bị lỗi định dạng.', 'error');
        }
      };
      reader.readAsText(file);
    });

    $('confirmImportBtn').addEventListener('click', async () => {
      if (!state.pendingImportData) return;
      const mode = document.querySelector('input[name="importMode"]:checked')?.value || 'merge';
      try {
        const res = await api('/api/storage/import', {
          method: 'POST',
          body: { mode, data: state.pendingImportData }
        });
        state.pendingImportData = null;
        closeModal('importModal');
        showToast(res.message);
        await Promise.all([loadCategories(), loadTasks(), loadAllTasksForSelect(), loadDashboard(), loadNotifications(false)]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('clearAllBtn').addEventListener('click', () => {
      showConfirm(
        'Xóa toàn bộ dữ liệu',
        'Hành động này sẽ xóa sạch toàn bộ công việc, công việc con, lịch sử thời gian và thông báo của nhóm (vẫn giữ tài khoản). Tiếp tục?',
        async () => {
          try {
            const res = await api('/api/storage/clear', { method: 'DELETE' });
            showToast(res.message);
            await Promise.all([loadCategories(), loadTasks(), loadAllTasksForSelect(), loadDashboard(), loadNotifications(false)]);
          } catch (err) {
            showToast(err.message, 'error');
          }
        }
      );
    });

    // Calendar events
    $('calPrev').addEventListener('click', () => {
      const d = state.calRefDate;
      state.calRefDate = state.calMode === 'week'
        ? new Date(d.getFullYear(), d.getMonth(), d.getDate() - 7)
        : new Date(d.getFullYear(), d.getMonth() - 1, 1);
      renderCalendar();
    });
    $('calNext').addEventListener('click', () => {
      const d = state.calRefDate;
      state.calRefDate = state.calMode === 'week'
        ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7)
        : new Date(d.getFullYear(), d.getMonth() + 1, 1);
      renderCalendar();
    });
    $('calToday').addEventListener('click', () => {
      state.calRefDate = new Date();
      renderCalendar();
    });
    document.querySelectorAll('[data-cal-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.calMode = btn.dataset.calMode;
        document.querySelectorAll('[data-cal-mode]').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        renderCalendar();
      });
    });
    $('calendarGrid').addEventListener('click', (e) => {
      const cell = e.target.closest('[data-cal-day]');
      if (cell) openDayModal(cell.dataset.calDay);
    });
    $('calendarGrid').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        const cell = e.target.closest('[data-cal-day]');
        if (cell) {
          e.preventDefault();
          openDayModal(cell.dataset.calDay);
        }
      }
    });
    $('dayModalList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-day-edit]');
      if (!btn) return;
      const task = state.allTasksForSelect.find((t) => t.id === Number(btn.dataset.dayEdit));
      closeModal('dayModal');
      if (task) openTaskModal(task);
    });
    $('dayModalAddTaskBtn').addEventListener('click', () => {
      const d = state.pendingDayDate;
      closeModal('dayModal');
      openTaskModal(null, d);
    });

    // Pomodoro events
    document.querySelectorAll('[data-pomo-phase]').forEach((btn) => {
      btn.addEventListener('click', () => resetPomodoroToPhase(btn.dataset.pomoPhase, true));
    });
    $('startTimer').addEventListener('click', startPomodoro);
    $('pauseTimer').addEventListener('click', pausePomodoro);
    $('resumeTimer').addEventListener('click', startPomodoro);
    $('stopTimer').addEventListener('click', () => resetPomodoroToPhase(state.pomo.phase, true));

    // Tracker events
    $('trackStart').addEventListener('click', startTracker);
    $('trackPause').addEventListener('click', pauseTracker);
    $('trackResume').addEventListener('click', startTracker);
    $('trackStop').addEventListener('click', stopTracker);

    $('recentLogsBody').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-log]');
      if (!btn) return;
      const id = Number(btn.dataset.delLog);
      showConfirm('Xóa phiên thời gian', 'Xóa bản ghi thời gian này khỏi lịch sử?', async () => {
        try {
          await api(`/api/time-logs/${id}`, { method: 'DELETE' });
          showToast('Đã xóa bản ghi.');
          await Promise.all([loadRecentLogs(), loadDashboard()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    // Reports events
    $('reportRange').addEventListener('change', () => {
      const isCustom = $('reportRange').value === 'custom';
      $('reportCustomDates').classList.toggle('hidden', !isCustom);
      if (isCustom && !$('reportStartDate').value) {
        const d = new Date();
        d.setDate(d.getDate() - 6);
        $('reportStartDate').value = getTodayStr(d);
        $('reportEndDate').value = getTodayStr();
      }
      if (!isCustom) loadReports();
    });
    $('applyReportFilterBtn').addEventListener('click', loadReports);
    $('exportCsvBtn').addEventListener('click', exportReportCsv);
    $('printReportBtn').addEventListener('click', () => window.print());

    // Notifications events
    document.querySelectorAll('[data-notif-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.notifFilter = btn.dataset.notifFilter;
        document.querySelectorAll('[data-notif-filter]').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-pressed', String(active));
        });
        renderNotifications();
      });
    });
    $('refreshNotifsBtn').addEventListener('click', () => loadNotifications(false));
    $('markAllReadBtn').addEventListener('click', async () => {
      try {
        await api('/api/notifications/read-all', { method: 'PATCH' });
        await loadNotifications(false);
        showToast('Đã đánh dấu tất cả là đã đọc.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
    $('notificationList').addEventListener('click', async (e) => {
      const readBtn = e.target.closest('[data-read-notif]');
      if (readBtn) {
        try {
          await api(`/api/notifications/${readBtn.dataset.readNotif}/read`, { method: 'PATCH' });
          await loadNotifications(false);
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }
      const delBtn = e.target.closest('[data-del-notif]');
      if (delBtn) {
        try {
          await api(`/api/notifications/${delBtn.dataset.delNotif}`, { method: 'DELETE' });
          await loadNotifications(false);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    // Users (Admin) events
    $('openAddUserBtn').addEventListener('click', () => openUserModal());
    $('userForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('userFormError').classList.add('hidden');
      const id = $('editUserId').value;
      const body = {
        name: $('editUserName').value.trim(),
        email: $('editUserEmail').value.trim(),
        role: $('editUserRole').value
      };
      if ($('editUserPassword').value) body.password = $('editUserPassword').value;

      try {
        if (id) {
          await api(`/api/users/${id}`, { method: 'PUT', body });
          showToast('Đã cập nhật thành viên.');
        } else {
          await api('/api/users', { method: 'POST', body });
          showToast('Đã thêm thành viên mới.');
        }
        closeModal('userModal');
        await Promise.all([loadUsers(), loadAssignees()]);
      } catch (err) {
        $('userFormError').textContent = err.message;
        $('userFormError').classList.remove('hidden');
      }
    });

    $('usersTableBody').addEventListener('change', async (e) => {
      const uid = e.target.dataset.userRole;
      if (!uid) return;
      try {
        await api(`/api/users/${uid}/role`, { method: 'PATCH', body: { role: e.target.value } });
        showToast('Đã đổi vai trò thành viên.');
        await Promise.all([loadUsers(), loadAssignees()]);
      } catch (err) {
        showToast(err.message, 'error');
        loadUsers();
      }
    });

    $('usersTableBody').addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-edit-user]');
      if (editBtn) {
        const u = (state.adminUsersCache || []).find((x) => x.id === Number(editBtn.dataset.editUser));
        if (u) openUserModal(u);
        return;
      }
      const toggleBtn = e.target.closest('[data-toggle-user]');
      if (toggleBtn) {
        const [uid, activeFlag] = toggleBtn.dataset.toggleUser.split(':');
        try {
          await api(`/api/users/${uid}/status`, { method: 'PATCH', body: { is_active: activeFlag === '1' } });
          showToast(activeFlag === '1' ? 'Đã mở khóa tài khoản.' : 'Đã khóa tài khoản.');
          await Promise.all([loadUsers(), loadAssignees()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    // Profile events
    $('profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await api('/api/auth/profile', {
          method: 'PUT',
          body: {
            name: $('profileNameInput').value.trim(),
            email: $('profileEmailInput').value.trim()
          }
        });
        state.user = data.user;
        renderUserChrome();
        showToast('Đã cập nhật hồ sơ.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    $('passwordForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const newPwd = $('newPasswordInput').value;
      const confirmPwd = $('confirmPasswordInput').value;
      if (newPwd !== confirmPwd) {
        showToast('Mật khẩu nhập lại không khớp.', 'error');
        return;
      }
      try {
        await api('/api/auth/password', {
          method: 'PUT',
          body: {
            current_password: $('currentPasswordInput').value,
            new_password: newPwd
          }
        });
        $('passwordForm').reset();
        showToast('Đã đổi mật khẩu thành công.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Settings events
    $('requestBrowserNotifBtn').addEventListener('click', async () => {
      if (!('Notification' in window)) {
        showToast('Trình duyệt không hỗ trợ thông báo desktop.', 'warning');
        return;
      }
      const perm = await Notification.requestPermission();
      updateBrowserNotifStatus();
      showToast(perm === 'granted' ? 'Đã bật quyền thông báo trình duyệt!' : 'Bạn chưa cấp quyền thông báo.', perm === 'granted' ? 'success' : 'warning');
    });

    $('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await api('/api/settings', {
          method: 'PUT',
          body: {
            reminder_enabled: $('settingReminderEnabled').checked,
            reminder_minutes: Number($('settingReminderMinutes').value) || 5,
            popup_enabled: $('settingPopupEnabled').checked,
            pomodoro_work: Number($('settingPomoWork').value) || 25,
            pomodoro_short_break: Number($('settingPomoShort').value) || 5,
            pomodoro_long_break: Number($('settingPomoLong').value) || 15,
            pomodoro_auto_switch: $('settingPomoAutoSwitch').checked,
            pomodoro_sound: $('settingPomoSound').checked
          }
        });
        state.settings = data.settings;
        if (state.pomo.status === 'idle') {
          resetPomodoroToPhase(state.pomo.phase, true);
        }
        showToast('Đã lưu cài đặt.');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Item 4: >24h tracker duration confirmation modal
    $('overLimitForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('overLimitError');
      errEl.classList.add('hidden');
      const hours = Number($('overLimitHours').value) || 0;
      const mins = Number($('overLimitMinutes').value) || 0;
      const totalSec = Math.round(hours * 3600 + mins * 60);
      if (totalSec < 1 || totalSec > 86400) {
        errEl.textContent = 'Thời lượng thực tế phải từ 1 phút đến tối đa 24 giờ.';
        errEl.classList.remove('hidden');
        return;
      }
      try {
        await saveTrackerDuration(totalSec);
        closeModal('overLimitModal');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
    $('overLimitDiscardBtn').addEventListener('click', () => {
      resetTrackerToIdle();
      closeModal('overLimitModal');
      showToast('Đã bỏ phiên đếm giờ.', 'warning');
    });

    // Item 3: Synchronize timer start/pause/stop/reset/next-session across open browser tabs
    window.addEventListener('storage', (e) => {
      const key = getTimerStorageKey();
      if (!key || e.key !== key || !e.newValue) return;
      try {
        applyTimerSnapshot(JSON.parse(e.newValue));
      } catch {
        // Ignore malformed snapshot
      }
    });

    // Re-sync wall-clock timers immediately when tab becomes visible after sleep/throttle
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.user) {
        syncPomodoroTick();
        syncTrackerTick();
      }
    });
    $('pomodoroTaskSelect').addEventListener('change', persistTimerState);
    $('trackerTaskSelect').addEventListener('change', persistTimerState);
    $('trackerModeSelect').addEventListener('change', () => {
      if (state.tracker.status === 'idle') {
        state.tracker.type = $('trackerModeSelect').value;
        persistTimerState();
      }
    });

    // Redraw charts on resize
    window.addEventListener('resize', () => {
      if (state.currentView === 'statistics') renderStatisticsCharts();
    });
  }

  // Boot
  startClock();
  bindEvents();
  initSession();
})();
