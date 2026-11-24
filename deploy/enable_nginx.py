"""Install the two /daka locations in the existing cjhxpm.work virtual hosts."""

from datetime import datetime, timezone
from pathlib import Path
import re
import subprocess
import time


CONFIG = Path('/opt/advisory-report/docker/nginx.conf')
NGINX = ('docker', 'exec', 'docker-nginx-1', 'nginx')
VHOST = re.compile(r'(?m)(^    listen (80|443)(?: ssl)?;\n    server_name cjhxpm\.work www\.cjhxpm\.work;\n)')
MARKER = 'BEGIN channel-checkin'
ROUTES = {
    '80': '''
    # BEGIN channel-checkin
    location ~ ^/daka(/|$) {
        return 308 https://cjhxpm.work$request_uri;
    }
    # END channel-checkin
''',
    '443': '''
    # BEGIN channel-checkin
    location ~ ^/daka(/|$) {
        client_max_body_size 76m;
        resolver 127.0.0.11 valid=10s ipv6=off;
        set $channel_checkin_backend channel-checkin:8781;
        proxy_pass http://$channel_checkin_backend;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 90s;
    }
    # END channel-checkin
''',
}


def verify_route() -> None:
    probe = ('curl', '--silent', '--fail', '--max-time', '3',
             '--resolve', 'cjhxpm.work:443:127.0.0.1', '--output', '/dev/null',
             'https://cjhxpm.work/daka/api/session')
    for _ in range(12):
        if subprocess.run(probe).returncode == 0:
            return
        time.sleep(0.4)
    raise RuntimeError('/daka 通过 Nginx 的就绪检查失败。')


def main() -> None:
    before = CONFIG.read_bytes()
    source = before.decode('utf-8')
    records = list(VHOST.finditer(source))
    if sorted(record[2] for record in records) != ['443', '80']:
        raise SystemExit('现有 Nginx 站点结构与预期不符。')
    if source.count(MARKER) == 2:
        verify_route()
        return
    if MARKER in source or re.search(r'(?m)^\s*location[^\n]*/daka\b', source):
        raise SystemExit('已有需要核对的 /daka 路由。')
    next_config = VHOST.sub(lambda record: record[1] + ROUTES[record[2]], source)
    stamp = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')
    backup = CONFIG.with_name(f'{CONFIG.name}.bak-{stamp}-pre-channel-checkin')
    with backup.open('xb') as destination:
        destination.write(before)
    if CONFIG.read_bytes() != before:
        raise SystemExit('Nginx 配置在部署期间已变更。')
    # Keep the inode because this file is bind-mounted by the existing Nginx container.
    try:
        CONFIG.write_bytes(next_config.encode('utf-8'))
        subprocess.run((*NGINX, '-t'), check=True)
        subprocess.run((*NGINX, '-s', 'reload'), check=True)
        verify_route()
    except BaseException:
        CONFIG.write_bytes(before)
        subprocess.run((*NGINX, '-t'), check=True)
        subprocess.run((*NGINX, '-s', 'reload'), check=True)
        raise
    print(f'发布完成，Nginx 备份 {backup}')


if __name__ == '__main__':
    main()
