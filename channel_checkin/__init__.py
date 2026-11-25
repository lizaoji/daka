from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from flask import Flask, Response, jsonify, request, send_from_directory
from werkzeug.exceptions import HTTPException

from . import auth, checkin_reports, checkins, tasks, workbooks
from .storage import ApiError, close_db, initialize


def database_path() -> str:
    return os.getenv('CHANNEL_CHECKIN_DB', str(Path.cwd() / 'instance' / 'channel.sqlite3'))


def create_app(config: dict[str, Any] | None = None) -> Flask:
    app = Flask(__name__, static_folder='static', static_url_path='/daka/assets')
    app.config.from_mapping(
        DATABASE=database_path(),
        ADMIN={key: os.getenv(f'CHANNEL_CHECKIN_ADMIN_{key.upper()}', '')
               for key in ('phone', 'name', 'password')},
        CATALOG_FILE=os.getenv('CHANNEL_CHECKIN_CATALOG'),
        COOKIE_SECURE=os.getenv('CHANNEL_CHECKIN_LOCAL_HTTP') != '1',
        MAX_CONTENT_LENGTH=76 * 1024 * 1024,
        NOW=lambda: datetime.now(timezone.utc),
    )
    if config:
        app.config.update(config)
    app.teardown_appcontext(close_db)
    with app.app_context():
        initialize()

    app.register_blueprint(auth.bp, url_prefix='/daka/api')
    app.register_blueprint(tasks.bp, url_prefix='/daka/api')
    app.register_blueprint(checkins.bp, url_prefix='/daka/api')
    app.register_blueprint(checkin_reports.bp, url_prefix='/daka/api')
    app.register_blueprint(workbooks.bp, url_prefix='/daka/api')

    @app.get('/daka')
    @app.get('/daka/')
    def home() -> Response:
        return send_from_directory(str(app.static_folder), 'index.html', max_age=0)

    @app.before_request
    def protect_writes() -> None:
        if (request.path.startswith('/daka/api/') and request.method not in {'GET', 'HEAD', 'OPTIONS'}
                and request.headers.get('X-Requested-With') != 'ChannelCheckin'):
            raise ApiError('请求来源无效，请刷新后重试。', 403)

    @app.after_request
    def response_headers(response: Response) -> Response:
        if request.path.startswith('/daka/api/'):
            response.headers['Cache-Control'] = 'no-store'
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'same-origin'
        response.headers['X-Frame-Options'] = 'DENY'
        response.headers['Content-Security-Policy'] = (
            "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
            "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        )
        return response

    @app.errorhandler(ApiError)
    def application_error(error: ApiError) -> tuple[Response, int]:
        return jsonify(error=str(error)), error.status

    @app.errorhandler(HTTPException)
    def http_error(error: HTTPException) -> tuple[Response, int] | HTTPException:
        if not request.path.startswith('/daka/api/'):
            return error
        messages = {400: '请求格式无效。', 404: '找不到请求的内容。', 405: '请求方法无效。',
                    413: '上传内容过大。', 415: '请求内容格式无效。'}
        status = error.code or 500
        return jsonify(error=messages.get(status, '请求失败，请稍后重试。')), status

    return app
