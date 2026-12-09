#!/bin/sh
set -eu

TLS_DIR=/etc/chatserver/tls
DEPLOY_DIR=/opt/chatserver/deploy
LIVE="${RENEWED_LINEAGE:?}"

install -o 9000 -g 9000 -m 644 "$LIVE/fullchain.pem" "$TLS_DIR/fullchain.pem"
install -o 9000 -g 9000 -m 600 "$LIVE/privkey.pem" "$TLS_DIR/privkey.pem"

cd "$DEPLOY_DIR"
docker compose -f docker-compose.prod.yml --env-file .env.prod restart ejabberd
docker compose -f docker-compose.prod.yml --env-file .env.prod exec -T proxy nginx -s reload
