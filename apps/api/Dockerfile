# syntax=docker/dockerfile:1
# One image for the API and the worker. Build from the repository root:
#   docker build -f apps/api/Dockerfile -t hype-api .
# Run the API (default), the worker or the migrations by changing the command:
#   docker run hype-api                                          # API on :4000
#   docker run hype-api node --import tsx src/worker.ts          # queue worker
#   docker run hype-api node --import tsx src/db/migrate.ts      # apply migrations
#   docker run hype-api node --import tsx src/start-all.ts       # API + worker in one container (Fly.io, Render)
#   Render free has no /data volume: set STORAGE_DRIVER=postgres (clips in the media table) and MIGRATE_ON_START=true.

FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
# The lockfile covers every workspace, so web's manifest must be present for `npm ci`.
COPY apps/web/package.json apps/web/
RUN npm ci -w @hype/api --include-workspace-root

# yt-dlp: official standalone binary (no Python needed), pinned and verified against the release checksums.
FROM debian:bookworm-slim AS ytdlp
ARG YTDLP_VERSION=2025.10.22
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && cd /tmp \
  && curl -fsSL -o yt-dlp_linux "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_linux" \
  && curl -fsSL -o SHA2-256SUMS "https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/SHA2-256SUMS" \
  && grep " yt-dlp_linux$" SHA2-256SUMS | sha256sum -c - \
  && install -m 755 yt-dlp_linux /usr/local/bin/yt-dlp

FROM node:22-bookworm-slim AS runtime
# ffmpeg: audio chunking for transcription and clip cutting.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=4000 \
    STORAGE_DIR=/data/storage
COPY --from=ytdlp /usr/local/bin/yt-dlp /usr/local/bin/yt-dlp
WORKDIR /app/apps/api
COPY --from=deps /app/node_modules /app/node_modules
COPY apps/api/package.json ./
COPY apps/api/tsconfig.json apps/api/drizzle.config.ts ./
COPY apps/api/drizzle ./drizzle
COPY apps/api/src ./src
COPY apps/api/start.sh /usr/local/bin/start.sh
RUN sed -i 's/\r$//' /usr/local/bin/start.sh && chmod 755 /usr/local/bin/start.sh \
  && mkdir -p /data/storage && chown -R node:node /data
VOLUME /data/storage
EXPOSE 4000
# Starts as root only to fix volume ownership, then runs the command as the `node` user.
ENTRYPOINT ["/usr/local/bin/start.sh"]
# tsx runs the TypeScript sources directly (same as local dev), so the migration
# and worker entry points share one code path with `npm run`.
CMD ["node", "--import", "tsx", "src/server.ts"]
