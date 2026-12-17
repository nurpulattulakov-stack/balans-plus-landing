import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import arizaHandler from "./api/ariza.js";
import {
  ALLOWED_HOLATLAR,
  arizaRoyxati,
  arizaHolatYangila,
  arizaOchir,
} from "./db.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(path.join(__dirname, ".env"));

const PORT = 3000;
const INDEX_PATH = path.join(__dirname, "index.html");
const ADMIN_PATH = path.join(__dirname, "admin.html");
const MAX_ADMIN_BODY_BYTES = 4 * 1024;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_ADMIN_BODY_BYTES) {
        reject(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

function safeEqualText(a, b) {
  const hashA = crypto.createHash("sha256").update(String(a)).digest();
  const hashB = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function requireAdminAuth(req, res) {
  const adminPassword = process.env.ADMIN_PAROL;
  if (!adminPassword) {
    sendJson(res, 503, {
      ok: false,
      error: "Serverda ADMIN_PAROL sozlanmagan (.env faylini tekshiring).",
    });
    return false;
  }

  const authHeader = req.headers.authorization || "";
  if (authHeader.startsWith("Basic ")) {
    const encoded = authHeader.slice(6).trim();
    const decoded = Buffer.from(encoded, "base64").toString("utf8");
    const colonIndex = decoded.indexOf(":");
    if (colonIndex !== -1) {
      const username = decoded.slice(0, colonIndex);
      const password = decoded.slice(colonIndex + 1);
      if (safeEqualText(username, "admin") && safeEqualText(password, adminPassword)) {
        return true;
      }
    }
  }

  res.writeHead(401, {
    "WWW-Authenticate": 'Basic realm="Balans Plus Admin", charset="UTF-8"',
    "Content-Type": "text/plain; charset=utf-8",
  });
  res.end("Kirish taqiqlangan. Login va parol kiriting.");
  return false;
}

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildCsv(rows) {
  const header = ["ID", "Ism", "Telefon", "Xizmat", "Izoh", "Holat", "Yaratilgan"];
  const lines = [header.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(
      [
        row.id,
        row.ism,
        row.telefon,
        row.xizmat,
        row.izoh,
        row.holat,
        row.yaratilgan,
      ]
        .map(escapeCsvCell)
        .join(",")
    );
  }
  // UTF-8 BOM Excel'da o'zbekcha harflar to'g'ri ochilishi uchun
  return "\uFEFF" + lines.join("\r\n");
}

function parsePositiveId(rawId) {
  if (!/^\d+$/.test(rawId)) return null;
  const num = Number(rawId);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = url.pathname;

  if (pathname === "/api/ariza") {
    try {
      await arizaHandler(req, res);
    } catch (err) {
      console.error("API xatoligi:", err);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: "Ichki server xatoligi." });
      }
    }
    return;
  }

  // Admin sahifasi va API yo'llari — faqat parol bilan
  if (pathname === "/admin" || pathname === "/admin/" || pathname.startsWith("/api/admin/")) {
    if (!requireAdminAuth(req, res)) return;

    if (req.method === "GET" && (pathname === "/admin" || pathname === "/admin/")) {
      try {
        const html = fs.readFileSync(ADMIN_PATH);
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": html.length,
          "Cache-Control": "no-store",
        });
        res.end(html);
      } catch (err) {
        console.error("admin.html o'qishda xatolik:", err);
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("admin.html topilmadi.");
      }
      return;
    }

    if (req.method === "GET" && pathname === "/api/admin/arizalar") {
      const qidiruv = url.searchParams.get("q") || "";
      const holat = url.searchParams.get("holat") || "";
      const data = arizaRoyxati({ qidiruv, holat });
      sendJson(res, 200, { ok: true, ...data });
      return;
    }

    if (req.method === "GET" && pathname === "/api/admin/csv") {
      const qidiruv = url.searchParams.get("q") || "";
      const holat = url.searchParams.get("holat") || "";
      const { arizalar } = arizaRoyxati({ qidiruv, holat });
      const csvContent = buildCsv(arizalar);
      const buf = Buffer.from(csvContent, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="arizalar.csv"',
        "Content-Length": buf.length,
        "Cache-Control": "no-store",
      });
      res.end(buf);
      return;
    }

    const statusMatch = pathname.match(/^\/api\/admin\/arizalar\/([^/]+)\/holat$/);
    if (req.method === "PATCH" && statusMatch) {
      const id = parsePositiveId(statusMatch[1]);
      if (!id) {
        sendJson(res, 400, { ok: false, error: "Noto'g'ri ariza ID." });
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        sendJson(res, 400, { ok: false, error: "Noto'g'ri JSON so'rov." });
        return;
      }

      const holat = typeof body.holat === "string" ? body.holat.trim() : "";
      if (!ALLOWED_HOLATLAR.has(holat)) {
        sendJson(res, 400, { ok: false, error: "Noto'g'ri holat qiymati." });
        return;
      }

      const updated = arizaHolatYangila(id, holat);
      if (!updated) {
        sendJson(res, 404, { ok: false, error: "Ariza topilmadi." });
        return;
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    const deleteMatch = pathname.match(/^\/api\/admin\/arizalar\/([^/]+)$/);
    if (req.method === "DELETE" && deleteMatch) {
      const id = parsePositiveId(deleteMatch[1]);
      if (!id) {
        sendJson(res, 400, { ok: false, error: "Noto'g'ri ariza ID." });
        return;
      }

      const deleted = arizaOchir(id);
      if (!deleted) {
        sendJson(res, 404, { ok: false, error: "Ariza topilmadi." });
        return;
      }

      sendJson(res, 200, { ok: true });
      return;
    }

    sendJson(res, 404, { ok: false, error: "Admin API yo'li topilmadi." });
    return;
  }

  if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    try {
      const html = fs.readFileSync(INDEX_PATH);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": html.length,
      });
      res.end(html);
    } catch (err) {
      console.error("index.html o'qishda xatolik:", err);
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("index.html topilmadi.");
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Sahifa topilmadi.");
});

server.listen(PORT, () => {
  console.log(`Server ishga tushdi: http://localhost:${PORT}`);
});
