from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from io import BytesIO

from PIL import Image

from channel_checkin import create_app
from channel_checkin.storage import transaction
from conftest import api, login
from test_tasks import add_staff, add_task


def photo_upload(content=None):
    image = BytesIO()
    if content is None:
        Image.new('RGB', (24, 16), '#649ac2').save(image, 'PNG')
    else:
        image.write(content)
    image.seek(0)
    return image, 'training.png'


def submit(client, task, **change):
    return api(client, 'POST', f"/tasks/{task['id']}/checkins", data={
        'code': '001', 'note': '完成培训', 'photos': photo_upload(), **change,
    })


def state(client):
    return api(client, 'GET', '/data').get_json()


def test_concurrent_checkin_is_atomic_and_retains_original_identity(app):
    admin, staff, second, outsider = (app.test_client() for _ in range(4))
    assert login(admin).status_code == 200
    original = add_staff(admin)
    add_staff(admin, '13800000002', '南方基金')
    task = add_task(admin)
    other = add_task(admin, title='并行任务')
    for client in (staff, second):
        assert login(client, original['phone'], '123456').status_code == 200
    assert login(outsider, '13800000002', '123456').status_code == 200
    assert submit(outsider, task).status_code == 404
    assert submit(staff, task, photos=photo_upload(b'invalid')).status_code == 400
    assert state(staff)['tasks'][0]['assignments'][0]['record'] is None
    with ThreadPoolExecutor(2) as pool:
        outcomes = list(pool.map(lambda client: submit(client, task, person='伪造', time='1900-01-01'), (staff, second)))
    assert sorted(response.status_code for response in outcomes) == [201, 409]
    records = {item['id']: item['assignments'][0]['record'] for item in state(staff)['tasks']}
    record = records[task['id']]
    assert record['person'] == '渠道测试' and record['time'] == '2026-11-24 12:00:00'
    assert records[other['id']] is None
    url = record['photos'][0]
    assert staff.get(url).mimetype == 'image/jpeg'
    assert outsider.get(url).status_code == 404
    assert app.test_client().get(url).status_code == 401
    assert api(admin, 'PUT', f"/tasks/{task['id']}", json={
        **task, 'assignments': [{ 'code': '001', 'channel': '南方基金'}],
    }).status_code == 409
    assert api(admin, 'PATCH', f"/accounts/{original['id']}", json={'name': '更名', 'channel': '南方基金'}).status_code == 200
    assert api(admin, 'DELETE', f"/accounts/{original['id']}").status_code == 200
    assert state(admin)['tasks'][0]['assignments'][0]['record'] == record


def test_shanghai_deadline_is_inclusive_then_extension_reopens(app):
    app.config['NOW'] = lambda: datetime(2026, 11, 24, 12, 0, tzinfo=timezone.utc)
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    task = add_task(admin)
    next_day = add_task(admin, title='跨过零点前可打卡')
    assert login(staff, '13800000001', '123456').status_code == 200
    app.config['NOW'] = lambda: datetime(2026, 11, 24, 15, 59, 59, tzinfo=timezone.utc)
    assert submit(staff, next_day).status_code == 201
    app.config['NOW'] = lambda: datetime(2026, 11, 24, 16, 0, tzinfo=timezone.utc)
    assert submit(staff, task).status_code == 409
    assert api(admin, 'PUT', f"/tasks/{task['id']}", json={**task, 'end': '2026-11-25'}).status_code == 200
    assert submit(staff, task).status_code == 201


def test_heic_album_upload_is_returned_as_a_viewable_photo(app):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    task = add_task(admin)
    assert login(staff, '13800000001', '123456').status_code == 200
    photo = BytesIO()
    Image.new('RGB', (52, 36), '#649ac2').save(photo, 'HEIF')
    photo.seek(0)
    assert submit(staff, task, photos=(photo, 'IMG_1234.HEIC')).status_code == 201
    response = staff.get(state(staff)['tasks'][0]['assignments'][0]['record']['photos'][0])
    with Image.open(BytesIO(response.data)) as result:
        assert result.format == 'JPEG' and result.size == (52, 36)


def test_restart_updates_private_branch_names_and_unbinds_admins_without_changing_records(app):
    private = {
        '300704': '福田', '300818': '南山', '300705': '蛇口', '300843': '宝安', '300880': '深湾壹号',
        '300858': '华侨城', '300859': '卓越', '300079': '深湾', '300080': '香蜜湖',
    }
    app.config['CATALOG']['channels'].append('嘉实基金')
    app.config['CATALOG']['branches'].extend(
        {'code': code, 'name': name, 'district': '私行中心'} for code, name in private.items()
    )
    config = dict(app.config)
    app = create_app(config)
    first, second = app.test_client(), app.test_client()
    first_account = login(first).get_json()['user']
    second_account = api(first, 'POST', '/accounts', json={
        'phone': '13900000001', 'name': '方梓玫', 'role': 'admin', 'password': 'OtherAdminTest1',
    }).get_json()['account']
    task = add_task(first, assignments=[{'code': code, 'channel': '嘉实基金'} for code in private])
    with app.app_context(), transaction() as connection:
        connection.execute("UPDATE account SET name='李造极' WHERE id=?", (first_account['id'],))
        connection.execute("UPDATE account SET channel='嘉实基金' WHERE role='admin'")
        connection.executemany('UPDATE branch SET name=? WHERE code=?',
                               [(name, code) for code, name in private.items()])
        checkin = connection.execute('''INSERT INTO checkin(task_id,branch_code,checked_at,person_id,
            person,channel,note,photo_count) VALUES(?,?,?,?,?,?,?,?) RETURNING id''',
            (task['id'], '300704', '2026-11-24T04:00:00+00:00', first_account['id'],
             '李造极', '嘉实基金', '历史记录', 1)).fetchone()
        connection.execute('INSERT INTO photo VALUES(?,1,?)', (checkin['id'], b'original'))
    assert submit(first, task, code='300818').status_code == 403
    before = next(row['record'] for row in state(first)['tasks'][0]['assignments'] if row['code'] == '300704')

    for catalog in (None, config['CATALOG'], None):
        restarted = create_app({**config, 'CATALOG': catalog})
        first, second = restarted.test_client(), restarted.test_client()
        assert login(first).get_json()['user'] == {**first_account, 'name': '李造极'}
        assert login(second, '13900000001', 'OtherAdminTest1').get_json()['user'] == second_account
        for client in (first, second):
            data = state(client)
            branches = {b['code']: b['name'] for b in data['branches'] if b['district'] == '私行中心'}
            assert branches == {code: name + '私行' for code, name in private.items()}
            assignments = {row['code']: row for row in data['tasks'][0]['assignments']}
            assert {code: row['channel'] for code, row in assignments.items()} == dict.fromkeys(private, '嘉实基金')
            assert assignments['300704']['record'] == before
            assert client.get(before['photos'][0]).data == b'original'
