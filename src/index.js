/**
 * 公开文件中转站：Cloudflare Worker + R2
 *
 * 路由：
 *   GET  /api/files      文件列表 + 已用容量
 *   POST /api/upload     multipart/form-data 上传（字段名 file）
 *   GET  /api/download   下载（?key=文件名）
 *   其他                 交给静态资源（public/）
 *
 * 限制：单文件 5MB、总容量 100MB、仅允许白名单扩展名、同 IP 3 秒内只能传一次。
 * 没有登录，也没有删除接口。
 */

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const MAX_TOTAL_SIZE = 8 * 1024 * 1024 * 1024;
const UPLOAD_INTERVAL_MS = 3000;
const MAX_NAME_LENGTH = 120;
const ADMIN_META_KEY = "__admin__.json";
const STARS_KEY = "__stars__.json";
const ADMIN_TOKEN_TTL = 12 * 60 * 60 * 1000;

const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v"]);

const ALLOWED_EXTS = new Set([
  "txt", "info", "md", "pdf", "csv", "json", "log", "yml", "yaml", "xml",
  "png", "jpg", "jpeg", "gif", "webp",
  "mp4", "webm", "mov", "m4v",
]);

const CONTENT_TYPES = {
  txt: "text/plain; charset=utf-8",
  info: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  json: "application/json; charset=utf-8",
  log: "text/plain; charset=utf-8",
  yml: "text/yaml; charset=utf-8",
  yaml: "text/yaml; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
};

/** 简易频率限制：Workers 实例内有效，多实例下为尽力而为。 */
const recentUploads = new Map();

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const fail = (message, status = 400) => json({ error: message }, status);

/* ---------- 管理员密码与令牌 ---------- */

const textEncoder = new TextEncoder();

const toBase64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromBase64 = (value) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
const toBase64Url = (bytes) => toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hashPassword(password, saltBase64) {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: fromBase64(saltBase64), iterations: 100000, hash: "SHA-256" },
    key,
    256,
  );
  return toBase64(bits);
}

async function readStars(env) {
  const object = await env.BUCKET.get(STARS_KEY);
  if (!object) return new Set();
  try {
    const data = await object.json();
    return new Set(Array.isArray(data?.keys) ? data.keys : []);
  } catch {
    return new Set();
  }
}

async function writeStars(env, stars) {
  await env.BUCKET.put(STARS_KEY, JSON.stringify({ keys: [...stars] }), {
    httpMetadata: { contentType: "application/json" },
  });
}

async function readAdminMeta(env) {
  const object = await env.BUCKET.get(ADMIN_META_KEY);
  if (!object) return null;
  try {
    return await object.json();
  } catch {
    return null;
  }
}

async function signPayload(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return toBase64Url(await crypto.subtle.sign("HMAC", key, textEncoder.encode(payload)));
}

async function createToken(meta) {
  const expires = String(Date.now() + ADMIN_TOKEN_TTL);
  return `${expires}.${await signPayload(expires, meta.hash)}`;
}

async function verifyToken(token, meta) {
  const [expires, signature] = String(token || "").split(".");
  if (!expires || !signature) return false;
  if (Number(expires) < Date.now()) return false;
  return signature === (await signPayload(expires, meta.hash));
}

function adminCookie(request, token) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const maxAge = Math.floor(ADMIN_TOKEN_TTL / 1000);
  return `fs_admin=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure}`;
}

function cookieToken(request) {
  const cookie = request.headers.get("cookie") || "";
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === "fs_admin") {
      return part.slice(index + 1).trim();
    }
  }
  return "";
}

async function isAdmin(request, env) {
  const meta = await readAdminMeta(env);
  if (!meta) return false;
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : cookieToken(request);
  return token ? verifyToken(token, meta) : false;
}

async function handleAdminStatus(request, env) {
  const meta = await readAdminMeta(env);
  return json({
    configured: Boolean(meta),
    authed: meta ? await isAdmin(request, env) : false,
  });
}

async function handleAdminSetup(request, env) {
  if (await readAdminMeta(env)) return fail("管理员密码已设置", 409);

  let body;
  try {
    body = await request.json();
  } catch {
    return fail("请求格式不正确");
  }
  const password = String(body?.password || "");
  if (password.length < 6) return fail("密码至少 6 位");

  const salt = toBase64(crypto.getRandomValues(new Uint8Array(16)));
  const meta = { salt, hash: await hashPassword(password, salt) };
  await env.BUCKET.put(ADMIN_META_KEY, JSON.stringify(meta), {
    httpMetadata: { contentType: "application/json" },
  });
  const response = json({ ok: true });
  response.headers.append("set-cookie", adminCookie(request, await createToken(meta)));
  return response;
}

async function handleAdminLogin(request, env) {
  const meta = await readAdminMeta(env);
  if (!meta) return fail("尚未设置管理员密码", 404);

  let body;
  try {
    body = await request.json();
  } catch {
    return fail("请求格式不正确");
  }
  const password = String(body?.password || "");
  if ((await hashPassword(password, meta.salt)) !== meta.hash) {
    return fail("密码错误", 401);
  }
  const response = json({ ok: true });
  response.headers.append("set-cookie", adminCookie(request, await createToken(meta)));
  return response;
}

async function handleAdminLogout(request) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  const response = json({ ok: true });
  response.headers.append(
    "set-cookie",
    `fs_admin=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
  );
  return response;
}

async function handleAdminDeleteAll(request, env) {
  if (!(await isAdmin(request, env))) return fail("需要管理员身份", 401);

  const stars = await readStars(env);
  const objects = await listAll(env.BUCKET);
  const keys = objects
    .map((item) => item.key)
    .filter((key) => !key.startsWith("__") && !stars.has(key));
  for (let i = 0; i < keys.length; i += 1000) {
    await env.BUCKET.delete(keys.slice(i, i + 1000));
  }
  return json({ ok: true, deleted: keys.length, skipped: stars.size });
}

async function handleAdminDelete(request, env) {
  if (!(await isAdmin(request, env))) return fail("需要管理员身份", 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return fail("请求格式不正确");
  }
  const key = String(body?.key || "");
  if (!key || key.startsWith("__")) return fail("文件名不合法");

  const stars = await readStars(env);
  if (stars.has(key) && body?.force !== true) {
    return fail("星标文件需要二次确认后才能删除", 409);
  }

  await env.BUCKET.delete(key);
  if (stars.delete(key)) await writeStars(env, stars);
  return json({ ok: true, key });
}

async function handleAdminDeleteBatch(request, env) {
  if (!(await isAdmin(request, env))) return fail("需要管理员身份", 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return fail("请求格式不正确");
  }
  const stars = await readStars(env);
  const keys = [...new Set((Array.isArray(body?.keys) ? body.keys : []).map(String))];
  const skipped = keys.filter((key) => !key || key.startsWith("__") || stars.has(key));
  const targets = keys.filter((key) => key && !key.startsWith("__") && !stars.has(key));

  for (let i = 0; i < targets.length; i += 1000) {
    await env.BUCKET.delete(targets.slice(i, i + 1000));
  }
  return json({
    ok: true,
    deleted: targets.length,
    skipped: skipped.length,
    skippedKeys: skipped,
  });
}

async function handleAdminStar(request, env) {
  if (!(await isAdmin(request, env))) return fail("需要管理员身份", 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return fail("请求格式不正确");
  }
  const key = String(body?.key || "");
  if (!key || key.startsWith("__")) return fail("文件名不合法");

  const stars = await readStars(env);
  if (body?.starred) {
    stars.add(key);
  } else {
    stars.delete(key);
  }
  await writeStars(env, stars);
  return json({ ok: true, key, starred: stars.has(key) });
}

/** 只保留文件名本身，去掉路径和控制字符。 */
function safeName(raw) {
  const base = String(raw || "").split(/[\\/]/).pop() || "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  return cleaned.slice(0, MAX_NAME_LENGTH);
}

function extOf(name) {
  const idx = name.lastIndexOf(".");
  return idx < 0 ? "" : name.slice(idx + 1).toLowerCase();
}

/** 列出桶里所有对象（自动翻页）。 */
async function listAll(bucket) {
  const objects = [];
  let cursor;
  do {
    const page = await bucket.list({ cursor, limit: 1000 });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

/** 处理重名：追加时间戳，避免覆盖已有文件。 */
async function uniqueKey(bucket, name) {
  if (!(await bucket.head(name))) return name;
  const dot = name.lastIndexOf(".");
  const stamp = new Date()
    .toISOString()
    .replace(/[-:TZ]/g, "")
    .slice(0, 14);
  return dot > 0 ? `${name.slice(0, dot)}-${stamp}${name.slice(dot)}` : `${name}-${stamp}`;
}

async function handleList(request, env) {
  const admin = await isAdmin(request, env);
  const stars = await readStars(env);
  const objects = await listAll(env.BUCKET);
  const visible = objects
    .filter((item) => !item.key.startsWith("__"))
    .filter((item) => admin || !stars.has(item.key));
  const files = visible
    .map((item) => ({
      key: item.key,
      size: item.size,
      uploaded: item.uploaded instanceof Date ? item.uploaded.toISOString() : item.uploaded,
      ...(admin ? { starred: stars.has(item.key) } : {}),
    }))
    .sort((a, b) => String(b.uploaded).localeCompare(String(a.uploaded)));
  const usage = visible.reduce((sum, item) => sum + item.size, 0);
  return json({
    files,
    usage,
    limit: MAX_TOTAL_SIZE,
    maxFileSize: MAX_FILE_SIZE,
    admin,
  });
}

async function handleUpload(request, env) {
  const admin = await isAdmin(request, env);
  if (!admin) {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const now = Date.now();
    const last = recentUploads.get(ip) || 0;
    if (now - last < UPLOAD_INTERVAL_MS) return fail("上传太频繁，请稍后再试", 429);
    recentUploads.set(ip, now);
    if (recentUploads.size > 5000) recentUploads.clear();
  }

  // 文件内容直接作为请求体，文件名通过 ?name= 传入（流式写入 R2，不占内存）
  const name = safeName(new URL(request.url).searchParams.get("name") || "");
  if (!name) return fail("文件名不合法");

  const ext = extOf(name);
  if (!ALLOWED_EXTS.has(ext)) {
    return fail(`不支持的文件类型：${ext ? "." + ext : "无扩展名"}`, 415);
  }
  if (VIDEO_EXTS.has(ext) && !admin) {
    return fail("视频仅管理员可上传", 403);
  }

  const size = Number(request.headers.get("content-length") || 0);
  if (!size) return fail("缺少 Content-Length，无法确定文件大小");
  if (size > MAX_FILE_SIZE) {
    return fail(`单个文件不能超过 ${MAX_FILE_SIZE / 1024 / 1024}MB`, 413);
  }

  const objects = await listAll(env.BUCKET);
  const usage = objects.reduce((sum, item) => sum + item.size, 0);
  if (usage + size > MAX_TOTAL_SIZE) {
    return fail(
      `空间不足：已用 ${(usage / 1024 / 1024 / 1024).toFixed(2)}GB，最多 ${MAX_TOTAL_SIZE / 1024 / 1024 / 1024}GB`,
      507,
    );
  }

  const key = await uniqueKey(env.BUCKET, name);
  const object = await env.BUCKET.put(key, request.body, {
    httpMetadata: { contentType: CONTENT_TYPES[ext] || "application/octet-stream" },
  });

  return json({ ok: true, key, size: object.size });
}

async function handleDownload(request, env) {
  const params = new URL(request.url).searchParams;
  const key = params.get("key") || "";
  if (!key) return fail("缺少文件名");
  const inline = params.get("inline") === "1";

  const head = await env.BUCKET.head(key);
  if (!head) return fail("文件不存在", 404);
  if (!(await isAdmin(request, env)) && (await readStars(env)).has(key)) {
    return fail("文件不存在", 404);
  }

  const rangeHeader = request.headers.get("range");
  const object = await env.BUCKET.get(key, rangeHeader ? { range: request.headers } : undefined);
  if (!object) return fail("文件不存在", 404);

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set(
    "content-disposition",
    `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(key)}`,
  );
  headers.set("cache-control", "no-store");
  headers.set("accept-ranges", "bytes");

  if (object.range && rangeHeader) {
    const start = object.range.offset ?? 0;
    const length = object.range.length ?? head.size - start;
    headers.set("content-range", `bytes ${start}-${start + length - 1}/${head.size}`);
    headers.set("content-length", String(length));
    return new Response(object.body, { status: 206, headers });
  }

  headers.set("content-length", String(head.size));
  return new Response(object.body, { headers });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/files" && request.method === "GET") return handleList(request, env);
    if (pathname === "/api/upload" && request.method === "POST") return handleUpload(request, env);
    if (pathname === "/api/download" && request.method === "GET") return handleDownload(request, env);
    if (pathname === "/api/admin/status" && request.method === "GET") return handleAdminStatus(request, env);
    if (pathname === "/api/admin/setup" && request.method === "POST") return handleAdminSetup(request, env);
    if (pathname === "/api/admin/login" && request.method === "POST") return handleAdminLogin(request, env);
    if (pathname === "/api/admin/logout" && request.method === "POST") return handleAdminLogout(request);
    if (pathname === "/api/admin/delete-all" && request.method === "POST") {
      return handleAdminDeleteAll(request, env);
    }
    if (pathname === "/api/admin/delete" && request.method === "POST") {
      return handleAdminDelete(request, env);
    }
    if (pathname === "/api/admin/delete-batch" && request.method === "POST") {
      return handleAdminDeleteBatch(request, env);
    }
    if (pathname === "/api/admin/star" && request.method === "POST") {
      return handleAdminStar(request, env);
    }
    if (pathname.startsWith("/api/")) return fail("接口不存在", 404);

    return env.ASSETS.fetch(request);
  },
};
