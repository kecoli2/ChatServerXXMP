#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
MODE="$1"
PW=$(grep '^CHAT_DB_PASSWORD=' .env | cut -d= -f2-)
sed -i '/^CHAT_DB_HOST=/d' .env
case "$MODE" in
  ms)
    printf 'CHAT_DB_HOST="DRIVER={ODBC Driver 18 for SQL Server};SERVER=host.docker.internal,1433;DATABASE=ChatDb;UID=chat_app;PWD=%s;TrustServerCertificate=yes"\n' "$PW" >> .env
    sed -i 's#^sql_odbc_driver:.*#sql_odbc_driver: /opt/microsoft/msodbcsql18/lib64/libmsodbcsql-18.7.so.2.1#' ejabberd/conf/ejabberd.yml
    ;;
  freetds)
    echo 'CHAT_DB_HOST=host.docker.internal' >> .env
    sed -i 's#^sql_odbc_driver:.*#sql_odbc_driver: /usr/lib/libtdsodbc.so#' ejabberd/conf/ejabberd.yml
    ;;
  *) echo "usage: set-driver.sh ms|freetds"; exit 1 ;;
esac
