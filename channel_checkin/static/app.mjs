import { mountCheckinReport, newCheckinReportState } from './checkin-report.mjs';
import {
  coverageExport,
  coverageForTask,
  coverageImages,
  coverageSheets,
  matches,
  percent,
  reportStatus,
  reportViews,
} from './coverage.mjs';

('use strict');
const app = document.querySelector('#app');
const paths = {
  check: 'M5 12l4 4L19 6',
  left: 'm15 18-6-6 6-6',
  right: 'm9 18 6-6-6-6',
  chevron: 'm6 9 6 6 6-6',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  camera:
    'M3 7h4l2-3h6l2 3h4v13H3z M15.5 13.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  chart: 'M4 4v16h16M8 15v-3m5 3V8m5 7V5',
  sliders: 'M4 7h16M4 17h16m-11-13v6m6 4v6',
  cal: 'M4 6h16v14H4z M4 10h16M8 4v4m8-4v4',
  search: 'M15 10a5 5 0 1 1-10 0 5 5 0 0 1 10 0Zm-1.5 3.5 5 5',
  image: 'M3 4h18v16H3z M3 16l5-5 4 4 3-3 6 6 M15 8h.01',
  down: 'M12 4v11m-4-4 4 4 4-4M4 16v4h16v-4',
  plus: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  stamp: 'M6 20h12M4 16h16v-2l-4-2V8a4 4 0 0 0-8 0v4l-4 2z',
};
const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
const safe = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (ch) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        ch
      ],
  );
const byId = (id) => document.getElementById(id);
const calendar = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const clock = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const timestamp = (date) => `${calendar.format(date)} ${clock.format(date)}`;
const serverClock = () => new Date(Date.now() + serverClockOffset);
const today = () => calendar.format(serverClock());
const offset = (days, base = serverClock().getTime()) =>
  calendar.format(new Date(base + days * 86400000));
let channels = [],
  branches = [],
  tasks = [],
  accounts = [];
let serverClockOffset = 0;
const branchByCode = new Map();
const branchName = (code) => branchByCode.get(code)?.name || code;
let session = null,
  page = 'login',
  form = null,
  detail = null,
  editTask = null,
  editPerson = null,
  toastTime;
let tab = 'people';
const filters = { q: '', status: '', activity: '' };
const reportFilters = () => ({
  q: '',
  status: '',
  channel: '',
  district: '',
  min: '',
  max: '',
  order: 'name',
  dir: 1,
  expanded: new Set(),
});
const checkinReports = { records: newCheckinReportState(), totals: newCheckinReportState(true) };
const report = {
  taskId: null,
  view: 'branch',
  from: '',
  to: '',
  ...reportFilters(),
};
const navButton = (where, label, cls = '') =>
  `<button class="btn ${cls}" type="button" data-go="${where}">${label}</button>`;
const statusTag = (checked) =>
  `<span class="tag ${checked ? 'ok' : 'wait'}">${checked ? '已打卡' : '未打卡'}</span>`;
const taskStatus = (task) =>
  task.end < today() ? 'expired' : task.start > today() ? 'upcoming' : 'active';
const activityLabel = {
  active: '有效任务',
  expired: '过期任务',
  upcoming: '未开始',
};
const period = (task) => `${task.start} 至 ${task.end}`;
const owned = (task) =>
  task.assignments.filter((item) => item.channel === session.channel);
const pending = (task) =>
  task && taskStatus(task) === 'active'
    ? owned(task).filter((item) => !item.record)
    : [];
const taskFor = (id) => tasks.find((task) => task.id === Number(id));

async function api(path, method = 'GET', data) {
  const headers = { 'X-Requested-With': 'ChannelCheckin' };
  const options = { method, headers, cache: 'no-store' };
  if (data instanceof FormData) {
    options.body = data;
  } else if (data !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(data);
  }
  let response;
  try {
    response = await fetch(`/daka/api${path}`, options);
  } catch {
    throw new Error('连接失败，请检查网络后重试。');
  }
  if (response.ok && (path === '/template' || /\.(xlsx|zip)$/.test(path) || path === '/photos/preview'))
    return response.blob();
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = new Error(result?.error || '请求失败，请稍后重试。');
    error.status = response.status;
    throw error;
  }
  return result;
}

let identityEpoch = 0;
let historySession = null;

async function refresh(epoch = identityEpoch) {
  if (epoch !== identityEpoch) return false;
  let data;
  try {
    data = await api('/data');
  } catch (error) {
    if (epoch !== identityEpoch) return false;
    throw error;
  }
  if (epoch !== identityEpoch) return false;
  session = data.user;
  channels = data.channels;
  branches = data.branches;
  tasks = data.tasks;
  accounts = data.accounts || [];
  serverClockOffset = Date.parse(data.serverTime) - Date.now();
  branchByCode.clear();
  branches.forEach((branch) => branchByCode.set(branch.code, branch));
  return true;
}

function clearSession() {
  identityEpoch += 1;
  navigation = null;
  historySession = null;
  if (passwordDialog.open) passwordDialog.close();
  if (byId('photo-dialog').open) byId('photo-dialog').close();
  session = detail = editPerson = editTask = null;
  channels = branches = tasks = accounts = [];
  branchByCode.clear();
  tab = 'people';
  Object.assign(filters, { q: '', status: '', activity: '' });
  Object.assign(report, {
    taskId: null,
    view: 'branch',
    from: '',
    to: '',
    ...reportFilters(),
  });
  checkinReports.records = newCheckinReportState();
  checkinReports.totals = newCheckinReportState(true);
  go('login', 'replace');
}

function failure(error, field, epoch = identityEpoch) {
  if (epoch !== identityEpoch) return;
  if (error.status === 401 && session) {
    clearSession();
    message('登录已失效，请重新登录。');
  } else if (field?.isConnected) {
    field.textContent = error.message;
  } else {
    message(error.message);
  }
}

function lockControls(element) {
  const enabled = [
    ...element.querySelectorAll('input, select, textarea, button'),
  ].filter((item) => !item.disabled);
  enabled.forEach((item) => {
    item.disabled = true;
  });
  return () =>
    enabled.forEach((item) => {
      item.disabled = false;
    });
}
const search = (id, placeholder, value = '') =>
  `<div class="search">${icon('search')}<input class="input" type="search" id="${id}" aria-label="${placeholder}" placeholder="${placeholder}" value="${safe(value)}" autocomplete="off"></div>`;
const select = (id, label, list, value, required = false) =>
  `<label class="field"><span class="control-label">${label}</span><select id="${id}"${required ? ' required' : ''}>${list.map(([key, name]) => `<option value="${safe(key)}" ${String(key) === String(value) ? 'selected' : ''}>${safe(name)}</option>`).join('')}</select></label>`;
const optsStatus = [
  ['', '全部'],
  ['done', '已打卡'],
  ['open', '未打卡'],
];
const backNames = {
  home: '返回首页',
  tasks: '返回任务打卡',
  stats: '返回任务打卡统计',
  records: '返回打卡记录',
  totals: '返回总打卡统计',
  manage: '返回管理配置',
};
const pageHead = (title, description, backPage = 'home', aside = '') =>
  `<div class="page-head"><div><button class="btn ghost back" type="button" data-return="${backPage}">${icon('left')}${backNames[backPage]}</button><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div>${aside}</div>`;
const brand = () =>
  `<a class="brand" href="#" data-go="${session ? 'home' : 'login'}"><span class="brand-mark">${icon('stamp')}</span><strong>渠道打卡</strong></a>`;
function accountMenu() {
  const label = session.role === 'admin' ? '分行管理员' : session.channel;
  return `<details class="account-menu" id="account-menu"><summary><span>${safe(label)}</span><span class="account-separator" aria-hidden="true"></span><span>${safe(session.name)}</span>${icon('chevron')}</summary><div class="account-dropdown"><button type="button" data-action="change-password">修改密码</button><button type="button" data-action="logout">退出登录</button></div></details>`;
}
function message(text) {
  clearTimeout(toastTime);
  byId('toast').textContent = text;
  toastTime = setTimeout(() => {
    byId('toast').textContent = '';
  }, 2750);
}
function render() {
  byId('top').innerHTML = brand() + (session ? accountMenu() : '');
  app.className = [
    'checkin',
    'detail',
    'success',
    'taskEdit',
    'personEdit',
  ].includes(page)
    ? 'narrow'
    : '';
  app.innerHTML = {
    login: renderLogin,
    home: renderHome,
    tasks: renderTasks,
    checkin: renderCheckin,
    detail: renderDetail,
    success: renderSuccess,
    stats: renderStats,
    records: renderCheckinReportPage,
    totals: renderCheckinReportPage,
    manage: renderManage,
    taskEdit: renderTaskEdit,
    personEdit: renderPersonEdit,
  }[page]();
  if (page === 'tasks') updateTaskRows();
  if (page === 'stats' && tasks.length) updateStats();
  if (page === 'checkin') updatePhotos();
  if (page === 'records' || page === 'totals') {
    const source = page;
    const epoch = identityEpoch;
    mountCheckinReport(byId('checkin-report'), {
      state: checkinReports[source], admin: source === 'totals', branches, channels,
      serverClock, offset, select, dateField, safe, api,
      exportControls: byId('checkin-report-exports'),
      onExport: (format, snapshot) =>
        exportReport(format, { ...snapshot, exportedAt: timestamp(serverClock()) }, '/checkin-reports.xlsx'),
      onError: (error, field) => failure(error, field, epoch),
      onRecord: (id) => void openRecord(id, source),
    });
  }
}

function renderCheckinReportPage() {
  const total = page === 'totals';
  return `${pageHead(total ? '总打卡统计' : '打卡记录', '', 'home', total ? reportExportButtons(true) : '')}<section class="panel" id="checkin-report"></section>`;
}

function historyEntry() {
  return history.state?.channelCheckin;
}

function rememberPage(next, mode) {
  if (mode === 'restore') return;
  if (next === 'login') {
    history.replaceState(null, '');
    return;
  }
  const previous = historyEntry();
  const sameSession = previous?.scope === historySession;
  const replace =
    mode === 'replace' || !sameSession || previous.route.page === next;
  const route = { page: next };
  if (next === 'manage') route.tab = tab;
  if (next === 'personEdit') route.id = editPerson.id;
  if (next === 'taskEdit') route.id = editTask.id;
  if (next === 'checkin')
    Object.assign(route, { id: form.taskId, code: form.code, back: form.back, checkinMode: form.mode });
  if (next === 'detail' || next === 'success') {
    Object.assign(route, {
      recordId: detail.id,
      back: detail.back,
    });
  }
  const entry = {
    scope: historySession,
    owner: session.id,
    route,
    parent: sameSession
      ? replace
        ? previous.parent
        : previous.route.page
      : null,
  };
  history[replace ? 'replaceState' : 'pushState'](
    { channelCheckin: entry },
    '',
  );
}

function go(next, mode = 'push') {
  if (!session && next !== 'login') return;
  if (
    ['stats', 'totals', 'manage', 'taskEdit', 'personEdit'].includes(next) &&
    session?.role !== 'admin'
  )
    return;
  if (page === 'checkin' && form && next !== 'checkin' && next !== 'success') {
    form.photos.forEach((photo) => URL.revokeObjectURL(photo.url));
    form = null;
  }
  rememberPage(next, mode);
  page = next;
  render();
  window.scrollTo(0, 0);
}

function restorePage(entry) {
  if (
    !session ||
    !entry ||
    entry.scope !== historySession ||
    entry.owner !== session.id
  )
    return false;
  const { route } = entry;
  switch (route.page) {
    case 'home':
    case 'tasks':
    case 'records':
      if (route.page !== 'home' && session.role !== 'channel') return false;
      go(route.page, 'restore');
      return true;
    case 'stats':
    case 'totals':
    case 'manage':
      if (session.role !== 'admin') return false;
      if (route.page === 'manage')
        tab = route.tab === 'tasks' ? 'tasks' : 'people';
      go(route.page, 'restore');
      return true;
    case 'checkin':
      if (session.role !== 'channel') return false;
      start(route.id, route.code, 'restore', route.back, route.checkinMode);
      return true;
    case 'detail':
    case 'success': {
      if (!route.recordId) return false;
      void openRecord(route.recordId, route.back, route.page, 'restore');
      return true;
    }
    case 'personEdit':
      if (
        session.role !== 'admin' ||
        (route.id && !accounts.some((item) => item.id === route.id))
      )
        return false;
      startPerson(route.id, 'restore');
      return true;
    case 'taskEdit':
      if (session.role !== 'admin' || (route.id && !taskFor(route.id)))
        return false;
      startTaskEdit(route.id, 'restore');
      return true;
    default:
      return false;
  }
}

function startPageHistory(restore) {
  const entry = historyEntry();
  historySession =
    restore && entry?.owner === session.id ? entry.scope : crypto.randomUUID();
  if (!restore || !restorePage(entry)) go('home', 'replace');
}

function returnTo(target) {
  const entry = historyEntry();
  if (entry?.scope === historySession && entry.parent === target)
    history.back();
  else void openPage(target, 'replace');
}

window.addEventListener('popstate', () => {
  navigation = null;
  document
    .querySelectorAll('dialog[open]')
    .forEach((dialog) => dialog.close('cancel'));
  if (!restorePage(historyEntry())) go(session ? 'home' : 'login', 'replace');
});
function renderLogin() {
  return `<section class="login"><form class="login-form" id="login-form"><div><h1>账号登录</h1><p class="muted small">使用管理端开通的账号</p></div><label class="field">账号<input name="phone" placeholder="请输入账号" type="text" autocapitalize="none" spellcheck="false" autocomplete="username" required></label><label class="field">密码<input name="password" placeholder="请输入密码" type="password" autocomplete="current-password" required></label><div class="error" id="login-error" role="alert"></div><button class="btn primary full" type="submit">登录</button></form></section>`;
}
function renderHome() {
  const admin = session.role === 'admin';
  const task = admin ? null : tasks.find((t) => taskStatus(t) === 'active' && owned(t).length);
  const items = task ? owned(task) : [];
  const done = items.filter((item) => item.record).length;
  const progress = percent(done, items.length);
  const hero = `<section class="home-hero">
    <img class="hero-image" src="/daka/assets/home-calendar.webp" width="1774" height="887" alt="" fetchpriority="high">
    <div class="hero-copy">
      ${task ? '<p class="hero-context">当前任务</p>' : ''}
      <h1 class="hero-title">${safe(task?.title || (admin ? '您是管理员，暂无支行覆盖任务' : '暂无支行服务任务'))}</h1>
      ${task ? `<p class="hero-period">${icon('cal')}<span>${period(task)}</span></p>` : ''}
    </div>
  </section>`;
  const summary = task
    ? `<section class="hero-progress" aria-labelledby="home-progress-title">
        <div class="hero-progress-head">
          <h2 id="home-progress-title">打卡进度</h2>
          <span>共 ${items.length} 家支行</span>
        </div>
        <dl class="hero-progress-metrics">
          <div><dt>已打卡</dt><dd>${done}</dd></div>
          <div><dt>待打卡</dt><dd>${items.length - done}</dd></div>
          <div><dt>打卡率</dt><dd>${progress}<span>%</span></dd></div>
        </dl>
        <div class="progress" role="progressbar" aria-label="支行打卡进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><i style="width:${progress}%"></i></div>
      </section>`
    : '';
  const actions = admin
    ? [
      ['stats', 'chart', '任务打卡统计', '查看任务覆盖进度'],
      ['totals', 'chart', '总打卡统计', '查看全部打卡和明细'],
      ['manage', 'sliders', '管理配置', '管理人员和安排任务'],
    ]
    : [
      ['tasks', 'list', '任务打卡', '查看负责支行和完成状态'],
      ['start', 'camera', '自由打卡', '选择支行并上传培训照片'],
      ['records', 'cal', '打卡记录', '查询本渠道打卡明细'],
    ];
  const actionsHtml = `<div class="home-grid">${actions.map(([where, glyph, label, description]) => `<button type="button" data-go="${where}" class="action ${where === 'tasks' ? 'highlight' : where === 'start' ? 'secondary' : ''}"><span class="action-icon">${icon(glyph)}</span><span class="action-label"><strong>${label}</strong><small>${description}</small></span>${icon('right')}</button>`).join('')}</div>`;
  return `<div class="home-list">${hero}${summary}${actionsHtml}</div>`;
}
function renderTasks() {
  return `${pageHead('任务打卡', '查看本渠道负责的支行及打卡进度。')}<section class="panel"><div class="controls">${search('task-search', '搜索支行名称或编号', filters.q)}${select('task-status', '打卡状态', optsStatus, filters.status)}${select(
    'task-activity',
    '任务状态',
    [
      ['', '全部'],
      ['active', '有效任务'],
      ['expired', '过期任务'],
      ['upcoming', '未开始'],
    ],
    filters.activity,
  )}</div><div id="task-rows"></div></section>`;
}
function updateTaskRows() {
  const groups = tasks
    .map((task) => ({
      task,
      items: owned(task).filter(
        (a) =>
          matches(filters.q, branchName(a.code), a.code) &&
          (!filters.status ||
            Boolean(a.record) === (filters.status === 'done')),
      ),
    }))
    .filter(
      ({ task, items }) =>
        items.length &&
        (!filters.activity || taskStatus(task) === filters.activity),
    );
  byId('task-rows').innerHTML =
    groups
      .map(
        ({ task, items }) =>
          `<div class="group-label"><div><h3>${safe(task.title)}</h3><p class="muted small">截止 ${task.end} · ${items.length} 家</p></div><span class="tag ${taskStatus(task) === 'active' ? 'ok' : ''}">${activityLabel[taskStatus(task)]}</span></div><div class="task-list">${items
            .map((a) => {
              const click = a.record
                ? `data-detail="${task.id}:${safe(encodeURIComponent(a.code))}"`
                : taskStatus(task) === 'active'
                  ? `data-start="${task.id}:${safe(encodeURIComponent(a.code))}"`
                  : 'disabled';
              return `<button class="task-row" ${click} type="button"><span><strong>${safe(branchName(a.code))}</strong><small>${a.record ? `${a.record.time} · ${safe(a.record.person)}` : `截止 ${task.end}`}</small></span>${statusTag(a.record)}${click === 'disabled' ? '<span></span>' : icon('right')}</button>`;
            })
            .join('')}</div>`,
      )
      .join('') || '<div class="empty">没有符合条件的打卡任务</div>';
}
function start(
  taskId,
  code = '',
  mode = 'push',
  back = page === 'tasks' ? 'tasks' : 'home',
  checkinMode = taskId || back === 'tasks' ? 'task' : 'free',
) {
  const available = checkinMode === 'task' ? availableTasks() : [];
  const task = taskId ? available.find((item) => item.id === Number(taskId)) : available[0];
  if (page === 'checkin' && form)
    form.photos.forEach((photo) => URL.revokeObjectURL(photo.url));
  form = { taskId: task?.id, mode: checkinMode, code: '', back, note: '', photos: [] };
  if (checkinBranches().some((branch) => branch.code === code)) form.code = code;
  go('checkin', mode);
}

const checkinModes = { free: '自由打卡', task: '任务打卡' };
const availableTasks = () => tasks.filter((task) => pending(task).length);
const checkinBranches = () => form.mode === 'free' ? branches :
  pending(taskFor(form.taskId)).map(({ code }) => branchByCode.get(code));
function infoFields(time, channel, person) {
  return `<div class="inline-info"><div><small>打卡时间</small><strong class="mono">${safe(time)}</strong></div><div><small>打卡渠道</small><strong>${safe(channel || '未绑定渠道')}</strong></div><div><small>打卡人</small><strong>${safe(person)}</strong></div></div>`;
}
function renderCheckin() {
  const taskMode = form.mode === 'task';
  const available = taskMode ? availableTasks() : [];
  const choices = available.map((task) => [task.id, task.title]);
  if (!form.taskId) choices.unshift(['', available.length ? '请选择打卡任务' : '暂无可打卡任务']);
  const title = form.back === 'tasks' ? '任务打卡' : '自由打卡';
  return `${pageHead(title, '', form.back)}<form class="panel stack" id="checkin-form">${infoFields(`${timestamp(serverClock())}（提交时记录）`, session.channel, session.name)}
    ${form.back === 'tasks' ? '' : select('checkin-mode', '打卡方式', Object.entries(checkinModes), form.mode)}
    ${taskMode ? select('checkin-task', '打卡任务', choices, form.taskId || '') : ''}
    <div class="field"><label for="branch-picker">分支行 <span class="required">*</span></label><div class="picker"><input class="input" id="branch-picker" type="search" role="combobox" aria-expanded="false" aria-controls="branch-choices" autocomplete="off" placeholder="选择或搜索支行" value="${form.code ? safe(branchName(form.code)) : ''}"><div id="branch-choices" class="choices" aria-label="可打卡支行" hidden></div></div><small>${taskMode ? '搜索本任务中由你所在渠道负责的支行' : '可搜索支行名称、编号或所属综支'}</small></div>
    <div class="field"><label>培训照片 <span class="required">*</span> <small id="photo-count" aria-live="polite"></small></label><div id="photo-grid" class="photo-grid"></div><div class="row photo-actions"><label class="btn file-label" id="take-label">${icon('camera')}拍照<input class="visually-hidden" type="file" id="camera-input" accept="image/*" capture="environment" aria-label="拍照"></label><label class="btn file-label" id="album-label">${icon('image')}从相册选<input class="visually-hidden" type="file" id="file-input" accept="image/*" multiple aria-label="从相册选"></label></div></div>
    <label class="field">备注 <small>选填</small><textarea id="checkin-note" maxlength="500" placeholder="可填写培训主题或现场情况">${safe(form.note)}</textarea></label><div class="error" id="checkin-error" role="alert"></div><div class="submit-row"><button class="btn primary" type="submit">提交打卡</button></div></form>`;
}
function updatePicker(query = '') {
  const list = byId('branch-choices');
  if (!list) return;
  const items = checkinBranches().filter((branch) =>
    matches(query, branch.name, branch.code, branch.district),
  );
  list.innerHTML =
    items
      .map(
        (branch) =>
          `<button class="choice" type="button" data-branch="${safe(branch.code)}"><strong>${safe(branch.name)}</strong><small>${safe(branch.code)}${branch.district ? ` · ${safe(branch.district)}` : ''}</small></button>`,
      )
      .join('') || '<div class="empty">没有符合条件的支行</div>';
  list.hidden = false;
  byId('branch-picker').setAttribute('aria-expanded', 'true');
}
function closePicker() {
  const list = byId('branch-choices');
  if (!list) return;
  list.hidden = true;
  byId('branch-picker').setAttribute('aria-expanded', 'false');
}
function photosHtml(photos, editable) {
  return photos
    .map(
      (photo, i) =>
        `<div class="photo">${editable ? `${photo.preparing ? '<span class="photo-phase">正在处理</span>' : `<img src="${safe(photo.url)}" alt="培训照片 ${i + 1}">`}<button type="button" data-remove-photo="${i}" aria-label="移除照片 ${i + 1}">${icon('close')}</button>` : `<a href="${safe(photo)}" target="_blank" rel="noopener" data-photo="${i}" aria-label="查看培训照片 ${i + 1}"><img src="${safe(photo)}" alt="培训照片 ${i + 1}"></a>`}</div>`,
    )
    .join('');
}
function updatePhotos() {
  if (!byId('photo-grid') || form.submitting) return;
  byId('photo-grid').innerHTML = photosHtml(form.photos, true);
  byId('photo-grid').hidden = !form.photos.length;
  byId('photo-count').textContent = `（${form.photos.length}/5）`;
  byId('camera-input').disabled = byId('file-input').disabled =
    form.photos.length === 5;
  byId('checkin-form').querySelector('button[type="submit"]').disabled =
    form.photos.some((photo) => photo.preparing);
}

async function preparePhoto(draft, photo) {
  const epoch = identityEpoch;
  const current = () => form === draft && draft.photos.includes(photo);
  try {
    const image = new Image();
    image.src = photo.url;
    try {
      await image.decode();
    } catch {
      if (!current()) return;
      const body = new FormData();
      body.set('photo', photo.file);
      const preview = await api('/photos/preview', 'POST', body);
      if (!current()) return;
      URL.revokeObjectURL(photo.url);
      photo.file = new File([preview], 'training.jpg', { type: 'image/jpeg' });
      photo.url = URL.createObjectURL(photo.file);
    }
  } catch (error) {
    if (!current()) return;
    draft.photos.splice(draft.photos.indexOf(photo), 1);
    URL.revokeObjectURL(photo.url);
    failure(error, byId('checkin-error'), epoch);
  } finally {
    photo.preparing = false;
    if (form === draft) updatePhotos();
  }
}
function renderDetail() {
  if (!detail) return '<p class="panel empty" role="status">正在加载打卡详情…</p>';
  const { code, branch, district, time, channel, person, mode, task, photos, note, back, canDelete } = detail;
  const deleteButton = canDelete
    ? '<div class="submit-row"><button class="btn danger" type="button" data-action="delete-checkin">删除打卡</button></div>'
    : '';
  return `${pageHead('打卡详情', safe(task || checkinModes[mode]), back, statusTag(true))}<section class="panel stack">${infoFields(time, channel, person)}<div><h3>分支行</h3><p class="muted">${[branch, code, district].filter(Boolean).map(safe).join(' · ')}</p></div><div class="stack"><h3>培训照片</h3><div class="photo-grid">${photosHtml(photos, false)}</div></div><div><h3>备注</h3><p class="muted literal">${safe(note || '未填写')}</p></div>${deleteButton}</section>`;
}
function renderSuccess() {
  if (!detail) return '<p class="panel empty" role="status">正在加载打卡记录…</p>';
  return `<section class="panel success"><div class="success-icon">${icon('check')}</div><h1>打卡成功</h1><p class="muted">${safe(detail.task || checkinModes[detail.mode])} · ${safe(detail.branch)}</p><div class="row"><button class="btn primary" type="button" data-return="${detail.back}">${backNames[detail.back]}</button>${navButton('detail', '查看本次记录')}</div></section>`;
}
function reportTag(item) {
  return `<span class="tag ${item.checked ? 'ok' : 'wait'}">${reportStatus(item)}</span>`;
}
function selectReportTask(task) {
  Object.assign(report, reportFilters(), { taskId: task.id, from: task.start, to: task.end });
}
function reportData() {
  return coverageForTask(taskFor(report.taskId), report, branchByCode);
}

function dateField(id, label, value) {
  return `<label class="field"><span class="control-label">${label}</span><input type="date" id="${id}" value="${value}"></label>`;
}
function numberField(id, label, value) {
  return `<label class="field"><span class="control-label">${label}</span><input type="number" id="${id}" min="0" max="100" step="0.1" inputmode="decimal" placeholder="${id === 'rate-min' ? '0' : '100'}" value="${safe(value)}"></label>`;
}
function reportExportButtons(total = false) {
  const buttons = [
    ['png', 'export-image', '导出图片'],
    ['xlsx', 'export-excel', '导出 Excel'],
  ];
  return `<div class="row report-exports"${total ? ' id="checkin-report-exports"' : ''}>
    ${buttons.map(([format, action, label]) => `<button type="button" class="btn" ${total
      ? `data-checkin-export="${format}" disabled` : `data-action="${action}"`}>${icon('down')}${label}</button>`).join('')}
  </div>`;
}

function renderStats() {
  const description = '按任务查看渠道服务覆盖进度';
  if (!tasks.length)
    return pageHead('任务打卡统计', description) + '<section class="panel empty">暂无打卡任务</section>';
  if (!taskFor(report.taskId)) selectReportTask(tasks[0]);

  const { task, channels, districts } = reportData();
  const { view } = report;
  const branchView = view === 'branch';
  const tabs = Object.entries(reportViews).map(([key, { label }]) =>
    `<button type="button" data-report="${key}" aria-pressed="${view === key}">${label}视图</button>`
  ).join('');
  const channelFilter = select('report-channel', branchView ? '归属渠道' : '渠道',
    [['', '全部渠道'], ...channels.map((name) => [name, name])], report.channel);
  const districtFilter = select('report-district', branchView ? '所属综支' : '综支',
    [['', '全部综支'], ...districts.map((name) => [name, name])], report.district);
  return `${pageHead('任务打卡统计', description, 'home', reportExportButtons())}
    <section class="panel stat-panel"><div class="section-head row between"><div class="task-choice">${select(
      'report-task', '统计任务', tasks.map((t) => [t.id, t.title]), task.id,
    )}</div><div class="tabs" aria-label="统计视图">${tabs}</div></div>
    <div class="range-controls">${dateField('report-from', '打卡起始日期', report.from)}${dateField('report-to', '打卡结束日期', report.to)}<button type="button" class="btn ghost" data-action="clear-dates">清除日期</button></div>
    <div class="error" id="report-error" role="alert"></div><div id="metrics"></div>
    <div class="controls">${search('report-search', reportViews[view].search, report.q)}
    ${branchView
      ? select('report-status', '打卡状态', [['', '全部'], ['done', '已覆盖'], ['open', '未覆盖']], report.status) + districtFilter + channelFilter
      : (view === 'channel' ? channelFilter : districtFilter) + numberField('rate-min', '覆盖率下限 %', report.min) + numberField('rate-max', '覆盖率上限 %', report.max)
    }</div><div id="report-table"></div></section>`;
}
function headCell([key, label]) {
  const selected = report.order === key;
  return `<th scope="col"${selected ? ` aria-sort="${report.dir === 1 ? 'ascending' : 'descending'}"` : ''}><button type="button" data-sort="${key}">${label}<span aria-hidden="true">${selected ? (report.dir === 1 ? '↑' : '↓') : '↕'}</span></button></th>`;
}
function reportBranchLink(task, item) {
  return item.checked
    ? `<button class="table-link" type="button" data-detail="${task.id}:${safe(encodeURIComponent(item.code))}">${safe(item.name)}</button>`
    : `<span>${safe(item.name)}</span>`;
}
function updateStats() {
  const { task, summary, rows } = reportData();
  const { view, from, to, min, max, expanded } = report;
  const branchView = view === 'branch';
  const invalidDate = from && to && from > to;
  const invalidRate = !branchView && (
    [min, max].some((value) => value !== '' && (Number(value) < 0 || Number(value) > 100)) ||
    (min !== '' && max !== '' && Number(min) > Number(max))
  );
  byId('report-error').textContent = invalidDate
    ? '结束日期需在起始日期当天或之后。'
    : invalidRate ? '覆盖率范围需在 0%～100% 内，且下限不大于上限。' : '';
  document.querySelector('[data-action="clear-dates"]').hidden = !from && !to;
  document.querySelectorAll('.report-exports button').forEach((button) => {
    button.disabled = Boolean(invalidDate || invalidRate);
  });
  byId('metrics').innerHTML = invalidDate ? '' :
    `<div class="metrics${branchView ? '' : ' grouped-metrics'}">
      ${summary.map((card) => `<div class="metric">${card.map(([label, value]) =>
        `<div><small>${label}</small><strong>${value}</strong></div>`
      ).join('')}</div>`).join('')}
    </div><p class="muted small">总数按整个任务计算，覆盖情况按所选日期统计。</p>`;
  if (invalidDate || invalidRate) {
    byId('report-table').innerHTML = '';
    return;
  }
  const { columns, label } = reportViews[view];
  const body = branchView
    ? rows.map((item) => `<tr>
        <td>${reportBranchLink(task, item)}</td><td>${safe(item.district || '—')}</td><td>${safe(item.channel)}</td><td>${reportTag(item)}</td>
      </tr>`)
    : rows.map((group) => {
        const open = expanded.has(group.name);
        const main = `<tr><td><button class="table-link" type="button" data-expand="${safe(group.name)}" aria-expanded="${open}"><span aria-hidden="true">${open ? '−' : '+'}</span> ${safe(group.name)}</button></td><td class="mono">${group.total}</td><td class="mono">${group.done}</td><td class="ratenum">${group.rate}%</td></tr>`;
        if (!open) return main;
        const lines = group.items.map((item) => `<div class="expand-line">
          <span>${view === 'channel' ? `<small class="muted">${safe(item.district || '—')}</small> · ` : ''}${reportBranchLink(task, item)}</span>
          ${reportTag(item)}
        </div>`).join('');
        return main + `<tr class="group-expand"><td colspan="${columns.length}">${lines}</td></tr>`;
      });
  byId('report-table').innerHTML =
    `<div class="table-scroll"><table class="coverage-table"><thead><tr>${columns.map(headCell).join('')}</tr></thead><tbody>${body.join('') || `<tr><td colspan="${columns.length}" class="empty">没有符合筛选条件的记录</td></tr>`}</tbody></table></div><p class="small muted table-count">${label} · 共 ${rows.length} 条</p>`;
}
function saveDownload(url, name) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  saveDownload(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function exportReport(format, snapshot = coverageExport(reportData(), report, timestamp(serverClock())),
                            workbookPath = '/coverage.xlsx') {
  const epoch = identityEpoch;
  try {
    let blob;
    let extension = format;
    if (format === 'png') {
      const images = await coverageImages(snapshot);
      if (epoch !== identityEpoch) return;
      blob = images[0];
      if (images.length > 1) {
        const data = new FormData();
        for (const image of images) data.append('pages', image, 'page.png');
        blob = await api('/coverage-images.zip', 'POST', data);
        extension = 'zip';
      }
    } else {
      blob = await api(workbookPath, 'POST', coverageSheets(snapshot));
    }
    if (epoch !== identityEpoch) return;
    downloadBlob(blob, `渠道打卡-${snapshot.title}-${snapshot.viewLabel}-${today()}.${extension}`);
    message(format === 'png' ? '已导出统计图片' : '已导出统计 Excel');
  } catch (error) {
    failure(error, null, epoch);
  }
}

function accountRow(person, protectedAdminId) {
  const protectedAdmin = person.id === protectedAdminId;
  const current = person.id === session.id;
  const disabled = protectedAdmin
    ? ' disabled aria-describedby="last-admin-help"'
    : '';
  return `<div class="account-grid">
    <div>
      <div class="row">
        <strong>${safe(person.name)}</strong>
        <span class="tag ${person.active ? 'ok' : ''}">${person.active ? '启用' : '已停用'}</span>
        ${person.role === 'admin' ? '<span class="small muted">分行管理员</span>' : ''}
        ${current ? '<span class="small muted">当前登录</span>' : ''}
      </div>
      <p class="small muted">${person.channel ? `${safe(person.channel)} · ` : ''}${safe(person.phone)}</p>
      ${protectedAdmin ? '<p id="last-admin-help" class="small muted">至少保留一名启用的管理员。</p>' : ''}
    </div>
    <div class="row">
      <button class="btn" type="button" data-person-edit="${person.id}">编辑</button>
      <button class="btn" type="button" data-person-toggle="${person.id}"${disabled}>${person.active ? '停用' : '启用'}</button>
      <button class="btn danger" type="button" data-person-delete="${person.id}"${disabled}>删除</button>
    </div>
  </div>`;
}

function renderManage() {
  const people = tab === 'people';
  const activeAdmins = accounts.filter(
    (person) => person.role === 'admin' && person.active,
  );
  const protectedAdminId =
    activeAdmins.length === 1 ? activeAdmins[0].id : null;
  return `${pageHead('管理配置', '管理渠道账号与支行培训安排。')}<section class="panel"><div class="section-head row between"><div class="tabs" aria-label="管理配置"><button type="button" data-manage="people" aria-pressed="${people}">人员管理</button><button type="button" data-manage="tasks" aria-pressed="${!people}">任务安排</button></div><button class="btn primary" type="button" ${people ? 'data-person-edit="new"' : 'data-task-edit="new"'}>${icon('plus')}${people ? '创建账号' : '创建任务'}</button></div>${people ? accounts.map((person) => accountRow(person, protectedAdminId)).join('') : tasks.map((t) => `<div class="account-grid"><div><div class="row"><strong>${safe(t.title)}</strong><span class="tag ${taskStatus(t) === 'active' ? 'ok' : ''}">${activityLabel[taskStatus(t)]}</span></div><p class="small muted">${period(t)} · ${t.assignments.length} 家支行</p></div><button class="btn" type="button" data-task-edit="${t.id}">查看并修改</button></div>`).join('')}</section>`;
}
function startPerson(id, mode = 'push') {
  const p = accounts.find((p) => p.id === Number(id));
  editPerson = p
    ? { ...p }
    : {
        name: '',
        channel: '',
        phone: '',
        password: '123456',
        role: 'channel',
        active: true,
      };
  go('personEdit', mode);
}
function renderPersonEdit() {
  const p = editPerson;
  const role = p.id
    ? `<div class="field"><span class="control-label">角色</span><strong>${p.role === 'admin' ? '分行管理员' : '渠道人员'}</strong></div>`
    : select('person-role', '角色', [['channel', '渠道人员'], ['admin', '分行管理员']], p.role, true);
  return `${pageHead(p.id ? '编辑账号' : '创建账号', '', 'manage')}
    <form class="panel stack" id="person-form">
      <div class="two"><label class="field">姓名<input name="name" value="${safe(p.name)}" maxlength="30" required></label>${role}</div>
      <div id="person-channel-field"${p.role === 'admin' ? ' hidden' : ''}>
        ${p.role === 'admin' ? '' : select('person-channel', '渠道', [['', '请选择渠道'], ...channels.map((c) => [c, c])], p.channel, true)}
      </div>
      <div class="two"><label class="field">账号<input name="phone" type="text" autocapitalize="none" spellcheck="false" maxlength="30" pattern="[a-z]+|1[0-9]{10}" value="${safe(p.phone)}" title="请输入小写字母账号或 11 位手机号" required></label>
      <label class="field">${p.id ? '重置密码' : '初始密码'}<input name="password" ${p.id ? 'placeholder="留空保持现有密码"' : 'required value="123456"'} type="text" minlength="6" autocomplete="off"></label></div>
      <div class="error" id="person-error" role="alert"></div><div class="submit-row"><button class="btn primary" type="submit">${p.id ? '保存修改' : '创建账号'}</button></div>
    </form>`;
}
function startTaskEdit(id, mode = 'push') {
  const t = taskFor(id);
  editTask = t
    ? {
        ...t,
        assignments: t.assignments.map((a) => ({ ...a })),
        importInfo: '',
        query: '',
      }
    : {
        title: '',
        start: today(),
        end: offset(14),
        assignments: [],
        importInfo: '',
        query: '',
      };
  go('taskEdit', mode);
}
function assignmentRow(a, index) {
  const name = branchByCode.get(a.code)?.name;
  if (a.record)
    return `<div class="assignment-grid"><strong>${safe(name)}</strong><span class="mono">${safe(a.code)}</span><span>${safe(a.channel)}</span>${statusTag(true)}</div>`;
  return `<div class="assignment-grid">
    <strong data-branch-name>${safe(name || '—')}</strong>
    <input class="input" list="branch-catalog" aria-label="支行编号 ${index + 1}" placeholder="支行编号" value="${safe(a.code)}" data-field="code" data-index="${index}">
    <select class="input" aria-label="负责渠道 ${index + 1}" data-field="channel" data-index="${index}"><option value="">选择渠道</option>${channels.map((c) => `<option ${a.channel === c ? 'selected' : ''}>${safe(c)}</option>`).join('')}</select>
    <button class="btn square danger" type="button" aria-label="移除分配 ${index + 1}" data-remove-assignment="${index}">${icon('close')}</button></div>`;
}
function assignmentRows() {
  const { assignments, query } = editTask;
  return (
    assignments
      .map((a, i) =>
        matches(
          query,
          a.code,
          a.channel,
          branchByCode.get(a.code)?.name || '',
        ) || !a.code
          ? assignmentRow(a, i)
          : '',
      )
      .join('') ||
    `<div class="empty">${query ? '没有匹配的分配' : '添加支行分配，或用 Excel 批量导入。'}</div>`
  );
}
function renderTaskEdit() {
  const t = editTask;
  return `${pageHead(t.id ? '查看并修改任务' : '创建任务', '', 'manage')}<form class="panel stack" id="task-form"><label class="field">任务名称<input id="task-title" required maxlength="60" value="${safe(t.title)}" placeholder="例如：四季度支行培训"></label><div class="two">${dateField('task-start', '开始日期', t.start)}${dateField('task-end', '截止日期', t.end)}</div>
    <div><div class="section-head"><div><h3>渠道与负责支行 <small class="muted" id="assignment-count">${t.assignments.length} 家</small></h3><p class="small muted">已打卡分配锁定。截止日期当天仍可打卡。</p></div><button class="btn" type="button" data-action="add-assignment">${icon('plus')}添加支行</button></div>
    <div class="row"><label class="btn file-label">${icon('down')}导入 Excel<input class="visually-hidden" id="import-file" type="file" accept=".xlsx" aria-label="导入 Excel"></label><button class="btn ghost" type="button" data-action="template">下载导入模板</button>
    ${t.id ? '<button class="btn ghost" type="button" data-action="assignments">导出已保存分配</button>' : ''}</div><p class="small muted import-info">首个工作表须包含「渠道」「支行编号」。按编号新增或更新分配。</p><p class="small muted" id="import-info" aria-live="polite">${safe(t.importInfo)}</p></div>
    ${search('assignment-search', '搜索已分配的支行或渠道', t.query)}<datalist id="branch-catalog">${branches.map((b) => `<option value="${safe(b.code)}" label="${safe(b.name)}">${safe(b.name)}</option>`).join('')}</datalist>
    <div class="assignment-grid assignment-head"><span>支行名称</span><span>支行编号</span><span>归属渠道</span></div>
    <div id="assignment-rows">${assignmentRows()}</div><div class="error" id="task-error" role="alert"></div><div class="submit-row"><button class="btn primary" type="submit" id="save-task">${t.id ? '保存任务' : '创建任务'}</button></div></form>`;
}
function updateAssignmentRows() {
  byId('assignment-count').textContent = `${editTask.assignments.length} 家`;
  byId('assignment-rows').innerHTML = assignmentRows();
}
function confirmAction(title, copy, then) {
  const dialog = byId('confirm');
  byId('confirm-title').textContent = title;
  byId('confirm-copy').textContent = copy;
  dialog.returnValue = 'cancel';
  dialog.addEventListener(
    'close',
    () => {
      if (dialog.returnValue === 'ok') then();
    },
    { once: true },
  );
  dialog.showModal();
}
const passwordDialog = byId('password-dialog');
passwordDialog.addEventListener('close', () => {
  byId('password-form').reset();
  byId('password-error').textContent = '';
  byId('account-menu')?.querySelector('summary').focus();
});
function selectBranch(code) {
  form.code = code;
  rememberPage('checkin', 'replace');
  byId('branch-picker').value = branchName(code);
  byId('branch-picker').focus();
  closePicker();
  byId('checkin-error').textContent = '';
}
document.addEventListener('focusin', (event) => {
  if (event.target.id === 'branch-picker')
    updatePicker(form.code ? '' : event.target.value);
});
document.addEventListener('keydown', (event) => {
  const menu = byId('account-menu');
  if (event.key === 'Escape' && menu?.open) {
    menu.open = false;
    menu.querySelector('summary').focus();
  }
  if (
    event.target.id === 'branch-picker' &&
    event.key === 'Enter' &&
    !byId('branch-choices').hidden
  ) {
    event.preventDefault();
    const first = byId('branch-choices').querySelector('button');
    if (first) selectBranch(first.dataset.branch);
  }
  if (event.target.id === 'branch-picker' && event.key === 'ArrowDown') {
    event.preventDefault();
    if (byId('branch-choices').hidden)
      updatePicker(form.code ? '' : event.target.value);
    byId('branch-choices').querySelector('button')?.focus();
  }
  if (page === 'checkin' && event.key === 'Escape' && event.target.closest('.picker')) {
    closePicker();
    byId('branch-picker').focus();
    closePicker();
  }
});
document.addEventListener('input', (event) => {
  const el = event.target;
  if (el.id === 'task-search') {
    filters.q = el.value;
    updateTaskRows();
  }
  if (el.id === 'branch-picker') {
    if (form.code) {
      form.code = '';
      rememberPage('checkin', 'replace');
    }
    updatePicker(el.value);
  }
  if (el.id === 'checkin-note') form.note = el.value;
  if (el.id === 'report-search') {
    report.q = el.value;
    updateStats();
  }
  if (el.id === 'rate-min' || el.id === 'rate-max') {
    report[el.id === 'rate-min' ? 'min' : 'max'] = el.value;
    updateStats();
  }
  if (el.id === 'task-title') editTask.title = el.value;
  if (el.id === 'task-start' || el.id === 'task-end')
    editTask[el.id === 'task-start' ? 'start' : 'end'] = el.value;
  if (el.id === 'assignment-search') {
    editTask.query = el.value;
    updateAssignmentRows();
  }
  if (el.dataset.field) {
    editTask.assignments[Number(el.dataset.index)][el.dataset.field] = el.value;
    if (el.dataset.field === 'code')
      el.closest('.assignment-grid').querySelector('[data-branch-name]').textContent =
        branchByCode.get(el.value)?.name || '—';
  }
});
document.addEventListener('change', (event) => {
  const el = event.target;
  if (el.id === 'person-role') {
    const admin = el.value === 'admin';
    byId('person-channel-field').hidden = admin;
    byId('person-channel').disabled = admin;
    const password = el.form.elements.password;
    if (admin && password.value === '123456') password.value = '';
    if (!admin && !password.value) password.value = '123456';
  }
  const key = { 'task-status': 'status', 'task-activity': 'activity' }[el.id];
  if (key) {
    filters[key] = el.value;
    updateTaskRows();
  }
  const statKey = {
    'report-status': 'status',
    'report-channel': 'channel',
    'report-district': 'district',
    'report-from': 'from',
    'report-to': 'to',
  }[el.id];
  if (statKey) {
    report[statKey] = el.value;
    updateStats();
  }
  if (el.id === 'report-task') {
    selectReportTask(taskFor(el.value));
    render();
  }
  if (el.id === 'checkin-mode' || el.id === 'checkin-task') {
    if (el.id === 'checkin-mode') {
      form.mode = el.value;
      form.taskId = form.mode === 'task' ? availableTasks()[0]?.id : null;
    } else {
      form.taskId = Number(el.value);
    }
    form.code = '';
    rememberPage('checkin', 'replace');
    render();
  }
  if (['camera-input', 'file-input'].includes(el.id)) {
    const files = [...el.files];
    const images = files.filter(
      (file) =>
        file.type.startsWith('image/') ||
        /\.(jpe?g|png|webp|heic|heif|avif)$/i.test(file.name),
    );
    const room = 5 - form.photos.length;
    const selected = images.slice(0, room).map((file) => ({
      file,
      url: URL.createObjectURL(file),
      preparing: true,
    }));
    form.photos.push(...selected);
    el.value = '';
    updatePhotos();
    byId('checkin-error').textContent =
      images.length > room
        ? '最多上传 5 张照片，超出的照片未添加。'
        : images.length < files.length
          ? '请使用图片文件。'
          : '';
    selected.forEach((photo) => void preparePhoto(form, photo));
  }
  if (el.id === 'import-file') {
    const file = el.files[0];
    el.value = '';
    void importAssignments(file, editTask);
  }
});

async function importAssignments(file, draft) {
  if (!file) return;
  const epoch = identityEpoch;
  const unlock = lockControls(byId('task-form'));
  const errorField = byId('task-error');
  errorField.textContent = '';
  const body = new FormData();
  body.set('file', file);
  if (draft.id) body.set('taskId', String(draft.id));
  body.set(
    'draft',
    JSON.stringify(
      draft.assignments.map(({ code, channel }) => ({ code, channel })),
    ),
  );
  try {
    const result = await api('/import', 'POST', body);
    if (page !== 'taskEdit' || editTask !== draft) return;
    const records = new Map(
      draft.assignments.map((item) => [item.code, item.record]),
    );
    draft.assignments = result.assignments.map((item) => ({
      ...item,
      record: records.get(item.code) || null,
    }));
    const { added, updated, same } = result.counts;
    draft.importInfo = `新增 ${added} · 更新 ${updated} · 相同 ${same}，保存任务后生效。`;
    byId('import-info').textContent = draft.importInfo;
    updateAssignmentRows();
    message('已导入分配，请保存任务');
  } catch (error) {
    failure(error, errorField, epoch);
    if (errorField.isConnected) errorField.scrollIntoView({ block: 'nearest' });
  } finally {
    unlock();
  }
}

let navigation = null;

async function openPage(target, mode = 'push') {
  if (navigation) return;
  const token = (navigation = Symbol());
  const epoch = identityEpoch;
  try {
    if (
      session &&
      ['home', 'tasks', 'start', 'records', 'totals', 'manage', 'stats'].includes(target)
    ) {
      if (!(await refresh(epoch))) return;
    }
    if (navigation !== token) return;
    if (target === 'start') start(null, '', mode);
    else
      go(target, target === 'detail' && page === 'success' ? 'replace' : mode);
  } catch (error) {
    failure(error, null, epoch);
  } finally {
    if (navigation === token) navigation = null;
  }
}

async function updateAccount(button, id, method, data, confirmation) {
  const epoch = identityEpoch;
  button.disabled = true;
  try {
    const { account } = await api(`/accounts/${id}`, method, data);
    if (epoch !== identityEpoch) return;
    if (account.id === session?.id && !account.active) {
      clearSession();
      message(confirmation);
      return;
    }
    if (!(await refresh(epoch))) return;
    if (page === 'manage') render();
    message(confirmation);
  } catch (error) {
    failure(error, null, epoch);
  } finally {
    button.disabled = false;
  }
}

const toolbarActions = {
  async logout(button) {
    button.disabled = true;
    try {
      await api('/logout', 'POST');
      clearSession();
    } catch (error) {
      failure(error);
    } finally {
      button.disabled = false;
    }
  },
  'delete-checkin'(button) {
    const record = detail;
    if (!record?.canDelete) return;
    confirmAction('删除打卡', `确认删除「${record.branch}」的这条打卡记录？培训照片将一并删除。`,
      () => void deleteRecord(record, button));
  },
  'change-password'() {
    byId('account-menu').open = false;
    passwordDialog.showModal();
  },
  'cancel-password'() {
    passwordDialog.close();
  },
  'clear-dates'() {
    report.from = report.to = '';
    render();
  },
  'export-image'() {
    return exportReport('png');
  },
  'export-excel'() {
    return exportReport('xlsx');
  },
  'add-assignment'() {
    editTask.assignments.push({ code: '', channel: '', record: null });
    updateAssignmentRows();
    const index = editTask.assignments.length - 1;
    document
      .querySelector(`[data-field="code"][data-index="${index}"]`)
      ?.focus();
  },
  async template(button) {
    await downloadAssignments(button, '/template', '渠道打卡-任务导入模板.xlsx');
  },
  async assignments(button) {
    const { id, title } = taskFor(editTask.id);
    await downloadAssignments(button, `/tasks/${id}/assignments.xlsx`, `渠道打卡-${title}-任务分配.xlsx`);
  },
};

async function downloadAssignments(button, path, name) {
  const epoch = identityEpoch;
  button.disabled = true;
  try {
    const book = await api(path);
    if (epoch === identityEpoch) downloadBlob(book, name);
  } catch (error) {
    failure(error, byId('task-error'), epoch);
  } finally {
    button.disabled = false;
  }
}

async function deleteRecord(record, button) {
  const epoch = identityEpoch;
  button.disabled = true;
  try {
    const { taskId, code } = await api(`/checkins/${record.id}`, 'DELETE');
    if (epoch !== identityEpoch) return;
    const assignment = taskFor(taskId)?.assignments.find((item) => item.code === code);
    if (assignment?.record?.id === record.id) assignment.record = null;
    if (page === 'detail' && detail?.id === record.id) {
      detail = null;
      returnTo(record.back);
    } else if (['home', 'tasks', 'stats', 'records', 'totals'].includes(page)) {
      render();
    }
    message('已删除打卡记录');
  } catch (error) {
    failure(error, null, epoch);
  } finally {
    button.disabled = false;
  }
}

async function openRecord(id, back, target = 'detail', mode = 'push') {
  if (navigation) return;
  const token = (navigation = Symbol());
  const epoch = identityEpoch;
  if (mode === 'restore') {
    detail = null;
    go(target, mode);
  }
  try {
    const { record } = await api(`/checkins/${id}`);
    if (navigation !== token || identityEpoch !== epoch) return;
    detail = { ...record, back };
    go(target, mode);
  } catch (error) {
    if (navigation !== token) return;
    if (mode === 'restore' && epoch === identityEpoch) go(back, 'replace');
    failure(error, null, epoch);
  } finally {
    if (navigation === token) navigation = null;
  }
}

function openAssignment(location, showDetail) {
  const [id, encodedCode] = location.split(':', 2);
  const code = decodeURIComponent(encodedCode);
  if (!showDetail) {
    start(id, code);
    return;
  }
  const record = taskFor(id)?.assignments.find((item) => item.code === code)?.record;
  if (record) void openRecord(record.id, page === 'stats' ? 'stats' : 'tasks');
}

document.addEventListener('click', (event) => {
  const menu = byId('account-menu');
  if (menu?.open && !menu.contains(event.target)) menu.open = false;
  if (page === 'checkin' && !event.target.closest('.picker')) closePicker();
  if (event.target.id === 'branch-picker')
    updatePicker(form.code ? '' : event.target.value);
  const button = event.target.closest('button, a[data-go], a[data-photo]');
  if (!button) return;
  const data = button.dataset;
  if (data.go) {
    event.preventDefault();
    void openPage(data.go);
  } else if (data.return) {
    returnTo(data.return);
  } else if (data.action) {
    void toolbarActions[data.action]?.(button);
  } else if (data.start || data.detail) {
    openAssignment(data.start || data.detail, Boolean(data.detail));
  } else if (data.branch) {
    selectBranch(data.branch);
  } else if (data.removePhoto !== undefined) {
    const [removed] = form.photos.splice(Number(data.removePhoto), 1);
    URL.revokeObjectURL(removed.url);
    updatePhotos();
  } else if (data.photo !== undefined) {
    event.preventDefault();
    byId('photo-large').src = detail.photos[Number(data.photo)];
    byId('photo-dialog').showModal();
  } else if (data.report) {
    if (report.view !== data.report) {
      Object.assign(report, reportFilters(), { view: data.report });
      render();
    }
  } else if (data.sort) {
    report.dir = report.order === data.sort ? -report.dir : 1;
    report.order = data.sort;
    updateStats();
    document
      .querySelector(`[data-sort="${data.sort}"]`)
      ?.focus({ preventScroll: true });
  } else if (data.expand) {
    if (report.expanded.has(data.expand)) report.expanded.delete(data.expand);
    else report.expanded.add(data.expand);
    updateStats();
    [...document.querySelectorAll('[data-expand]')]
      .find((item) => item.dataset.expand === data.expand)
      ?.focus({ preventScroll: true });
  } else if (data.manage) {
    tab = data.manage;
    rememberPage('manage', 'replace');
    render();
  } else if (data.personEdit) {
    startPerson(data.personEdit);
  } else if (data.personToggle || data.personDelete) {
    const person = accounts.find(
      (item) => item.id === Number(data.personToggle || data.personDelete),
    );
    const current = person.id === session.id;
    if (data.personToggle) {
      const toggle = () =>
        void updateAccount(
          button,
          person.id,
          'PATCH',
          { active: !person.active },
          person.active ? '账号已停用' : '账号已启用',
        );
      if (current)
        confirmAction(
          '停用账号',
          '停用当前登录账号后，会立即退出登录。',
          toggle,
        );
      else toggle();
    } else {
      confirmAction(
        '删除账号',
        `确认删除「${person.name}」的账号？历史打卡记录会保留。${current ? '删除后会立即退出登录。' : ''}`,
        () => {
          void updateAccount(
            button,
            person.id,
            'DELETE',
            undefined,
            '账号已删除',
          );
        },
      );
    }
  } else if (data.taskEdit) {
    startTaskEdit(data.taskEdit);
  } else if (data.removeAssignment !== undefined) {
    editTask.assignments.splice(Number(data.removeAssignment), 1);
    updateAssignmentRows();
  }
});

async function submitCheckin(element) {
  const draft = form;
  const { taskId, code } = draft;
  if (!checkinBranches().some((branch) => branch.code === code)) {
    byId('branch-picker').focus();
    throw new Error(draft.mode === 'task' ? '请选择当前任务中可打卡的支行。' : '请选择名录中的支行。');
  }
  if (!draft.photos.length) throw new Error('请至少上传 1 张培训照片。');
  const body = new FormData();
  body.set('code', code);
  body.set('note', draft.note);
  draft.photos.forEach((photo) => body.append('photos', photo.file));
  draft.submitting = true;
  const unlock = lockControls(element);
  let result;
  try {
    const path = draft.mode === 'task' ? `/tasks/${taskId}/checkins` : '/checkins';
    result = await api(path, 'POST', body);
  } finally {
    draft.submitting = false;
    unlock();
  }
  if (form !== draft) return;
  const { task, record } = result;
  if (task) {
    const position = tasks.findIndex((item) => item.id === task.id);
    if (position >= 0) tasks[position] = task;
  }
  detail = { ...record, back: draft.back };
  draft.photos.forEach((photo) => URL.revokeObjectURL(photo.url));
  form = null;
  go('success', 'replace');
}

const submissions = {
  async 'login-form'(element, epoch) {
    await api('/login', 'POST', Object.fromEntries(new FormData(element)));
    if (await refresh(epoch)) startPageHistory(false);
  },
  async 'password-form'(element, epoch) {
    await api('/password', 'POST', Object.fromEntries(new FormData(element)));
    if (epoch !== identityEpoch) return;
    passwordDialog.close();
    message('密码已修改');
  },
  'checkin-form': submitCheckin,
  async 'person-form'(element, epoch) {
    const id = editPerson.id;
    const values = Object.fromEntries(new FormData(element));
    const role = id ? editPerson.role : byId('person-role').value;
    if (!id) values.role = role;
    if (role === 'channel') values.channel = byId('person-channel').value;
    await api(
      id ? `/accounts/${id}` : '/accounts',
      id ? 'PATCH' : 'POST',
      values,
    );
    if (!(await refresh(epoch)) || !element.isConnected) return;
    returnTo('manage');
    message(id ? '账号已更新' : '账号已创建');
  },
  async 'task-form'(element, epoch) {
    const { id, title, start, end, version, assignments } = editTask;
    const values = {
      title,
      start,
      end,
      version,
      assignments: assignments.map(({ code, channel }) => ({ code, channel })),
    };
    const unlock = lockControls(element);
    try {
      await api(id ? `/tasks/${id}` : '/tasks', id ? 'PUT' : 'POST', values);
      if (!(await refresh(epoch)) || !element.isConnected) return;
      returnTo('manage');
      message(id ? '任务已保存' : '任务已创建');
    } finally {
      unlock();
    }
  },
};

document.addEventListener('submit', async (event) => {
  const element = event.target;
  const submit = submissions[element.id];
  if (!submit) return;
  event.preventDefault();
  const button = element.querySelector('button[type="submit"]');
  if (button.disabled) return;
  const errorField = element.querySelector('.error');
  const epoch = identityEpoch;
  button.disabled = true;
  errorField.textContent = '';
  try {
    await submit(element, epoch);
  } catch (error) {
    failure(error, errorField, epoch);
  } finally {
    button.disabled = false;
  }
});

refresh()
  .then((loaded) => {
    if (loaded) startPageHistory(true);
  })
  .catch((error) => {
    go('login', 'replace');
    if (error.status !== 401) failure(error, byId('login-error'));
  });
