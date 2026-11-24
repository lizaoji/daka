from conftest import api, login
from channel_checkin.storage import password_hash, transaction


def test_login_change_password_and_revoke_old_sessions(app):
    client, other = app.test_client(), app.test_client()
    assert client.get('/daka').status_code == 200
    assert api(client, 'GET', '/data').status_code == 401
    assert login(client, password='wrong').status_code == 401
    response = login(client)
    assert response.get_json()['user']['name'] == '周宁'
    cookie = response.headers['Set-Cookie'].split(';', 1)[0]
    assert login(other).status_code == 200
    assert api(client, 'POST', '/password', json={
        'current': 'AdminTestOnly1', 'next': 'ChangedTestOnly1', 'repeat': 'different',
    }).status_code == 400
    assert api(client, 'POST', '/password', json={
        'current': 'AdminTestOnly1', 'next': 'ChangedTestOnly1', 'repeat': 'ChangedTestOnly1',
    }).status_code == 200
    assert api(client, 'GET', '/data').status_code == 200
    assert api(other, 'GET', '/data').status_code == 401
    assert api(client, 'POST', '/logout').status_code == 200
    replay = app.test_client(use_cookies=False)
    assert replay.get('/daka/api/data', headers={'Cookie': cookie}).status_code == 401
    assert login(other).status_code == 401
    assert login(other, password='ChangedTestOnly1').status_code == 200


def test_admin_can_create_stop_and_reuse_a_channel_account(app):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    payload = {'phone': '13800000001', 'name': '李造极', 'channel': '华夏基金'}
    account = api(admin, 'POST', '/accounts', json=payload).get_json()['account']
    assert login(staff, payload['phone'], '123456').status_code == 200
    assert api(staff, 'POST', '/accounts', json=payload).status_code == 403
    assert api(admin, 'PATCH', f"/accounts/{account['id']}", json={'active': False}).status_code == 200
    assert api(staff, 'GET', '/data').status_code == 401
    assert login(staff, payload['phone'], '123456').status_code == 403
    assert api(admin, 'PATCH', f"/accounts/{account['id']}", json={'active': True}).status_code == 200
    assert login(staff, payload['phone'], '123456').status_code == 200
    assert api(admin, 'DELETE', f"/accounts/{account['id']}").status_code == 200
    assert api(staff, 'GET', '/data').status_code == 401
    other = api(admin, 'POST', '/accounts', json=payload).get_json()['account']
    assert other['id'] != account['id']


def test_admin_can_manage_letter_channel_login(app):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    payload = {'phone': 'hx', 'name': '渠道人员', 'channel': '华夏基金'}
    response = api(admin, 'POST', '/accounts', json=payload)
    assert response.status_code == 201
    account_id = response.get_json()['account']['id']
    assert api(admin, 'POST', '/accounts', json=payload).status_code == 409
    assert login(staff, 'hx', '123456').status_code == 200
    assert api(admin, 'PATCH', f'/accounts/{account_id}', json={'name': '渠道同事'}).status_code == 200
    assert api(staff, 'GET', '/data').get_json()['user']['name'] == '渠道同事'


def test_create_accounts_validates_role_and_limits_access(app):
    admin, second, staff = (app.test_client() for _ in range(3))
    assert login(admin).status_code == 200
    details = {'phone': 'second', 'name': '另一位管理员', 'role': 'admin'}
    assert api(admin, 'POST', '/accounts', json=details).status_code == 400
    details['password'] = 'OtherAdminTest1'
    assert api(admin, 'POST', '/accounts', json={**details, 'channel': '华夏基金'}).status_code == 400
    response = api(admin, 'POST', '/accounts', json=details)
    assert response.status_code == 201
    account = response.get_json()['account']
    assert (account['role'], account['channel']) == ('admin', '')
    assert login(second, 'second', details['password']).status_code == 200
    assert 'accounts' in api(second, 'GET', '/data').get_json()
    assert api(second, 'PATCH', f"/accounts/{account['id']}", json={'channel': '华夏基金'}).status_code == 400
    assert api(second, 'POST', '/tasks/1/checkins', data={'code': '001'}).status_code == 403

    details = {'phone': 'staff', 'name': '渠道人员', 'role': 'channel'}
    assert api(second, 'POST', '/accounts', json=details).status_code == 400
    assert api(second, 'POST', '/accounts', json={**details, 'channel': '未知渠道'}).status_code == 400
    assert api(second, 'POST', '/accounts', json={**details, 'role': 'unknown'}).status_code == 400
    assert api(second, 'POST', '/accounts', json={**details, 'channel': '华夏基金'}).status_code == 201
    assert login(staff, 'staff', '123456').status_code == 200
    assert 'accounts' not in api(staff, 'GET', '/data').get_json()
    assert api(staff, 'GET', '/template').status_code == 403


def test_admin_can_deactivate_or_delete_self_when_another_admin_is_active(app):
    first, second = app.test_client(), app.test_client()
    with app.app_context(), transaction() as connection:
        connection.execute(
            "INSERT INTO account(phone,name,password_hash,role) VALUES(?,?,?,'admin')",
            ('13900000001', '另一位管理员', password_hash('OtherAdminTest1')),
        )

    first_id = login(first).get_json()['user']['id']
    second_id = login(second, '13900000001', 'OtherAdminTest1').get_json()['user']['id']
    assert api(first, 'PATCH', f'/accounts/{first_id}', json={'active': False}).status_code == 200
    assert api(first, 'GET', '/data').status_code == 401
    assert api(second, 'PATCH', f'/accounts/{first_id}', json={'active': True}).status_code == 200
    assert login(first).status_code == 200
    assert api(first, 'DELETE', f'/accounts/{first_id}').status_code == 200
    assert api(first, 'GET', '/data').status_code == 401
    assert api(second, 'PATCH', f'/accounts/{second_id}', json={'active': False}).status_code == 409
    assert api(second, 'DELETE', f'/accounts/{second_id}').status_code == 409
    assert api(second, 'GET', '/data').status_code == 200
