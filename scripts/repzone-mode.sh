#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
MODE="${1:?kullanim: repzone-mode.sh fake|real}"

node -e '
const fs = require("fs");
const mode = process.argv[1].toUpperCase();
const lines = fs.readFileSync(".env", "utf8").split(/\r?\n/);
const env = Object.fromEntries(lines.filter(l => l.includes("=")).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
const need = (k) => { if (!env[k]) { console.error(`.env icinde ${k} yok`); process.exit(1); } return env[k]; };
const next = {
  REPZONE_API_BASE_URL: need(`${mode}_REPZONE_API_BASE_URL`),
  DEV_REPZONE_SIGNING_KEY: need(`${mode}_REPZONE_SIGNING_KEY`),
  REPZONE_ISSUER: env[`${mode}_REPZONE_ISSUER`] || "http://localhost:5001",
  REPZONE_AUDIENCE: env[`${mode}_REPZONE_AUDIENCE`] || "http://localhost:5001",
  REPZONE_MODE: mode.toLowerCase(),
};
const out = lines.filter(l => l.length && !Object.keys(next).some(k => l.startsWith(k + "="))).concat(Object.entries(next).map(([k, v]) => `${k}=${v}`));
fs.writeFileSync(".env", out.join("\n") + "\n");
console.log("Repzone modu:", next.REPZONE_MODE, "->", next.REPZONE_API_BASE_URL);
' "$MODE"

docker compose up -d api >/dev/null
echo "API yeniden olusturuldu."
