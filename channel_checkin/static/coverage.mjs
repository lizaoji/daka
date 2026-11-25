export const matches = (q, ...values) =>
  values.some((value) => value.toLowerCase().includes(q.trim().toLowerCase()));
export const percent = (done, total) =>
  total ? Math.round((done / total) * 1000) / 10 : 0;

export const reportViews = {
  branch: {
    label: '支行',
    search: '搜索支行、综支或渠道',
    columns: [
      ['name', '支行'],
      ['district', '所属综支'],
      ['channel', '维护渠道'],
      ['checked', '状态'],
    ],
  },
  channel: {
    label: '渠道',
    search: '搜索渠道或支行',
    columns: [
      ['name', '渠道'],
      ['total', '负责支行数'],
      ['done', '已打卡支行数'],
      ['rate', '覆盖率'],
    ],
    summary: ['渠道总数', '未启动', '进行中', '完成任务', '完成比例'],
  },
  district: {
    label: '综支',
    search: '搜索综支或支行',
    columns: [
      ['name', '综支'],
      ['total', '下属支行数'],
      ['done', '已被打卡支行数'],
      ['rate', '覆盖率'],
    ],
    summary: ['综支总数', '未覆盖', '部分覆盖', '全覆盖', '全覆盖率'],
  },
};

function inRange(assignment, { from, to }) {
  if (!assignment.record) return false;
  // The API returns the check-in timestamp in Asia/Shanghai.
  const date = assignment.record.time.slice(0, 10);
  return (!from || date >= from) && (!to || date <= to);
}

export const reportStatus = (item) => item.checked ? '已覆盖' : '未覆盖';
const compareNames = (a, b) => a.localeCompare(b, 'zh-Hans-CN');
const filterNames = (items, field) =>
  [...new Set(items.map((item) => item[field]).filter(Boolean))].sort(compareNames);

function groupedRows(items, field) {
  const groups = new Map();
  for (const item of items) {
    const key = item[field];
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups].map(([name, items]) => {
    const total = items.length;
    const done = items.filter((item) => item.checked).length;
    return { name, total, done, rate: percent(done, total), items };
  });
}

export function coverageForTask(task, report, branchByCode) {
  const items = task.assignments.map((assignment) => {
    const branch = branchByCode.get(assignment.code);
    return {
      code: assignment.code,
      name: branch?.name || assignment.code,
      district: branch?.district || '',
      channel: assignment.channel,
      checked: inRange(assignment, report),
    };
  });
  const { view, order, dir, q, status, district, channel, min, max } = report;
  const channels = filterNames(items, 'channel');
  const districts = filterNames(items, 'district');
  let summary, rows;
  if (view === 'branch') {
    const total = items.length;
    const done = items.filter((item) => item.checked).length;
    summary = [
      [['支行总数', total]],
      [['已打卡支行数', done]],
      [['打卡率', `${percent(done, total)}%`]],
    ];
    rows = items.filter((item) =>
      matches(q, item.name, item.code, item.channel, item.district) &&
      (!status || item.checked === (status === 'done')) &&
      (!district || item.district === district) &&
      (!channel || item.channel === channel)
    );
  } else {
    const groups = groupedRows(items, view);
    const total = groups.length;
    const none = groups.filter((group) => group.done === 0).length;
    const complete = groups.filter((group) => group.done === group.total).length;
    const [totalLabel, noneLabel, partialLabel, completeLabel, rateLabel] = reportViews[view].summary;
    summary = [
      [[totalLabel, total]],
      [[noneLabel, none], [partialLabel, total - none - complete], [completeLabel, complete]],
      [[rateLabel, `${percent(complete, total)}%`]],
    ];
    const groupName = view === 'channel' ? channel : district;
    rows = groups.filter((group) =>
      (!groupName || group.name === groupName) &&
      (matches(q, group.name) || group.items.some((item) => matches(q, item.name, item.code))) &&
      (min === '' || group.rate >= Number(min)) &&
      (max === '' || group.rate <= Number(max))
    );
  }
  rows.sort((a, b) => {
    const primary = typeof a[order] === 'string'
      ? compareNames(a[order], b[order])
      : Number(a[order]) - Number(b[order]);
    return primary * dir || compareNames(a.name, b.name);
  });
  return { task, summary, channels, districts, rows };
}

export function coverageExport({ task, summary, rows }, report, exportedAt) {
  const { view, from, to, q, status, district, channel, min, max, order, dir, expanded } = report;
  const { label, columns } = reportViews[view];
  const filters = [
    q && `搜索 ${q}`,
    view === 'branch' && status && `打卡状态 ${reportStatus({ checked: status === 'done' })}`,
    district && `${view === 'branch' ? '所属综支' : '综支'} ${district}`,
    channel && `渠道 ${channel}`,
    (min !== '' || max !== '') && `覆盖率 ${min || 0}%～${max || 100}%`,
  ].filter(Boolean);
  const metadata = [
    ['打卡起始日期', from || '不限'],
    ['打卡结束日期', to || '不限'],
    ['筛选条件', filters.join(' · ') || '全部'],
    ['排序', `${columns.find(([key]) => key === order)[1]} ${dir === 1 ? '升序' : '降序'}`],
  ];
  const detailColumns = [label, ...(view === 'channel' ? ['所属综支'] : []), '支行', '状态'];
  return {
    title: task.title, view, viewLabel: `${label}视图`, metadata, summary: summary.flat(), exportedAt,
    columns,
    entries: rows.map((row) => ({
      values: view === 'branch'
        ? [row.name, row.district || '—', row.channel, reportStatus(row)]
        : [row.name, row.total, row.done, row.rate],
      details: view !== 'branch' && expanded.has(row.name) ? row.items.map((item) => [
        row.name, ...(view === 'channel' ? [item.district || '—'] : []), item.name, reportStatus(item),
      ]) : [],
    })),
    detailColumns,
  };
}

export function coverageSheets(report) {
  const details = report.entries.flatMap((entry) => entry.details);
  return {
    overview: [
      [report.titleLabel || '任务', report.title], ['视图', report.viewLabel], ...report.metadata,
      ['导出时间', report.exportedAt], ...(report.summary.length ? [[], ['汇总'], ...report.summary] : []),
    ],
    rows: [
      report.columns.map(([, label]) => label),
      ...report.entries.map(({ values }) => report.columns.map(([key], i) =>
        key === 'rate' ? values[i] / 100 : values[i]
      )),
    ],
    details: details.length ? [report.detailColumns, ...details] : [],
  };
}

export async function coverageImages(report) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('图片导出失败。');
  const palette = { ink: '#192f45', muted: '#4b6179', accent: '#305f92' };

  function layoutRow(values, widths, { size = 16, color = palette.ink, bold = false, fill, indent = 0 } = {}) {
    const font = `${bold ? 'bold' : 'normal'} ${size}px Microsoft YaHei, PingFang SC, sans-serif`;
    ctx.font = font;
    const cells = values.map((value, i) => {
      const lines = [];
      let line = '';
      for (const char of String(value)) {
        if (line && ctx.measureText(line + char).width > widths[i] - 24) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
      lines.push(line);
      return lines;
    });
    const lineHeight = size + 6;
    const height = 12 + Math.max(...cells.map((lines) => lines.length)) * lineHeight;
    return { cells, widths, height, lineHeight, font, color, fill, indent };
  }

  const widths = report.widths || (report.view === 'branch' ? [312, 292, 260, 120] : [480, 168, 196, 140]);
  const header = [
    layoutRow([`${report.title} · ${report.viewLabel}`], [984], { size: 26, bold: true, fill: '#e9f2fc' }),
    ...report.metadata.map(([label, value]) => layoutRow([`${label}  ${value}`], [984], { color: palette.muted })),
    ...(report.summary.length ? [layoutRow(
      [report.summary.map(([label, value]) => `${label}  ${value}`).join('    ')], [984],
      { color: palette.accent, bold: true },
    )] : []),
    layoutRow(report.columns.map(([, label]) => label), widths, { bold: true, fill: '#e8f1fc' }),
  ];
  const heightOf = (rows) => rows.reduce((height, row) => height + row.height, 0);
  const bodyLimit = 8192 - heightOf(header) - 72;
  let page = [];
  let bodyHeight = 0;
  const pages = [page];
  function newPage() {
    page = [];
    bodyHeight = 0;
    pages.push(page);
  }
  function add(row) {
    page.push(row);
    bodyHeight += row.height;
  }
  if (!report.entries.length) add(layoutRow(['没有符合筛选条件的记录'], [984], { color: palette.muted }));
  report.entries.forEach(({ values, details }, i) => {
    const main = layoutRow(values.map((value, j) => report.columns[j][0] === 'rate' ? `${value}%` : value), widths,
      { fill: i % 2 ? undefined : '#f4f8fc' });
    const detailRows = details.map((detail) => {
      const fields = detail.slice(1);
      if (report.alignDetails)
        return layoutRow(['', ...fields], widths, { size: 15, color: palette.muted, fill: '#f7f9fc' });
      return layoutRow(fields, fields.length === 3 ? [330, 496, 130] : [826, 130],
        { size: 15, color: palette.muted, fill: '#f7f9fc', indent: 28 });
    });
    if (page.length && bodyHeight + main.height + (detailRows[0]?.height || 0) > bodyLimit)
      newPage();
    add(main);
    for (const row of detailRows) {
      if (bodyHeight + row.height > bodyLimit) {
        newPage();
        add(main);
      }
      add(row);
    }
  });
  const images = [];
  for (const [index, body] of pages.entries()) {
    const pageNumber = pages.length > 1 ? `    第 ${index + 1} / ${pages.length} 页` : '';
    const footer = layoutRow([`导出时间  ${report.exportedAt}${pageNumber}`], [984],
      { size: 13, color: palette.muted });
    const rows = [...header, ...body, footer];
    canvas.height = heightOf(rows) + 32;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.textBaseline = 'top';
    let top = 16;
    for (const { cells, widths, height, lineHeight, font, color, fill, indent } of rows) {
      if (fill) {
        ctx.fillStyle = fill;
        ctx.fillRect(20, top, 984, height);
      }
      ctx.font = font;
      ctx.fillStyle = color;
      let left = 32 + indent;
      cells.forEach((lines, i) => {
        lines.forEach((line, j) => ctx.fillText(line, left, top + 6 + j * lineHeight));
        left += widths[i];
      });
      top += height;
    }
    const image = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!image) throw new Error('图片导出失败。');
    images.push(image);
  }
  return images;
}
