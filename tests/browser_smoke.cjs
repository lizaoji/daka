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
const catalog = {
  channels: ['华夏基金', '南方基金'],
  branches: [
    { code: '001', name: '陆家嘴支行', district: '浦东' },
    { code: '002', name: '徐家汇支行', district: '徐汇' },
    { code: '003', name: '临港支行', district: '浦东' },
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

async function accept(browser, origin, fixture, photo) {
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

  await page.goto(`${origin}/daka`);
  await login(admin);
  assert.equal(await page.locator('.home-grid button').count(), 4);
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
  await page.locator('#person-channel').selectOption('华夏基金');
  await page.getByLabel('账号（手机号）').fill(staff.phone);
  await button('创建账号').click();
  await page.getByText(staff.name, { exact: true }).waitFor();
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

  await logout();
  await login(staff);
  assert.equal(await page.locator('.home-grid button').count(), 2);
  await navigate('tasks');
  await title('打卡任务').waitFor();
  assert.equal(await page.locator('.task-row').count(), 2);
  assert.equal(await page.getByText('徐家汇支行', { exact: true }).count(), 0);
  await page.getByRole('button', { name: /陆家嘴支行/ }).click();
  assert.equal(await page.locator('#branch-picker').inputValue(), '陆家嘴支行');
  await page.goBack();
  await title('打卡任务').waitFor();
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
  await page.goBack();
  await title('打卡任务').waitFor();
  await page.getByText(staff.name, { exact: false }).last().waitFor();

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
  await navigate('stats');
  await title('打卡统计').waitFor();
  assert.deepEqual(await page.locator('.metric strong').allTextContents(), [
    '3',
    '1',
    '33.3%',
  ]);
  await page.locator('#report-to').fill('2000-01-01');
  assert.deepEqual(await page.locator('.metric strong').allTextContents(), [
    '3',
    '0',
    '0%',
  ]);
  assert.equal(
    await page.getByText('区间内未打卡', { exact: true }).count(),
    3,
  );
  await button('清除日期').click();
  await page.locator('#report-status').selectOption('done');
  assert.equal(await page.locator('tbody tr').count(), 1);
  let png = await download('导出图片', '.png');
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(20), 289);
  await button('渠道视图').click();
  await page.locator('#rate-min').fill('50');
  await page.locator('#report-search').fill('临港');
  await page.locator('[data-sort="rate"]').click();
  assert.equal(await page.locator('tbody tr').count(), 1);
  await page.locator('[data-expand="华夏基金"]').click();
  assert.equal(await page.locator('.expand-line').count(), 2);
  await button('陆家嘴支行').click();
  await title('打卡详情').waitFor();
  await page.goBack();
  await title('打卡统计').waitFor();
  assert.equal(await button('渠道视图').getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('.expand-line').count(), 2);
  png = await download('导出图片', '.png');
  assert.equal(png.readUInt32BE(20), 357);
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    390,
  );
  assert.deepEqual(failures, []);
  await home();
  await page.locator('.home-list').waitFor();
  const read = await pauseNextResponse(page, /\/daka\/api\/data$/);
  await navigate('tasks');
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
          CHANNEL_CHECKIN_DB: path.join(temporary, 'acceptance.sqlite3'),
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
    await accept(browser, origin, fixture, photo);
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
