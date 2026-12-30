import { readFileSync } from "node:fs";
import { isIP } from "node:net";

const required = (env, key) => {
  if (!env[key]) throw new Error(`Configure ${key} for the separate portal service.`);
  return env[key];
};
export const localOrigins = new Set([
  "http://localhost:5173", "http://127.0.0.1:5173",
  "http://localhost:8000", "http://127.0.0.1:8000"
]);

export function mode(env) {
  const value = env.PORTAL_MODE || "production";
  if (!["local", "production"].includes(value)) throw new Error("Invalid PORTAL_MODE.");
  return value;
}

export function databaseConfig(env = process.env) {
  const local = mode(env) === "local";
  let url;
  try { url = new URL(required(env, "PORTAL_DATABASE_URL")); }
  catch { throw new Error("Set a valid PORTAL_DATABASE_URL for the separate portal DB."); }
  const name = decodeURIComponent(url.pathname.substring(1));
  if (url.protocol !== "mysql:" || !/^vsph_portal_[a-z0-9_]+$/.test(name) ||
      !url.hostname || !url.username || !url.password || url.hash)
    throw new Error("Use a dedicated vsph_portal_* MySQL-compatible database and account.");
  if (local && (!["localhost", "127.0.0.1"].includes(url.hostname) || url.search))
    throw new Error("Local DB must use loopback, no connection overrides.");
  let ssl;
  if (!local) {
    const ca = required(env, "PORTAL_DB_CA");
    if (url.searchParams.get("sslaccept") !== "strict" || url.searchParams.get("sslcert") !== ca ||
        [...url.searchParams.keys()].sort().join(",") !== "sslaccept,sslcert")
      throw new Error("Production DB URL requires strict certificate verification and matching sslcert.");
    ssl = { ca: readFileSync(ca, "utf8"), rejectUnauthorized: true };
  }
  return {
    url: url.toString(),
    options: {
      host: url.hostname, port: Number(url.port || 3306), database: name,
      user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
      connectionLimit: 10, connectTimeout: 5000, acquireTimeout: 8000,
      ...(ssl ? { ssl } : {})
    }
  };
}

export function serverConfig(env = process.env) {
  const local = mode(env) === "local";
  const secret = required(env, "PORTAL_SECRET_KEY");
  if (secret.length < 50 || new Set(secret).size < 10)
    throw new Error("PORTAL_SECRET_KEY must be a private random secret of at least 50 characters.");
  const port = Number(env.PORTAL_PORT || 8000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORTAL_PORT.");
  let origins = localOrigins, hosts = new Set(["localhost:5173","127.0.0.1:5173","localhost:8000","127.0.0.1:8000"]);
  let proxy;
  if (!local) {
    let origin;
    try { origin = new URL(required(env, "PORTAL_PUBLIC_ORIGIN")); }
    catch { throw new Error("Set the exact HTTPS PORTAL_PUBLIC_ORIGIN."); }
    if (origin.protocol !== "https:" || origin.origin !== env.PORTAL_PUBLIC_ORIGIN || origin.username || origin.password)
      throw new Error("Set the exact HTTPS PORTAL_PUBLIC_ORIGIN.");
    proxy = required(env, "PORTAL_TRUST_PROXY_IP");
    if (!isIP(proxy)) throw new Error("PORTAL_TRUST_PROXY_IP must name one trusted TLS-terminating proxy IP.");
    origins = new Set([origin.origin]);
    hosts = new Set([origin.host]);
  } else {
    hosts = new Set([...hosts, `localhost:${port}`, `127.0.0.1:${port}`]);
    origins = new Set([...origins, `http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  }
  return {
    local, secret, port, origins, hosts, proxy,
    sessionName: (local ? "local-" : "__Secure-") + "vsph-portal-session",
    csrfName: (local ? "local-" : "__Secure-") + "vsph-portal-csrf",
    ipLimit: 60, identifierLimit: 10
  };
}
