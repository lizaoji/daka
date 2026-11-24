from __future__ import annotations

from contextlib import closing
from pathlib import Path
import sqlite3


def backup_database(source: Path, destination: Path) -> None:
    source = source.resolve(strict=True)
    with destination.open('xb'):
        pass
    try:
        with closing(sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)) as live, \
                closing(sqlite3.connect(destination)) as saved:
            live.backup(saved)
            if saved.execute('PRAGMA integrity_check').fetchone() != ('ok',):
                raise RuntimeError('备份完整性检查未通过。')
            # A portable backup uses rollback-journal mode, requiring only the database file.
            saved.execute('PRAGMA journal_mode = DELETE')
    except BaseException:
        destination.unlink(missing_ok=True)
        raise
