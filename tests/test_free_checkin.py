from contextlib import closing
import sqlite3

import pytest

from channel_checkin import create_app
from conftest import api, login
from test_checkins import photo_upload, state, submit
from test_tasks import add_staff, add_task


def test_free_checkin_accepts_any_catalog_branch_and_preserves_task_rules(app):
    admin, staff, teammate, outsider = (app.test_client() for _ in range(4))
    assert login(admin).status_code == 200
    add_staff(admin)
    add_staff(admin, '13800000002', '华夏基金')
    add_staff(admin, '13800000003', '南方基金')
    for client, suffix in ((staff, '1'), (teammate, '2'), (outsider, '3')):
        assert login(client, '1380000000' + suffix, '123456').status_code == 200
    task = add_task(admin)

    def free(client, code='003', photo=True):
        data = {'code': code, 'note': '任务外培训'}
        if photo:
            data['photos'] = photo_upload()
        return api(client, 'POST', '/checkins', data=data)

    assert {branch['code'] for branch in state(staff)['branches']} == {'001', '002', '003'}
    assert free(admin).status_code == 403
    assert free(staff, '浦东').status_code == 404
    assert free(staff, photo=False).status_code == 400
    first, second = free(staff), free(staff)
    assert first.status_code == second.status_code == 201
    record = first.get_json()['record']
    assert record['id'] != second.get_json()['record']['id']
    assert record['mode'] == 'free' and record['code'] == '003' and record['task'] is None
    assert free(staff, '001').status_code == 201
    assert submit(staff, task).status_code == 201
    assert submit(staff, task).status_code == 409

    url = f"/checkins/{record['id']}"
    for client, can_delete in ((teammate, False), (admin, True)):
        response = api(client, 'GET', url)
        assert response.status_code == 200
        assert response.get_json()['record'] == {**record, 'canDelete': can_delete}
        assert client.get(record['photos'][0]).mimetype == 'image/jpeg'
    assert api(outsider, 'GET', url).status_code == 404
    assert outsider.get(record['photos'][0]).status_code == 404


def test_delete_requires_original_account_or_admin_and_reopens_task(app):
    admin, staff, teammate, outsider = (app.test_client() for _ in range(4))
    assert login(admin).status_code == 200
    add_staff(admin)
    add_staff(admin, '13800000002', '华夏基金')
    add_staff(admin, '13800000003', '南方基金')
    for client, suffix in ((staff, '1'), (teammate, '2'), (outsider, '3')):
        assert login(client, '1380000000' + suffix, '123456').status_code == 200
    task = add_task(admin)
    original = submit(staff, task).get_json()['record']
    url = f"/checkins/{original['id']}"

    assert original['canDelete'] is True
    assert api(app.test_client(), 'DELETE', url).status_code == 401
    assert api(teammate, 'GET', url).get_json()['record']['canDelete'] is False
    assert api(teammate, 'DELETE', url).status_code == 403
    assert api(outsider, 'DELETE', url).status_code == 404
    assert staff.get(original['photos'][0]).status_code == 200

    response = api(staff, 'DELETE', url)
    assert response.status_code == 200
    assert response.get_json() == {'taskId': task['id'], 'code': '001'}
    assert api(admin, 'GET', url).status_code == 404
    assert admin.get(original['photos'][0]).status_code == 404
    assert state(staff)['tasks'][0]['assignments'][0]['record'] is None

    resubmitted = submit(teammate, task)
    assert resubmitted.status_code == 201
    replacement = resubmitted.get_json()['record']
    assert replacement['id'] > original['id']
    assert api(admin, 'DELETE', url).status_code == 404
    assert api(admin, 'GET', f"/checkins/{replacement['id']}").status_code == 200
    assert api(admin, 'DELETE', f"/checkins/{replacement['id']}").status_code == 200
    assert state(admin)['tasks'][0]['assignments'][0]['record'] is None

    free = api(staff, 'POST', '/checkins', data={'code': '003', 'photos': photo_upload()}).get_json()['record']
    assert api(admin, 'DELETE', f"/checkins/{free['id']}").status_code == 200
    assert api(staff, 'GET', '/checkin-reports?view=records').get_json()['rows'] == []
    assert staff.get(free['photos'][0]).status_code == 404


@pytest.mark.parametrize('task_constraint', ['', ' NOT NULL'])
def test_upgrade_legacy_database_preserves_task_record_and_photo(app, task_constraint):
    admin, staff = app.test_client(), app.test_client()
    assert login(admin).status_code == 200
    add_staff(admin)
    task = add_task(admin)
    assert login(staff, '13800000001', '123456').status_code == 200
    previous = submit(staff, task).get_json()['record']
    photo_url = previous['photos'][0]
    original_photo = staff.get(photo_url).data
    previous_free = None
    if not task_constraint:
        response = api(staff, 'POST', '/checkins', data={'code': '003', 'photos': photo_upload()})
        assert response.status_code == 201
        previous_free = response.get_json()['record']

    # Reconstruct the previous schema with a task record and its photo.
    with closing(sqlite3.connect(app.config['DATABASE'])) as connection:
        connection.executescript(f"""
            PRAGMA foreign_keys=ON;
            BEGIN;
            ALTER TABLE photo RENAME TO fixture_photo;
            ALTER TABLE checkin RENAME TO fixture_checkin;
            CREATE TABLE checkin (
                id INTEGER PRIMARY KEY,
                task_id INTEGER{task_constraint},
                branch_code TEXT NOT NULL,
                checked_at TEXT NOT NULL,
                person_id INTEGER NOT NULL REFERENCES account(id),
                person TEXT NOT NULL,
                channel TEXT NOT NULL,
                note TEXT NOT NULL DEFAULT '',
                photo_count INTEGER NOT NULL CHECK(photo_count BETWEEN 1 AND 5),
                UNIQUE (task_id, branch_code),
                FOREIGN KEY (task_id, branch_code) REFERENCES assignment(task_id, branch_code)
            );
            CREATE TABLE photo (
                checkin_id INTEGER NOT NULL REFERENCES checkin(id),
                position INTEGER NOT NULL CHECK(position BETWEEN 1 AND 5),
                content BLOB NOT NULL,
                PRIMARY KEY (checkin_id, position)
            );
            INSERT INTO checkin SELECT * FROM fixture_checkin;
            INSERT INTO photo SELECT * FROM fixture_photo;
            DROP TABLE fixture_photo;
            DROP TABLE fixture_checkin;
            COMMIT;
        """)

    for _ in range(2):
        restarted = create_app(dict(app.config))
        staff = restarted.test_client()
        assert login(staff, '13800000001', '123456').status_code == 200
        saved = api(staff, 'GET', f"/checkins/{previous['id']}").get_json()['record']
        assert saved == previous
        assert staff.get(photo_url).data == original_photo
        if previous_free:
            response = api(staff, 'GET', f"/checkins/{previous_free['id']}")
            assert response.get_json()['record'] == previous_free
        assert submit(staff, task).status_code == 409
        free = api(staff, 'POST', '/checkins', data={'code': '001', 'photos': photo_upload()})
        assert free.status_code == 201
        record = free.get_json()['record']
        assert api(staff, 'DELETE', f"/checkins/{record['id']}").status_code == 200
        replacement = api(staff, 'POST', '/checkins', data={'code': '001', 'photos': photo_upload()})
        assert replacement.get_json()['record']['id'] > record['id']
