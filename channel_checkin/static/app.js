'use strict';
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
const matches = (q, ...values) =>
  values.some((value) => value.toLowerCase().includes(q.trim().toLowerCase()));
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
const report = {
  taskId: null,
  view: 'branch',
  q: '',
  status: '',
  channel: '',
  min: '',
  max: '',
  from: '',
  to: '',
  order: 'name',
  dir: 1,
  expanded: new Set(),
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
const percent = (done, total) =>
  total ? Math.round((done / total) * 1000) / 10 : 0;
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
  if (response.ok && path === '/template') return response.blob();
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const error = new Error(result?.error || '请求失败，请稍后重试。');
    error.status = response.status;
    throw error;
  }
  return result;
}

async function refresh() {
  const data = await api('/data');
  session = data.user;
  channels = data.channels;
  branches = data.branches;
  tasks = data.tasks;
  accounts = data.accounts || [];
  serverClockOffset = Date.parse(data.serverTime) - Date.now();
  branchByCode.clear();
  branches.forEach((branch) => branchByCode.set(branch.code, branch));
}

function clearSession() {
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
    q: '',
    status: '',
    channel: '',
    min: '',
    max: '',
    from: '',
    to: '',
    order: 'name',
    dir: 1,
    expanded: new Set(),
  });
  go('login');
}

function failure(error, field) {
  if (error.status === 401 && session) {
    clearSession();
    message('登录已失效，请重新登录。');
  } else if (field?.isConnected) {
    field.textContent = error.message;
  } else {
    message(error.message);
  }
}
const search = (id, placeholder, value = '') =>
  `<div class="search">${icon('search')}<input class="input" type="search" id="${id}" aria-label="${placeholder}" placeholder="${placeholder}" value="${safe(value)}" autocomplete="off"></div>`;
const select = (id, label, list, value) =>
  `<label class="field"><span class="control-label">${label}</span><select id="${id}">${list.map(([key, name]) => `<option value="${safe(key)}" ${String(key) === String(value) ? 'selected' : ''}>${safe(name)}</option>`).join('')}</select></label>`;
const optsStatus = [
  ['', '全部'],
  ['done', '已打卡'],
  ['open', '未打卡'],
];
const backNames = {
  home: '返回首页',
  tasks: '返回打卡任务',
  stats: '返回打卡统计',
  manage: '返回管理配置',
};
const pageHead = (title, description, backPage = 'home', aside = '') =>
  `<div class="page-head"><div><button class="btn ghost back" type="button" data-go="${backPage}">${icon('left')}${backNames[backPage]}</button><h1>${title}</h1>${description ? `<p>${description}</p>` : ''}</div>${aside}</div>`;
const brand = () =>
  `<a class="brand" href="#" data-go="${session ? 'home' : 'login'}"><span class="brand-mark">${icon('stamp')}</span><strong>渠道打卡</strong></a>`;
function accountMenu() {
  return `<details class="account-menu" id="account-menu"><summary><span>${safe(session.channel || '未绑定渠道')}</span><span class="account-separator" aria-hidden="true"></span><span>${safe(session.name)}</span>${icon('chevron')}</summary><div class="account-dropdown"><button type="button" data-action="change-password">修改密码</button><button type="button" data-action="logout">退出登录</button></div></details>`;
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
    manage: renderManage,
    taskEdit: renderTaskEdit,
    personEdit: renderPersonEdit,
  }[page]();
  if (page === 'tasks') updateTaskRows();
  if (page === 'stats' && tasks.length) updateStats();
  if (page === 'checkin') updatePhotos();
}
function go(next) {
  if (!session && next !== 'login') return;
  if (
    ['stats', 'manage', 'taskEdit', 'personEdit'].includes(next) &&
    session?.role !== 'admin'
  )
    return;
  if (page === 'checkin' && form && next !== 'checkin' && next !== 'success') {
    form.photos.forEach((photo) => URL.revokeObjectURL(photo.url));
    form = null;
  }
  page = next;
  render();
  window.scrollTo(0, 0);
}
function renderLogin() {
  return `<section class="login"><div class="login-cover"><div><h1>支行培训</h1><p>提交培训记录，查看任务覆盖进度。</p></div><div class="cover-stamp" aria-hidden="true">${icon('stamp')}</div></div><form class="login-form" id="login-form"><div><h2>账号登录</h2><p class="muted small">使用管理端开通的账号</p></div><label class="field">账号<input name="phone" placeholder="请输入手机号" type="tel" inputmode="numeric" autocomplete="username" required></label><label class="field">密码<input name="password" placeholder="请输入密码" type="password" autocomplete="current-password" required></label><div class="error" id="login-error" role="alert"></div><button class="btn primary full" type="submit">登录</button></form></section>`;
}
function renderHome() {
  const task = tasks.find((t) => taskStatus(t) === 'active' && owned(t).length);
  const items = task ? owned(task) : [];
  const done = items.filter((item) => item.record).length;
  const progress = percent(done, items.length);
  const hero = `<section class="home-hero"><div><h1 class="hero-title">${safe(task?.title || '暂无有效打卡任务')}</h1>${task ? `<span class="hero-period">${icon('cal')}${period(task)}</span>` : ''}</div>${task ? `<div class="hero-progress"><strong>${done}<span class="small"> / ${items.length}</span></strong><p class="small">负责支行已打卡</p><div class="progress" role="progressbar" aria-label="支行打卡进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><i style="width:${progress}%"></i></div></div>` : ''}</section>`;
  const actions = [
    ['start', 'camera', '马上打卡', '选择支行并上传培训照片'],
    ['tasks', 'list', '打卡任务', '查看负责支行和完成状态'],
  ];
  if (session.role === 'admin')
    actions.push(
      ['stats', 'chart', '打卡统计', '按支行或渠道看覆盖率'],
      ['manage', 'sliders', '管理配置', '管理人员和安排任务'],
    );
  const actionsHtml = `<div class="home-grid">${actions.map(([where, glyph, label, description]) => `<button type="button" data-go="${where}" class="action ${where === 'start' ? 'highlight' : ''}"><span class="action-icon">${icon(glyph)}</span><span class="action-label"><strong>${label}</strong><small>${description}</small></span>${icon('right')}</button>`).join('')}</div>`;
  return `<div class="home-list">${hero}${actionsHtml}</div>`;
}
function renderTasks() {
  return `${pageHead('打卡任务', '查看本渠道负责的支行及打卡进度。')}<section class="panel"><div class="controls">${search('task-search', '搜索支行名称或编号', filters.q)}${select('task-status', '打卡状态', optsStatus, filters.status)}${select(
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
function start(taskId, code = '') {
  const available = tasks.filter((task) => pending(task).length);
  const task = taskId ? taskFor(taskId) : available[0];
  if (page === 'checkin')
    form.photos.forEach((photo) => URL.revokeObjectURL(photo.url));
  form = { taskId: task?.id, code, note: '', photos: [] };
  go('checkin');
}
function infoFields(time, channel, person) {
  return `<div class="inline-info"><div><small>打卡时间</small><strong class="mono">${safe(time)}</strong></div><div><small>打卡渠道</small><strong>${safe(channel || '未绑定渠道')}</strong></div><div><small>打卡人</small><strong>${safe(person)}</strong></div></div>`;
}
function renderCheckin() {
  const available = tasks.filter((task) => pending(task).length);
  const task = taskFor(form.taskId);
  if (!available.length || !task || !pending(task).length)
    return `${pageHead('马上打卡', '', 'home')}<div class="panel empty"><p>${session.channel ? '暂无可打卡的支行。' : '当前账号未绑定渠道。'}</p>${navButton('tasks', '查看打卡任务', 'ghost')}</div>`;
  return `${pageHead('马上打卡', '记录本次支行培训。')}<form class="panel stack" id="checkin-form">${infoFields(`${timestamp(serverClock())}（提交时记录）`, session.channel, session.name)}
    ${select(
      'checkin-task',
      '打卡任务',
      available.map((t) => [t.id, t.title]),
      task.id,
    )}
    <div class="field"><label for="branch-picker">分支行 <span class="required">*</span></label><div class="picker"><input class="input" id="branch-picker" type="search" role="combobox" aria-expanded="false" aria-controls="branch-choices" autocomplete="off" placeholder="选择或搜索支行" value="${form.code ? safe(branchName(form.code)) : ''}"><div id="branch-choices" class="choices" aria-label="可打卡支行" hidden></div></div><small>搜索本任务中由你所在渠道负责的支行</small></div>
    <div class="field"><label>培训照片 <span class="required">*</span> <small id="photo-count" aria-live="polite"></small></label><div id="photo-grid" class="photo-grid"></div><div class="row photo-actions"><label class="btn file-label" id="take-label">${icon('camera')}拍照<input class="visually-hidden" type="file" id="camera-input" accept="image/*" capture="environment" aria-label="拍照"></label><label class="btn file-label" id="album-label">${icon('image')}从相册选<input class="visually-hidden" type="file" id="file-input" accept="image/*" multiple aria-label="从相册选"></label></div></div>
    <label class="field">备注 <small>选填</small><textarea id="checkin-note" maxlength="500" placeholder="可填写培训主题或现场情况">${safe(form.note)}</textarea></label><div class="error" id="checkin-error" role="alert"></div><div class="submit-row"><button class="btn primary" type="submit">提交打卡</button></div></form>`;
}
function updatePicker(query = '') {
  const list = byId('branch-choices');
  if (!list) return;
  const items = pending(taskFor(form.taskId)).filter((a) =>
    matches(query, branchName(a.code), a.code),
  );
  list.innerHTML =
    items
      .map(
        (a) =>
          `<button class="choice" type="button" data-branch="${safe(a.code)}"><strong>${safe(branchName(a.code))}</strong><small>${safe(a.code)} · ${safe(branchByCode.get(a.code).district)}</small></button>`,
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
      (url, i) =>
        `<div class="photo">${editable ? `<img src="${safe(url)}" alt="培训照片 ${i + 1}"><button type="button" data-remove-photo="${i}" aria-label="移除照片 ${i + 1}">${icon('close')}</button>` : `<a href="${safe(url)}" target="_blank" rel="noopener" data-photo="${i}" aria-label="查看培训照片 ${i + 1}"><img src="${safe(url)}" alt="培训照片 ${i + 1}"></a>`}</div>`,
    )
    .join('');
}
function updatePhotos() {
  if (!byId('photo-grid')) return;
  byId('photo-grid').innerHTML = photosHtml(
    form.photos.map((photo) => photo.url),
    true,
  );
  byId('photo-grid').hidden = !form.photos.length;
  byId('photo-count').textContent = `（${form.photos.length}/5）`;
  byId('camera-input').disabled = byId('file-input').disabled =
    form.photos.length === 5;
}
function renderDetail() {
  const { task, a } = detail;
  const record = a.record;
  return `${pageHead('打卡详情', `${safe(task.title)} · ${safe(branchName(a.code))}`, detail.back || 'tasks', statusTag(true))}<section class="panel stack">${infoFields(record.time, record.channel, record.person)}<div><h3>分支行</h3><p class="muted">${safe(branchName(a.code))} · ${safe(a.code)}</p></div><div class="stack"><h3>培训照片</h3><div class="photo-grid">${photosHtml(record.photos, false)}</div></div><div><h3>备注</h3><p class="muted literal">${safe(record.note || '未填写')}</p></div></section>`;
}
function renderSuccess() {
  return `<section class="panel success"><div class="success-icon">${icon('check')}</div><h1>打卡成功</h1><p class="muted">${safe(detail.task.title)} · ${safe(branchName(detail.a.code))}</p><div class="row">${navButton('tasks', '返回打卡任务', 'primary')}${navButton('detail', '查看本次记录')}</div></section>`;
}
function inRange(a) {
  if (!a.record) return false;
  const date = a.record.time.slice(0, 10);
  return (
    (!report.from || date >= report.from) && (!report.to || date <= report.to)
  );
}
function reportStatus(item) {
  return item.checked
    ? '已打卡'
    : report.from || report.to
      ? '区间内未打卡'
      : '未打卡';
}
function reportTag(item) {
  return `<span class="tag ${item.checked ? 'ok' : 'wait'}">${reportStatus(item)}</span>`;
}
function reportData() {
  const task = taskFor(report.taskId) || tasks[0];
  const assignments = task.assignments;
  const total = assignments.length;
  const done = assignments.filter(inRange).length;
  const groups = new Map();
  const detailRows = assignments.map((a) => {
    const row = {
      name: branchName(a.code),
      channel: a.channel,
      checked: inRange(a),
      code: a.code,
      actual: a.record,
    };
    if (!groups.has(a.channel)) groups.set(a.channel, []);
    groups.get(a.channel).push(row);
    return row;
  });
  const groupsForReport = [...groups].map(([name, items]) => {
    const done = items.filter((a) => a.checked).length;
    return {
      name,
      total: items.length,
      done,
      rate: percent(done, items.length),
      items,
    };
  });
  const foundBranches = detailRows.filter(
    (item) =>
      matches(report.q, item.name, item.channel, item.code) &&
      (!report.status || item.checked === (report.status === 'done')),
  );
  const foundChannels = groupsForReport.filter(
    (group) =>
      (!report.channel || group.name === report.channel) &&
      (matches(report.q, group.name) ||
        group.items.some((item) => matches(report.q, item.name, item.code))) &&
      (report.min === '' || group.rate >= Number(report.min)) &&
      (report.max === '' || group.rate <= Number(report.max)),
  );
  const rows = report.view === 'branch' ? foundBranches : foundChannels;
  rows.sort((a, b) => {
    const field = report.order;
    const compare =
      typeof a[field] === 'string'
        ? a[field].localeCompare(b[field], 'zh-Hans-CN')
        : Number(a[field]) - Number(b[field]);
    return compare * report.dir || a.name.localeCompare(b.name, 'zh-Hans-CN');
  });
  return {
    task,
    total,
    done,
    rate: percent(done, total),
    groups: [...groups.keys()],
    rows,
  };
}
function dateField(id, label, value) {
  return `<label class="field"><span class="control-label">${label}</span><input type="date" id="${id}" value="${value}"></label>`;
}
function numberField(id, label, value) {
  return `<label class="field"><span class="control-label">${label}</span><input type="number" id="${id}" min="0" max="100" step="0.1" inputmode="decimal" placeholder="${id === 'rate-min' ? '0' : '100'}" value="${safe(value)}"></label>`;
}
function renderStats() {
  if (!tasks.length)
    return (
      pageHead('打卡统计', '') +
      '<section class="panel empty">暂无打卡任务</section>'
    );
  const data = reportData();
  const branchView = report.view === 'branch';
  return `${pageHead('打卡统计', '按任务查看培训覆盖进度。', 'home', `<button type="button" class="btn" data-action="export">${icon('down')}导出图片</button>`)}
    <section class="panel stat-panel"><div class="section-head row between"><div class="task-choice">${select(
      'report-task',
      '统计任务',
      tasks.map((t) => [t.id, t.title]),
      data.task.id,
    )}</div><div class="tabs" aria-label="统计视图"><button type="button" data-report="branch" aria-pressed="${branchView}">支行视图</button><button type="button" data-report="channel" aria-pressed="${!branchView}">渠道视图</button></div></div>
    <div class="range-controls">${dateField('report-from', '打卡起始日期', report.from)}${dateField('report-to', '打卡结束日期', report.to)}<button type="button" class="btn ghost" data-action="clear-dates">清除日期</button></div>
    <div class="error" id="report-error" role="alert"></div><div id="metrics"></div>
    <div class="controls">${search('report-search', branchView ? '搜索支行或渠道' : '搜索渠道或支行', report.q)}
    ${branchView ? select('report-status', '打卡状态', optsStatus, report.status) : select('report-channel', '渠道', [['', '全部渠道'], ...data.groups.map((c) => [c, c])], report.channel) + numberField('rate-min', '覆盖率下限 %', report.min) + numberField('rate-max', '覆盖率上限 %', report.max)}</div><div id="report-table"></div></section>`;
}
const branchCols = [
  ['name', '支行'],
  ['channel', '归属渠道'],
  ['checked', '打卡状态'],
];
const channelCols = [
  ['name', '渠道'],
  ['total', '负责支行数'],
  ['done', '已打卡支行数'],
  ['rate', '覆盖率'],
];
function headCell([key, label]) {
  const selected = report.order === key;
  return `<th scope="col"${selected ? ` aria-sort="${report.dir === 1 ? 'ascending' : 'descending'}"` : ''}><button type="button" data-sort="${key}">${label}<span aria-hidden="true">${selected ? (report.dir === 1 ? '↑' : '↓') : '↕'}</span></button></th>`;
}
function updateStats() {
  const { task, total, done, rate, rows } = reportData();
  const branchView = report.view === 'branch';
  const invalidDate = report.from && report.to && report.from > report.to;
  const invalidRate =
    !branchView &&
    ((report.min !== '' &&
      (Number(report.min) < 0 || Number(report.min) > 100)) ||
      (report.max !== '' &&
        (Number(report.max) < 0 || Number(report.max) > 100)) ||
      (report.min !== '' &&
        report.max !== '' &&
        Number(report.min) > Number(report.max)));
  byId('report-error').textContent = invalidDate
    ? '结束日期需在起始日期当天或之后。'
    : invalidRate
      ? '覆盖率范围需在 0%～100% 内，且下限不大于上限。'
      : '';
  document.querySelector('[data-action="clear-dates"]').hidden =
    !report.from && !report.to;
  document.querySelector('[data-action="export"]').disabled = Boolean(
    invalidDate || invalidRate,
  );
  byId('metrics').innerHTML = invalidDate
    ? ''
    : `<div class="metrics">${[
        ['支行总数', total],
        ['已打卡支行数', done],
        ['打卡率', `${rate}%`],
      ]
        .map(
          ([label, value]) =>
            `<div class="metric"><small>${label}</small><strong>${value}</strong></div>`,
        )
        .join(
          '',
        )}</div><p class="muted small">总数按整个任务计算，已打卡按所选日期统计。</p>`;
  if (invalidDate || invalidRate) {
    byId('report-table').innerHTML = '';
    return;
  }
  const cols = branchView ? branchCols : channelCols;
  const body = branchView
    ? rows.map(
        (item) =>
          `<tr><td>${item.checked ? `<button class="table-link" type="button" data-detail="${task.id}:${safe(encodeURIComponent(item.code))}">${safe(item.name)}</button>` : `<strong>${safe(item.name)}</strong>`}</td><td>${safe(item.channel)}</td><td>${reportTag(item)}</td></tr>`,
      )
    : rows.map((group) => {
        const open = report.expanded.has(group.name);
        const main = `<tr><td><button class="table-link" type="button" data-expand="${safe(group.name)}" aria-expanded="${open}">${open ? '−' : '+'} ${safe(group.name)}</button></td><td class="mono">${group.total}</td><td class="mono">${group.done}</td><td class="ratenum">${group.rate}%</td></tr>`;
        if (!open) return main;
        return (
          main +
          `<tr class="channel-expand"><td colspan="4">${group.items.map((a) => `<div class="expand-line">${a.checked ? `<button class="table-link" type="button" data-detail="${task.id}:${safe(encodeURIComponent(a.code))}">${safe(a.name)}</button>` : `<span>${safe(a.name)}</span>`}${reportTag(a)}</div>`).join('')}</td></tr>`
        );
      });
  byId('report-table').innerHTML =
    `<div class="table-scroll"><table><thead><tr>${cols.map(headCell).join('')}</tr></thead><tbody>${body.join('') || `<tr><td colspan="${cols.length}" class="empty">没有符合筛选条件的记录</td></tr>`}</tbody></table></div><p class="small muted table-count">${branchView ? '支行' : '渠道'} · 共 ${rows.length} 条</p>`;
}
function saveDownload(url, name) {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}
function exportReport() {
  const { task, total, done, rate, rows } = reportData();
  const branchView = report.view === 'branch';
  const cols = branchView ? branchCols : channelCols;
  const lines = rows.flatMap((r) =>
    branchView
      ? [[r.name, r.channel, reportStatus(r)]]
      : [
          [r.name, r.total, r.done, `${r.rate}%`],
          ...(report.expanded.has(r.name)
            ? r.items.map((item) => [
                `　${item.name}`,
                '',
                reportStatus(item),
                '',
              ])
            : []),
        ],
  );
  const clipping = [
    report.q && `搜索 ${report.q}`,
    branchView &&
      report.status &&
      (report.status === 'done' ? '已打卡' : '未打卡'),
    !branchView && report.channel,
    !branchView &&
      (report.min || report.max) &&
      `覆盖率 ${report.min || 0}%～${report.max || 100}%`,
  ]
    .filter(Boolean)
    .join(' · ');
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 255 + Math.max(1, lines.length) * 34;
  const ctx = canvas.getContext('2d');
  const text = (
    value,
    x,
    y,
    size = 16,
    color = '#192f45',
    weight = 'normal',
    max = 350,
  ) => {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px Microsoft YaHei, PingFang SC, sans-serif`;
    ctx.fillText(String(value), x, y, max);
  };
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 1024, canvas.height);
  ctx.fillStyle = '#e9f2fc';
  ctx.fillRect(0, 0, 1024, 94);
  text(
    `${task.title} · ${branchView ? '支行视图' : '渠道视图'}`,
    28,
    40,
    29,
    '#192f45',
    'bold',
    960,
  );
  text('渠道打卡', 28, 70, 15, '#4b6179');
  text(
    `打卡日期  ${report.from || '不限'} 至 ${report.to || '不限'}     |     支行总数 ${total}    已打卡 ${done}    打卡率 ${rate}%`,
    28,
    126,
    18,
    '#305f92',
    'bold',
    960,
  );
  text(
    clipping ? `当前筛选  ${clipping}` : '当前筛选  全部',
    28,
    157,
    15,
    '#4b6179',
    'normal',
    960,
  );
  const columns = branchView ? [28, 417, 745] : [28, 420, 635, 841];
  ctx.fillStyle = '#e8f1fc';
  ctx.fillRect(20, 174, 984, 40);
  cols.forEach(([, label], i) =>
    text(label, columns[i], 199, 16, '#305f92', 'bold'),
  );
  if (!lines.length) text('没有符合筛选条件的记录', 28, 242, 16, '#4b6179');
  lines.forEach((line, i) => {
    const y = 214 + i * 34;
    if (i % 2 === 0) {
      ctx.fillStyle = '#f4f8fc';
      ctx.fillRect(20, y, 984, 34);
    }
    line.forEach((value, j) =>
      text(
        value,
        columns[j],
        y + 23,
        16,
        '#192f45',
        'normal',
        (columns[j + 1] ?? 994) - columns[j] - 12,
      ),
    );
  });
  text(
    `导出时间 ${timestamp(serverClock())}`,
    28,
    canvas.height - 13,
    12,
    '#4b6179',
  );
  canvas.toBlob((blob) => {
    if (!blob) {
      message('图片导出失败');
      return;
    }
    const url = URL.createObjectURL(blob);
    saveDownload(
      url,
      `渠道打卡-${task.title}-${branchView ? '支行' : '渠道'}-${today()}.png`,
    );
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    message('已导出统计图片');
  }, 'image/png');
}
function renderManage() {
  const people = tab === 'people';
  return `${pageHead('管理配置', '管理渠道账号与支行培训安排。')}<section class="panel"><div class="section-head row between"><div class="tabs" aria-label="管理配置"><button type="button" data-manage="people" aria-pressed="${people}">人员管理</button><button type="button" data-manage="tasks" aria-pressed="${!people}">任务安排</button></div><button class="btn primary" type="button" ${people ? 'data-person-edit="new"' : 'data-task-edit="new"'}>${icon('plus')}${people ? '创建账号' : '创建任务'}</button></div>${people ? accounts.map((p) => `<div class="account-grid"><div><div class="row"><strong>${safe(p.name)}</strong><span class="tag ${p.active ? 'ok' : ''}">${p.active ? '启用' : '已停用'}</span>${p.role === 'admin' ? '<span class="small muted">管理员</span>' : ''}</div><p class="small muted">${safe(p.channel || '未绑定渠道')} · ${safe(p.phone)}</p></div><div class="row"><button class="btn" type="button" data-person-edit="${p.id}">编辑</button>${p.id !== session.id ? `<button class="btn" type="button" data-person-toggle="${p.id}">${p.active ? '停用' : '启用'}</button><button class="btn danger" type="button" data-person-delete="${p.id}">删除</button>` : ''}</div></div>`).join('') : tasks.map((t) => `<div class="account-grid"><div><div class="row"><strong>${safe(t.title)}</strong><span class="tag ${taskStatus(t) === 'active' ? 'ok' : ''}">${activityLabel[taskStatus(t)]}</span></div><p class="small muted">${period(t)} · ${t.assignments.length} 家支行</p></div><button class="btn" type="button" data-task-edit="${t.id}">查看并修改</button></div>`).join('')}</section>`;
}
function startPerson(id) {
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
  go('personEdit');
}
function renderPersonEdit() {
  const p = editPerson;
  return `${pageHead(p.id ? '编辑账号' : '创建账号', '', 'manage')}<form class="panel stack" id="person-form"><div class="two"><label class="field">姓名 <input name="name" value="${safe(p.name)}" maxlength="30" required></label>${select('person-channel', '渠道', [['', p.role === 'admin' ? '未绑定渠道' : '请选择渠道'], ...channels.map((c) => [c, c])], p.channel)}</div><div class="two"><label class="field">账号（手机号）<input name="phone" type="tel" inputmode="numeric" pattern="1[0-9]{10}" value="${safe(p.phone)}" title="请输入 11 位手机号" required></label><label class="field">${p.id ? '重置密码' : '初始密码'}<input name="password" ${p.id ? 'placeholder="留空保持现有密码"' : 'required value="123456"'} type="text" minlength="6" autocomplete="off"></label></div><div class="error" id="person-error" role="alert"></div><div class="submit-row"><button class="btn primary" type="submit">${p.id ? '保存修改' : '创建账号'}</button></div></form>`;
}
function startTaskEdit(id) {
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
  go('taskEdit');
}
function assignmentRow(a, index) {
  if (a.record)
    return `<div class="assignment-grid"><strong>${safe(branchName(a.code))} <small class="muted">${safe(a.code)}</small></strong><span>${safe(a.channel)}</span>${statusTag(true)}</div>`;
  return `<div class="assignment-grid"><input class="input" list="branch-catalog" aria-label="支行编号 ${index + 1}" placeholder="支行编号" value="${safe(a.code)}" data-field="code" data-index="${index}"><select class="input" aria-label="负责渠道 ${index + 1}" data-field="channel" data-index="${index}"><option value="">选择渠道</option>${channels.map((c) => `<option ${a.channel === c ? 'selected' : ''}>${safe(c)}</option>`).join('')}</select><button class="btn square danger" type="button" aria-label="移除分配 ${index + 1}" data-remove-assignment="${index}">${icon('close')}</button></div>`;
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
    <div class="row"><label class="btn file-label">${icon('down')}导入 Excel<input class="visually-hidden" id="import-file" type="file" accept=".xlsx" aria-label="导入 Excel"></label><button class="btn ghost" type="button" data-action="template">下载导入模板</button></div><p class="small muted import-info">首个工作表须包含「渠道」「支行编号」。按编号新增或更新分配。</p><p class="small muted" id="import-info" aria-live="polite">${safe(t.importInfo)}</p></div>
    ${search('assignment-search', '搜索已分配的支行或渠道', t.query)}<datalist id="branch-catalog">${branches.map((b) => `<option value="${safe(b.code)}" label="${safe(b.name)}">${safe(b.name)}</option>`).join('')}</datalist>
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
  if (event.key === 'Escape' && event.target.closest('.picker')) {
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
    form.code = '';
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
  if (el.dataset.field)
    editTask.assignments[Number(el.dataset.index)][el.dataset.field] = el.value;
});
document.addEventListener('change', (event) => {
  const el = event.target;
  const key = { 'task-status': 'status', 'task-activity': 'activity' }[el.id];
  if (key) {
    filters[key] = el.value;
    updateTaskRows();
  }
  const statKey = {
    'report-status': 'status',
    'report-channel': 'channel',
    'report-from': 'from',
    'report-to': 'to',
  }[el.id];
  if (statKey) {
    report[statKey] = el.value;
    updateStats();
  }
  if (el.id === 'report-task') {
    Object.assign(report, {
      taskId: Number(el.value),
      q: '',
      status: '',
      channel: '',
      min: '',
      max: '',
      from: '',
      to: '',
      expanded: new Set(),
    });
    render();
  }
  if (el.id === 'checkin-task') {
    form.taskId = Number(el.value);
    form.code = '';
    render();
  }
  if (['camera-input', 'file-input'].includes(el.id)) {
    const files = [...el.files];
    const images = files.filter(
      (file) =>
        file.type.startsWith('image/') || /\.(heic|heif)$/i.test(file.name),
    );
    const room = 5 - form.photos.length;
    form.photos.push(
      ...images
        .slice(0, room)
        .map((file) => ({ file, url: URL.createObjectURL(file) })),
    );
    el.value = '';
    updatePhotos();
    byId('checkin-error').textContent =
      images.length > room
        ? '最多上传 5 张照片，超出的照片未添加。'
        : images.length < files.length
          ? '请使用图片文件。'
          : '';
  }
  if (el.id === 'import-file') {
    const file = el.files[0];
    el.value = '';
    void importAssignments(file, editTask);
  }
});

async function importAssignments(file, draft) {
  if (!file) return;
  const picker = byId('import-file');
  const save = byId('save-task');
  const errorField = byId('task-error');
  picker.disabled = save.disabled = true;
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
    failure(error, errorField);
    if (errorField.isConnected) errorField.scrollIntoView({ block: 'nearest' });
  } finally {
    picker.disabled = save.disabled = false;
  }
}

let navigating = false;

async function openPage(target) {
  if (navigating) return;
  try {
    navigating = true;
    if (
      session &&
      ['home', 'tasks', 'start', 'manage', 'stats'].includes(target)
    )
      await refresh();
    if (target === 'start') start();
    else go(target);
  } catch (error) {
    failure(error);
  } finally {
    navigating = false;
  }
}

async function updateAccount(button, id, method, data, confirmation) {
  button.disabled = true;
  try {
    await api(`/accounts/${id}`, method, data);
    await refresh();
    if (page === 'manage') render();
    message(confirmation);
  } catch (error) {
    failure(error);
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
  export: exportReport,
  'add-assignment'() {
    editTask.assignments.push({ code: '', channel: '', record: null });
    updateAssignmentRows();
    const index = editTask.assignments.length - 1;
    document
      .querySelector(`[data-field="code"][data-index="${index}"]`)
      ?.focus();
  },
  async template(button) {
    button.disabled = true;
    try {
      const url = URL.createObjectURL(await api('/template'));
      saveDownload(url, '渠道打卡-任务导入模板.xlsx');
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      failure(error, byId('task-error'));
    } finally {
      button.disabled = false;
    }
  },
};

function openAssignment(location, showDetail) {
  const [id, encodedCode] = location.split(':', 2);
  const code = decodeURIComponent(encodedCode);
  if (!showDetail) {
    start(id, code);
    return;
  }
  const task = taskFor(id);
  const assignment = task?.assignments.find((item) => item.code === code);
  if (
    assignment?.record &&
    (session.role === 'admin' || assignment.channel === session.channel)
  ) {
    detail = {
      task,
      a: assignment,
      back: page === 'stats' ? 'stats' : 'tasks',
    };
    go('detail');
  }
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
    byId('photo-large').src = detail.a.record.photos[Number(data.photo)];
    byId('photo-dialog').showModal();
  } else if (data.report) {
    report.view = data.report;
    report.order = 'name';
    report.dir = 1;
    render();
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
    render();
  } else if (data.personEdit) {
    startPerson(data.personEdit);
  } else if (data.personToggle || data.personDelete) {
    const person = accounts.find(
      (item) => item.id === Number(data.personToggle || data.personDelete),
    );
    if (data.personToggle) {
      void updateAccount(
        button,
        person.id,
        'PATCH',
        { active: !person.active },
        person.active ? '账号已停用' : '账号已启用',
      );
    } else {
      confirmAction(
        '删除账号',
        `确认删除「${person.name}」的账号？该人员的历史打卡记录会保留。`,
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

async function submitCheckin() {
  const draft = form;
  if (
    !pending(taskFor(draft.taskId)).some((item) => item.code === draft.code)
  ) {
    byId('branch-picker').focus();
    throw new Error('请选择当前任务中可打卡的支行。');
  }
  if (!draft.photos.length) throw new Error('请至少上传 1 张培训照片。');
  const body = new FormData();
  body.set('code', draft.code);
  body.set('note', draft.note);
  draft.photos.forEach((photo) => body.append('photos', photo.file));
  const { task } = await api(`/tasks/${draft.taskId}/checkins`, 'POST', body);
  if (form !== draft) return;
  const position = tasks.findIndex((item) => item.id === task.id);
  if (position >= 0) tasks[position] = task;
  detail = {
    task,
    a: task.assignments.find((item) => item.code === draft.code),
  };
  draft.photos.forEach((photo) => URL.revokeObjectURL(photo.url));
  form = null;
  go('success');
}

const submissions = {
  async 'login-form'(element) {
    await api('/login', 'POST', Object.fromEntries(new FormData(element)));
    await refresh();
    go('home');
  },
  async 'password-form'(element) {
    await api('/password', 'POST', Object.fromEntries(new FormData(element)));
    passwordDialog.close();
    message('密码已修改');
  },
  'checkin-form': submitCheckin,
  async 'person-form'(element) {
    const id = editPerson.id;
    const values = Object.fromEntries(new FormData(element));
    values.channel = byId('person-channel').value;
    await api(
      id ? `/accounts/${id}` : '/accounts',
      id ? 'PATCH' : 'POST',
      values,
    );
    await refresh();
    go('manage');
    message(id ? '账号已更新' : '账号已创建');
  },
  async 'task-form'() {
    const { id, title, start, end, version, assignments } = editTask;
    const values = {
      title,
      start,
      end,
      version,
      assignments: assignments.map(({ code, channel }) => ({ code, channel })),
    };
    await api(id ? `/tasks/${id}` : '/tasks', id ? 'PUT' : 'POST', values);
    await refresh();
    go('manage');
    message(id ? '任务已保存' : '任务已创建');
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
  button.disabled = true;
  errorField.textContent = '';
  try {
    await submit(element);
  } catch (error) {
    failure(error, errorField);
  } finally {
    button.disabled = false;
  }
});

refresh()
  .then(() => go('home'))
  .catch((error) => {
    render();
    if (error.status !== 401) failure(error, byId('login-error'));
  });
