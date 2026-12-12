#!/usr/bin/env bash
# Starts the server image as the README runs it, with a fresh volume, and checks what a self-hoster relies on: it stays
# up and healthy as the unprivileged user, serves the pairing page, refuses MCP requests without
# a token, runs admin commands on the running server's data, keeps the data across a restart and
# stops promptly. Usage: smoke-test-image.sh <image>
set -euo pipefail
image="$1"
name="polso-smoke-$$"
volume="$name"
port=18788

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then docker logs "$name" 2>&1 | tail -40 || true; fi
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
  exit "$status"
}
trap cleanup EXIT

start() {
  docker run -d --name "$name" --read-only --cap-drop ALL --security-opt no-new-privileges \
    -p "127.0.0.1:$port:8788" -v "$volume:/data" \
    -e POLSO_PUBLIC_URL=https://polso.example.com "$image" >/dev/null
  for _ in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:$port/pair" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "The server didn't answer within 30 seconds." >&2
  return 1
}

fail() {
  echo "$1" >&2
  exit 1
}

start

uid="$(docker exec "$name" id -u)"
[ -n "$uid" ] && [ "$uid" != 0 ] || fail "The server runs as root."

mcp="$(curl -s -o - -w '\n%{http_code}' -X POST "http://127.0.0.1:$port/mcp" | tail -1)"
[ "$mcp" = 401 ] || fail "MCP without a token answered $mcp, not 401."

link="$(docker exec "$name" polso-server admin pair 2>/dev/null | head -1)"
case "$link" in
  https://polso.example.com/pair#?*) ;;
  *) fail "admin pair printed '$link', not a pairing link." ;;
esac
docker exec "$name" polso-server admin agents add smoke >/dev/null 2>&1

modes="$(docker exec "$name" stat -c '%a %U' /data /data/polso.db)"
[ "$modes" = "$(printf '700 node\n600 node')" ] || fail "The data isn't private to the server: $modes"

# SQLite spills a big index build to temporary files, as a migration on a long history does.
# They must work while the container's own files are read-only.
docker exec "$name" node --no-warnings -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync("/data/smoke-scratch.db");
  db.exec("PRAGMA cache_size = -256; CREATE TABLE t (a TEXT)");
  const insert = db.prepare("INSERT INTO t VALUES (?)");
  db.exec("BEGIN");
  for (let i = 0; i < 200000; i++) insert.run(String(Math.random()));
  db.exec("COMMIT; CREATE INDEX t_a ON t (a)");
  db.close();
' || fail "SQLite can't build a big index in the container."
docker exec "$name" rm -f /data/smoke-scratch.db

for _ in $(seq 1 30); do
  health="$(docker inspect --format '{{.State.Health.Status}}' "$name")"
  [ "$health" = healthy ] && break
  sleep 2
done
[ "$health" = healthy ] || fail "The health check reports $health."

started="$(date +%s)"
docker stop "$name" >/dev/null
[ $(($(date +%s) - started)) -lt 5 ] || fail "The server took 5 seconds or more to stop."
code="$(docker inspect --format '{{.State.ExitCode}}' "$name")"
[ "$code" = 0 ] || fail "The server exited with $code when stopped."
docker rm "$name" >/dev/null

start
docker exec "$name" polso-server admin agents list 2>/dev/null | grep -q smoke ||
  fail "The agent added before the restart is gone."

echo "The image works."
