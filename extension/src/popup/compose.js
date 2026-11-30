import { PROVIDER_CATALOG, getActiveModel, getDownloadedModels } from "../lib/config.js";

const ext = globalThis.messenger ?? globalThis.browser;

let currentTabId = null;
let currentJobKey = null;

const el = {
  openOptionsBtn: document.getElementById("openOptionsBtn"),
  setupAlert: document.getElementById("setupAlert"),
  setupAlertText: document.getElementById("setupAlertText"),
  goToSetupBtn: document.getElementById("goToSetupBtn"),
  mainContent: document.getElementById("mainContent"),
  composeSubject: document.getElementById("composeSubject"),
  providerLabel: document.getElementById("providerLabel"),
  modelSelect: document.getElementById("modelSelect"),
  sessionLogDetails: document.getElementById("sessionLogDetails"),
  sessionLogCount: document.getElementById("sessionLogCount"),
  sessionMcpLog: document.getElementById("sessionMcpLog"),
  correctionInput: document.getElementById("correctionInput"),
  saveToMcpCheck: document.getElementById("saveToMcpCheck"),
  reviseBtn: document.getElementById("reviseBtn"),
  progressBox: document.getElementById("progressBox"),
  progressStage: document.getElementById("progressStage"),
  progressMcpLog: document.getElementById("progressMcpLog"),
  doneBox: document.getElementById("doneBox"),
  doneText: document.getElementById("doneText"),
  doneMcpSummary: document.getElementById("doneMcpSummary"),
  errorBox: document.getElementById("errorBox")
};

function renderMcpLog(listEl, mcpLog) {
  listEl.innerHTML = "";
  const items = Array.isArray(mcpLog) ? mcpLog : [];
  if (items.length === 0) {
    listEl.classList.add("hidden");
    return;
  }
  for (const item of items) {
    const li = document.createElement("li");
    const status = item.isError ? " [Error]" : "";
    li.textContent = `${item.tool}${status}`;
    listEl.appendChild(li);
  }
  listEl.classList.remove("hidden");
}

function renderSessionLog(mcpLog) {
  const items = Array.isArray(mcpLog) ? mcpLog : [];
  if (items.length === 0) {
    el.sessionLogDetails.classList.add("hidden");
    return;
  }
  el.sessionLogCount.textContent = String(items.length);
  renderMcpLog(el.sessionMcpLog, items);
  el.sessionLogDetails.classList.remove("hidden");
}

function applyJobState(job) {
  if (!job) {
    el.progressBox.classList.add("hidden");
    el.doneBox.classList.add("hidden");
    el.errorBox.classList.add("hidden");
    el.reviseBtn.disabled = false;
    return;
  }

  if (job.status === "running") {
    el.reviseBtn.disabled = true;
    el.progressBox.classList.remove("hidden");
    el.doneBox.classList.add("hidden");
    el.errorBox.classList.add("hidden");
    el.progressStage.textContent = job.stage || "Procesando corrección...";
    renderMcpLog(el.progressMcpLog, job.mcpLog);
    return;
  }

  el.reviseBtn.disabled = false;
  el.progressBox.classList.add("hidden");

  if (job.status === "done") {
    el.errorBox.classList.add("hidden");
    el.doneBox.classList.remove("hidden");
    el.doneText.textContent = job.stage || "Borrador actualizado.";
    const tools = Array.isArray(job.mcpLog) ? job.mcpLog.map((t) => t.tool) : [];
    el.doneMcpSummary.textContent =
      tools.length > 0
        ? `Herramientas MCP ejecutadas: ${tools.join(", ")}.`
        : job.savedToMcp
          ? "La IA decidió que no hacía falta llamar a ninguna herramienta MCP."
          : "Reescritura completada sin modificar el MCP.";
    refreshSessionLog().catch(() => {});
    return;
  }

  if (job.status === "error") {
    el.doneBox.classList.add("hidden");
    el.errorBox.textContent = job.error || "Error al reescribir el borrador.";
    el.errorBox.classList.remove("hidden");
  }
}

async function refreshSessionLog() {
  if (!currentTabId) {
    return;
  }
  const state = await ext.runtime.sendMessage({
    type: "GET_COMPOSE_STATE",
    tabId: currentTabId
  });
  renderSessionLog(state?.session?.mcpLog);
}

async function openOptions() {
  await ext.runtime.sendMessage({ type: "OPEN_OPTIONS" });
  window.close();
}

async function handleRevise() {
  const correction = el.correctionInput.value.trim();
  if (!correction) {
    el.errorBox.textContent = "Escribe qué quieres corregir o mejorar en el borrador.";
    el.errorBox.classList.remove("hidden");
    el.correctionInput.focus();
    return;
  }

  el.errorBox.classList.add("hidden");
  el.doneBox.classList.add("hidden");
  el.reviseBtn.disabled = true;
  el.progressBox.classList.remove("hidden");
  el.progressStage.textContent = el.saveToMcpCheck.checked
    ? "Guardando aprendizaje en el MCP y reescribiendo..."
    : "Reescribiendo borrador...";
  el.progressMcpLog.classList.add("hidden");

  try {
    await ext.runtime.sendMessage({
      type: "START_REVISE_REPLY",
      tabId: currentTabId,
      correction,
      saveToMcp: el.saveToMcpCheck.checked,
      modelOverride: el.modelSelect.value
    });
  } catch (err) {
    el.progressBox.classList.add("hidden");
    el.reviseBtn.disabled = false;
    el.errorBox.textContent = err?.message || String(err);
    el.errorBox.classList.remove("hidden");
  }
}

for (const chip of document.querySelectorAll(".chip")) {
  chip.addEventListener("click", () => {
    const snippet = chip.dataset.text || "";
    const current = el.correctionInput.value.trim();
    el.correctionInput.value = current ? `${current}\n${snippet}` : snippet;
    el.correctionInput.focus();
  });
}

ext.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "JOB_UPDATE" && msg.jobKey === currentJobKey) {
    applyJobState(msg.state);
  }
});

el.openOptionsBtn.addEventListener("click", openOptions);
el.goToSetupBtn.addEventListener("click", openOptions);
el.reviseBtn.addEventListener("click", handleRevise);

async function init() {
  try {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab) {
      el.errorBox.textContent = "No se encontró la ventana de redacción activa.";
      el.errorBox.classList.remove("hidden");
      return;
    }

    currentTabId = tab.id;
    currentJobKey = `compose:${currentTabId}`;

    const state = await ext.runtime.sendMessage({
      type: "GET_COMPOSE_STATE",
      tabId: currentTabId
    });

    if (!state?.validation?.valid) {
      el.setupAlertText.textContent =
        state?.validation?.errors?.[0] || "Falta configurar el MCP o la API Key de IA.";
      el.setupAlert.classList.remove("hidden");
      return;
    }

    const cfg = state.config;
    const providerLabel = PROVIDER_CATALOG[cfg.provider]?.label || cfg.provider;
    const defaultModel = getActiveModel(cfg);
    const downloaded = getDownloadedModels(cfg);

    el.composeSubject.textContent = state.composeMeta?.subject || "(Sin asunto)";
    el.providerLabel.textContent = providerLabel;

    el.modelSelect.innerHTML = "";
    const options = [...downloaded];
    if (defaultModel && !options.some((m) => m.id === defaultModel)) {
      options.unshift({ id: defaultModel, label: defaultModel });
    }
    for (const m of options) {
      const opt = document.createElement("option");
      opt.value = m.id;
      opt.textContent = m.label;
      el.modelSelect.appendChild(opt);
    }
    if (defaultModel) {
      el.modelSelect.value = defaultModel;
    }

    el.saveToMcpCheck.checked = Boolean(cfg.autoSaveCorrections);
    el.mainContent.classList.remove("hidden");

    renderSessionLog(state.session?.mcpLog);
    if (state.job) {
      applyJobState(state.job);
    }
  } catch (err) {
    el.errorBox.textContent = err?.message || String(err);
    el.errorBox.classList.remove("hidden");
  }
}

init();
