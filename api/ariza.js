import { arizaSaqlash } from "../db.js";

const MAX_BODY_BYTES = 16 * 1024;
const LIMITS = {
  fullName: 100,
  phone: 30,
  serviceType: 100,
  comment: 1000,
};

const ALLOWED_SERVICES = new Set([
  "Buxgalteriya hisobini yuritish",
  "Soliq hisobotlarini tayyorlash",
  "Kadrlar va ish haqi hisobi",
  "Boshqa / Maslahat kerak",
]);

function sendJson(res, statusCode, payload) {
  if (typeof res.status === "function" && typeof res.json === "function") {
    return res.status(statusCode).json(payload);
  }
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readRequestBody(req) {
  if (req.body && typeof req.body === "object") {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === "string") {
    return Promise.resolve().then(() => JSON.parse(req.body));
  }

  return new Promise((resolve, reject) => {
    let totalBytes = 0;
    const chunks = [];

    req.on("data", (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        const err = new Error("Payload too large");
        err.code = "PAYLOAD_TOO_LARGE";
        reject(err);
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
        const err = new Error("Invalid JSON");
        err.code = "INVALID_JSON";
        reject(err);
      }
    });

    req.on("error", reject);
  });
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, {
      ok: false,
      error: "Faqat POST so'rovi qo'llab-quvvatlanadi.",
    });
  }

  let data;
  try {
    data = await readRequestBody(req);
  } catch (err) {
    if (err && err.code === "PAYLOAD_TOO_LARGE") {
      return sendJson(res, 413, {
        ok: false,
        error: "Yuborilgan ma'lumot juda katta.",
      });
    }
    return sendJson(res, 400, {
      ok: false,
      error: "Noto'g'ri JSON format.",
    });
  }

  if (!data || typeof data !== "object") {
    return sendJson(res, 400, {
      ok: false,
      error: "Ma'lumotlar noto'g'ri yuborildi.",
    });
  }

  // Ko'rinmas tuzoq maydon (honeypot)
  const trapValue = typeof data.website === "string" ? data.website.trim() : "";
  if (trapValue.length > 0) {
    return sendJson(res, 200, { ok: true });
  }

  const rawName = typeof data.fullName === "string" ? data.fullName.trim() : "";
  const rawPhone = typeof data.phone === "string" ? data.phone.trim() : "";
  const rawService = typeof data.serviceType === "string" ? data.serviceType.trim() : "";
  const rawComment = typeof data.comment === "string" ? data.comment.trim() : "";

  if (rawName.length > LIMITS.fullName) {
    return sendJson(res, 400, {
      ok: false,
      error: `Ism ${LIMITS.fullName} belgidan oshmasligi kerak.`,
    });
  }

  if (rawPhone.length > LIMITS.phone) {
    return sendJson(res, 400, {
      ok: false,
      error: `Telefon raqami ${LIMITS.phone} belgidan oshmasligi kerak.`,
    });
  }

  if (rawService.length > LIMITS.serviceType) {
    return sendJson(res, 400, {
      ok: false,
      error: `Xizmat turi ${LIMITS.serviceType} belgidan oshmasligi kerak.`,
    });
  }

  if (rawComment.length > LIMITS.comment) {
    return sendJson(res, 400, {
      ok: false,
      error: `Izoh ${LIMITS.comment} belgidan oshmasligi kerak.`,
    });
  }

  const fullName = cleanText(rawName, LIMITS.fullName);
  const phone = cleanText(rawPhone, LIMITS.phone);
  const serviceType = cleanText(rawService, LIMITS.serviceType);
  const comment = cleanText(rawComment, LIMITS.comment);

  if (fullName.length < 2) {
    return sendJson(res, 400, {
      ok: false,
      error: "Iltimos, ismingizni to'g'ri kiriting (kamida 2 ta belgi).",
    });
  }

  const phoneDigits = phone.replace(/\D/g, "");
  const phoneAllowedChars = /^[+\d\s\-()]+$/.test(phone);
  if (!phoneAllowedChars || phoneDigits.length < 9 || phoneDigits.length > 15) {
    return sendJson(res, 400, {
      ok: false,
      error: "Iltimos, to'g'ri telefon raqamini kiriting.",
    });
  }

  if (!ALLOWED_SERVICES.has(serviceType)) {
    return sendJson(res, 400, {
      ok: false,
      error: "Iltimos, ro'yxatdan xizmat turini tanlang.",
    });
  }

  let arizaId;
  try {
    arizaId = arizaSaqlash({
      ism: fullName,
      telefon: phone,
      xizmat: serviceType,
      izoh: comment,
    });
  } catch (err) {
    console.error("Bazaga saqlashda xatolik:", err);
    return sendJson(res, 500, {
      ok: false,
      error: "Arizani saqlashda xatolik yuz berdi. Iltimos, keyinroq urinib ko'ring.",
    });
  }

  const botToken = process.env.BOT_TOKEN;
  const chatId = process.env.CHAT_ID;

  if (!botToken || !chatId) {
    console.error("BOT_TOKEN yoki CHAT_ID muhit o'zgaruvchilari topilmadi. Ariza #" + arizaId + " faqat bazaga saqlandi.");
    return sendJson(res, 200, { ok: true, id: arizaId });
  }

  const lines = [
    `Yangi ariza #${arizaId}`,
    "",
    `Ism: ${fullName}`,
    `Telefon: ${phone}`,
    `Xizmat: ${serviceType}`,
    `Izoh: ${comment || "Ko'rsatilmagan"}`,
  ];

  const telegramUrl = `https://api.telegram.org/bot${botToken}/sendMessage`;

  try {
    const tgResponse = await fetch(telegramUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: lines.join("\n"),
      }),
    });

    if (!tgResponse.ok) {
      console.error("Telegram API xatoligi:", tgResponse.status, "Ariza #" + arizaId + " bazada saqlandi.");
    }
  } catch (err) {
    console.error("Telegram ulanish xatoligi:", err.message, "Ariza #" + arizaId + " bazada saqlandi.");
  }

  return sendJson(res, 200, { ok: true, id: arizaId });
}
