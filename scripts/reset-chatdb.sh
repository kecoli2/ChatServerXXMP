#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
docker compose stop ejabberd >/dev/null
docker exec chat-postgres psql -U chat_app -d postgres -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS chatdb WITH (FORCE)" -c "CREATE DATABASE chatdb" >/dev/null
docker exec -i chat-postgres psql -U chat_app -d chatdb -v ON_ERROR_STOP=1 < ejabberd/sql/pg.new.sql >/dev/null
docker compose start ejabberd >/dev/null
echo "chatdb (postgres) sifirlandi, sema uygulandi, ejabberd baslatildi."
