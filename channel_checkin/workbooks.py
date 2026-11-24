from __future__ import annotations

import json
from io import BytesIO
from typing import Any
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from flask import Blueprint, Response, jsonify, request, send_file
from openpyxl import Workbook, load_workbook  # type: ignore[import-untyped]
from openpyxl.styles import Font, PatternFill  # type: ignore[import-untyped]
from openpyxl.utils.exceptions import InvalidFileException  # type: ignore[import-untyped]

from .auth import actor
from .storage import ApiError, transaction
from .tasks import locked_assignments, parse_assignments


bp = Blueprint('workbooks', __name__)
XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
HEADERS = ('渠道', '支行编号')
MAX_WORKBOOK = 4 * 1024 * 1024


@bp.get('/template')
def template() -> Response:
    with transaction(write=False) as connection:
        actor(admin=True)
        branches = connection.execute('SELECT code,name,district FROM branch ORDER BY code').fetchall()
        channels = connection.execute('SELECT name FROM channel ORDER BY name').fetchall()
    book = Workbook()
    sheet = book.active
    sheet.title = '任务分配'
    sheet.append(HEADERS)
    sheet.column_dimensions['B'].number_format = '@'
    for row in range(2, max(1001, len(branches) + 2)):
        sheet.cell(row, 2).number_format = '@'
    branches_sheet = book.create_sheet('支行清单')
    branches_sheet.append(('支行编号', '支行名称', '分区'))
    for branch in branches:
        branches_sheet.append(tuple(branch))
    channels_sheet = book.create_sheet('渠道清单')
    channels_sheet.append(('渠道',))
    for channel in channels:
        channels_sheet.append(tuple(channel))
    for page in book:
        page.freeze_panes = 'A2'
        for key in ('A', 'B', 'C'):
            page.column_dimensions[key].width = 24
        for cell in page[1]:
            cell.fill = PatternFill('solid', fgColor='305F92')
            cell.font = Font(bold=True, color='FFFFFF')
        for row_cells in page.iter_rows():
            for cell in row_cells:
                if isinstance(cell.value, str):
                    cell.data_type = 's'
    stream = BytesIO()
    book.save(stream)
    book.close()
    stream.seek(0)
    return send_file(stream, mimetype=XLSX_TYPE, as_attachment=True, download_name='渠道打卡-任务导入模板.xlsx')


def cell_text(cell: Any) -> str:
    value = cell.value
    return '' if value is None else str(value).strip()


def read_rows(content: bytes) -> list[tuple[int, str, str]]:
    try:
        with ZipFile(BytesIO(content)) as archive:
            members = archive.infolist()
            if len(members) > 250 or sum(member.file_size for member in members) > 24 * 1024 * 1024:
                raise ApiError('Excel 文件内容过大。')
        book = load_workbook(BytesIO(content), read_only=True, keep_links=False)
        try:
            if not book.worksheets:
                raise ApiError('工作簿没有可导入的工作表。')
            sheet = book.worksheets[0]
            sheet.reset_dimensions()
            rows = sheet.iter_rows(max_col=128)
            columns = [cell_text(cell) for cell in next(rows, ())]
            if any(columns.count(header) != 1 for header in HEADERS):
                raise ApiError('请参照模板，在首行写入唯一的「渠道」和「支行编号」列。')
            channel_column, code_column = (columns.index(header) for header in HEADERS)
            result = []
            for line, row in enumerate(rows, 2):
                if line > 10001:
                    raise ApiError('Excel 最多支持 10,000 行分配。')
                channel, code = row[channel_column], row[code_column]
                if channel.data_type in {'f', 'e'} or code.data_type in {'f', 'e'}:
                    raise ApiError(f'第 {line} 行 · 请填写文本，不能使用公式或错误值。')
                pair = cell_text(channel), cell_text(code)
                if any(pair):
                    result.append((line, *pair))
            return result
        finally:
            book.close()
    except (BadZipFile, InvalidFileException, ParseError, ValueError, KeyError, OSError, RuntimeError,
            AttributeError, TypeError, SyntaxError) as error:
        raise ApiError('无法读取 Excel，请使用有效的 .xlsx 模板。') from error


@bp.post('/import')
def import_assignments() -> Response:
    actor(admin=True)
    file = request.files.get('file')
    if file is None or not (file.filename or '').lower().endswith('.xlsx'):
        raise ApiError('请选择 .xlsx 工作簿。')
    content = file.stream.read(MAX_WORKBOOK + 1)
    if len(content) > MAX_WORKBOOK:
        raise ApiError('Excel 文件不能超过 4 MB。')
    rows = read_rows(content)
    if not rows:
        raise ApiError('Excel 没有可导入的分配记录。')
    try:
        draft = json.loads(request.form.get('draft', '[]'))
        raw_task_id = request.form.get('taskId')
        task_id = int(raw_task_id) if raw_task_id else None
    except ValueError as error:
        raise ApiError('任务草稿格式无效。') from error

    with transaction(write=False) as connection:
        actor(admin=True)
        if task_id is not None and connection.execute('SELECT 1 FROM task WHERE id=?', (task_id,)).fetchone() is None:
            raise ApiError('任务不存在。', 404)
        branches = {row['code'] for row in connection.execute('SELECT code FROM branch')}
        channels = {row['name'] for row in connection.execute('SELECT name FROM channel')}
        locked = {row['branch_code']: row['channel'] for row in locked_assignments(connection, task_id)} if task_id is not None else {}
        assignments = {} if draft == [] else parse_assignments(connection, draft)

    errors = []
    incoming: dict[str, str] = {}
    seen = set()
    for line, channel, code in rows:
        if code not in branches:
            errors.append(f'第 {line} 行 · 支行编号 {code} 不存在。' if code else f'第 {line} 行 · 请填写支行编号。')
        elif channel not in channels:
            errors.append(f'第 {line} 行 · 渠道「{channel}」不在名录中。' if channel else f'第 {line} 行 · 请填写渠道。')
        elif code in seen:
            errors.append(f'第 {line} 行 · 支行编号 {code} 重复。')
        elif code in locked and locked[code] != channel:
            errors.append(f'第 {line} 行 · {code} 已打卡，归属渠道已锁定。')
        else:
            incoming[code] = channel
        seen.add(code)
    if errors:
        remaining = f'\n另有 {len(errors) - 20} 行错误。' if len(errors) > 20 else ''
        raise ApiError('\n'.join(errors[:20]) + remaining)
    counts = {'added': 0, 'updated': 0, 'same': 0}
    for code, channel in incoming.items():
        kind = 'added' if code not in assignments else 'same' if assignments[code] == channel else 'updated'
        counts[kind] += 1
        assignments[code] = channel
    if any(assignments.get(code) != channel for code, channel in locked.items()):
        raise ApiError('任务已有新打卡，请重新打开任务后导入。', 409)
    return jsonify(counts=counts, assignments=[{'code': code, 'channel': channel} for code, channel in assignments.items()])
