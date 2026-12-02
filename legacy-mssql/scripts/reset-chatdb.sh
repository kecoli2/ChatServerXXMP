#!/usr/bin/env bash
set -euo pipefail
export MSYS_NO_PATH_CONV=1
cd "$(dirname "$0")/.."
PW=$(grep '^CHAT_DB_PASSWORD=' .env | cut -d= -f2-)
SQLCMD='S=/opt/mssql-tools18/bin/sqlcmd;'

SCHEMA="${SCHEMA:-ejabberd/sql/mssql.chat.sql}"
COLLATION="${COLLATION:-Latin1_General_100_CI_AS_SC_UTF8}"

docker compose stop ejabberd >/dev/null 2>&1 || true

printf "IF DB_ID(N'ChatDb') IS NOT NULL\nBEGIN\n  ALTER DATABASE ChatDb SET SINGLE_USER WITH ROLLBACK IMMEDIATE;\n  DROP DATABASE ChatDb;\nEND\nCREATE DATABASE ChatDb COLLATE $COLLATION;\nGO\nUSE ChatDb;\nCREATE USER chat_app FOR LOGIN chat_app;\nALTER ROLE db_owner ADD MEMBER chat_app;\nGO\n" > .reset.tmp.sql
docker cp .reset.tmp.sql SqlServer:/tmp/reset.sql
docker cp "$SCHEMA" SqlServer:/tmp/mssql.chat.sql
rm -f .reset.tmp.sql

docker exec SqlServer bash -c "$SQLCMD \$S -S localhost -U sa -P \"\$SA_PASSWORD\" -C -b -i /tmp/reset.sql" >/dev/null
docker exec -e CP="$PW" SqlServer bash -c "$SQLCMD \$S -S localhost -U chat_app -P \"\$CP\" -C -d ChatDb -b -i /tmp/mssql.chat.sql" >/dev/null
echo "ChatDb sifirlandi ve sema uygulandi."
