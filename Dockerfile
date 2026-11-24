FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    CHANNEL_CHECKIN_DB=/data/channel.sqlite3

WORKDIR /srv
COPY requirements.txt ./
ARG PIP_INDEX_URL=https://pypi.org/simple
RUN pip install --no-cache-dir --disable-pip-version-check --index-url "$PIP_INDEX_URL" -r requirements.txt
COPY channel_checkin ./channel_checkin

USER 10001:10001
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD python -c "from urllib.request import urlopen; urlopen('http://127.0.0.1:8781/daka/api/session', timeout=3).close()"
CMD ["python", "-m", "channel_checkin", "serve", "--host", "0.0.0.0", "--port", "8781"]
