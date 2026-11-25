# 渠道打卡

手机 H5 入口是 `/daka`。使用 Flask 和 SQLite，打卡记录及照片一起保存在数据库里。本机运行时 Waitress 默认监听回环地址，正式部署由现有 HTTPS 站点反代到 Docker 内部网络。

## 配置与启动

使用 Python 3.11 或以上及 SQLite 3.35 或以上。在当前 Python 环境安装 `requirements.txt` 后，给运行进程设置以下环境变量。

| 变量 | 用途 |
| --- | --- |
| `CHANNEL_CHECKIN_DB` | SQLite 数据库绝对路径，目录由服务用户读写 |
| `CHANNEL_CHECKIN_CATALOG` | UTF-8 格式的正式名录 JSON 文件路径 |
| `CHANNEL_CHECKIN_ADMIN_PHONE` | 首次初始化的 11 位管理员手机号 |
| `CHANNEL_CHECKIN_ADMIN_NAME` | 首次初始化的管理员姓名 |
| `CHANNEL_CHECKIN_ADMIN_PASSWORD` | 由部署环境提供的管理员初始密码 |

名录包含 `channels` 数组以及 `branches` 数组。下面仅是格式示例。支行编号用字符串保留前导零，`district` 对应所属综支，可以留空。

```json
{
  "channels": ["示例基金公司"],
  "branches": [{"code": "001", "name": "示例支行", "district": "示例分区"}]
}
```

运行 `python -m channel_checkin serve --port 8781`。本机 HTTP 验收时可单独设置 `CHANNEL_CHECKIN_LOCAL_HTTP=1`。正式进程使用默认的 HTTPS 安全会话 Cookie。

首次启动写入管理员与名录，后续启动保留现有管理员及其密码，并清除管理员的渠道绑定。更新名录时按支行编号更新名称和所属综支，私行中心网点名称统一以「私行」结尾。历史打卡保留提交时的姓名和渠道。已有数据库首次启动时会迁移打卡表，保留原有任务记录、编号和照片。管理员在「管理配置」开通两种角色的账号、安排任务。任务编辑页提供 Excel 导入模板和已保存分配的导出。

## 检查与备份

- `python -m pytest -q` 检查权限、并发、北京时间截止、Excel 导入与备份等 HTTP 行为。
- `python -m mypy channel_checkin` 检查 Python 类型。`node --check channel_checkin/static/app.mjs` 检查前端脚本语法。
- `node tests/browser_smoke.cjs` 在本机启动隔离服务，使用手机视口验证端到端流程。需要 Node 和 Playwright，已有 Playwright 安装可通过 `PLAYWRIGHT_MODULE` 指定。可选 `PLAYWRIGHT_BROWSER_CHANNEL=msedge` 用本机 Edge 运行。
- `python -m channel_checkin backup <新备份文件路径>` 做 SQLite 在线备份。把 `CHANNEL_CHECKIN_DB` 指向备份的独立副本启动一套隔离服务，核对任务、打卡和照片后，再选择正式切换。

## 正式发布

目标是 `https://cjhxpm.work/daka`。使用本仓库的 Dockerfile 构建，容器名 `channel-checkin`，仅接入现有 Nginx 的 Docker 网络。持久化目录在主机 `/opt/channel-checkin/data`，挂载到容器 `/data`，由容器 UID `10001` 读写。首次初始化时，将包含 `phone`、`name`、`password` 的管理员 JSON 通过标准输入交给 `create_app({'ADMIN': ...})`；正式运行容器直接使用已初始化的数据库。

容器启动后，运行 `deploy/enable_nginx.py`，使既有 Nginx 的 `/daka` 和 `/daka/` 按原路径转发到内部服务。脚本备份原配置并检查 HTTPS 就绪状态。整次上传请求上限为 76 MiB。导入正式名录时，将 JSON 只读挂载到临时容器，以 `CHANNEL_CHECKIN_CATALOG` 指向该文件、共享 `/data`，调用一次 `create_app()` 即可导入。

正式入口验收包括角色隔离、任务分配、打卡后重启仍可读、图片导出、恢复备份，以及 iOS Safari 和 Android Chrome 实机拍照、相册选择、提交及大图查看。上线前使用明确标识的验收账号和数据，保留原站点配置以便回滚。
