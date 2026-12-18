import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { rooms } from "./rooms.js";

const data = new URL("./.data/", import.meta.url);
await mkdir(data, { recursive: true });
const database = new DatabaseSync(new URL("rooms.sqlite", data));
database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
database.exec(await readFile(new URL("./drizzle/0000_rooms.sql", import.meta.url), "utf8"));
const db = {
  prepare(sql) {
    const statement = database.prepare(sql);
    return { bind: (...args) => ({
      first: () => statement.get(...args),
      all: () => ({ results: statement.all(...args) }),
      run: () => ({ meta: statement.run(...args) }),
    }) };
  },
};

const files = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/style.css", ["style.css", "text/css; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/rules.js", ["rules.js", "text/javascript; charset=utf-8"]],
  ["/api-origin.js", ["api-origin.js", "text/javascript; charset=utf-8"]],
]);
const port = Number(process.env.PORT || process.env.OMOK_PORT || 4173);
const host = process.env.OMOK_HOST || "0.0.0.0";
const webOrigins = new Set((process.env.OMOK_WEB_ORIGIN || "").split(",").map((origin) => origin.trim()).filter(Boolean));
const server = createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, "http://localhost");
    let response;
    if (url.pathname === "/health") {
      response = new Response("ok");
    } else if (url.pathname.startsWith("/api/rooms")) {
      const method = incoming.method;
      const allowedOrigin = webOrigins.has(incoming.headers.origin);
      if (webOrigins.size) {
        outgoing.setHeader("Vary", "Origin");
        if (allowedOrigin) {
          outgoing.setHeader("Access-Control-Allow-Origin", incoming.headers.origin);
          outgoing.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
          outgoing.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Omok-Player");
          outgoing.setHeader("Access-Control-Max-Age", "3600");
        }
      }
      if (method === "OPTIONS") {
        outgoing.writeHead(allowedOrigin ? 204 : 403).end();
        return;
      }
      const chunks = [];
      let length = 0;
      for await (const chunk of incoming) {
        length += chunk.length;
        if (length > 2048) {
          outgoing.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      response = await rooms(new Request(url, {
        method, headers: incoming.headers,
        body: length && !["GET", "HEAD"].includes(method) ? Buffer.concat(chunks) : undefined,
      }), db);
    } else if (!webOrigins.size && files.has(url.pathname) && ["GET", "HEAD"].includes(incoming.method)) {
      const [name, type] = files.get(url.pathname);
      response = new Response(await readFile(new URL("./docs/" + name, import.meta.url)), {
        headers: { "Content-Type": type, "Cache-Control": "no-cache" },
      });
    } else {
      response = new Response("페이지를 찾을 수 없어요.", { status: 404 });
    }
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(incoming.method === "HEAD" ? undefined : Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    if (!outgoing.headersSent) outgoing.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    outgoing.end(JSON.stringify({ error: "대국 서버에서 오류가 발생했어요." }));
  }
});

server.listen(port, host, () => {
  console.log("Local: http://127.0.0.1:" + port);
  if (host === "0.0.0.0") {
    for (const interfaces of Object.values(networkInterfaces())) {
      for (const entry of interfaces) {
        if (entry.family === "IPv4" && !entry.internal) console.log("LAN:   http://" + entry.address + ":" + port);
      }
    }
  }
});

