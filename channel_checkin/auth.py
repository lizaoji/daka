from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
from typing import Any

from flask import Blueprint, Response, current_app, jsonify, request
from werkzeug.security import check_password_hash

from .storage import ApiError, db, now, password_hash, payload, text, transaction


bp = Blueprint('identity', __name__)
COOKIE = 'channel_session'
SESSION_AGE = 12 * 60 * 60
NO_ACCOUNT_HASH = 'pbkdf2:sha256:600000$channel-checkin$' + '0' * 64


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode('utf-8')).hexdigest()


def current_digest() -> str:
    return token_digest(request.cookies.get(COOKIE, ''))


def actor(*, admin: bool = False) -> sqlite3.Row:
    user = db().execute('''SELECT a.* FROM login_session s JOIN account a ON a.id=s.account_id
        WHERE s.digest=? AND s.expires_at>? AND a.active=1 AND a.deleted=0''',
        (current_digest(), int(now().timestamp()))).fetchone()
    if user is None:
        raise ApiError('请先登录。', 401)
    if admin and user['role'] != 'admin':
        raise ApiError('当前账号无权访问。', 403)
    return user


def checkin_actor() -> sqlite3.Row:
    user = actor()
    if user['role'] != 'channel' or not user['channel']:
        raise ApiError('仅绑定渠道的渠道人员可以打卡。', 403)
    return user


def account_view(user: sqlite3.Row) -> dict[str, Any]:
    return {'id': user['id'], 'name': user['name'], 'phone': user['phone'], 'channel': user['channel'] or '',
            'role': user['role'], 'active': bool(user['active'])}


@bp.get('/session')
def session() -> Response:
    try:
        return jsonify(user=account_view(actor()))
    except ApiError as error:
        if error.status != 401:
            raise
        return jsonify(user=None)


@bp.post('/login')
def login() -> Response:
    value = payload()
    phone, password = value.get('phone'), value.get('password')
    if not isinstance(phone, str) or not isinstance(password, str) or len(password) > 128:
        raise ApiError('账号或密码有误。', 401)
    phone = phone.strip()
    account = db().execute('SELECT * FROM account WHERE phone=? AND deleted=0', (phone,)).fetchone()
    matches = check_password_hash(account['password_hash'] if account else NO_ACCOUNT_HASH, password)
    if not matches or account is None:
        raise ApiError('账号或密码有误。', 401)
    token = secrets.token_urlsafe(32)
    timestamp = int(now().timestamp())
    with transaction() as connection:
        user = connection.execute('SELECT * FROM account WHERE id=? AND deleted=0', (account['id'],)).fetchone()
        if user is None or user['phone'] != phone or user['password_hash'] != account['password_hash']:
            raise ApiError('账号或密码有误。', 401)
        if not user['active']:
            raise ApiError('该账号已停用。', 403)
        connection.execute('DELETE FROM login_session WHERE expires_at<=? OR digest=?', (timestamp, current_digest()))
        connection.execute('INSERT INTO login_session VALUES(?,?,?)',
                           (token_digest(token), user['id'], timestamp + SESSION_AGE))
    response = jsonify(user=account_view(user))
    response.set_cookie(COOKIE, token, max_age=SESSION_AGE, secure=current_app.config['COOKIE_SECURE'],
                        httponly=True, samesite='Lax', path='/daka')
    return response


@bp.post('/logout')
def logout() -> Response:
    db().execute('DELETE FROM login_session WHERE digest=?', (current_digest(),))
    response = jsonify(ok=True)
    clear_session_cookie(response)
    return response


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(COOKIE, path='/daka', secure=current_app.config['COOKIE_SECURE'], httponly=True,
                           samesite='Lax')


@bp.post('/password')
def change_password() -> Response:
    user = actor()
    value = payload()
    current, next_password = value.get('current'), value.get('next')
    if not isinstance(current, str) or len(current) > 128 or not check_password_hash(user['password_hash'], current):
        raise ApiError('当前密码有误。')
    if next_password != value.get('repeat'):
        raise ApiError('两次输入的新密码不一致。')
    new_hash = password_hash(next_password)
    with transaction() as connection:
        if actor()['password_hash'] != user['password_hash']:
            raise ApiError('账号密码已变更，请重新登录。', 409)
        connection.execute('UPDATE account SET password_hash=? WHERE id=?', (new_hash, user['id']))
        connection.execute('DELETE FROM login_session WHERE account_id=? AND digest<>?', (user['id'], current_digest()))
    return jsonify(ok=True)


def assigned_channel(connection: sqlite3.Connection, role: str, value: Any) -> str | None:
    if role == 'admin':
        if value not in (None, ''):
            raise ApiError('分行管理员不能绑定渠道。')
        return None
    name = text(value, '渠道', 100)
    if connection.execute('SELECT 1 FROM channel WHERE name=?', (name,)).fetchone() is None:
        raise ApiError('请选择渠道名录中的渠道。')
    return name


def account_login(value: Any) -> str:
    login = text(value, '账号', 30)
    if re.fullmatch(r'[a-z]+|1[0-9]{10}', login):
        return login
    raise ApiError('请输入小写字母账号或 11 位手机号。')


@bp.post('/accounts')
def create_account() -> tuple[Response, int]:
    actor(admin=True)
    value = payload()
    role = value.get('role', 'channel')
    if role not in ('admin', 'channel'):
        raise ApiError('请选择有效的账号角色。')
    phone = account_login(value.get('phone'))
    name = text(value.get('name'), '姓名', 30)
    hashed = password_hash(value.get('password', '123456' if role == 'channel' else None))
    with transaction() as connection:
        actor(admin=True)
        channel = assigned_channel(connection, role, value.get('channel'))
        if connection.execute('SELECT 1 FROM account WHERE phone=? AND deleted=0', (phone,)).fetchone():
            raise ApiError('该账号已存在。', 409)
        target = connection.execute('''INSERT INTO account(phone,name,password_hash,channel,role)
            VALUES(?,?,?,?,?) RETURNING *''', (phone, name, hashed, channel, role)).fetchone()
    return jsonify(account=account_view(target)), 201


@bp.patch('/accounts/<int:account_id>')
@bp.delete('/accounts/<int:account_id>')
def edit_account(account_id: int) -> Response:
    actor(admin=True)
    delete = request.method == 'DELETE'
    value = {} if delete else payload()
    hashed = password_hash(value['password']) if value.get('password') not in (None, '') else None
    with transaction() as connection:
        admin = actor(admin=True)
        target = connection.execute('SELECT * FROM account WHERE id=? AND deleted=0', (account_id,)).fetchone()
        if target is None:
            raise ApiError('账号不存在。', 404)
        active = value.get('active', bool(target['active']))
        if not isinstance(active, bool):
            raise ApiError('账号状态无效。')
        if target['role'] == 'admin' and target['active'] and (delete or not active):
            another_admin = connection.execute('''SELECT 1 FROM account
                WHERE role='admin' AND active=1 AND deleted=0 AND id<>? LIMIT 1''', (account_id,)).fetchone()
            if another_admin is None:
                raise ApiError('至少保留一名启用的管理员。', 409)
        phone = account_login(value.get('phone', target['phone']))
        name = text(value.get('name', target['name']), '姓名', 30)
        channel = assigned_channel(connection, target['role'], value.get('channel', target['channel']))
        if connection.execute('SELECT 1 FROM account WHERE phone=? AND id<>? AND deleted=0',
                              (phone, account_id)).fetchone():
            raise ApiError('该账号已存在。', 409)
        changed = connection.execute('''UPDATE account SET phone=?, name=?, channel=?, active=?,
            deleted=?, password_hash=? WHERE id=? RETURNING *''',
            (phone, name, channel, active and not delete, delete, hashed or target['password_hash'], account_id)).fetchone()
        if delete or not active or hashed is not None:
            connection.execute('DELETE FROM login_session WHERE account_id=?', (account_id,))
    response = jsonify(account=account_view(changed))
    if admin['id'] == account_id and not changed['active']:
        clear_session_cookie(response)
    return response
