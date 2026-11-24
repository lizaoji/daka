export const matches = (q, ...values) =>
  values.some((value) => value.toLowerCase().includes(q.trim().toLowerCase()));
export const percent = (done, total) =>
  total ? Math.round((done / total) * 1000) / 10 : 0;
export const branchCols = [
  ['name', '支行'],
  ['channel', '归属渠道'],
  ['checked', '打卡状态'],
];
export const channelCols = [
  ['name', '渠道'],
  ['total', '负责支行数'],
  ['done', '已打卡支行数'],
  ['rate', '覆盖率'],
];
function inRange(a, report) {
  if (!a.record) return false;
  const date = a.record.time.slice(0, 10);
  return (
    (!report.from || date >= report.from) && (!report.to || date <= report.to)
  );
}
export function reportStatus(item, report) {
  return item.checked
    ? '已打卡'
    : report.from || report.to
      ? '区间内未打卡'
      : '未打卡';
}
export function coverageForTask(task, report, branchName) {
  const assignments = task.assignments;
  const total = assignments.length;
  const done = assignments.filter((item) => inRange(item, report)).length;
  const groups = new Map();
  const detailRows = assignments.map((a) => {
    const row = {
      name: branchName(a.code),
      channel: a.channel,
      checked: inRange(a, report),
      code: a.code,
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
export function coveragePng(
  { task, total, done, rate, rows },
  report,
  exportedAt,
) {
  const branchView = report.view === 'branch';
  const cols = branchView ? branchCols : channelCols;
  const lines = rows.flatMap((r) =>
    branchView
      ? [[r.name, r.channel, reportStatus(r, report)]]
      : [
          [r.name, r.total, r.done, `${r.rate}%`],
          ...(report.expanded.has(r.name)
            ? r.items.map((item) => [
                `　${item.name}`,
                '',
                reportStatus(item, report),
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
  if (!ctx) return Promise.resolve(null);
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
  text(`导出时间 ${exportedAt}`, 28, canvas.height - 13, 12, '#4b6179');
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}
