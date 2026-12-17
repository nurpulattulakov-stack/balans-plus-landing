import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DB_PATH = path.join(__dirname, "arizalar.db");

const db = new DatabaseSync(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS arizalar (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ism TEXT NOT NULL,
    telefon TEXT NOT NULL,
    xizmat TEXT NOT NULL,
    izoh TEXT NOT NULL DEFAULT '',
    holat TEXT NOT NULL DEFAULT 'yangi',
    yaratilgan TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  )
`);

export const ALLOWED_HOLATLAR = new Set(["yangi", "jarayonda", "mijoz", "rad"]);

const insertArizaStmt = db.prepare(
  "INSERT INTO arizalar (ism, telefon, xizmat, izoh) VALUES (?, ?, ?, ?)"
);

const countByHolatStmt = db.prepare(
  "SELECT holat, COUNT(*) AS soni FROM arizalar GROUP BY holat"
);

const updateHolatStmt = db.prepare(
  "UPDATE arizalar SET holat = ? WHERE id = ?"
);

const deleteArizaStmt = db.prepare(
  "DELETE FROM arizalar WHERE id = ?"
);

/**
 * Yangi arizani SQLite bazasiga saqlaydi va uning ID raqamini qaytaradi.
 */
export function arizaSaqlash({ ism, telefon, xizmat, izoh = "" }) {
  const result = insertArizaStmt.run(ism, telefon, xizmat, izoh);
  return Number(result.lastInsertRowid);
}

/**
 * Arizalar ro'yxatini (yangilari tepada) va holatlar bo'yicha sonlarni qaytaradi.
 */
export function arizaRoyxati({ qidiruv = "", holat = "" } = {}) {
  const whereClauses = [];
  const params = [];

  const cleanHolat = typeof holat === "string" ? holat.trim() : "";
  if (ALLOWED_HOLATLAR.has(cleanHolat)) {
    whereClauses.push("holat = ?");
    params.push(cleanHolat);
  }

  const cleanQuery = typeof qidiruv === "string" ? qidiruv.trim() : "";
  if (cleanQuery.length > 0) {
    const likePattern = `%${cleanQuery}%`;
    whereClauses.push("(ism LIKE ? OR telefon LIKE ? OR xizmat LIKE ? OR izoh LIKE ?)");
    params.push(likePattern, likePattern, likePattern, likePattern);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const listSql = `SELECT id, ism, telefon, xizmat, izoh, holat, yaratilgan FROM arizalar ${whereSql} ORDER BY id DESC`;
  const arizalar = db.prepare(listSql).all(...params);

  const sonlar = {
    jami: 0,
    yangi: 0,
    jarayonda: 0,
    mijoz: 0,
    rad: 0,
  };

  for (const row of countByHolatStmt.all()) {
    const count = Number(row.soni) || 0;
    sonlar.jami += count;
    if (Object.prototype.hasOwnProperty.call(sonlar, row.holat)) {
      sonlar[row.holat] = count;
    }
  }

  return { arizalar, sonlar };
}

/**
 * Ariza holatini yangilaydi. Topilmasa false qaytaradi.
 */
export function arizaHolatYangila(id, holat) {
  if (!ALLOWED_HOLATLAR.has(holat)) {
    throw new Error("Noto'g'ri holat qiymati.");
  }
  const result = updateHolatStmt.run(holat, id);
  return result.changes > 0;
}

/**
 * Arizani ID bo'yicha o'chiradi. Topilmasa false qaytaradi.
 */
export function arizaOchir(id) {
  const result = deleteArizaStmt.run(id);
  return result.changes > 0;
}

export default db;
