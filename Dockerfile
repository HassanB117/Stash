# syntax=docker/dockerfile:1
FROM node:24-alpine

LABEL org.opencontainers.image.source=https://github.com/HassanB117/Stash

RUN apk add --no-cache \
    ffmpeg \
    libva-utils \
    mesa-va-gallium \
    shadow \
    su-exec \
    wget && \
    if [ "$(apk --print-arch)" = "x86_64" ]; then \
      apk add --no-cache intel-media-driver; \
    fi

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
    REQUIRE_SETUP_TOKEN=true

EXPOSE 7117
VOLUME ["/app/data"]

ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://localhost:7117/healthz || exit 1

CMD ["node", "server.js"]
