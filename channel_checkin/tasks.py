from __future__ import annotations

import sqlite3
from datetime import date, datetime
from typing import Any

from flask import Blueprint, Response, jsonify

from .auth import account_view, actor
from .storage import ApiError, SHANGHAI, now, payload, text, today, transaction


bp = Blueprint('tasks', __name__)


def task_status(task: sqlite3.Row, date_string: str) -> str:
    if task['end_date'] < date_string:
        return 'expired'
    return 'upcoming' if task['start_date'] > date_string else 'active'


def local_time(iso_timestamp: str) -> datetime:
    return datetime.fromisoformat(iso_timestamp).astimezone(SHANGHAI)


def task_views(connection: sqlite3.Connection, date_string: str, *,
               channel: str | None = None, task_id: int | None = None) -> list[dict[str, Any]]:
    groups: dict[int, list[dict[str, Any]]] = {}
    rows = connection.execute('''SELECT a.task_id,a.branch_code,a.channel,c.id,c.checked_at,c.person,
        c.channel AS checked_channel,c.note,c.photo_count
        FROM assignment a LEFT JOIN checkin c ON c.task_id=a.task_id AND c.branch_code=a.branch_code
        WHERE (? IS NULL OR a.channel=?) AND (? IS NULL OR a.task_id=?)
        ORDER BY a.branch_code''', (channel, channel, task_id, task_id))
    for row in rows:
        checkin_id = row['id']
        record = None if checkin_id is None else {
            'time': local_time(row['checked_at']).isoformat(sep=' ', timespec='seconds')[:19],
            'person': row['person'], 'channel': row['checked_channel'], 'note': row['note'],
            'photos': [f'/daka/api/checkins/{checkin_id}/photos/{position}'
                       for position in range(1, row['photo_count'] + 1)],
        }
        groups.setdefault(row['task_id'], []).append({'code': row['branch_code'], 'channel': row['channel'], 'record': record})
    return [{'id': task['id'], 'title': task['title'], 'start': task['start_date'], 'end': task['end_date'],
             'version': task['version'], 'status': task_status(task, date_string), 'assignments': groups[task['id']]}
            for task in connection.execute('SELECT * FROM task ORDER BY end_date, id') if task['id'] in groups]


@bp.get('/data')
def data() -> Response:
    with transaction(write=False) as connection:
        user = actor()
        timestamp = now()
        date_string = timestamp.astimezone(SHANGHAI).date().isoformat()
        is_admin = user['role'] == 'admin'
        tasks = task_views(connection, date_string, channel=None if is_admin else user['channel'] or '')
        branch_codes = {item['code'] for task in tasks for item in task['assignments']}
        branches = [dict(row) for row in connection.execute('SELECT * FROM branch ORDER BY code')
                    if is_admin or row['code'] in branch_codes]
        result = {'user': account_view(user), 'serverTime': timestamp.isoformat(), 'tasks': tasks, 'branches': branches,
                  'channels': [row['name'] for row in connection.execute('SELECT name FROM channel ORDER BY name')]
                  if is_admin else [user['channel']] if user['channel'] else []}
        if is_admin:
            result['accounts'] = [account_view(row) for row in connection.execute(
                'SELECT * FROM account WHERE deleted=0 ORDER BY id')]
    return jsonify(result)


def parse_date(value: Any, label: str) -> str:
    raw = text(value, label, 10)
    try:
        if date.fromisoformat(raw).isoformat() == raw:
            return raw
    except ValueError:
        pass
    raise ApiError(f'{label}格式无效。')


def parse_assignments(connection: sqlite3.Connection, value: Any) -> dict[str, str]:
    if not isinstance(value, list) or not value:
        raise ApiError('请至少分配一家支行。')
    branches = {row['code'] for row in connection.execute('SELECT code FROM branch')}
    channels = {row['name'] for row in connection.execute('SELECT name FROM channel')}
    assignments: dict[str, str] = {}
    for item in value:
        if not isinstance(item, dict):
            raise ApiError('支行分配格式无效。')
        branch = text(item.get('code'), '支行编号', 40)
        channel = text(item.get('channel'), '负责渠道', 100)
        if branch not in branches or channel not in channels:
            raise ApiError('请逐行选择名录中的支行编号和渠道。')
        if branch in assignments:
            raise ApiError(f'支行编号 {branch} 在同一任务内不可重复。')
        assignments[branch] = channel
    return assignments


def locked_assignments(connection: sqlite3.Connection, task_id: int) -> list[sqlite3.Row]:
    return connection.execute('SELECT branch_code,channel,checked_at FROM checkin WHERE task_id=?', (task_id,)).fetchall()


@bp.post('/tasks')
@bp.put('/tasks/<int:task_id>')
def save_task(task_id: int | None = None) -> tuple[Response, int]:
    actor(admin=True)
    value = payload()
    name = text(value.get('title'), '任务名称', 60)
    start = parse_date(value.get('start'), '开始日期')
    end = parse_date(value.get('end'), '截止日期')
    if start > end:
        raise ApiError('截止日期不得早于开始日期。')
    creating = task_id is None
    with transaction() as connection:
        actor(admin=True)
        assignments = parse_assignments(connection, value.get('assignments'))
        if task_id is None:
            task_id = int(connection.execute('INSERT INTO task(title,start_date,end_date) VALUES(?,?,?) RETURNING id',
                                             (name, start, end)).fetchone()['id'])
        else:
            current = connection.execute('SELECT version FROM task WHERE id=?', (task_id,)).fetchone()
            if current is None:
                raise ApiError('任务不存在。', 404)
            if value.get('version') != current['version']:
                raise ApiError('任务已被修改，请重新打开后再保存。', 409)
            for row in locked_assignments(connection, task_id):
                if assignments.get(row['branch_code']) != row['channel']:
                    raise ApiError(f"支行 {row['branch_code']} 已打卡，分配已锁定。", 409)
                if not start <= local_time(row['checked_at']).date().isoformat() <= end:
                    raise ApiError('修改后的任务日期需包含已经提交的打卡日期。', 409)
            connection.execute('UPDATE task SET title=?,start_date=?,end_date=?,version=version+1 WHERE id=?',
                               (name, start, end, task_id))
            previous = {row['branch_code'] for row in connection.execute(
                'SELECT branch_code FROM assignment WHERE task_id=?', (task_id,))}
            connection.executemany('DELETE FROM assignment WHERE task_id=? AND branch_code=?',
                                   [(task_id, branch) for branch in previous - assignments.keys()])
        connection.executemany('''INSERT INTO assignment(task_id,branch_code,channel) VALUES(?,?,?)
            ON CONFLICT(task_id,branch_code) DO UPDATE SET channel=excluded.channel''',
            [(task_id, branch, channel) for branch, channel in assignments.items()])
        result = task_views(connection, today().isoformat(), task_id=task_id)[0]
    return jsonify(task=result), 201 if creating else 200
