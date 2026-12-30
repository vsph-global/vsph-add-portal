import { createHmac, createHash, randomBytes, scrypt as derive, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(derive);
// OWASP's scrypt N=2^15/r=8/p=3 profile; native Node crypto and per-password random salt.
const params = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const digestPattern = /^[0-9a-f]{64}$/;
export const randomToken = () => randomBytes(32).toString("hex");
export const sessionDigest = token => createHash("sha256").update(token).digest("hex");
export const keyed = (secret, domain, value) => createHmac("sha256", secret).update(domain + ":" + value).digest("hex");

export function validToken(value) {
  return typeof value === "string" && digestPattern.test(value);
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const digest = await scrypt(password, salt, 64, params);
  return `scrypt$${salt.toString("hex")}$${digest.toString("hex")}`;
}
export async function verifyPassword(password, stored) {
  const match = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/.exec(stored || "");
  if (!match) {
    // Unknown and unavailable accounts still do one equivalent KDF.
    await scrypt(password, Buffer.alloc(16), 64, params);
    return false;
  }
  const actual = await scrypt(password, Buffer.from(match[1], "hex"), 64, params);
  return timingSafeEqual(actual, Buffer.from(match[2], "hex"));
}
export const normalizeEmail = email => email.trim().toLowerCase();

export const validEmail = value => typeof value === "string" && value.length <= 254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export function cookie(req, name) {
  const entries = (req.headers.cookie || "").split(";").map(s => s.trim());
  const matches = entries.filter(s => s.startsWith(name + "="));
  return matches.length === 1 ? matches[0].substring(name.length + 1) : "";
}
export function csrfValue(secret, sessionToken) {
  const nonce = randomToken();
  return nonce + keyed(secret,"csrf",sessionToken + ":" + nonce);
}
export function validCsrf(secret, csrf, sessionToken) {
  if (typeof csrf !== "string" || !/^[0-9a-f]{128}$/.test(csrf)) return false;
  const expected = keyed(secret,"csrf",sessionToken + ":" + csrf.slice(0,64));
  return timingSafeEqual(Buffer.from(expected), Buffer.from(csrf.slice(64)));
}

export function sameToken(a,b) {
  return typeof a === "string" && typeof b === "string" && Buffer.byteLength(a) === Buffer.byteLength(b) &&
    timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
