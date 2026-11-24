from conftest import api, login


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
