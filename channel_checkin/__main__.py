from __future__ import annotations

import argparse
from pathlib import Path

from waitress import serve  # type: ignore[import-untyped]

from . import create_app, database_path
from .backup import backup_database


def main() -> None:
    parser = argparse.ArgumentParser(description='渠道打卡')
    commands = parser.add_subparsers(dest='action', required=True)
    server = commands.add_parser('serve', help='启动 H5 服务')
    server.add_argument('--host', default='127.0.0.1')
    server.add_argument('--port', default=8781, type=int)
    backup = commands.add_parser('backup', help='将数据库在线备份到一个新文件')
    backup.add_argument('destination', type=Path)
    args = parser.parse_args()
    if args.action == 'backup':
        backup_database(Path(database_path()), args.destination)
        print(f'备份已保存到 {args.destination}')
    else:
        serve(create_app(), host=args.host, port=args.port, threads=4,
              max_request_body_size=76 * 1024 * 1024)


if __name__ == '__main__':
    main()
