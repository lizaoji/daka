import { matches } from './coverage.mjs';

const methods = { task: '任务打卡', free: '自由打卡' };
const views = {
  channel: '渠道视图',
  branch: '支行视图',
  district: '综支视图',
  records: '打卡明细',
};
const periods = [
  ['week', '近一周'], ['month', '近一月'], ['year', '今年'], ['range', '时间范围'],
];
const recordsColumns = [
  ['branch', '支行名称'], ['district', '所属综支'], ['mode', '打卡方式'], ['time', '打卡时间'],
];
const detailColumns = [
  ['time', '打卡时间'], ['channel', '渠道'], ['person', '打卡人'], ...recordsColumns.slice(0, 3), ['task', '任务名称'],
];
const checkinColumns = [['total', '总打卡'], ['coverage', '覆盖渠道'], ['task', '任务打卡'], ['free', '自由打卡']];
const summaryColumns = {
  channel: [['name', '渠道'], ['total', '总打卡'], ['task', '任务打卡'], ['taskSites', '任务覆盖支行'],
    ['free', '自由打卡'], ['freeSites', '自由覆盖支行']],
  branch: [['name', '支行'], ['district', '所属综支'], ...checkinColumns],
  district: [['name', '综支'], ['children', '下属支行'], ...checkinColumns],
};
const metricsByView = {
  own: [['total', '打卡次数'], ['sites', '打卡网点数'], ['daily', '日均打卡数']],
  channel: [['channels', '渠道数'], ['task', '任务打卡数'], ['free', '自由打卡数'],
    ['daily', '渠道日均打卡数'], ['weekly', '渠道周均打卡数']],
  branch: [['branches', '支行数'], ['dailyCoverage', '支行日均被渠道覆盖数']],
};
const imageWidths = {
  channel: [242, 110, 128, 188, 128, 188],
  branch: [260, 234, 110, 120, 130, 130],
  district: [260, 234, 110, 120, 130, 130],
  records: [175, 158, 132, 156, 147, 98, 118],
};
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const compare = new Intl.Collator('zh-CN', { numeric: true }).compare;

export function newCheckinReportState(admin = false) {
  return {
    view: admin ? 'channel' : 'records', period: 'month', from: '', to: '',
    code: '', channel: '', mode: '', order: 'time', direction: -1, expanded: new Set(),
  };
}

export function mountCheckinReport(root, {
  state, admin, branches, channels, serverClock, offset, select, dateField, safe, api,
  exportControls, onExport, onError, onRecord,
}) {
  const catalog = {
    code: branches.map((branch) => ({
      value: branch.code, name: branch.name, hint: [branch.code, branch.district].filter(Boolean).join(' · '),
      search: [branch.name, branch.code, branch.district],
    })),
    channel: channels.map((name) => ({ value: name, name, search: [name] })),
  };
  const result = () => root.querySelector('.checkin-report-results');
  const dates = () => {
    const at = serverClock().getTime();
    const to = offset(0, at);
    switch (state.period) {
      case 'range': return [state.from, state.to];
      case 'year': return [`${to.slice(0, 4)}-01-01`, to];
      case 'week': return [offset(-6, at), to];
      default: return [offset(-29, at), to];
    }
  };

  const catalogLabel = (key) => catalog[key].find((item) => item.value === state[key])?.name
    || (key === 'code' ? '全部分支行' : '全部渠道');

  function picker(key, label) {
    const labelText = catalogLabel(key);
    return `<div class="field report-catalog"><span class="control-label" id="all-${key}-label">${label}</span>
      <details class="picker" data-catalog="${key}">
        <summary class="input" aria-labelledby="all-${key}-label all-${key}-value"><span id="all-${key}-value">${safe(labelText)}</span></summary>
        <div class="choices report-catalog-choices"><input class="input" type="search" aria-label="搜索${label}" placeholder="搜索${label}" autocomplete="off">
          <div class="report-catalog-list"></div>
        </div>
      </details></div>`;
  }

  root.innerHTML = `${admin ? `<div class="tabs checkin-report-tabs" role="group" aria-label="统计视图">${Object.entries(views)
    .map(([key, label]) => `<button type="button" data-checkin-view="${key}" aria-pressed="${key === state.view}">${label}</button>`).join('')}</div>` : ''}
    <div class="checkin-report-filters">
      ${select('all-period', '时间', periods, state.period)}
      ${picker('code', '分支行')}
      ${admin ? picker('channel', '渠道') : ''}
      ${select('all-mode', '打卡方式', [['', '所有打卡'], ['free', methods.free], ['task', methods.task]], state.mode)}
    </div>
    <div class="range-controls checkin-report-dates" ${state.period === 'range' ? '' : 'hidden'}>
      ${dateField('all-from', '开始日期', state.from)}${dateField('all-to', '结束日期', state.to)}
    </div>
    <p class="small muted checkin-report-period"></p>
    <div class="checkin-report-results" aria-live="polite"></div>`;

  const pickers = [...root.querySelectorAll('[data-catalog]')];
  function fillChoices(details) {
    const key = details.dataset.catalog;
    const query = details.querySelector('input').value;
    const label = key === 'code' ? '分支行' : '渠道';
    const options = catalog[key].filter((item) => matches(query, ...item.search));
    const itemHtml = ({ value, name, hint }) =>
      `<button class="choice" type="button" data-catalog-option="${safe(value)}"><strong>${safe(name)}</strong>${hint ? `<small>${safe(hint)}</small>` : ''}</button>`;
    details.querySelector('.report-catalog-list').innerHTML =
      (query ? '' : itemHtml({ value: '', name: `全部${label}` })) +
      (options.length ? options.map(itemHtml).join('') : '<p class="empty">没有匹配结果</p>');
  }

  for (const details of pickers) {
    const input = details.querySelector('input');
    details.addEventListener('toggle', () => {
      if (!details.open) return;
      for (const other of pickers) if (other !== details) other.open = false;
      input.value = '';
      fillChoices(details);
      input.focus();
    });
    input.addEventListener('input', () => fillChoices(details));
    details.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        details.open = false;
        details.querySelector('summary').focus();
      }
    });
  }

  let requestNumber = 0;
  let data = null;
  let loadedRange;
  let exporting = false;
  const exportButtons = exportControls?.querySelectorAll('button') || [];

  function updateExportButtons() {
    for (const button of exportButtons) button.disabled = !data || exporting;
  }

  const cellValue = (row, key) => {
    if (key === 'mode') return methods[row.mode];
    if (key === 'children') return row.children.length;
    return row[key] ?? '';
  };

  function presentation() {
    const { view, order, direction } = state;
    const detail = view === 'records';
    const columns = detail ? (admin ? detailColumns : recordsColumns) : summaryColumns[view];
    const metricColumns = metricsByView[admin ? view : 'own'] || [];
    const rows = detail ? [...data.rows].sort((left, right) =>
      compare(cellValue(left, order), cellValue(right, order)) * direction || right.id - left.id,
    ) : data.rows;
    return { columns, metricColumns, rows };
  }

  function exportSnapshot() {
    const { view, order, direction, expanded } = state;
    const { columns, metricColumns, rows } = presentation();
    const [from, to] = loadedRange;
    const metadata = [
      ['打卡起始日期', from], ['打卡结束日期', to],
      ['分支行', catalogLabel('code')], ['渠道', catalogLabel('channel')],
      ['打卡方式', methods[state.mode] || '所有打卡'],
    ];
    if (view === 'records') {
      const label = columns.find(([key]) => key === order)[1];
      metadata.push(['排序', `${label} ${direction === 1 ? '升序' : '降序'}`]);
    }
    return {
      title: '总打卡统计', titleLabel: '统计', view, viewLabel: views[view], metadata,
      summary: metricColumns.map(([key, label]) => [label, Number(number.format(data.metrics[key]).replaceAll(',', ''))]),
      columns, widths: imageWidths[view], alignDetails: true,
      detailColumns: ['综支', '支行', ...checkinColumns.map(([, label]) => label)],
      entries: rows.map((row) => ({
        values: columns.map(([key]) => cellValue(row, key)),
        details: view === 'district' && expanded.has(row.name)
          ? row.children.map((child) => [row.name, child.name, ...checkinColumns.map(([key]) => cellValue(child, key))])
          : [],
      })),
    };
  }

  exportControls?.addEventListener('click', async (event) => {
    const format = event.target.closest('button')?.dataset.checkinExport;
    if (!format || !data || exporting) return;
    exporting = true;
    updateExportButtons();
    try {
      await onExport(format, exportSnapshot());
    } finally {
      exporting = false;
      updateExportButtons();
    }
  });

  function renderResults() {
    if (!data) return;
    const { view, order, direction, expanded } = state;
    const detail = view === 'records';
    const { columns, metricColumns, rows } = presentation();
    const metrics = metricColumns.length ? `<div class="metrics checkin-report-metrics">${metricColumns.map(([key, label]) =>
      `<div class="metric"><small>${label}</small><strong>${number.format(data.metrics[key])}</strong></div>`).join('')}</div>` : '';
    const header = columns.map(([key, label]) => {
      if (!detail) return `<th scope="col">${label}</th>`;
      const orderLabel = key === order ? (direction === 1 ? 'ascending' : 'descending') : 'none';
      return `<th scope="col" aria-sort="${orderLabel}"><button type="button" data-checkin-sort="${key}">${label}${key === order ?
        `<span aria-hidden="true">${direction === 1 ? '↑' : '↓'}</span>` : ''}</button></th>`;
    }).join('');
    const cell = (value) => `<td class="${typeof value === 'number' ? 'mono' : ''}">${safe(value)}</td>`;
    const body = rows.map((row) => {
      if (detail) {
        const cells = columns.map(([key]) => key === (admin ? 'time' : 'branch')
          ? `<td><button class="table-link" type="button">${safe(cellValue(row, key))}</button></td>`
          : cell(cellValue(row, key))).join('');
        return `<tr data-checkin-record="${row.id}">${cells}</tr>`;
      }
      if (view !== 'district') return `<tr>${columns.map(([key]) => cell(cellValue(row, key))).join('')}</tr>`;
      const open = expanded.has(row.name);
      const metrics = (item) => checkinColumns.map(([key]) => cell(cellValue(item, key))).join('');
      const mainRow = `<tr data-district-row="${safe(row.name)}"><td><button class="table-link" type="button" aria-expanded="${open}" data-checkin-district="${safe(row.name)}">${safe(row.name)}</button></td>${cell(cellValue(row, 'children'))}${metrics(row)}</tr>`;
      const children = open ? row.children.map((child) =>
        `<tr class="checkin-report-child"><td></td>${cell(child.name)}${metrics(child)}</tr>`).join('') : '';
      return mainRow + children;
    }).join('');
    result().innerHTML = metrics +
      `<div class="table-scroll" tabindex="0" role="region" aria-label="${detail ? '打卡记录列表' : views[view]}">
        <table class="checkin-report-table"><thead><tr>${header}</tr></thead><tbody>${body ||
          `<tr><td colspan="${columns.length}" class="empty">没有符合筛选条件的${detail ? '打卡记录' : '对象'}</td></tr>`}</tbody></table>
      </div><p class="small muted table-count">共 ${rows.length} 条</p>`;
  }

  async function load() {
    const id = ++requestNumber;
    data = null;
    updateExportButtons();
    const [from, to] = dates();
    const custom = state.period === 'range';
    root.querySelector('.checkin-report-dates').hidden = !custom;
    root.querySelector('.checkin-report-period').textContent = !custom ? `${from} 至 ${to}` : '';
    if (!from || !to || from > to) {
      result().textContent = !from || !to ? '请选择开始和结束日期。' : '结束日期不得早于开始日期。';
      return;
    }
    result().innerHTML = '<p class="empty">正在加载…</p>';
    const query = new URLSearchParams({
      view: state.view, from, to, code: state.code, channel: state.channel, mode: state.mode,
    });
    try {
      const response = await api(`/checkin-reports?${query}`);
      if (!root.isConnected || id !== requestNumber) return;
      data = response;
      loadedRange = [from, to];
      renderResults();
      updateExportButtons();
    } catch (error) {
      if (root.isConnected && id === requestNumber) {
        result().innerHTML = '<div class="error" role="alert"></div>';
        onError(error, result().firstElementChild);
      }
    }
  }

  root.addEventListener('change', (event) => {
    const { id, value } = event.target;
    const key = { 'all-period': 'period', 'all-mode': 'mode', 'all-from': 'from', 'all-to': 'to' }[id];
    if (!key) return;
    if (key === 'period' && value === 'range' && !state.from && !state.to) {
      [state.from, state.to] = dates();
      root.querySelector('#all-from').value = state.from;
      root.querySelector('#all-to').value = state.to;
    }
    state[key] = value;
    void load();
  });

  root.addEventListener('click', (event) => {
    const activePicker = event.target.closest('[data-catalog]');
    for (const picker of pickers) if (picker !== activePicker) picker.open = false;
    const button = event.target.closest('button');
    const row = event.target.closest('[data-checkin-record]');
    const attributes = button?.dataset || {};
    const district = event.target.closest('[data-district-row]');
    if (attributes.catalogOption !== undefined) {
      const key = activePicker.dataset.catalog;
      const value = attributes.catalogOption;
      state[key] = value;
      root.querySelector(`#all-${key}-value`).textContent = catalogLabel(key);
      activePicker.open = false;
      activePicker.querySelector('summary').focus();
      void load();
    } else if (attributes.checkinView && state.view !== attributes.checkinView) {
      state.view = attributes.checkinView;
      for (const tab of root.querySelectorAll('[data-checkin-view]'))
        tab.setAttribute('aria-pressed', String(tab === button));
      void load();
    } else if (attributes.checkinSort) {
      const key = attributes.checkinSort;
      state.direction = state.order === key ? -state.direction : key === 'time' ? -1 : 1;
      state.order = key;
      renderResults();
      root.querySelector(`[data-checkin-sort="${key}"]`).focus({ preventScroll: true });
    } else if (district) {
      const key = district.dataset.districtRow;
      if (state.expanded.has(key)) state.expanded.delete(key);
      else state.expanded.add(key);
      const scroll = root.querySelector('.table-scroll').scrollLeft;
      renderResults();
      root.querySelector('.table-scroll').scrollLeft = scroll;
      [...root.querySelectorAll('[data-checkin-district]')].find((item) => item.dataset.checkinDistrict === key)
        ?.focus({ preventScroll: true });
    } else if (row) {
      onRecord(row.dataset.checkinRecord);
    }
  });

  void load();
}
