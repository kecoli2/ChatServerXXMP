export async function requireFakeRepzone(api) {
  let cfg;
  try {
    cfg = await (await fetch(`${api}/dev/config`)).json();
  } catch {
    return;
  }
  const url = String(cfg.repzoneApiBaseUrl ?? "");
  if (url && !url.includes(":18095")) {
    console.error(`Bu test sahte Repzone API'siyle calismali (su an: ${url}).\nCalistir: bash scripts/repzone-mode.sh fake`);
    process.exit(2);
  }
}
