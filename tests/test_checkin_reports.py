from datetime import datetime, timezone

from conftest import api, login
from test_checkins import photo_upload, submit
from test_tasks import add_staff, add_task


def test_reports_share_filters_and_count_zero_rows_and_daily_coverage(app):
    def clock(hour, minute):
        app.config['NOW'] = lambda: datetime(2026, 11, 24, hour, minute, tzinfo=timezone.utc)

    clock(15, 55)
    admin, staff, other = (app.test_client() for _ in range(3))
    assert login(admin).status_code == 200
    add_staff(admin)
    add_staff(admin, '13800000002', '南方基金')
    task = add_task(admin)
    assert login(staff, '13800000001', '123456').status_code == 200
    assert login(other, '13800000002', '123456').status_code == 200
    assert submit(staff, task).status_code == 201

    def free(client, code):
        assert api(client, 'POST', '/checkins', data={'code': code, 'photos': photo_upload()}).status_code == 201

    free(staff, '001')
    free(staff, '003')
    clock(16, 1)
    free(staff, '001')
    free(other, '001')

    def report(client, view, **filters):
        response = api(client, 'GET', '/checkin-reports', query_string={
            'view': view, 'from': '2026-11-24', 'to': '2026-11-25', **filters,
        })
        assert response.status_code == 200, response.get_json()
        return response.get_json()

    own = report(staff, 'records')
    assert own['metrics'] == {'total': 4, 'sites': 2, 'daily': 2}
    assert [row['time'][:10] for row in own['rows']] == ['2026-11-25'] + ['2026-11-24'] * 3
    assert report(staff, 'records', mode='task', code='001')['metrics'] == {'total': 1, 'sites': 1, 'daily': 0.5}
    assert report(staff, 'records', channel='南方基金')['rows'] == []
    assert api(staff, 'GET', '/checkin-reports?view=channel').status_code == 403
    assert api(admin, 'GET', '/checkin-reports?from=2026-11-26&to=2026-11-25').status_code == 400

    by_channel = report(admin, 'channel', mode='task')
    assert by_channel['metrics'] == {'channels': 2, 'task': 1, 'free': 0, 'daily': 0.25, 'weekly': 1.75}
    assert {row['name']: (row['total'], row['taskSites'], row['freeSites']) for row in by_channel['rows']} == {
        '华夏基金': (1, 1, 0), '南方基金': (0, 0, 0),
    }
    by_branch = report(admin, 'branch', channel='华夏基金')
    assert by_branch['metrics'] == {'branches': 3, 'dailyCoverage': 0.5}
    assert {row['code']: (row['total'], row['coverage']) for row in by_branch['rows']} == {
        '001': (3, 1), '002': (0, 0), '003': (1, 1),
    }
    by_district = report(admin, 'district')
    pudong = next(row for row in by_district['rows'] if row['name'] == '浦东')
    assert (pudong['total'], pudong['coverage']) == (5, 2)
    assert {row['code']: (row['total'], row['coverage']) for row in pudong['children']} == {'001': (4, 2), '003': (1, 1)}
    selected = report(admin, 'district', code='003', mode='task')['rows']
    assert len(selected) == 1 and selected[0]['total'] == 0
    assert [row['code'] for row in selected[0]['children']] == ['003']

    detail = report(admin, 'records', channel='南方基金', code='001', mode='free')['rows']
    assert len(detail) == 1 and detail[0]['channel'] == '南方基金'
    assert detail[0]['task'] is None and detail[0]['time'] == '2026-11-25 00:01:00'
