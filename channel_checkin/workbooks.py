from __future__ import annotations

import json
from io import BytesIO
from typing import Any
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from flask import Blueprint, Response, jsonify, request, send_file
from openpyxl import Workbook, load_workbook  # type: ignore[import-untyped]
from openpyxl.cell import WriteOnlyCell  # type: ignore[import-untyped]
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE  # type: ignore[import-untyped]
from openpyxl.styles import Alignment, Font, PatternFill  # type: ignore[import-untyped]
from openpyxl.utils.exceptions import InvalidFileException  # type: ignore[import-untyped]

from .auth import actor
from .storage import ApiError, payload, transaction
from .tasks import locked_assignments, parse_assignments


bp = Blueprint('workbooks', __name__)
XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
HEADERS = ('渠道', '支行编号')
MAX_WORKBOOK = 4 * 1024 * 1024
HEADER_FILL = PatternFill('solid', fgColor='305F92')
HEADER_FONT = Font(bold=True, color='FFFFFF')


@bp.get('/template')
@bp.get('/tasks/<int:task_id>/assignments.xlsx')
def template(task_id: int | None = None) -> Response:
    with transaction(write=False) as connection:
        actor(admin=True)
        assignments = []
        filename = '渠道打卡-任务导入模板.xlsx'
        if task_id is not None:
            task = connection.execute('SELECT 1 FROM task WHERE id=?', (task_id,)).fetchone()
            if task is None:
                raise ApiError('任务不存在。', 404)
            assignments = connection.execute(
                'SELECT channel,branch_code FROM assignment WHERE task_id=? ORDER BY branch_code',
                (task_id,),
            ).fetchall()
            filename = '渠道打卡-任务分配.xlsx'
        branches = connection.execute('SELECT code,name,district FROM branch ORDER BY code').fetchall()
        channels = connection.execute('SELECT name FROM channel ORDER BY name').fetchall()
    book = Workbook()
    sheet = book.active
    sheet.title = '任务分配'
    sheet.append(HEADERS)
    for assignment in assignments:
        sheet.append(tuple(assignment))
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
        style_header(page)
        for row_cells in page.iter_rows():
            for cell in row_cells:
                if isinstance(cell.value, str):
                    cell.data_type = 's'
    return download(book, filename)


def style_header(sheet: Any) -> None:
    for cell in sheet[1]:
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT


def coverage_rows(value: Any, max_rows: int, max_columns: int) -> list[list[str | int | float]]:
    if not isinstance(value, list) or len(value) > max_rows:
        raise ApiError('统计导出行数无效。')
    for row in value:
        if not isinstance(row, list) or len(row) > max_columns:
            raise ApiError('统计导出列数无效。')
        for cell in row:
            if isinstance(cell, str) and len(cell) <= 32767 and ILLEGAL_CHARACTERS_RE.search(cell) is None:
                continue
            if type(cell) in (int, float) and -1e15 <= cell <= 1e15:
                continue
            raise ApiError('统计导出单元格内容无效。')
    return value


@bp.post('/coverage.xlsx')
@bp.post('/checkin-reports.xlsx', defaults={'total_report': True})
def export_coverage(total_report: bool = False) -> Response:
    actor(admin=True)
    request.max_content_length = 16 * 1024 * 1024
    value = payload()
    overview = coverage_rows(value.get('overview'), 24, 2)
    results = coverage_rows(value.get('rows'), 1048576, 7 if total_report else 4)
    details = coverage_rows(value.get('details'), 1048576, 6 if total_report else 4)
    if not overview or not results:
        raise ApiError('缺少统计导出数据。')
    book = Workbook(write_only=True)
    text_style = Alignment(vertical='center', wrap_text=True)
    result_widths = (26, 25, 20, 25, 25, 17, 30) if total_report else (44, 39, 32, 15)
    detail_widths = (28, 30, 15, 15, 15, 15) if total_report else (44, 42, 36, 16)
    for title, rows, widths in (
        ('统计概览', overview, (24, 100) if total_report else (20, 100)),
        ('统计结果', results, result_widths),
        ('展开明细', details, detail_widths),
    ):
        if not rows:
            continue
        sheet = book.create_sheet(title)
        for column, width in zip('ABCDEFG', widths):
            sheet.column_dimensions[column].width = width
        if rows is not overview:
            sheet.freeze_panes = 'A2'
        for row_number, row in enumerate(rows):
            cells = []
            for index, cell_value in enumerate(row):
                cell = WriteOnlyCell(sheet, value=cell_value)
                if isinstance(cell_value, str):
                    cell.data_type = 's'
                    cell.alignment = text_style
                elif rows is results and index < len(results[0]) and results[0][index] == '覆盖率':
                    cell.number_format = '0.0%'
                if row_number == 0:
                    cell.fill = HEADER_FILL
                    cell.font = HEADER_FONT
                cells.append(cell)
            sheet.append(cells)
    name = '总打卡统计' if total_report else '覆盖统计'
    return download(book, f'渠道打卡-{name}.xlsx')


@bp.post('/coverage-images.zip')
def export_coverage_images() -> Response:
    actor(admin=True)
    pages = request.files.getlist('pages')
    if len(pages) < 2:
        raise ApiError('缺少统计图片。')
    for page in pages:
        if page.stream.read(8) != b'\x89PNG\r\n\x1a\n':
            raise ApiError('统计图片格式无效。')
        page.stream.seek(0)
    stream = BytesIO()
    with ZipFile(stream, 'w') as archive:
        for index, page in enumerate(pages, 1):
            with archive.open(f'{index:03}.png', 'w') as image:
                while chunk := page.stream.read(65536):
                    image.write(chunk)
    stream.seek(0)
    return send_file(stream, mimetype='application/zip', as_attachment=True, download_name='渠道打卡-覆盖统计图片.zip')


def download(book: Any, filename: str) -> Response:
    stream = BytesIO()
    book.save(stream)
    book.close()
    stream.seek(0)
    return send_file(stream, mimetype=XLSX_TYPE, as_attachment=True, download_name=filename)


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
