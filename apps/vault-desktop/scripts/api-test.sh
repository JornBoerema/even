#!/bin/sh
# Takes the app's own client through a vault's life against the real API
# (apps/api), with a Postgres that lives only for this run. Nothing of the
# developer's own is used: no .env, no database but the one made here, no
# service outside this computer.
#
#   sh scripts/api-test.sh
#
# Needs the repo's pnpm install, and a Postgres with pgvector or Docker.
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
pg_port=${EVEN_TEST_PG_PORT:-54329}
api_port=${EVEN_TEST_API_PORT:-4055}
url="postgresql://even@127.0.0.1:$pg_port/even"
api_pid=""
container=""

for dir in /opt/homebrew/opt/postgresql@17/bin /opt/homebrew/bin /usr/local/bin /usr/lib/postgresql/*/bin; do
  [ -x "$dir/initdb" ] && PATH="$dir:$PATH" && break
done

cleanup() {
  [ -n "$api_pid" ] && kill "$api_pid" 2>/dev/null || true
  [ -n "$container" ] && docker rm -f "$container" >/dev/null 2>&1 || true
  [ -d "$work/db" ] && pg_ctl -D "$work/db" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT INT TERM

# The migrations need pgvector (Even mailen's search). A Postgres on this computer
# that has it is used as it is; otherwise one in Docker that does.
if command -v initdb >/dev/null && [ -f "$(pg_config --sharedir 2>/dev/null)/extension/vector.control" ]; then
  initdb -D "$work/db" -U even --auth=trust >/dev/null
  pg_ctl -D "$work/db" -w -l "$work/postgres.log" \
    -o "-p $pg_port -c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start >/dev/null
  createdb -h 127.0.0.1 -p "$pg_port" -U even even
  sql() { psql -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -p "$pg_port" -U even even; }
elif docker info >/dev/null 2>&1; then
  container="even-inloggen-test-$$"
  docker run -d --rm --name "$container" -p "127.0.0.1:$pg_port:5432" \
    -e POSTGRES_USER=even -e POSTGRES_DB=even -e POSTGRES_HOST_AUTH_METHOD=trust \
    pgvector/pgvector:pg17 >/dev/null
  tries=0
  # Asked over the network, as the API will: the image starts once for setup and then again.
  until docker exec "$container" psql -h 127.0.0.1 -U even even -c 'select 1' >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -gt 120 ] && { echo "Postgres did not start" >&2; exit 1; }
    sleep 0.5
  done
  sql() { docker exec -i "$container" psql -q -v ON_ERROR_STOP=1 -U even even; }
else
  echo "Needs a Postgres with pgvector: install it (brew install pgvector) or start Docker." >&2
  exit 1
fi

# Every migration, as a release applies them.
(cd "$root/packages/db" && DB_TARGET= DATABASE_URL="$url" DATABASE_URL_UNPOOLED="$url" \
  pnpm exec prisma migrate deploy >"$work/migrate.log" 2>&1) || { cat "$work/migrate.log" >&2; exit 1; }

# Three people signed in to Even: one without a vault, and two who get a vault
# from before the lock of its own (one moves it, one starts over). The tokens
# are made up for this run's database.
sql <<'SQL'
insert into "user" (id, name, email, email_verified) values
  ('test-user-new', 'Sam', 'sam@example.nl', true),
  ('test-user-old', 'Kim', 'kim@example.nl', true),
  ('test-user-over', 'Noor', 'noor@example.nl', true);
insert into session (id, token, user_id, expires_at) values
  ('test-session-1', 'test-even-session-new', 'test-user-new', now() + interval '1 day'),
  ('test-session-2', 'test-even-session-old-1', 'test-user-old', now() + interval '1 day'),
  ('test-session-3', 'test-even-session-old-2', 'test-user-old', now() + interval '1 day'),
  ('test-session-4', 'test-even-session-over-1', 'test-user-over', now() + interval '1 day'),
  ('test-session-5', 'test-even-session-over-2', 'test-user-over', now() + interval '1 day');
SQL

# The API itself, with settings made up for this run instead of the repo's .env.
(cd "$root/apps/api" && exec env -i PATH="$PATH" HOME="$HOME" \
  DATABASE_URL="$url" DATABASE_URL_UNPOOLED="$url" PORT="$api_port" \
  BETTER_AUTH_SECRET="only-for-this-test-run-0123456789abcdef" \
  BETTER_AUTH_URL="http://127.0.0.1:$api_port" APP_WEB_URL="http://127.0.0.1:3007" \
  pnpm exec tsx src/index.ts >"$work/api.log" 2>&1) &
api_pid=$!

tries=0
until curl -fs "http://127.0.0.1:$api_port/health" >/dev/null 2>&1; do
  tries=$((tries + 1))
  if [ "$tries" -gt 60 ] || ! kill -0 "$api_pid" 2>/dev/null; then
    echo "The API did not start:" >&2
    cat "$work/api.log" >&2
    exit 1
  fi
  sleep 0.5
done

status=0
(cd "$here" && EVEN_TEST_API="http://127.0.0.1:$api_port" \
  cargo test --bin even-inloggen real_api -- --ignored --nocapture) || status=$?
if [ "$status" -ne 0 ]; then
  echo "── the API's log ──" >&2
  tail -40 "$work/api.log" >&2
fi
exit "$status"
