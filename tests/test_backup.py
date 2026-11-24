from pathlib import Path

from channel_checkin import create_app
from channel_checkin.backup import backup_database

from conftest import api, login
from test_checkins import state, submit
from test_tasks import add_staff, add_task


def test_backup_restores_record_and_photo_into_an_independent_service(app, tmp_path):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    task = add_task(admin)
    assert login(staff, '13800000001', '123456').status_code == 200
    assert submit(staff, task).status_code == 201
    original_record = state(admin)['tasks'][0]['assignments'][0]['record']
    photo_url = original_record['photos'][0]
    snapshot = tmp_path / 'restored.sqlite3'
    backup_database(Path(app.config['DATABASE']), snapshot)

    restored = create_app({**app.config, 'DATABASE': snapshot,
                           'ADMIN': {'phone': '13900000000', 'name': '更新时不会替换', 'password': 'DifferentTest1'}})
    client = restored.test_client()
    assert login(client).status_code == 200
    assert api(client, 'GET', '/data').get_json()['tasks'][0]['assignments'][0]['record'] == original_record
    assert client.get(photo_url).data == admin.get(photo_url).data
