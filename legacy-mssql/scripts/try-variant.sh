#!/usr/bin/env bash
set -uo pipefail
export MSYS_NO_PATH_CONV=1
cd "$(dirname "$0")/.."
NAME="$1"; DRIVER="$2"; SEDEXPR="$3"; COLLATION="$4"
mkdir -p .variants
sed -e "$SEDEXPR" ejabberd/sql/mssql.new.sql > ".variants/$NAME.sql"

wait_up() {
  for i in $(seq 1 40); do
    s=$(docker inspect -f '{{.State.Health.Status}}' chat-ejabberd 2>/dev/null || echo none)
    [ "$s" = "healthy" ] && return 0
    sleep 2
  done
  return 1
}
errs() { docker logs --since "$1" chat-ejabberd 2>&1 | grep -a -E "\[error\]|critical" | cut -c1-170 | head -3; }

echo "##### $NAME  driver=$DRIVER  collation=$COLLATION"
SCHEMA=".variants/$NAME.sql" COLLATION="$COLLATION" bash scripts/reset-chatdb.sh >/dev/null 2>&1 || { echo "reset failed"; exit 0; }
bash scripts/set-driver.sh "$DRIVER"
T0=$(date -u +%Y-%m-%dT%H:%M:%S)
env -u CHAT_DB_HOST docker compose up -d --force-recreate ejabberd >/dev/null 2>&1
if wait_up; then echo "baslangic: healthy"; else echo "baslangic: SAGLIKSIZ/CRASH"; fi
sleep 3
errs "$T0" | sed 's/^/  log: /'

cd poc
echo "-- e2e";    timeout 150 node e2e.mjs 2>&1 | grep -E "FAIL|Sonuc" | sed 's/^/  /'
echo "-- unicode"; timeout 60 node uni-probe.mjs 2>&1 | grep -v -i "warn" | sed 's/^/  /'
echo "-- limits"; timeout 280 node limits.mjs 2>&1 | grep -E "OK |SORUN|oda limit-150" | sed 's/^/  /'
cd ..
echo "-- sunucu hatalari (test sirasinda)"; errs "$T0" | sed 's/^/  /'

T1=$(date -u +%Y-%m-%dT%H:%M:%S)
env -u CHAT_DB_HOST docker compose restart ejabberd >/dev/null 2>&1
if wait_up; then echo "-- restart: healthy"; else echo "-- restart: SAGLIKSIZ/CRASH"; fi
sleep 3
errs "$T1" | sed 's/^/  log: /'
for r in poc-room limit-20 limit-150; do
  n=$(curl -s -X POST http://localhost:5281/api/get_room_affiliations -d "{\"name\":\"$r\",\"service\":\"conference.localhost\"}" | node -e "let d='';process.stdin.on('data',x=>d+=x).on('end',()=>{try{console.log(JSON.parse(d).length)}catch(e){console.log('yok/hata')}})")
  echo "  restart sonrasi $r uye sayisi: $n"
done
