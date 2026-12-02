# syntax=docker/dockerfile:1
FROM debian:trixie-slim AS jpeg-xr

RUN apt-get update && \
    apt-get install -y --no-install-recommends build-essential ca-certificates curl && \
    rm -rf /var/lib/apt/lists/*
COPY scripts/build-jpeg-xr.sh /build-jpeg-xr.sh
RUN sh /build-jpeg-xr.sh /opt/stash-jpeg-xr && \
    strip /opt/stash-jpeg-xr/bin/JxrDecApp

FROM node:24-trixie-slim

LABEL org.opencontainers.image.source=https://github.com/HassanB117/Stash

RUN apt-get update && \
    apt-get install -y --no-install-recommends ffmpeg gosu mesa-va-drivers passwd util-linux && \
    if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
      apt-get install -y --no-install-recommends intel-media-va-driver; \
    fi && \
    rm -rf /var/lib/apt/lists/*

COPY --from=jpeg-xr /opt/stash-jpeg-xr/bin/JxrDecApp /usr/local/bin/JxrDecApp
COPY --from=jpeg-xr /opt/stash-jpeg-xr/share/licenses/jxrlib/LICENSE /usr/local/share/licenses/jxrlib/LICENSE

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js thumbs.js term.js ./
COPY lib ./lib
COPY scripts ./scripts
COPY public ./public

RUN mkdir -p /app/data && \
    chown -R node:node /app && \
    chmod +x /app/scripts/docker-entrypoint.sh

ENV NODE_ENV=production \
    PORT=7117 \
    STASH_DATA_DIR=/app/data \
    SESSION_COOKIE_SECURE=auto \
    REQUIRE_SETUP_TOKEN=false

EXPOSE 7117
VOLUME ["/app/data"]

ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then(res => { if (!res.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; })"]

CMD ["node", "server.js"]
