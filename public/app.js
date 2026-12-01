const MAX_FILE_SIZE = 50 * 1024 * 1024;
const TOTAL_LIMIT = 8 * 1024 * 1024 * 1024;

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const fileList = document.getElementById("file-list");
const fileCount = document.getElementById("file-count");
const usageFill = document.getElementById("usage-fill");
const usageText = document.getElementById("usage-text");
const uploadStatus = document.getElementById("upload-status");
const toast = document.getElementById("toast");

let toastTimer = null;

function showToast(text, type = "ok") {
  toast.textContent = text;
  toast.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.className = "toast";
  }, 2600);
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleString("zh-CN", { hour12: false });
}

function extOf(name) {
  const idx = name.lastIndexOf(".");
  return idx < 0 ? "file" : name.slice(idx + 1).toUpperCase().slice(0, 4);
}

function renderUsage(usage) {
  const percent = Math.min(100, (usage / TOTAL_LIMIT) * 100);
  usageFill.style.width = `${percent}%`;
  usageFill.classList.toggle("warn", percent > 85);
  usageText.textContent = `已用 ${formatSize(usage)} / ${formatSize(TOTAL_LIMIT)}`;
}

function renderFiles(files) {
  fileCount.textContent = files.length ? `（${files.length}）` : "";
  fileList.textContent = "";

  if (!files.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "还没有文件，拖一个上来吧";
    fileList.appendChild(empty);
    return;
  }

  for (const file of files) {
    const item = document.createElement("li");

    const nameWrap = document.createElement("div");
    nameWrap.className = "file-name";
    const icon = document.createElement("span");
    icon.className = "file-icon";
    icon.textContent = extOf(file.key);
    const link = document.createElement("a");
    link.href = `/api/download?key=${encodeURIComponent(file.key)}`;
    link.textContent = file.key;
    link.title = file.key;
    link.setAttribute("download", file.key);
    nameWrap.append(icon, link);

    const size = document.createElement("div");
    size.className = "file-size";
    size.textContent = formatSize(file.size);

    const time = document.createElement("div");
    time.className = "file-time";
    time.textContent = formatTime(file.uploaded);

    item.append(nameWrap, size, time);
    fileList.appendChild(item);
  }
}

async function loadFiles() {
  try {
    const response = await fetch("/api/files", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    renderFiles(data.files || []);
    renderUsage(data.usage || 0);
  } catch (error) {
    fileList.textContent = "";
    const item = document.createElement("li");
    item.className = "error";
    item.textContent = "列表加载失败，请点右上角刷新重试";
    fileList.appendChild(item);
    showToast("列表加载失败", "error");
  }
}

async function uploadFile(file) {
  const response = await fetch(`/api/upload?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "content-type": file.type || "application/octet-stream" },
    body: file,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `上传失败（${response.status}）`);
  return data;
}

async function uploadFiles(fileListValue) {
  const files = Array.from(fileListValue || []);
  if (!files.length) return;

  dropzone.classList.add("busy");
  let success = 0;
  let failed = 0;

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    uploadStatus.textContent = `正在上传 ${i + 1}/${files.length}：${file.name}`;
    try {
      if (file.size > MAX_FILE_SIZE) throw new Error("单个文件不能超过 50MB");
      await uploadFile(file);
      success += 1;
    } catch (error) {
      failed += 1;
      showToast(`${file.name}：${error.message}`, "error");
    }
  }

  dropzone.classList.remove("busy");
  fileInput.value = "";
  uploadStatus.textContent =
    "单文件 ≤ 50MB · 支持 txt / info / md / pdf / csv / json / 图片 / 小视频 · 总量 ≤ 8GB";
  await loadFiles();

  if (success && !failed) showToast(`上传成功：${success} 个文件`, "ok");
  if (success && failed) showToast(`成功 ${success} 个，失败 ${failed} 个`, "error");
}

/* 点击 / 键盘选择文件 */
dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener("change", () => uploadFiles(fileInput.files));

/* 拖拽上传 */
["dragenter", "dragover"].forEach((type) => {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.classList.add("dragover");
  });
});
["dragleave", "drop"].forEach((type) => {
  dropzone.addEventListener(type, (event) => {
    event.preventDefault();
    dropzone.classList.remove("dragover");
  });
});
dropzone.addEventListener("drop", (event) => {
  uploadFiles(event.dataTransfer?.files);
});

/* 防止把文件拖到页面其他区域时浏览器直接打开 */
window.addEventListener("dragover", (event) => event.preventDefault());
window.addEventListener("drop", (event) => event.preventDefault());

document.getElementById("refresh-btn").addEventListener("click", loadFiles);

loadFiles();
