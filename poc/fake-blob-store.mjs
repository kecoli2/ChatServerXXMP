import http from "node:http";

const PORT = Number(process.env.PORT ?? 18096);
const containers = new Set(["files", "images", "image-raw"]);
const blobs = new Set();
const requests = [];

const reply = (res, status, headers = {}, body = "") => {
  res.writeHead(status, { "x-ms-request-id": "fake", "x-ms-version": "2025-01-05", date: new Date().toUTCString(), ...headers });
  res.end(body);
};
const missing = (req, res, code) => reply(res, 404, { "x-ms-error-code": code, "content-type": "application/xml" },
  req.method === "HEAD" ? "" : `<?xml version="1.0" encoding="utf-8"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`);

http.createServer((req, res) => {
  let raw = "";
  req.on("data", d => raw += d);
  req.on("end", () => {
    const url = new URL(req.url, "http://fake");
    if (url.pathname === "/__state") return reply(res, 200, { "content-type": "application/json" }, JSON.stringify({ blobs: [...blobs], requests }));
    if (url.pathname === "/__seed") {
      blobs.clear(); requests.length = 0;
      for (const b of JSON.parse(raw)) blobs.add(b);
      return reply(res, 200);
    }
    const parts = url.pathname.split("/").slice(1);
    if (parts[0] === "devaccount") parts.shift();
    const [container, ...rest] = parts;
    const name = decodeURIComponent(rest.join("/"));
    requests.push(`${req.method} ${container}/${name}`);
    if (!containers.has(container)) return missing(req, res, "ContainerNotFound");
    const ok = { etag: '"1"', "last-modified": new Date().toUTCString() };
    if (!name) return reply(res, 200, ok);
    const key = `${container}/${name}`;
    if (!blobs.has(key)) return missing(req, res, "BlobNotFound");
    if (req.method === "DELETE") { blobs.delete(key); return reply(res, 202); }
    return reply(res, 200, { ...ok, "content-length": "1", "x-ms-blob-type": "BlockBlob" });
  });
}).listen(PORT, () => console.log(`sahte blob deposu :${PORT}`));
