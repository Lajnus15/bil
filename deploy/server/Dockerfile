# Körjournal – server (huvudlager) som Docker-avbild. Byggs från repots rot:
#   docker build -f deploy/server/Dockerfile -t korjournal-server .
FROM node:22-bookworm-slim AS app
WORKDIR /src/app
COPY app/package.json app/package-lock.json ./
RUN npm ci --ignore-scripts
COPY app/ ./
RUN npm run build

FROM python:3.11-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 KORJOURNAL_CONFIG=/data/config.toml
RUN useradd --system --home /data korjournal && mkdir -p /data /opt/korjournal && chown korjournal /data
COPY pi/ /src/pi/
RUN pip install --no-cache-dir /src/pi && rm -rf /src
COPY --from=app /src/app/dist /opt/korjournal/app
COPY deploy/server/docker-entrypoint.sh /usr/local/bin/
USER korjournal
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8080/api/health',timeout=4)"
ENTRYPOINT ["docker-entrypoint.sh"]
