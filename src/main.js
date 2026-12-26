import "./styles.css";

const fileInput = document.querySelector("#file-input");
const pickFilesButton = document.querySelector("#pick-files-button");
const downloadAllButton = document.querySelector("#download-all-button");
const zipButton = document.querySelector("#zip-button");
const clearButton = document.querySelector("#clear-button");
const resultsContainer = document.querySelector("#results");
const statusText = document.querySelector("#status-text");
const progressText = document.querySelector("#progress-text");
const progress = document.querySelector("#progress");
const workspace = document.querySelector(".workspace");
const resultsCount = document.querySelector("#results-count");
const discardDialog = document.querySelector("#discard-dialog");
const isDesktop = window.isNativeDesktop === true;
fileInput.tabIndex = -1;
fileInput.setAttribute("aria-hidden", "true");

const appState = {
  total: 0,
  processed: 0,
  succeeded: 0,
  entries: [],
  processing: false,
  saving: false,
};

let decryptLoadPromise = null;

async function ensureDecryptReady() {
  if (window.decrypt && typeof window.decrypt.Decrypt === "function") {
    return;
  }

  if (!decryptLoadPromise) {
    decryptLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL("./vendor/decrypt.js", window.location.href).toString();
      script.async = true;

      script.addEventListener("load", () => {
        if (window.decrypt && typeof window.decrypt.Decrypt === "function") {
          resolve();
          return;
        }

        reject(new Error("本地 decrypt.js 未正确加载。"));
      });

      script.addEventListener("error", () => {
        reject(new Error("解密引擎加载失败。"));
      });

      document.head.append(script);
    }).catch((error) => {
      decryptLoadPromise = null;
      throw error;
    });
  }

  await decryptLoadPromise;
}

function updateToolbarState() {
  const hasEntries = appState.entries.length > 0;
  const rows = resultsContainer.childElementCount;
  const isBusy = appState.processing || appState.saving;
  workspace.classList.toggle("is-empty", rows === 0 && !isBusy);
  pickFilesButton.disabled = isBusy;
  fileInput.disabled = isBusy;
  downloadAllButton.disabled = !hasEntries || isBusy;
  zipButton.disabled = !hasEntries || isBusy;
  clearButton.disabled = !rows || isBusy;
  resultsContainer.disabled = isBusy;
  resultsCount.textContent = `${rows} 个文件`;
}

function updateStatus(message, isError = false) {
  statusText.textContent = message;
  statusText.classList.toggle("error-text", isError);
  progress.hidden = !appState.processing;
  if (appState.processing) {
    progress.max = appState.total || 1;
    progress.value = appState.processed;
    progressText.textContent = `${appState.processed} / ${appState.total}`;
    return;
  }
  const successes = appState.entries.length;
  const failures = resultsContainer.childElementCount - successes;
  progressText.textContent = failures ? `成功 ${successes} · 失败 ${failures}` : "";
}

function confirmDiscard(action) {
  const count = appState.entries.filter((entry) => !entry.saved).length;
  if (!count) return Promise.resolve(true);

  discardDialog.querySelector("h2").textContent = `${action}？`;
  const reminder = isDesktop
    ? `还有 ${count} 个结果未保存。`
    : "请确认需要的文件已下载完成。";
  discardDialog.querySelector("p").textContent =
    `${reminder}继续会移除当前列表，不会删除磁盘上的文件。`;
  discardDialog.querySelector("#confirm-discard").textContent = action;
  discardDialog.returnValue = "cancel";
  return new Promise((resolve) => {
    discardDialog.addEventListener("close", () => resolve(discardDialog.returnValue === "discard"), { once: true });
    discardDialog.showModal();
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function releaseEntry(entry) {
  const audio = entry.node.querySelector("audio");
  if (currentPreview === audio) currentPreview = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  if (entry.blobUrl) {
    URL.revokeObjectURL(entry.blobUrl);
  }
  if (entry.pictureUrl && entry.pictureUrl.startsWith("blob:")) {
    URL.revokeObjectURL(entry.pictureUrl);
  }
}

function removeRow(node) {
  const index = appState.entries.findIndex((entry) => entry.node === node);
  if (index !== -1) {
    const [entry] = appState.entries.splice(index, 1);
    releaseEntry(entry);
  }
  node.remove();
  if (!resultsContainer.childElementCount) return clearEntries();
  updateToolbarState();
  updateStatus("已从列表移除");
}

function clearEntries() {
  appState.entries.forEach(releaseEntry);
  appState.entries = [];
  resultsContainer.replaceChildren();
  appState.total = 0;
  appState.processed = 0;
  appState.succeeded = 0;
  updateStatus("");
  updateToolbarState();
  if (!appState.processing) pickFilesButton.focus();
}

async function saveBlob(blob, fileName, blobUrl) {
  if (!isDesktop) {
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = fileName;
    anchor.click();
    return "requested";
  }

  if (blob.size > 512 * 1024 * 1024) throw new Error("文件超过 512 MB，请分批保存。");
  const response = await fetch(`/__save__?filename=${encodeURIComponent(fileName)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: blob,
    redirect: "error",
  });
  if (response.status === 413) throw new Error("文件超过 512 MB，请分批保存。");
  const payload = await response.json().catch(() => null);
  if (!response.ok || !["saved", "cancelled"].includes(payload?.status)) {
    throw new Error(payload?.message || "未收到保存确认，请重试。");
  }
  return payload.status;
}

async function runSave(action) {
  if (appState.saving || appState.processing || !appState.entries.length) return;
  appState.saving = true;
  updateToolbarState();
  try {
    await action();
  } catch (error) {
    updateStatus(`保存失败：${error.message || error}`, true);
  } finally {
    appState.saving = false;
    updateToolbarState();
  }
}

function renderEntry(result, sourceFile) {
  const blobUrl = URL.createObjectURL(result.blob);
  const pictureUrl = result.picture || "";
  const fileName = `${result.rawFilename}.${result.ext}`;
  const title = result.title || result.rawFilename || sourceFile.name;
  const artist = result.artist || "未知艺术家";
  const album = result.album || "未知专辑";
  const escapedBlobUrl = escapeHtml(blobUrl);
  const escapedPictureUrl = escapeHtml(pictureUrl);
  const escapedFileName = escapeHtml(fileName);
  const escapedTitle = escapeHtml(title);
  const escapedArtist = escapeHtml(artist);
  const escapedAlbum = escapeHtml(album);
  const escapedExt = escapeHtml(String(result.ext).toUpperCase());

  const article = document.createElement("article");
  article.className = "result-card";

  article.innerHTML = `
    <div class="cover-wrap">
      ${
        pictureUrl
          ? `<img class="cover" src="${escapedPictureUrl}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
          : `<div class="cover cover-fallback" aria-hidden="true">&#9835;</div>`
      }
    </div>
    <div class="result-main">
      <div class="meta-row">
        <div>
          <h3>${escapedTitle}</h3>
          <p>${escapedArtist} · ${escapedAlbum}</p>
        </div>
        <span class="format-pill">${escapedExt}</span>
      </div>
      <audio controls preload="none" src="${escapedBlobUrl}" aria-label="试听 ${escapedTitle}"></audio>
      <div class="result-actions">
        <p class="file-line">${escapedFileName}</p>
        <button type="button" data-save>${isDesktop ? "保存文件" : "下载文件"}</button>
        <button class="quiet" type="button" data-remove>移除</button>
      </div>
    </div>
  `;

  const entry = {
    node: article,
    saved: false,
    fileName,
    blob: result.blob,
    blobUrl,
    pictureUrl,
  };

  article.querySelector("[data-save]").addEventListener("click", () => runSave(() => saveEntries([entry])));
  article.querySelector("[data-remove]").addEventListener("click", () => removeRow(article));
  resultsContainer.append(article);
  appState.entries.push(entry);

  updateToolbarState();
}

function renderError(file, error) {
  const escapedFileName = escapeHtml(file.name);
  const escapedMessage = escapeHtml(
    error instanceof Error ? error.message : String(error),
  );

  const article = document.createElement("article");
  article.className = "result-card result-card-error";
  article.innerHTML = `
    <div class="cover-wrap">
      <div class="cover cover-fallback" aria-hidden="true">!</div>
    </div>
    <div class="result-main">
      <div class="meta-row">
        <h3>${escapedFileName}</h3>
        <button class="quiet" type="button">移除</button>
      </div>
      <p class="error-text">处理失败：${escapedMessage}</p>
    </div>
  `;
  article.querySelector("button").addEventListener("click", () => removeRow(article));
  resultsContainer.append(article);
  updateToolbarState();
}

async function handleFiles(files) {
  if (appState.processing || appState.saving) return;
  if (!(await confirmDiscard("替换列表"))) return;

  appState.processing = true;
  clearEntries();
  appState.total = files.length;
  updateStatus("正在准备");
  let finalMessage;

  try {
    await ensureDecryptReady();
    updateStatus("正在本地转换");

    for (const file of files) {
      try {
        const result = await window.decrypt.Decrypt(file);
        renderEntry(result, file);
        appState.succeeded += 1;
      } catch (error) {
        console.error("convert failed", file.name, error);
        renderError(file, error);
      } finally {
        appState.processed += 1;
        updateStatus("正在本地转换");
      }
    }

    finalMessage = appState.succeeded === appState.total
      ? "转换完成，请保存需要的文件"
      : appState.succeeded ? "部分文件未能处理" : "没有可保存的结果";
  } catch (error) {
    finalMessage = "无法开始处理";
    for (const file of files) renderError(file, error);
  } finally {
    appState.processing = false;
    updateStatus(finalMessage, appState.succeeded !== appState.total);
    updateToolbarState();
  }
}

function markSaved(entry) {
  entry.saved = true;
  entry.node.querySelector("[data-save]").textContent = "已保存 · 另存为";
}

async function saveEntries(entries) {
  let completed = 0;
  for (const entry of entries) {
    updateStatus(`正在保存 ${completed + 1} / ${entries.length}`);
    const result = await saveBlob(entry.blob, entry.fileName, entry.blobUrl);
    if (result === "cancelled") {
      updateStatus(completed ? `已取消，本次已保存 ${completed} 个文件` : "已取消保存");
      return;
    }
    if (result === "saved") markSaved(entry);
    completed += 1;
  }
  updateStatus(isDesktop ? `已保存 ${completed} 个文件` : `已请求下载 ${completed} 个文件`);
}

async function downloadZip() {
  updateStatus("正在打包 ZIP");
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const entry of appState.entries) {
    zip.file(entry.fileName, entry.blob, { compression: "STORE" });
  }

  const content = await zip.generateAsync({
    type: "blob",
    compression: "STORE",
    streamFiles: true,
  });
  const blobUrl = URL.createObjectURL(content);
  try {
    const result = await saveBlob(content, "ncm-local-results.zip", blobUrl);
    if (result === "cancelled") return updateStatus("已取消保存 ZIP");
    if (result === "saved") appState.entries.forEach(markSaved);
    updateStatus(isDesktop ? "已保存 ZIP" : "已请求下载 ZIP");
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
  }
}

let currentPreview;
resultsContainer.addEventListener("play", (event) => {
  if (currentPreview !== event.target) {
    currentPreview?.pause();
    currentPreview = event.target;
  }
}, true);
resultsContainer.addEventListener("pause", (event) => {
  if (currentPreview === event.target) currentPreview = null;
}, true);

fileInput.addEventListener("change", async (event) => {
  const files = Array.from(event.target.files || []);
  event.target.value = "";
  if (!files.length) return;
  await handleFiles(files);
});

pickFilesButton.addEventListener("click", () => {
  if (appState.processing) return;
  fileInput.click();
});

downloadAllButton.addEventListener("click", () => runSave(() => saveEntries(appState.entries)));
zipButton.addEventListener("click", () => runSave(downloadZip));
clearButton.addEventListener("click", async () => {
  if (await confirmDiscard("清空列表")) clearEntries();
});

updateToolbarState();
