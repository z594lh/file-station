/**
 * 根据环境变量生成 wrangler.toml（该文件被 git 忽略，避免域名等私有信息入库）。
 *
 * 读取顺序：进程环境变量 > 项目根目录的 .env
 * 可用变量：
 *   WORKER_NAME     Worker 名称，默认 file-station
 *   BUCKET_NAME     R2 桶名，默认 file-station
 *   CUSTOM_DOMAIN   自定义域名，例如 pan.example.com
 *   ALLOW_NO_DOMAIN 设为 1 时允许不配置域名（仅本地调试用）
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envFile = resolve(root, ".env");

function readEnvFile() {
  if (!existsSync(envFile)) return {};
  const env = {};
  for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match || line.trim().startsWith("#")) continue;
    env[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return env;
}

const env = { ...readEnvFile(), ...process.env };
const workerName = env.WORKER_NAME || "file-station";
const bucketName = env.BUCKET_NAME || "file-station";
const customDomain = (env.CUSTOM_DOMAIN || "").trim();
const allowNoDomain = env.ALLOW_NO_DOMAIN === "1";

if (!customDomain && !allowNoDomain) {
  console.error(
    "缺少 CUSTOM_DOMAIN：请在 .env 或构建环境变量里设置域名；" +
      "确实不需要域名时设置 ALLOW_NO_DOMAIN=1。",
  );
  process.exit(1);
}

const lines = [
  `name = "${workerName}"`,
  'main = "src/index.js"',
  'compatibility_date = "2025-06-01"',
  "",
];

if (customDomain) {
  lines.push(
    "# 自定义域名（由环境变量 CUSTOM_DOMAIN 生成）",
    "routes = [",
    `  { pattern = "${customDomain}", custom_domain = true },`,
    "]",
    "",
  );
}

lines.push(
  "[assets]",
  'directory = "./public"',
  'binding = "ASSETS"',
  "",
  "[[r2_buckets]]",
  'binding = "BUCKET"',
  `bucket_name = "${bucketName}"`,
  "",
);

writeFileSync(resolve(root, "wrangler.toml"), lines.join("\n"));
console.log(
  `已生成 wrangler.toml（worker=${workerName}, bucket=${bucketName}, domain=${customDomain || "未设置"}）`,
);
