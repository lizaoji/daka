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
