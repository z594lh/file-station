const MAX_FILE_SIZE = 50 * 1024 * 1024;
const TOTAL_LIMIT = 8 * 1024 * 1024 * 1024;
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v"]);
let adminAuthed = false;
let adminConfigured = false;

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const fileList = document.getElementById("file-list");
const fileCount = document.getElementById("file-count");
const usageFill = document.getElementById("usage-fill");
const usageText = document.getElementById("usage-text");
const uploadStatus = document.getElementById("upload-status");
const toast = document.getElementById("toast");
const pager = document.getElementById("pager");
const pageInfo = document.getElementById("page-info");
const prevPageBtn = document.getElementById("prev-page");
const nextPageBtn = document.getElementById("next-page");
const previewDialog = document.getElementById("preview-dialog");
const previewTitle = document.getElementById("preview-title");
const previewBody = document.getElementById("preview-body");
const adminToolbar = document.getElementById("admin-toolbar");
const selectAllCheck = document.getElementById("select-all");
const dateFromInput = document.getElementById("date-from");
const dateToInput = document.getElementById("date-to");
const clearFilterBtn = document.getElementById("clear-filter");
const batchDeleteBtn = document.getElementById("batch-delete");

const PAGE_SIZE = 10;
const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const TEXT_EXTS = new Set(["txt", "info", "md", "csv", "json", "log", "yml", "yaml", "xml"]);

function downloadUrl(key, inline = false) {
  const params = new URLSearchParams({ key });
  if (inline) params.set("inline", "1");
  return `/api/download?${params.toString()}`;
}

let allFiles = [];
let currentPage = 1;
let selected = new Set();
let filterFrom = "";
let filterTo = "";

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

function isVideo(name) {
  const idx = name.lastIndexOf(".");
  return idx >= 0 && VIDEO_EXTS.has(name.slice(idx + 1).toLowerCase());
}

function renderUsage(usage) {
  const percent = Math.min(100, (usage / TOTAL_LIMIT) * 100);
  usageFill.style.width = `${percent}%`;
  usageFill.classList.toggle("warn", percent > 85);
  usageText.textContent = `已用 ${formatSize(usage)} / ${formatSize(TOTAL_LIMIT)}`;
}

function fileExt(name) {
  const idx = name.lastIndexOf(".");
  return idx < 0 ? "" : name.slice(idx + 1).toLowerCase();
}

function canPreview(name) {
  const ext = fileExt(name);
  return IMAGE_EXTS.has(ext) || TEXT_EXTS.has(ext) || ext === "pdf" || VIDEO_EXTS.has(ext);
}

function visibleFiles() {
  const from = filterFrom ? new Date(`${filterFrom}T00:00:00`).getTime() : null;
  const to = filterTo ? new Date(`${filterTo}T23:59:59.999`).getTime() : null;
  return allFiles.filter((file) => {
    const time = new Date(file.uploaded).getTime();
    if (from !== null && time < from) return false;
    if (to !== null && time > to) return false;
    return true;
  });
}

function updateBatchButton() {
  const count = selected.size;
  batchDeleteBtn.hidden = !adminAuthed || count === 0;
  batchDeleteBtn.textContent = count ? `删除所选（${count}）` : "删除所选";
}

const ICONS = {
  eye: '<svg viewBox="0 0 24 24"><path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  download:
    '<svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>',
};

function actionCell(file) {
  const wrap = document.createElement("div");
  wrap.className = "file-actions";

  if (adminAuthed) {
    const star = document.createElement("button");
    star.type = "button";
    star.className = `row-icon star-btn${file.starred ? " on" : ""}`;
    star.textContent = file.starred ? "★" : "☆";
    star.title = file.starred ? "取消星标" : "设为星标";
    star.addEventListener("click", () => toggleStar(file));
    wrap.appendChild(star);
  }

  if (canPreview(file.key)) {
    const preview = document.createElement("button");
    preview.type = "button";
    preview.className = "row-icon";
    preview.innerHTML = ICONS.eye;
    preview.title = "预览";
    preview.setAttribute("aria-label", "预览");
    preview.addEventListener("click", () => previewFile(file));
    wrap.appendChild(preview);
  }

  const download = document.createElement("a");
  download.className = "row-icon";
  download.href = downloadUrl(file.key);
  download.title = "下载";
  download.setAttribute("aria-label", "下载");
  download.setAttribute("download", file.key);
  download.innerHTML = ICONS.download;
  wrap.appendChild(download);

  if (adminAuthed) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "row-icon danger";
    remove.innerHTML = ICONS.trash;
    remove.title = "删除";
    remove.setAttribute("aria-label", "删除");
    remove.addEventListener("click", () => deleteFile(file));
    wrap.appendChild(remove);
  }

  return wrap;
}

function renderFiles(files) {
  allFiles = files;
  const list = visibleFiles();

  fileCount.textContent = list.length ? `（${list.length}）` : "";
  fileList.textContent = "";

  if (!list.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = allFiles.length ? "没有符合时间筛选的文件" : "还没有文件，拖一个上来吧";
    fileList.appendChild(empty);
    pager.hidden = true;
    updateBatchButton();
    return;
  }

  const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;
  const start = (currentPage - 1) * PAGE_SIZE;
  const pageFiles = list.slice(start, start + PAGE_SIZE);

  for (const file of pageFiles) {
    const item = document.createElement("li");
    if (adminAuthed && file.starred) item.classList.add("starred");

    const nameWrap = document.createElement("div");
    nameWrap.className = "file-name";

    if (adminAuthed) {
      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "row-check";
      check.checked = selected.has(file.key);
      check.disabled = Boolean(file.starred);
      check.title = file.starred ? "星标文件请单独删除" : "";
      check.addEventListener("change", () => {
        if (check.checked) selected.add(file.key);
        else selected.delete(file.key);
        updateBatchButton();
      });
      nameWrap.appendChild(check);
    }

    const icon = document.createElement("span");
    icon.className = "file-icon";
    icon.textContent = extOf(file.key);
    let link;
    if (canPreview(file.key)) {
      link = document.createElement("button");
      link.type = "button";
      link.className = "file-link";
      link.textContent = file.key;
      link.title = `预览 ${file.key}`;
      link.addEventListener("click", () => previewFile(file));
    } else {
      link = document.createElement("a");
      link.href = downloadUrl(file.key);
      link.textContent = file.key;
      link.title = `下载 ${file.key}`;
      link.setAttribute("download", file.key);
    }
    nameWrap.append(icon, link);

    const size = document.createElement("div");
    size.className = "file-size";
    size.textContent = formatSize(file.size);

    const time = document.createElement("div");
    time.className = "file-time";
    time.textContent = formatTime(file.uploaded);

    item.append(nameWrap, size, time, actionCell(file));
    fileList.appendChild(item);
  }

  pager.hidden = list.length <= PAGE_SIZE;
  pageInfo.textContent = `第 ${currentPage} / ${totalPages} 页`;
  prevPageBtn.disabled = currentPage <= 1;
  nextPageBtn.disabled = currentPage >= totalPages;

  if (adminAuthed) {
    const selectable = list.filter((file) => !file.starred);
    selectAllCheck.checked = selectable.length > 0 && selectable.every((file) => selected.has(file.key));
    selectAllCheck.indeterminate =
      !selectAllCheck.checked && selectable.some((file) => selected.has(file.key));
  }
  updateBatchButton();
}

async function loadFiles() {
  try {
    const response = await fetch("/api/files", {
      cache: "no-store",
    });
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
  const headers = { "content-type": file.type || "application/octet-stream" };
  const response = await fetch(`/api/upload?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers,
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
      if (isVideo(file.name) && !adminAuthed) throw new Error("视频仅管理员可上传");
      await uploadFile(file);
      success += 1;
    } catch (error) {
      failed += 1;
      showToast(`${file.name}：${error.message}`, "error");
    }
    // 访客受 3 秒频率限制，多文件之间主动等待；管理员不受限
    if (!adminAuthed && i < files.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, 3300));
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

/* ---------- 预览与单文件删除 ---------- */
function previewFile(file) {
  const key = file.key;
  const ext = fileExt(key);
  const url = downloadUrl(key, true);

  previewTitle.textContent = key;
  previewBody.textContent = "";

  if (IMAGE_EXTS.has(ext)) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = key;
    previewBody.appendChild(img);
  } else if (VIDEO_EXTS.has(ext)) {
    const video = document.createElement("video");
    video.src = url;
    video.controls = true;
    previewBody.appendChild(video);
  } else if (ext === "pdf") {
    const frame = document.createElement("iframe");
    frame.src = url;
    frame.title = key;
    previewBody.appendChild(frame);
  } else if (file.size > 2 * 1024 * 1024) {
    previewBody.textContent = "文件较大（超过 2MB），请下载后查看";
  } else {
    const loading = document.createElement("div");
    loading.className = "preview-loading";
    loading.textContent = "加载中…";
    previewBody.appendChild(loading);
    fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error();
        return response.text();
      })
      .then((text) => {
        previewBody.textContent = "";
        const pre = document.createElement("pre");
        pre.textContent = text;
        previewBody.appendChild(pre);
      })
      .catch(() => {
        previewBody.textContent = "预览失败，请下载查看";
      });
  }

  previewDialog.showModal();
}

async function deleteFile(file) {
  const key = file.key;
  if (file.starred) {
    if (!window.confirm(`「${key}」已加星标，确认删除？`)) return;
    if (!window.confirm("再次确认：星标文件删除后不可恢复，确定删除？")) return;
  } else if (!window.confirm(`删除「${key}」？此操作不可恢复。`)) {
    return;
  }

  try {
    const response = await fetch("/api/admin/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key, force: Boolean(file.starred) }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        adminAuthed = false;
        renderAdmin("登录已过期，请重新登录");
      }
      showToast(data.error || "删除失败", "error");
      return;
    }
    selected.delete(key);
    showToast("已删除", "ok");
    await loadFiles();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function toggleStar(file) {
  try {
    const response = await fetch("/api/admin/star", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: file.key, starred: !file.starred }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        adminAuthed = false;
        renderAdmin("登录已过期，请重新登录");
      }
      showToast(data.error || "操作失败", "error");
      return;
    }
    file.starred = Boolean(data.starred);
    if (file.starred) selected.delete(file.key);
    renderFiles(allFiles);
    showToast(file.starred ? "已加星标" : "已取消星标", "ok");
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function deleteSelected() {
  const keys = [...selected].filter(
    (key) => !allFiles.find((file) => file.key === key)?.starred,
  );
  if (!keys.length) {
    showToast("没有可删除的文件", "error");
    return;
  }
  if (!window.confirm(`确认删除选中的 ${keys.length} 个文件？`)) return;

  try {
    const response = await fetch("/api/admin/delete-batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keys }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        adminAuthed = false;
        renderAdmin("登录已过期，请重新登录");
      }
      showToast(data.error || "删除失败", "error");
      return;
    }
    selected.clear();
    await loadFiles();
    showToast(
      data.skipped
        ? `已删除 ${data.deleted} 个，跳过 ${data.skipped} 个星标文件`
        : `已删除 ${data.deleted} 个文件`,
      "ok",
    );
  } catch (error) {
    showToast(error.message, "error");
  }
}

/* ---------- 分页 ---------- */
prevPageBtn.addEventListener("click", () => {
  if (currentPage > 1) {
    currentPage -= 1;
    renderFiles(allFiles);
  }
});
nextPageBtn.addEventListener("click", () => {
  currentPage += 1;
  renderFiles(allFiles);
});

/* ---------- 时间筛选与批量选择 ---------- */
dateFromInput.addEventListener("change", () => {
  filterFrom = dateFromInput.value;
  currentPage = 1;
  renderFiles(allFiles);
});
dateToInput.addEventListener("change", () => {
  filterTo = dateToInput.value;
  currentPage = 1;
  renderFiles(allFiles);
});
clearFilterBtn.addEventListener("click", () => {
  filterFrom = "";
  filterTo = "";
  dateFromInput.value = "";
  dateToInput.value = "";
  currentPage = 1;
  renderFiles(allFiles);
});
selectAllCheck.addEventListener("change", () => {
  const selectable = visibleFiles().filter((file) => !file.starred);
  if (selectAllCheck.checked) {
    selectable.forEach((file) => selected.add(file.key));
  } else {
    selectable.forEach((file) => selected.delete(file.key));
  }
  renderFiles(allFiles);
});
batchDeleteBtn.addEventListener("click", deleteSelected);

/* ---------- 管理员 ---------- */
const adminFab = document.getElementById("admin-fab");
const adminDialog = document.getElementById("admin-dialog");
const adminForm = document.getElementById("admin-form");
const adminPassword = document.getElementById("admin-password");
const adminSubmit = document.getElementById("admin-submit");
const adminPanel = document.getElementById("admin-panel");
const adminDesc = document.getElementById("admin-desc");
const adminMsg = document.getElementById("admin-msg");
const adminBadge = document.getElementById("admin-badge");

function renderAdmin(message = "", ok = false) {
  adminMsg.textContent = message;
  adminMsg.classList.toggle("ok", ok);
  adminBadge.hidden = !adminAuthed;
  adminToolbar.hidden = !adminAuthed;
  adminPanel.hidden = !adminAuthed;
  adminForm.hidden = Boolean(adminAuthed);
  adminSubmit.textContent = adminConfigured ? "登录" : "设置密码";
  adminPassword.placeholder = adminConfigured ? "管理员密码" : "设置管理员密码（至少 6 位）";
  adminDesc.textContent = adminConfigured
    ? "输入管理员密码后可上传视频、删除全部文件。"
    : "尚未设置管理员密码：首次设置后才会生效。";
  if (!adminAuthed) {
    selected = new Set();
    filterFrom = "";
    filterTo = "";
    dateFromInput.value = "";
    dateToInput.value = "";
    updateBatchButton();
  }
}

async function refreshAdmin() {
  try {
    const response = await fetch("/api/admin/status", {
      cache: "no-store",
    });
    const data = await response.json();
    adminConfigured = Boolean(data.configured);
    adminAuthed = Boolean(data.authed);
    renderAdmin();
  } catch {
    renderAdmin("管理员状态加载失败");
  }
}

adminFab.addEventListener("click", () => {
  renderAdmin();
  adminDialog.showModal();
  refreshAdmin();
});

document.getElementById("admin-close").addEventListener("click", () => adminDialog.close());
adminDialog.addEventListener("click", (event) => {
  if (event.target === adminDialog) adminDialog.close();
});

adminForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const password = adminPassword.value.trim();
  if (password.length < 6) {
    renderAdmin("密码至少 6 位");
    return;
  }
  const path = adminConfigured ? "/api/admin/login" : "/api/admin/setup";
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      renderAdmin(data.error || `操作失败（${response.status}）`);
      return;
    }
    adminAuthed = true;
    adminConfigured = true;
    adminPassword.value = "";
    renderAdmin(path.endsWith("/setup") ? "密码已设置，已登录" : "登录成功", true);
    await loadFiles();
  } catch (error) {
    renderAdmin(error.message);
  }
});

document.getElementById("admin-delete").addEventListener("click", async () => {
  if (!window.confirm("确定删除全部文件？此操作不可恢复。")) return;
  try {
    const response = await fetch("/api/admin/delete-all", {
      method: "POST",
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        adminAuthed = false;
      }
      renderAdmin(data.error || "删除失败");
      return;
    }
    renderAdmin(
      data.skipped
        ? `已删除 ${data.deleted} 个，跳过 ${data.skipped} 个星标文件`
        : `已删除 ${data.deleted} 个文件`,
      true,
    );
    await loadFiles();
  } catch (error) {
    renderAdmin(error.message);
  }
});

document.getElementById("admin-logout").addEventListener("click", async () => {
  try {
    await fetch("/api/admin/logout", { method: "POST" });
  } catch {}
  adminAuthed = false;
  adminDialog.close();
  renderAdmin("已退出登录", true);
  await loadFiles();
});

document.getElementById("preview-close").addEventListener("click", () => previewDialog.close());
previewDialog.addEventListener("click", (event) => {
  if (event.target === previewDialog) previewDialog.close();
});
previewDialog.addEventListener("close", () => {
  previewBody.textContent = "";
});

refreshAdmin().finally(() => loadFiles());
