import json
from io import BytesIO

from openpyxl import Workbook, load_workbook

from conftest import api, login
from test_checkins import submit
from test_tasks import add_staff, add_task


def workbook(*rows):
    stream = BytesIO()
    book = Workbook()
    book.active.append(['渠道', '支行编号'])
    for channel, code in rows:
        book.active.append([channel, code])
    book.save(stream)
    stream.seek(0)
    return stream, 'assignments.xlsx'


def test_excel_merges_draft_and_rejects_locked_or_unknown_rows_atomically(app):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    task = add_task(admin)
    assert login(staff, '13800000001', '123456').status_code == 200
    assert submit(staff, task).status_code == 201
    template = api(admin, 'GET', '/template')
    assert load_workbook(BytesIO(template.data)).worksheets[1]['A2'].value == '001'
    common = {'taskId': str(task['id']), 'draft': json.dumps(task['assignments'])}
    invalid = api(admin, 'POST', '/import', data={
        **common, 'file': workbook(('南方基金', '001'), ('华夏基金', '999')),
    })
    assert invalid.status_code == 400
    assert '第 2 行' in invalid.get_json()['error'] and '第 3 行' in invalid.get_json()['error']
    result = api(admin, 'POST', '/import', data={
        **common, 'file': workbook(('华夏基金', '001'), ('华夏基金', '003')),
    }).get_json()
    assert result['counts'] == {'added': 1, 'updated': 0, 'same': 1}
    assert [item['code'] for item in result['assignments']] == ['001', '002', '003']
    assert len(api(admin, 'GET', '/data').get_json()['tasks'][0]['assignments']) == 2
    assert api(admin, 'PUT', f"/tasks/{task['id']}", json={**task, 'assignments': result['assignments']}).status_code == 200
    assert [item['code'] for item in api(staff, 'GET', '/data').get_json()['tasks'][0]['assignments']] == ['001', '003']


def test_saved_assignment_export_matches_template_and_round_trips(app):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    task = add_task(admin, title='第一批\n分配')
    assert login(staff, '13800000001', '123456').status_code == 200
    assert submit(staff, task).status_code == 201
    task = api(admin, 'GET', '/data').get_json()['tasks'][0]
    route = f"/tasks/{task['id']}/assignments.xlsx"
    assert api(staff, 'GET', route).status_code == 403
    assert api(admin, 'GET', '/tasks/999/assignments.xlsx').status_code == 404
    saved = api(admin, 'GET', route)
    assert saved.status_code == 200
    book = load_workbook(BytesIO(saved.data))
    template = load_workbook(BytesIO(api(admin, 'GET', '/template').data))
    assert book.sheetnames == template.sheetnames
    assert list(book.worksheets[0].values)[:3] == [
        ('渠道', '支行编号'), ('华夏基金', '001'), ('南方基金', '002'),
    ]
    for sheet in book.worksheets[1:]:
        assert list(sheet.values) == list(template[sheet.title].values)
    result = api(admin, 'POST', '/import', data={
        'taskId': str(task['id']), 'draft': json.dumps(task['assignments']),
        'file': (BytesIO(saved.data), 'saved.xlsx'),
    }).get_json()
    assert result['counts'] == {'added': 0, 'updated': 0, 'same': 2}
    assert api(admin, 'PUT', f"/tasks/{task['id']}", json={**task, 'assignments': result['assignments']}).status_code == 200
    assert api(admin, 'GET', '/data').get_json()['tasks'][0]['assignments'] == task['assignments']


def test_coverage_workbook_preserves_details_numbers_and_literal_text(app):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    assert login(staff, '13800000001', '123456').status_code == 200
    report = {
        'overview': [['任务', '=1+1'], ['视图', '渠道视图'], ['完成比例', '50%']],
        'rows': [['渠道', '负责支行数', '已打卡支行数', '覆盖率'], ['华夏基金', 2, 1, 0.5]],
        'details': [['渠道', '所属综支', '支行', '状态'], ['华夏基金', '浦东', '陆家嘴支行', '已覆盖']],
    }
    assert api(staff, 'POST', '/coverage.xlsx', json=report).status_code == 403
    assert api(admin, 'POST', '/coverage.xlsx', json={**report, 'rows': [[{'invalid': 1}]]}).status_code == 400
    response = api(admin, 'POST', '/coverage.xlsx', json=report)
    assert response.status_code == 200
    book = load_workbook(BytesIO(response.data))
    assert book['统计概览']['B1'].value == '=1+1'
    assert book['统计概览']['B1'].data_type == 's'
    assert list(book['统计结果'].values)[1] == ('华夏基金', 2, 1, 0.5)
    assert book['统计结果']['D2'].number_format == '0.0%'
    assert list(book['展开明细'].values) == list(map(tuple, report['details']))
