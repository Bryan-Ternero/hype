#!/bin/sh
# Container entrypoint. Volumes (Fly mounts /data as root) are not owned by the unprivileged
# user, so fix ownership while still root, then drop privileges and run the requested command.
set -e
if [ "$(id -u)" = "0" ]; then
  mkdir -p "${STORAGE_DIR:-/data/storage}"
  chown -R node:node "${STORAGE_DIR:-/data/storage}" /data 2>/dev/null || true
  exec runuser -u node -- "$@"
fi
exec "$@"
