from __future__ import annotations

import sqlite3
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Any

from flask import Blueprint, Response, jsonify, request

from .auth import actor
from .checkins import CHECKIN_ROWS, record_view
from .storage import ApiError, SHANGHAI, today, transaction
from .tasks import local_time, parse_date


bp = Blueprint('checkin_reports', __name__)


def report_dates() -> tuple[date, date]:
    end_default = today()
    start = date.fromisoformat(parse_date(
        request.args.get('from', (end_default - timedelta(days=29)).isoformat()), '开始日期'))
    end = date.fromisoformat(parse_date(request.args.get('to', end_default.isoformat()), '结束日期'))
    if end < start:
        raise ApiError('结束日期不得早于开始日期。')
    return start, end


def matching_records(connection: sqlite3.Connection, start: date, end: date, mode: str, code: str,
                     channel: str | None, own_channel: str | None) -> list[sqlite3.Row]:
    lower = (datetime.combine(start, time.min, SHANGHAI).astimezone(timezone.utc)
             if start > date.min else datetime.min.replace(tzinfo=timezone.utc))
    upper = datetime.combine(end, time.max, SHANGHAI).astimezone(timezone.utc)
    clauses = ['c.checked_at>=?', 'c.checked_at<=?']
    params = [lower.isoformat(), upper.isoformat()]
    for column, value in (('c.branch_code', code), ('c.channel', channel), ('c.channel', own_channel)):
        if value is not None and value != '':
            clauses.append(f'{column}=?')
            params.append(value)
    if own_channel == '':
        return []
    if mode:
        clauses.append('c.task_id IS NULL' if mode == 'free' else 'c.task_id IS NOT NULL')
    return connection.execute(CHECKIN_ROWS + ' WHERE ' + ' AND '.join(clauses)
                              + ' ORDER BY c.checked_at DESC,c.id DESC', params).fetchall()


def index_by(rows: list[sqlite3.Row], key: str) -> defaultdict[str, list[sqlite3.Row]]:
    groups: defaultdict[str, list[sqlite3.Row]] = defaultdict(list)
    for row in rows:
        groups[row[key]].append(row)
    return groups


def counts(rows: list[sqlite3.Row]) -> dict[str, int]:
    task = sum(row['task_id'] is not None for row in rows)
    return {'total': len(rows), 'task': task, 'free': len(rows) - task}


def branch_counts(rows: list[sqlite3.Row]) -> dict[str, int]:
    return {**counts(rows), 'coverage': len({row['channel'] for row in rows})}


def channel_report(records: list[sqlite3.Row], channels: list[str], days: int) -> Response:
    grouped = index_by(records, 'channel')
    rows = []
    for name in channels:
        rows.append({
            'name': name, **counts(grouped[name]),
            'taskSites': len({row['branch_code'] for row in grouped[name] if row['task_id'] is not None}),
            'freeSites': len({row['branch_code'] for row in grouped[name] if row['task_id'] is None}),
        })
    totals = counts(records)
    daily = totals['total'] / (len(channels) * days) if channels else 0
    return jsonify(rows=rows, metrics={
        'channels': len(channels), 'task': totals['task'], 'free': totals['free'],
        'daily': daily, 'weekly': daily * 7,
    })


def branch_report(records: list[sqlite3.Row], branches: list[sqlite3.Row], days: int, view: str) -> Response:
    grouped = index_by(records, 'branch_code')
    rows = [{**dict(branch), **branch_counts(grouped[branch['code']])} for branch in branches]
    if view == 'branch':
        visits = {(row['branch_code'], local_time(row['checked_at']).date(), row['channel']) for row in records}
        daily = len(visits) / (len(branches) * days) if branches else 0
        return jsonify(rows=rows, metrics={'branches': len(branches), 'dailyCoverage': daily})

    children: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        if row['district']:
            children[row['district']].append(row)
    districts = index_by(records, 'district')
    return jsonify(rows=[{'name': name, 'children': items, **branch_counts(districts[name])}
                         for name, items in sorted(children.items())], metrics={})


@bp.get('/checkin-reports')
def checkin_report() -> Response:
    view = request.args.get('view', 'records')
    mode = request.args.get('mode', '')
    if view not in {'records', 'channel', 'branch', 'district'} or mode not in {'', 'task', 'free'}:
        raise ApiError('筛选条件无效。')
    start, end = report_dates()
    days = (end - start).days + 1
    code = request.args.get('code', '')
    channel = request.args.get('channel') or None
    with transaction(write=False) as connection:
        user = actor(admin=view != 'records')
        is_admin = user['role'] == 'admin'
        records = matching_records(connection, start, end, mode, code, channel,
                                   None if is_admin else user['channel'] or '')
        if view == 'records':
            return jsonify(rows=[record_view(row) for row in records], metrics={
                'total': len(records), 'sites': len({row['branch_code'] for row in records}),
                'daily': len(records) / days,
            })
        if view == 'channel':
            channels = [row['name'] for row in connection.execute(
                'SELECT name FROM channel WHERE (? IS NULL OR name=?) ORDER BY name', (channel, channel))]
            return channel_report(records, channels, days)
        branches = connection.execute('SELECT * FROM branch WHERE (? = \'\' OR code=?) ORDER BY name, code',
                                      (code, code)).fetchall()
        return branch_report(records, branches, days, view)
