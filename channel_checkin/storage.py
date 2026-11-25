from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, cast
from zoneinfo import ZoneInfo

from flask import current_app, g, request
from werkzeug.security import generate_password_hash


SHANGHAI = ZoneInfo('Asia/Shanghai')
SCHEMA = '''
CREATE TABLE IF NOT EXISTS channel (
    name TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS branch (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    district TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS account (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    phone TEXT NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    channel TEXT REFERENCES channel(name),
    role TEXT NOT NULL CHECK(role IN ('admin', 'channel')),
    active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
    deleted INTEGER NOT NULL DEFAULT 0 CHECK(deleted IN (0, 1))
);
CREATE UNIQUE INDEX IF NOT EXISTS account_current_phone ON account(phone) WHERE deleted=0;
CREATE TABLE IF NOT EXISTS login_session (
    digest TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES account(id),
    expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS login_session_account ON login_session(account_id);
CREATE TABLE IF NOT EXISTS task (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL CHECK(end_date>=start_date),
    version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS assignment (
    task_id INTEGER NOT NULL REFERENCES task(id),
    branch_code TEXT NOT NULL REFERENCES branch(code),
    channel TEXT NOT NULL REFERENCES channel(name),
    PRIMARY KEY (task_id, branch_code)
);
CREATE INDEX IF NOT EXISTS assignment_channel ON assignment(channel);
'''
CHECKIN_SCHEMA = '''
CREATE TABLE IF NOT EXISTS checkin (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id INTEGER,
    branch_code TEXT NOT NULL REFERENCES branch(code),
    checked_at TEXT NOT NULL,
    person_id INTEGER NOT NULL REFERENCES account(id),
    person TEXT NOT NULL,
    channel TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    photo_count INTEGER NOT NULL CHECK(photo_count BETWEEN 1 AND 5),
    UNIQUE (task_id, branch_code),
    FOREIGN KEY (task_id, branch_code) REFERENCES assignment(task_id, branch_code)
)
'''
PHOTO_SCHEMA = '''
CREATE TABLE IF NOT EXISTS photo (
    checkin_id INTEGER NOT NULL REFERENCES checkin(id),
    position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 5),
    content BLOB NOT NULL,
    PRIMARY KEY (checkin_id, position)
)
'''


class ApiError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def connect(path: str | Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path, timeout=10, isolation_level=None)
    connection.row_factory = sqlite3.Row
    connection.execute('PRAGMA foreign_keys = ON')
    return connection


def db() -> sqlite3.Connection:
    if 'db' not in g:
        g.db = connect(current_app.config['DATABASE'])
    return cast(sqlite3.Connection, g.db)


def close_db(_error: BaseException | None = None) -> None:
    connection = g.pop('db', None)
    if connection is not None:
        connection.close()


@contextmanager
def transaction(*, write: bool = True) -> Iterator[sqlite3.Connection]:
    connection = db()
    connection.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
    try:
        yield connection
        connection.commit()
    except BaseException:
        connection.rollback()
        raise


def now() -> datetime:
    return cast(datetime, current_app.config['NOW']()).astimezone(timezone.utc)


def today() -> date:
    return now().astimezone(SHANGHAI).date()


def payload() -> dict[str, Any]:
    value = request.get_json(silent=True)
    if not isinstance(value, dict):
        raise ApiError('请提交有效的数据。')
    return value


def text(value: Any, label: str, limit: int, *, optional: bool = False) -> str:
    if not isinstance(value, str):
        raise ApiError(f'请填写{label}。')
    value = value.strip()
    if not value and not optional:
        raise ApiError(f'请填写{label}。')
    if len(value) > limit:
        raise ApiError(f'{label}不能超过 {limit} 个字符。')
    return value


def phone_number(value: Any) -> str:
    phone = text(value, '手机号', 11)
    if re.fullmatch(r'1[0-9]{10}', phone) is None:
        raise ApiError('请输入 11 位手机号。')
    return phone


def password_hash(value: Any) -> str:
    if not isinstance(value, str) or not 6 <= len(value) <= 128:
        raise ApiError('密码应为 6～128 个字符。')
    return generate_password_hash(value, method='pbkdf2:sha256:600000')


def initialize_checkins(connection: sqlite3.Connection) -> None:
    # Deleted IDs must never address a later record through a stale detail or photo URL.
    existing = connection.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='checkin'").fetchone()
    legacy = existing is not None and 'AUTOINCREMENT' not in existing['sql'].upper()
    if legacy:
        connection.execute('ALTER TABLE photo RENAME TO old_photo')
        connection.execute('ALTER TABLE checkin RENAME TO old_checkin')
    connection.execute(CHECKIN_SCHEMA)
    connection.execute(PHOTO_SCHEMA)
    if legacy:
        connection.execute('''INSERT INTO checkin
            (id,task_id,branch_code,checked_at,person_id,person,channel,note,photo_count)
            SELECT id,task_id,branch_code,checked_at,person_id,person,channel,note,photo_count FROM old_checkin''')
        connection.execute('''INSERT INTO photo(checkin_id,position,content)
            SELECT checkin_id,position,content FROM old_photo''')
        connection.execute('DROP TABLE old_photo')
        connection.execute('DROP TABLE old_checkin')
    connection.execute('CREATE INDEX IF NOT EXISTS checkin_time ON checkin(checked_at)')
    connection.execute('CREATE INDEX IF NOT EXISTS checkin_channel_time ON checkin(channel,checked_at)')


def initialize() -> None:
    path = Path(current_app.config['DATABASE'])
    path.parent.mkdir(parents=True, exist_ok=True)
    db().execute('PRAGMA journal_mode = WAL')
    db().executescript(SCHEMA)
    catalog = current_app.config.get('CATALOG')
    file = current_app.config.get('CATALOG_FILE')
    if file:
        catalog = json.loads(Path(file).read_text(encoding='utf-8-sig'))
    admin = current_app.config['ADMIN']
    with transaction() as connection:
        initialize_checkins(connection)
        if catalog is not None:
            seed_catalog(connection, catalog)
        connection.execute("""UPDATE branch SET name=rtrim(name) || '私行'
            WHERE district='私行中心' AND substr(rtrim(name), -2) <> '私行'""")
        connection.execute("UPDATE account SET channel=NULL WHERE role='admin' AND channel IS NOT NULL")
        if connection.execute("SELECT 1 FROM account WHERE role='admin' AND deleted=0").fetchone() is None:
            connection.execute(
                "INSERT INTO account(phone,name,password_hash,role) VALUES(?,?,?,'admin')",
                (phone_number(admin.get('phone')), text(admin.get('name'), '管理员姓名', 30),
                 password_hash(admin.get('password'))),
            )


def seed_catalog(connection: sqlite3.Connection, catalog: Any) -> None:
    if not isinstance(catalog, dict) or not isinstance(catalog.get('channels'), list) or not isinstance(catalog.get('branches'), list):
        raise ApiError('名录须包含 channels 和 branches 列表。')
    channels = [text(name, '渠道名称', 100) for name in catalog['channels']]
    branches = []
    for branch in catalog['branches']:
        if not isinstance(branch, dict):
            raise ApiError('支行名录须包含编号与名称。')
        branches.append((text(branch.get('code'), '支行编号', 40), text(branch.get('name'), '支行名称', 100),
                         text(branch.get('district', ''), '所属综支', 100, optional=True)))
    if not channels or not branches or len(set(channels)) != len(channels) or len({row[0] for row in branches}) != len(branches):
        raise ApiError('渠道及支行名录须非空，渠道名称和支行编号各自唯一。')
    connection.executemany('INSERT OR IGNORE INTO channel(name) VALUES(?)', [(name,) for name in channels])
    connection.executemany('''INSERT INTO branch(code,name,district) VALUES(?,?,?)
        ON CONFLICT(code) DO UPDATE SET name=excluded.name, district=excluded.district''', branches)
