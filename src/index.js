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

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const MAX_TOTAL_SIZE = 100 * 1024 * 1024;
const UPLOAD_INTERVAL_MS = 3000;
const MAX_NAME_LENGTH = 120;

const ALLOWED_EXTS = new Set([
  "txt", "info", "md", "pdf", "csv", "json", "log", "yml", "yaml", "xml",
  "png", "jpg", "jpeg", "gif", "webp",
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

async function handleList(env) {
  const objects = await listAll(env.BUCKET);
  const files = objects
    .map((item) => ({
      key: item.key,
      size: item.size,
      uploaded: item.uploaded instanceof Date ? item.uploaded.toISOString() : item.uploaded,
    }))
    .sort((a, b) => String(b.uploaded).localeCompare(String(a.uploaded)));
  const usage = objects.reduce((sum, item) => sum + item.size, 0);
  return json({ files, usage, limit: MAX_TOTAL_SIZE, maxFileSize: MAX_FILE_SIZE });
}

async function handleUpload(request, env) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const last = recentUploads.get(ip) || 0;
  if (now - last < UPLOAD_INTERVAL_MS) return fail("上传太频繁，请稍后再试", 429);
  recentUploads.set(ip, now);
  if (recentUploads.size > 5000) recentUploads.clear();

  let form;
  try {
    form = await request.formData();
  } catch {
    return fail("请求格式不正确，请使用 multipart/form-data 上传");
  }

  const file = form.get("file");
  if (!file || typeof file === "string") return fail("没有收到文件");

  const name = safeName(file.name);
  if (!name) return fail("文件名不合法");

  const ext = extOf(name);
  if (!ALLOWED_EXTS.has(ext)) {
    return fail(`不支持的文件类型：${ext ? "." + ext : "无扩展名"}`, 415);
  }
  if (file.size <= 0) return fail("文件内容为空");
  if (file.size > MAX_FILE_SIZE) {
    return fail(`单个文件不能超过 ${MAX_FILE_SIZE / 1024 / 1024}MB`, 413);
  }

  const objects = await listAll(env.BUCKET);
  const usage = objects.reduce((sum, item) => sum + item.size, 0);
  if (usage + file.size > MAX_TOTAL_SIZE) {
    return fail(`空间不足：已用 ${(usage / 1024 / 1024).toFixed(1)}MB，最多 ${MAX_TOTAL_SIZE / 1024 / 1024}MB`, 507);
  }

  const key = await uniqueKey(env.BUCKET, name);
  await env.BUCKET.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType: CONTENT_TYPES[ext] || "application/octet-stream" },
  });

  return json({ ok: true, key, size: file.size });
}

async function handleDownload(request, env) {
  const key = new URL(request.url).searchParams.get("key") || "";
  if (!key) return fail("缺少文件名");

  const object = await env.BUCKET.get(key);
  if (!object) return fail("文件不存在", 404);

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(key)}`);
  headers.set("cache-control", "no-store");
  return new Response(object.body, { headers });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === "/api/files" && request.method === "GET") return handleList(env);
    if (pathname === "/api/upload" && request.method === "POST") return handleUpload(request, env);
    if (pathname === "/api/download" && request.method === "GET") return handleDownload(request, env);
    if (pathname.startsWith("/api/")) return fail("接口不存在", 404);

    return env.ASSETS.fetch(request);
  },
};
