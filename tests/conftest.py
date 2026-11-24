from datetime import datetime, timezone

import pytest

from channel_checkin import create_app


@pytest.fixture
def app(tmp_path):
    return create_app({
        'TESTING': True,
        'DATABASE': tmp_path / 'test.sqlite3',
        'COOKIE_SECURE': False,
        'NOW': lambda: datetime(2026, 11, 24, 4, 0, tzinfo=timezone.utc),
        'ADMIN': {'phone': '13900000000', 'name': '周宁', 'password': 'AdminTestOnly1'},
        'CATALOG': {
            'channels': ['华夏基金', '南方基金'],
            'branches': [
                {'code': '001', 'name': '陆家嘴支行', 'district': '浦东'},
                {'code': '002', 'name': '徐家汇支行', 'district': '徐汇'},
                {'code': '003', 'name': '临港支行', 'district': '浦东'},
            ],
        },
    })


def api(client, method, path, **kwargs):
    return client.open('/daka/api' + path, method=method,
                       headers={'X-Requested-With': 'ChannelCheckin'}, **kwargs)


def login(client, phone='13900000000', password='AdminTestOnly1'):
    return api(client, 'POST', '/login', json={'phone': phone, 'password': password})
