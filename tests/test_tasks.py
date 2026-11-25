from conftest import api, login


def add_staff(admin, phone='13800000001', channel='华夏基金'):
    response = api(admin, 'POST', '/accounts', json={'phone': phone, 'channel': channel, 'name': '渠道测试'})
    assert response.status_code == 201, response.get_json()
    return response.get_json()['account']


def add_task(admin, **changes):
    data = {'title': '四季度支行培训', 'start': '2026-11-20', 'end': '2026-11-24', 'assignments': [
        {'code': '001', 'channel': '华夏基金'}, {'code': '002', 'channel': '南方基金'},
    ]}
    response = api(admin, 'POST', '/tasks', json={**data, **changes})
    assert response.status_code == 201, response.get_json()
    return response.get_json()['task']


def test_staff_only_sees_own_assignments_and_cross_task_items_are_independent(app):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    task = add_task(admin)
    extra = add_task(admin, title='第二批任务', start='2026-11-25', end='2026-11-26')
    assert login(staff, '13800000001', '123456').status_code == 200
    data = api(staff, 'GET', '/data').get_json()
    assert [(item['id'], item['status']) for item in data['tasks']] == [(task['id'], 'active'), (extra['id'], 'upcoming')]
    assert [[branch['code'] for branch in item['assignments']] for item in data['tasks']] == [['001'], ['001']]
    assert [branch['code'] for branch in data['branches']] == ['001', '002', '003']
    assert 'accounts' not in data
    response = api(admin, 'PUT', f"/tasks/{task['id']}", json={
        **task, 'assignments': task['assignments'] * 2,
    })
    assert response.status_code == 400
    assert api(staff, 'POST', '/tasks', json=task).status_code == 403
