// Run against a disposable local service and login roles using the real H5.
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const root = path.resolve(__dirname, '..');
const python = process.env.PYTHON_BIN || 'python';
const admin = {
  phone: '13900000000',
  name: '周宁',
  password: 'AcceptanceAdmin1',
};
const staff = { phone: '13800000001', name: '渠道验收员', password: '123456' };
const longDistrict = '深圳市南山区科技园金融服务综合支行';
const catalog = {
  channels: ['华夏基金', '南方基金', '嘉实基金'],
  branches: [
    { code: '001', name: '陆家嘴支行', district: '浦东' },
    { code: '002', name: '徐家汇支行', district: '徐汇' },
    { code: '003', name: '临港支行', district: '浦东' },
    { code: '004', name: '衡山支行', district: '徐汇' },
    { code: '005', name: '科技园支行', district: longDistrict },
    { code: '006', name: '软件园支行', district: longDistrict },
  ],
};

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) =>
    socket.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const { port } = socket.address();
  await new Promise((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function ready(server, origin) {
  for (let attempt = 0; attempt < 120 && server.exitCode === null; attempt++) {
    const status = await new Promise((resolve) => {
      http
        .get(`${origin}/daka/api/session`, (response) => {
          response.resume();
          resolve(response.statusCode);
        })
        .once('error', () => resolve(0));
    });
    if (status === 200) return;
    await delay(250);
  }
  throw new Error('验收服务没有启动');
}

async function pauseNextResponse(page, url) {
  await page.evaluate((pattern) => {
    const target = new RegExp(pattern);
    const fetch = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetch(...args);
      if (target.test(args[0])) {
        window.fetch = fetch;
        await new Promise((resolve) => {
          window.releaseAcceptanceResponse = resolve;
        });
      }
      return response;
    };
  }, url.source);
  const received = page.waitForResponse((response) => url.test(response.url()));
  return {
    async captured() {
      const response = await received;
      await page.waitForFunction(
        () => typeof window.releaseAcceptanceResponse === 'function',
      );
      return response;
    },
    release: () =>
      page.evaluate(() => {
        const resolve = window.releaseAcceptanceResponse;
        delete window.releaseAcceptanceResponse;
        resolve();
      }),
  };
}

async function accept(browser, origin, fixture, photo, database) {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    acceptDownloads: true,
  });
  const failures = [];
  page.setDefaultTimeout(12000);
  page.on('pageerror', (error) => failures.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const title = (name) => page.getByRole('heading', { name, exact: true });
  const navigate = (name) =>
    page.locator(`.home-grid [data-go="${name}"]`).click();
  const home = () => button('返回首页').click();
  const identity = () => page.locator('#account-menu summary').click();
  async function confirmCheckinDeletion(action) {
    await button('删除打卡').click();
    const dialog = page.locator('#confirm');
    await dialog.waitFor();
    await dialog.getByRole('button', { name: action, exact: true }).click();
  }
  async function login(person) {
    await page.getByLabel('账号', { exact: true }).fill(person.phone);
    await page.getByLabel('密码', { exact: true }).fill(person.password);
    await button('登录').click();
    await page.locator('.home-list').waitFor();
  }
  async function logout() {
    await identity();
    await button('退出登录').click();
    await title('账号登录').waitFor();
  }
  async function download(name, extension) {
    const received = page.waitForEvent('download');
    await button(name).click();
    const file = await received;
    assert.ok(file.suggestedFilename().endsWith(extension));
    return fs.readFile(await file.path());
  }
  const workbook = (data) => JSON.parse(execFileSync(python, [
    '-X', 'utf8', '-c',
    'import json, sys; from io import BytesIO; from openpyxl import load_workbook; print(json.dumps({s.title:list(s.values) for s in load_workbook(BytesIO(sys.stdin.buffer.read()))}))',
  ], { input: data, encoding: 'utf8', cwd: root }));

  await page.goto(`${origin}/daka`);
  assert.equal(await page.locator('.login-cover').count(), 0);
  await login(admin);
  await title('您是管理员，暂无支行覆盖任务').waitFor();
  assert.deepEqual(await page.locator('.home-grid button').evaluateAll((rows) => rows.map((row) => row.dataset.go)),
    ['stats', 'totals', 'manage']);
  await navigate('manage');
  await button('创建账号').click();
  await page.goBack();
  await title('管理配置').waitFor({ timeout: 4000 });
  await page.goBack();
  await page.locator('.home-list').waitFor({ timeout: 4000 });
  await page.goForward();
  await title('管理配置').waitFor();
  await button('创建账号').click();
  await page.getByLabel('姓名').fill(staff.name);
  await page.getByLabel('角色').selectOption('admin');
  assert.ok(await page.locator('#person-channel').isHidden());
  assert.equal(await page.getByLabel('初始密码').inputValue(), '');
  await page.getByLabel('角色').selectOption('channel');
  assert.equal(await page.locator('#person-channel').getAttribute('required'), '');
  assert.equal(await page.getByLabel('初始密码').inputValue(), '123456');
  await page.locator('#person-channel').selectOption('华夏基金');
  await page.getByLabel('账号', { exact: true }).fill(staff.phone);
  await button('创建账号').click();
  await page.getByText(staff.name, { exact: true }).waitFor();
  const secondAdmin = { phone: 'second', name: '新增分行管理员', password: 'SecondAdminTest1' };
  await button('创建账号').click();
  await page.getByLabel('姓名').fill(secondAdmin.name);
  await page.getByLabel('角色').selectOption('admin');
  await page.getByLabel('账号', { exact: true }).fill(secondAdmin.phone);
  await page.getByLabel('初始密码').fill(secondAdmin.password);
  await button('创建账号').click();
  await page.getByText(secondAdmin.name, { exact: true }).waitFor();
  await logout();
  await login(secondAdmin);
  await title('您是管理员，暂无支行覆盖任务').waitFor();
  await navigate('manage');
  await title('管理配置').waitFor();
  await logout();
  await login(staff);
  await title('暂无支行服务任务').waitFor();
  await logout();
  await login(admin);
  await navigate('manage');
  await button('任务安排').click();
  await button('创建任务').click();
  await page.goBack();
  await title('管理配置').waitFor();
  assert.equal(await button('任务安排').getAttribute('aria-pressed'), 'true');
  await page.goForward();
  await title('创建任务').waitFor();
  await page.locator('#task-title').fill('验收培训任务');
  await button('添加支行').click();
  await page.getByLabel('支行编号 1').fill('001');
  await page.locator('.assignment-grid').getByText('陆家嘴支行', { exact: true }).waitFor();
  await page.getByLabel('负责渠道 1').selectOption('华夏基金');
  assert.equal(
    (await download('下载导入模板', '.xlsx')).subarray(0, 2).toString(),
    'PK',
  );
  const excel = await pauseNextResponse(page, /\/daka\/api\/import$/);
  await page.locator('#import-file').setInputFiles(fixture);
  const importResponse = await excel.captured();
  try {
    assert.equal(importResponse.status(), 200);
    assert.ok(await button('添加支行').isDisabled());
    assert.ok(await page.getByLabel('负责渠道 1').isDisabled());
  } finally {
    await excel.release();
  }
  await page.getByText('新增 2 · 更新 0 · 相同 0，保存任务后生效。').waitFor();
  await button('创建任务').click();
  await page.getByText('验收培训任务', { exact: true }).waitFor();
  await button('查看并修改').click();
  await title('查看并修改任务').waitFor();
  await page.getByLabel('支行编号 3').fill('006');
  await page.locator('.assignment-grid').getByText('软件园支行', { exact: true }).waitFor();
  const saved = workbook(await download('导出已保存分配', '.xlsx'));
  assert.deepEqual(saved['任务分配'].slice(0, 4), [
    ['渠道', '支行编号'], ['华夏基金', '001'], ['南方基金', '002'], ['华夏基金', '003'],
  ]);

  await logout();
  await login(staff);
  assert.deepEqual(await page.locator('.home-grid button').evaluateAll((rows) => rows.map((row) => row.dataset.go)),
    ['tasks', 'start', 'records']);
  assert.ok(await page.locator('[data-go="tasks"].highlight').count());
  await navigate('start');
  await title('自由打卡').waitFor();
  assert.equal(await page.locator('#checkin-mode').inputValue(), 'free');
  assert.equal(await page.locator('#checkin-task').count(), 0);
  await page.locator('#checkin-mode').selectOption('task');
  assert.notEqual(await page.locator('#checkin-task').inputValue(), '');
  await page.locator('#branch-picker').fill('徐家汇');
  await page.getByText('没有符合条件的支行').waitFor();
  await page.locator('#checkin-mode').selectOption('free');
  await page.locator('#branch-picker').fill('徐汇');
  await page.getByRole('button', { name: /徐家汇支行/ }).click();
  await page.locator('#file-input').setInputFiles(photo);
  await page.locator('#checkin-note').fill('任务外到访');
  await button('提交打卡').click();
  await title('打卡成功').waitFor();
  await home();
  await navigate('tasks');
  await title('任务打卡').waitFor();
  assert.equal(await page.locator('.task-row').count(), 2);
  assert.equal(await page.getByText('徐家汇支行', { exact: true }).count(), 0);
  await page.getByRole('button', { name: /陆家嘴支行/ }).click();
  assert.equal(await page.locator('#checkin-mode').count(), 0);
  assert.equal(await page.locator('#branch-picker').inputValue(), '陆家嘴支行');
  await page.goBack();
  await title('任务打卡').waitFor();
  await page.goForward();
  assert.equal(await page.locator('#branch-picker').inputValue(), '陆家嘴支行');
  await button('提交打卡').click();
  await page.getByText('请至少上传 1 张培训照片。').waitFor();
  await page.locator('#file-input').setInputFiles(photo);
  await page.waitForFunction(
    () => document.querySelector('#photo-grid img')?.naturalWidth === 40,
  );
  await page.locator('#checkin-note').fill('完成现场培训验收');
  const upload = await pauseNextResponse(
    page,
    /\/daka\/api\/tasks\/\d+\/checkins$/,
  );
  await button('提交打卡').click();
  const uploadResponse = await upload.captured();
  try {
    assert.equal(uploadResponse.status(), 201);
    assert.ok(await page.locator('#checkin-task').isDisabled());
    assert.ok(await page.locator('#branch-picker').isDisabled());
  } finally {
    await upload.release();
  }
  await title('打卡成功').waitFor();
  await button('查看本次记录').click();
  await page.getByRole('link', { name: '查看培训照片 1' }).click();
  await page.waitForFunction(
    () => document.querySelector('#photo-large').naturalWidth === 40,
  );
  await button('关闭').click();
  await page.reload();
  await title('打卡详情').waitFor();
  await confirmCheckinDeletion('取消');
  await page.getByRole('link', { name: '查看培训照片 1' }).waitFor();
  await page.goBack();
  await title('任务打卡').waitFor();
  await page.getByText(staff.name, { exact: false }).last().waitFor();
  await page.getByRole('button', { name: /临港支行/ }).click();
  await page.locator('#file-input').setInputFiles(photo);
  await button('提交打卡').click();
  await title('打卡成功').waitFor();
  await page.locator('.brand').click();
  await title('验收培训任务').waitFor();
  assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '100');
  await navigate('records');
  await title('打卡记录').waitFor();
  assert.equal(await button('导出 Excel').count(), 0);
  assert.equal(await button('导出图片').count(), 0);
  assert.equal(await page.locator('#all-period').inputValue(), 'month');
  await page.locator('[data-checkin-record]').nth(2).waitFor();
  assert.equal(await page.locator('.checkin-report-metrics strong').first().textContent(), '3');
  await button('打卡时间').click();
  assert.equal(await page.locator('th[aria-sort="ascending"]').count(), 1);
  await page.locator('#all-mode').selectOption('free');
  await button('徐家汇支行').waitFor();
  assert.equal(await page.locator('[data-checkin-record]').count(), 1);
  await button('徐家汇支行').click();
  await page.getByText('任务外到访').waitFor();
  await button('返回打卡记录').click();
  await button('徐家汇支行').waitFor();
  assert.equal(await page.locator('#all-mode').inputValue(), 'free');
  await home();

  await identity();
  await button('修改密码').click();
  await page.getByLabel('当前密码').fill(staff.password);
  await page.getByLabel('新密码', { exact: true }).fill('ChangedForTest9');
  await page.getByLabel('确认新密码').fill('ChangedForTest9');
  await button('保存密码').click();
  await page.getByText('密码已修改').waitFor();
  await logout();
  await login({ ...staff, password: 'ChangedForTest9' });
  await logout();

  await login(admin);
  await navigate('totals');
  await title('总打卡统计').waitFor();
  assert.equal(await button('渠道视图').getAttribute('aria-pressed'), 'true');
  await page.locator('.checkin-report-table tbody tr').nth(2).waitFor();
  assert.deepEqual(await page.locator('.checkin-report-metrics strong').allTextContents(), ['3', '2', '1', '0.03', '0.23']);
  const totalExcel = async () => workbook(await download('导出 Excel', '.xlsx'));
  const totalsChannel = await totalExcel();
  assert.deepEqual(totalsChannel['统计概览'].filter((row) => row[0] === '渠道周均打卡数'), [['渠道周均打卡数', 0.23]]);
  assert.deepEqual(totalsChannel['统计结果'], [
    ['渠道', '总打卡', '任务打卡', '任务覆盖支行', '自由打卡', '自由覆盖支行'],
    ['华夏基金', 3, 2, 2, 1, 1],
    ['南方基金', 0, 0, 0, 0, 0],
    ['嘉实基金', 0, 0, 0, 0, 0],
  ]);
  await page.locator('#all-period').selectOption('range');
  await page.locator('#all-from').waitFor();
  assert.notEqual(await page.locator('#all-from').inputValue(), '');
  await page.locator('#all-from').fill('2999-01-01');
  assert.ok(await button('导出 Excel').isDisabled());
  assert.ok(await button('导出图片').isDisabled());
  await page.locator('#all-period').selectOption('week');

  await page.locator('[data-catalog="channel"] summary').click();
  await page.getByRole('searchbox', { name: '搜索渠道' }).fill('华夏');
  await button('华夏基金').click();
  await page.locator('[data-catalog="code"] summary').click();
  await page.getByRole('searchbox', { name: '搜索分支行' }).fill('002');
  await page.getByRole('button', { name: /徐家汇支行/ }).click();
  await button('支行视图').click();
  await page.locator('.checkin-report-table td').getByText('徐家汇支行', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('.checkin-report-table tbody tr td').allTextContents(),
    ['徐家汇支行', '徐汇', '1', '1', '0', '1']);
  assert.deepEqual((await totalExcel())['统计结果'], [
    ['支行', '所属综支', '总打卡', '覆盖渠道', '任务打卡', '自由打卡'],
    ['徐家汇支行', '徐汇', 1, 1, 0, 1],
  ]);
  await page.locator('#all-mode').selectOption('task');
  await page.locator('.checkin-report-table td').getByText('徐家汇支行', { exact: true }).waitFor();
  assert.deepEqual(await page.locator('.checkin-report-table tbody tr td').allTextContents(),
    ['徐家汇支行', '徐汇', '0', '0', '0', '0']);

  await button('综支视图').click();
  assert.equal((await totalExcel())['展开明细'], undefined);
  await button('徐汇').click();
  assert.deepEqual(await page.locator('.checkin-report-child td').allTextContents(),
    ['', '徐家汇支行', '0', '0', '0', '0']);
  const totalsDistrict = await totalExcel();
  assert.deepEqual(totalsDistrict['统计结果'], [
    ['综支', '下属支行', '总打卡', '覆盖渠道', '任务打卡', '自由打卡'],
    ['徐汇', 1, 0, 0, 0, 0],
  ]);
  assert.deepEqual(totalsDistrict['展开明细'], [
    ['综支', '支行', '总打卡', '覆盖渠道', '任务打卡', '自由打卡'],
    ['徐汇', '徐家汇支行', 0, 0, 0, 0],
  ]);
  await page.evaluate(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    window.totalImageText = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.totalImageText.push(text);
      return fillText.call(this, text, ...args);
    };
  });
  const totalsImage = await download('导出图片', '.png');
  assert.equal(totalsImage.toString('ascii', 1, 4), 'PNG');
  assert.deepEqual(await page.evaluate(() => window.totalImageText.filter((text) => text.includes('徐家汇支行'))),
    ['分支行  徐家汇支行', '徐家汇支行']);
  await button('打卡明细').click();
  await page.getByText('没有符合筛选条件的打卡记录').waitFor();
  await page.locator('#all-mode').selectOption('free');
  await page.locator('[data-checkin-record] button').click();
  await page.getByText('任务外到访').waitFor();
  await button('返回总打卡统计').click();
  await page.locator('[data-checkin-record]').waitFor();
  assert.equal(await button('打卡明细').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('[data-checkin-record] td').last().textContent(), '');
  await button('打卡时间').click();
  const totalsRecords = await totalExcel();
  assert.deepEqual(totalsRecords['统计概览'].filter((row) => ['分支行', '渠道', '打卡方式', '排序'].includes(row[0])), [
    ['分支行', '徐家汇支行'], ['渠道', '华夏基金'], ['打卡方式', '自由打卡'], ['排序', '打卡时间 升序'],
  ]);
  assert.deepEqual(totalsRecords['统计结果'][0],
    ['打卡时间', '渠道', '打卡人', '支行名称', '所属综支', '打卡方式', '任务名称']);
  assert.deepEqual(totalsRecords['统计结果'][1].slice(1),
    ['华夏基金', staff.name, '徐家汇支行', '徐汇', '自由打卡', null]);
  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.setViewportSize({ width: 390, height: 844 });
  await home();

  const apiHeaders = { 'X-Requested-With': 'ChannelCheckin' };
  const currentTask = (await (await page.request.get(`${origin}/daka/api/data`)).json()).tasks[0];
  const reportTask = {
    title: '覆盖统计验收',
    start: '2026-02-01',
    end: '2026-02-07',
    assignments: catalog.branches.map(({ code }) => ({
      code,
      channel: ['华夏基金', '南方基金', '华夏基金', '南方基金', '嘉实基金', '嘉实基金'][Number(code) - 1],
    })),
  };
  const posted = await page.request.post(`${origin}/daka/api/tasks`, { headers: apiHeaders, data: reportTask });
  assert.equal(posted.status(), 201);
  const { task: { id: reportId } } = await posted.json();
  execFileSync(python, ['-X', 'utf8', '-c', `
from io import BytesIO
from PIL import Image
from sqlite3 import connect
from sys import argv
image = BytesIO()
Image.new('RGB', (40, 30), 'black').save(image, 'JPEG')
with connect(argv[1]) as db:
    for code, time in [
        ('001', '2026-02-01T16:00:00+00:00'),
        ('002', '2026-02-04T16:00:00+00:00'),
        ('003', '2026-02-06T16:00:00+00:00'),
        ('004', '2026-02-05T15:59:59+00:00'),
    ]:
        checkin = db.execute("""
            INSERT INTO checkin(task_id,branch_code,checked_at,person_id,person,channel,note,photo_count)
            SELECT task_id,branch_code,?,1,'验收记录',channel,'',1
            FROM assignment WHERE task_id=? AND branch_code=?
        """, (time, int(argv[2]), code))
        db.execute("INSERT INTO photo VALUES(?,1,?)", (checkin.lastrowid, image.getvalue()))
`, database, String(reportId)], { cwd: root });
  await navigate('stats');
  await title('任务打卡统计').waitFor();
  const taskSelect = page.locator('#report-task');
  const from = page.locator('#report-from');
  const to = page.locator('#report-to');
  const district = page.locator('#report-district');
  const checkMetrics = async (values) =>
    assert.deepEqual(await page.locator('.metric strong').allTextContents(), values);
  const checkDates = async (start, end) =>
    assert.deepEqual([await from.inputValue(), await to.inputValue()], [start, end]);
  const results = () => page.locator('tbody tr:not(.group-expand)');
  const reportExcel = async () => workbook(await download('导出 Excel', '.xlsx'));
  await page.evaluate(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    window.exportedText = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      window.exportedText.push(text);
      return fillText.call(this, text, ...args);
    };
  });
  const reportImage = async (texts) => {
    await page.evaluate(() => { window.exportedText.length = 0; });
    const png = await download('导出图片', '.png');
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    const drawn = await page.evaluate(() => window.exportedText.join('\n'));
    for (const text of texts) assert.ok(drawn.includes(text), drawn);
  };

  await checkDates(reportTask.start, reportTask.end);
  await checkMetrics(['6', '4', '66.7%']);
  await taskSelect.selectOption(String(currentTask.id));
  await checkDates(currentTask.start, currentTask.end);
  await taskSelect.selectOption(String(reportId));
  await checkDates(reportTask.start, reportTask.end);
  await to.fill('2026-01-31');
  assert.ok(await button('导出图片').isDisabled());
  assert.ok(await button('导出 Excel').isDisabled());
  await from.fill('2026-02-02');
  await to.fill('2026-02-05');
  await checkMetrics(['6', '3', '50%']);
  assert.equal(await page.locator('#report-table').getByText('已覆盖', { exact: true }).count(), 3);
  assert.equal(await page.locator('#report-table').getByText('未覆盖', { exact: true }).count(), 3);
  assert.equal(await button('临港支行').count(), 0);
  await page.locator('#report-status').selectOption('open');
  await district.selectOption(longDistrict);
  await page.locator('#report-channel').selectOption('嘉实基金');
  await page.locator('#report-search').fill('软件');
  assert.equal(await results().count(), 1);
  await checkMetrics(['6', '3', '50%']);
  await reportImage([`所属综支 ${longDistrict}`, '软件园支行', '支行总数  6', '未覆盖']);
  const branchBook = await reportExcel();
  assert.deepEqual(branchBook['统计结果'], [
    ['支行', '所属综支', '维护渠道', '状态'],
    ['软件园支行', longDistrict, '嘉实基金', '未覆盖'],
  ]);
  assert.equal(Object.fromEntries(branchBook['统计概览'])['打卡起始日期'], '2026-02-02');

  await button('渠道视图').click();
  await checkDates('2026-02-02', '2026-02-05');
  await checkMetrics(['3', '1', '1', '1', '33.3%']);
  assert.deepEqual(await page.locator('.metric small').allTextContents(), [
    '渠道总数', '未启动', '进行中', '完成任务', '完成比例',
  ]);
  await page.locator('[data-sort="rate"]').click();
  await page.locator('[data-sort="rate"]').click();
  const sortedBook = await reportExcel();
  assert.deepEqual(sortedBook['统计结果'].slice(1).map((row) => [row[0], row[3]]), [
    ['南方基金', 1], ['华夏基金', 0.5], ['嘉实基金', 0],
  ]);
  assert.equal(Object.fromEntries(sortedBook['统计概览'])['排序'], '覆盖率 降序');
  await page.locator('#report-channel').selectOption('华夏基金');
  await page.locator('#rate-min').fill('50');
  await page.locator('#rate-max').fill('60');
  await page.locator('#report-search').fill('临港');
  assert.equal(await results().count(), 1);
  await page.locator('[data-expand="华夏基金"]').click();
  await button('陆家嘴支行').click();
  await title('打卡详情').waitFor();
  await page.goBack();
  await title('任务打卡统计').waitFor();
  assert.equal(await button('渠道视图').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.expand-line').count(), 2);
  await checkMetrics(['3', '1', '1', '1', '33.3%']);
  await reportImage(['覆盖率 降序', '浦东', '临港支行', '陆家嘴支行', '完成比例  33.3%']);
  const channelBook = await reportExcel();
  assert.deepEqual(channelBook['展开明细'], [
    ['渠道', '所属综支', '支行', '状态'],
    ['华夏基金', '浦东', '陆家嘴支行', '已覆盖'],
    ['华夏基金', '浦东', '临港支行', '未覆盖'],
  ]);

  await button('综支视图').click();
  await checkDates('2026-02-02', '2026-02-05');
  await checkMetrics(['3', '1', '1', '1', '33.3%']);
  assert.deepEqual(await page.locator('.metric small').allTextContents(), [
    '综支总数', '未覆盖', '部分覆盖', '全覆盖', '全覆盖率',
  ]);
  await district.selectOption(longDistrict);
  await page.locator('#rate-min').fill('1');
  assert.equal(await page.getByText('没有符合筛选条件的记录').count(), 1);
  await page.locator('#rate-min').fill('0');
  await page.locator('#rate-max').fill('0');
  await button(longDistrict).click();
  await reportImage([`综支 ${longDistrict}`, '科技园支行', '软件园支行']);
  const districtBook = await reportExcel();
  assert.deepEqual(districtBook['统计结果'], [
    ['综支', '下属支行数', '已被打卡支行数', '覆盖率'],
    [longDistrict, 2, 0, 0],
  ]);
  assert.deepEqual(districtBook['展开明细'], [
    ['综支', '支行', '状态'],
    [longDistrict, '科技园支行', '未覆盖'],
    [longDistrict, '软件园支行', '未覆盖'],
  ]);
  await checkMetrics(['3', '1', '1', '1', '33.3%']);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await button('清除日期').click();
  await button('支行视图').click();
  await checkDates('', '');
  await checkMetrics(['6', '4', '66.7%']);

  execFileSync(python, ['-c', `
from sqlite3 import connect
from sys import argv
with connect(argv[1]) as db:
    codes = [(f'P{i:04}', f'Page test {i:04}', 'Page district') for i in range(2000)]
    db.executemany('INSERT INTO branch VALUES(?,?,?)', codes)
    db.executemany('INSERT INTO assignment VALUES(?,?,?)',
                   [(int(argv[2]), code, '嘉实基金') for code, _, _ in codes])
`, database, String(reportId)], { cwd: root });
  await page.reload();
  await title('任务打卡统计').waitFor();
  await page.evaluate(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    window.largeExport = [];
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (/^Page test \d{4}$/.test(text)) window.largeExport.push(text);
      return fillText.call(this, text, ...args);
    };
  });
  const archive = await download('导出图片', '.zip');
  assert.deepEqual(await page.evaluate(() => window.largeExport),
    Array.from({ length: 2000 }, (_, i) => `Page test ${String(i).padStart(4, '0')}`));
  const pages = Number(execFileSync(python, ['-c', `
from zipfile import ZipFile
from io import BytesIO
from PIL import Image
from sys import stdin
with ZipFile(BytesIO(stdin.buffer.read())) as archive:
    for name in archive.namelist():
        assert name.endswith('.png')
        with Image.open(archive.open(name)) as image:
            image.verify()
    print(len(archive.namelist()))
`], { input: archive, encoding: 'utf8', cwd: root }));
  assert.ok(pages > 1);
  await home();
  await navigate('totals');
  await button('支行视图').click();
  await page.locator('.checkin-report-table').getByText('Page test 1999', { exact: true }).waitFor();
  await page.evaluate(() => { window.largeExport.length = 0; });
  const totalsArchive = await download('导出图片', '.zip');
  assert.equal(totalsArchive.toString('ascii', 0, 2), 'PK');
  assert.deepEqual(await page.evaluate(() => window.largeExport),
    Array.from({ length: 2000 }, (_, i) => `Page test ${String(i).padStart(4, '0')}`));

  await button('打卡明细').click();
  await page.locator('#all-mode').selectOption('free');
  await page.locator('[data-checkin-record] button').click();
  await page.getByText('任务外到访').waitFor();
  await confirmCheckinDeletion('确认');
  await title('总打卡统计').waitFor();
  await page.getByText('没有符合筛选条件的打卡记录').waitFor();

  await logout();
  await login({ ...staff, password: 'ChangedForTest9' });
  await navigate('tasks');
  await page.locator('#task-activity').selectOption('active');
  await page.locator('[data-detail]').getByText('陆家嘴支行', { exact: true }).click();
  await title('打卡详情').waitFor();
  await confirmCheckinDeletion('确认');
  await page.locator('[data-start]').getByText('陆家嘴支行', { exact: true }).waitFor();
  await home();
  assert.equal(await page.getByRole('progressbar').getAttribute('aria-valuenow'), '50');
  await logout();
  await login(admin);
  assert.deepEqual(failures, []);
  await page.locator('.home-list').waitFor();
  const read = await pauseNextResponse(page, /\/daka\/api\/data$/);
  await navigate('manage');
  await read.captured();
  try {
    await logout();
  } finally {
    await read.release();
  }
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.waitForFunction(
    () => document.querySelector('#login-form') !== null,
  );
  assert.equal(await page.locator('#account-menu').count(), 0);
  await page.close();
}

async function main() {
  const prefix = path.join(
    await fs.realpath(os.tmpdir()),
    'channel-checkin-browser-',
  );
  const temporary = await fs.mkdtemp(prefix);
  let server;
  let browser;
  try {
    const catalogFile = path.join(temporary, 'catalog.json');
    const fixture = path.join(temporary, 'assignments.xlsx');
    const photo = path.join(temporary, 'training.heic');
    const database = path.join(temporary, 'acceptance.sqlite3');
    await fs.writeFile(catalogFile, JSON.stringify(catalog), 'utf8');
    execFileSync(
      python,
      [
        '-c',
        `from openpyxl import Workbook
from PIL import Image
from pillow_heif import register_heif_opener
from sys import argv
book = Workbook()
for row in [('渠道','支行编号'),('南方基金','002'),('华夏基金','003')]:
    book.active.append(row)
book.save(argv[1])
register_heif_opener()
Image.new('RGB', (40, 30), 'black').save(argv[2], 'HEIF')`,
        fixture,
        photo,
      ],
      { cwd: root, encoding: 'utf8' },
    );
    const port = await freePort();
    server = spawn(
      python,
      ['-m', 'channel_checkin', 'serve', '--port', String(port)],
      {
        cwd: root,
        stdio: 'inherit',
        env: {
          ...process.env,
          CHANNEL_CHECKIN_ADMIN_PHONE: admin.phone,
          CHANNEL_CHECKIN_ADMIN_NAME: admin.name,
          CHANNEL_CHECKIN_ADMIN_PASSWORD: admin.password,
          CHANNEL_CHECKIN_DB: database,
          CHANNEL_CHECKIN_CATALOG: catalogFile,
          CHANNEL_CHECKIN_LOCAL_HTTP: '1',
        },
      },
    );
    const origin = `http://127.0.0.1:${port}`;
    await ready(server, origin);
    browser = await chromium.launch({
      channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL,
    });
    await accept(browser, origin, fixture, photo, database);
    console.log('PASS 手机宽度 H5 端到端验收');
  } finally {
    if (browser) await browser.close();
    if (server?.exitCode === null && server.signalCode === null) {
      const exited = new Promise((resolve) => server.once('exit', resolve));
      server.kill();
      await exited;
    }
    const resolved = await fs.realpath(temporary);
    if (resolved.startsWith(prefix))
      await fs.rm(resolved, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
