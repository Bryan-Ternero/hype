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

# Piper TTS (MIT, https://github.com/rhasspy/piper) for clip dubbing: pinned release + two voices (es, en),
# fetched from the pinned v1.0.0 commit of https://huggingface.co/rhasspy/piper-voices and verified by sha256
# (newer voice files crash the 2023.11.14-2 binary: "Phonemes must be one codepoint").
FROM debian:bookworm-slim AS piper
ARG PIPER_VERSION=2023.11.14-2
ARG PIPER_SHA256=a50cb45f355b7af1f6d758c1b360717877ba0a398cc8cbe6d2a7a3a26e225992
ARG VOICES_REV=375a0fe641dea077c2a47b4e9a056d6da521eed3
ARG ES_SHA256=6658b03b1a6c316ee4c265a9896abc1393353c2d9e1bca7d66c2c442e222a917
ARG EN_SHA256=5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /opt/piper/voices && cd /tmp \
  && curl -fsSL -o piper.tgz "https://github.com/rhasspy/piper/releases/download/${PIPER_VERSION}/piper_linux_x86_64.tar.gz" \
  && echo "${PIPER_SHA256}  piper.tgz" | sha256sum -c - \
  && tar -xzf piper.tgz -C /opt \
  && rm piper.tgz \
  && V="https://huggingface.co/rhasspy/piper-voices/resolve/${VOICES_REV}" \
  && curl -fsSL -o /opt/piper/voices/es_ES-davefx-medium.onnx "$V/es/es_ES/davefx/medium/es_ES-davefx-medium.onnx" \
  && curl -fsSL -o /opt/piper/voices/es_ES-davefx-medium.onnx.json "$V/es/es_ES/davefx/medium/es_ES-davefx-medium.onnx.json" \
  && curl -fsSL -o /opt/piper/voices/en_US-lessac-medium.onnx "$V/en/en_US/lessac/medium/en_US-lessac-medium.onnx" \
  && curl -fsSL -o /opt/piper/voices/en_US-lessac-medium.onnx.json "$V/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json" \
  && echo "${ES_SHA256}  /opt/piper/voices/es_ES-davefx-medium.onnx" | sha256sum -c - \
  && echo "${EN_SHA256}  /opt/piper/voices/en_US-lessac-medium.onnx" | sha256sum -c -

FROM node:22-bookworm-slim AS runtime
# ffmpeg: audio chunking for transcription and clip cutting.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=4000 \
    STORAGE_DIR=/data/storage \
    PIPER_PATH=/opt/piper/piper \
    PIPER_VOICES_DIR=/opt/piper/voices
COPY --from=ytdlp /usr/local/bin/yt-dlp /usr/local/bin/yt-dlp
# Piper runs one process per segment (~200 MB peak), so dubbing fits the 512 MB Fly VM.
COPY --from=piper /opt/piper /opt/piper
RUN ln -s /opt/piper/piper /usr/local/bin/piper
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
