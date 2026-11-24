from __future__ import annotations

import sqlite3
from datetime import datetime
from io import BytesIO

from flask import Blueprint, Response, jsonify, request, send_file
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener
from werkzeug.datastructures import FileStorage

from .auth import actor
from .storage import ApiError, SHANGHAI, db, now, text, transaction
from .tasks import task_status, task_views


bp = Blueprint('checkins', __name__)
MAX_PHOTO_BYTES = 15 * 1024 * 1024
register_heif_opener(thumbnails=False)


def normalized_photo(file: FileStorage, position: int) -> bytes:
    raw = file.stream.read(MAX_PHOTO_BYTES + 1)
    if len(raw) > MAX_PHOTO_BYTES:
        raise ApiError(f'第 {position} 张照片超过 15 MB，请选取较小的图片。')
    try:
        with Image.open(BytesIO(raw)) as image:
            if image.width * image.height > 55_000_000:
                raise ApiError(f'第 {position} 张照片分辨率过大。')
            oriented = ImageOps.exif_transpose(image)
            oriented.thumbnail((2048, 2048))
            output = BytesIO()
            oriented.convert('RGB').save(output, format='JPEG', quality=88)
            return output.getvalue()
    except (OSError, ValueError, RuntimeError, Image.DecompressionBombError) as error:
        raise ApiError(f'无法读取第 {position} 张照片，请重新选取。') from error


def confirm_checkin(connection: sqlite3.Connection, user: sqlite3.Row, task_id: int, code: str,
                    timestamp: datetime) -> None:
    item = connection.execute('''SELECT a.channel,t.start_date,t.end_date,c.id AS checked
        FROM assignment a JOIN task t ON t.id=a.task_id
        LEFT JOIN checkin c ON c.task_id=t.id AND c.branch_code=a.branch_code
        WHERE t.id=? AND a.branch_code=?''', (task_id, code)).fetchone()
    if item is None or item['channel'] != user['channel']:
        raise ApiError('找不到本渠道的支行分配。', 404)
    if item['checked'] is not None:
        raise ApiError('这家支行已在当前任务打卡。', 409)
    if task_status(item, timestamp.astimezone(SHANGHAI).date().isoformat()) != 'active':
        raise ApiError('当前任务不在有效期内。', 409)


@bp.post('/photos/preview')
def preview_photo() -> Response:
    if not actor()['channel']:
        raise ApiError('当前账号未绑定渠道。', 403)
    file = request.files.get('photo')
    if file is None:
        raise ApiError('请选择照片。')
    return Response(normalized_photo(file, 1), mimetype='image/jpeg')


@bp.post('/tasks/<int:task_id>/checkins')
def submit_checkin(task_id: int) -> tuple[Response, int]:
    user = actor()
    code = text(request.form.get('code'), '支行', 40)
    note = text(request.form.get('note', ''), '备注', 500, optional=True)
    confirm_checkin(db(), user, task_id, code, now())
    files = request.files.getlist('photos')
    if not 1 <= len(files) <= 5:
        raise ApiError('请上传 1～5 张培训照片。')
    photos = [normalized_photo(file, index) for index, file in enumerate(files, 1)]
    with transaction() as connection:
        user = actor()
        timestamp = now()
        confirm_checkin(connection, user, task_id, code, timestamp)
        checkin_id = connection.execute('''INSERT INTO checkin(task_id,branch_code,checked_at,person_id,
            person,channel,note,photo_count) VALUES(?,?,?,?,?,?,?,?) RETURNING id''',
            (task_id, code, timestamp.isoformat(), user['id'], user['name'], user['channel'], note, len(photos))).fetchone()['id']
        connection.executemany('INSERT INTO photo(checkin_id,position,content) VALUES(?,?,?)',
                               [(checkin_id, position, photo) for position, photo in enumerate(photos, 1)])
        channel = None if user['role'] == 'admin' else user['channel']
        task = task_views(connection, timestamp.astimezone(SHANGHAI).date().isoformat(),
                          channel=channel, task_id=task_id)[0]
    return jsonify(task=task), 201


@bp.get('/checkins/<int:checkin_id>/photos/<int:position>')
def get_photo(checkin_id: int, position: int) -> Response:
    user = actor()
    photo = db().execute('''SELECT p.content FROM photo p JOIN checkin c ON c.id=p.checkin_id
        WHERE p.checkin_id=? AND p.position=? AND (? OR c.channel=?)''',
        (checkin_id, position, user['role'] == 'admin', user['channel'])).fetchone()
    if photo is None:
        raise ApiError('照片不存在或不可访问。', 404)
    return send_file(BytesIO(photo['content']), mimetype='image/jpeg', download_name='培训照片.jpg', max_age=0)
