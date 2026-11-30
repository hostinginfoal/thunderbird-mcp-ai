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
  emailSubject: document.getElementById("emailSubject"),
  emailAuthor: document.getElementById("emailAuthor"),
  providerLabel: document.getElementById("providerLabel"),
  modelSelect: document.getElementById("modelSelect"),
  replyTypeSelect: document.getElementById("replyTypeSelect"),
  extraInstruction: document.getElementById("extraInstruction"),
  generateBtn: document.getElementById("generateBtn"),
  progressBox: document.getElementById("progressBox"),
  progressStage: document.getElementById("progressStage"),
  progressMcpLog: document.getElementById("progressMcpLog"),
  doneBox: document.getElementById("doneBox"),
  doneText: document.getElementById("doneText"),
  doneLogDetails: document.getElementById("doneLogDetails"),
  doneLogCount: document.getElementById("doneLogCount"),
  doneMcpLog: document.getElementById("doneMcpLog"),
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

function applyJobState(job) {
  if (!job) {
    el.progressBox.classList.add("hidden");
    el.doneBox.classList.add("hidden");
    el.errorBox.classList.add("hidden");
    el.generateBtn.disabled = false;
    return;
  }

  if (job.status === "running") {
    el.generateBtn.disabled = true;
    el.progressBox.classList.remove("hidden");
    el.doneBox.classList.add("hidden");
    el.errorBox.classList.add("hidden");
    el.progressStage.textContent = job.stage || "Procesando...";
    renderMcpLog(el.progressMcpLog, job.mcpLog);
    return;
  }

  el.generateBtn.disabled = false;
  el.progressBox.classList.add("hidden");

  if (job.status === "done") {
    el.errorBox.classList.add("hidden");
    el.doneBox.classList.remove("hidden");
    el.doneText.textContent = job.stage || "Borrador abierto en Thunderbird.";
    const count = Array.isArray(job.mcpLog) ? job.mcpLog.length : 0;
    if (count > 0) {
      el.doneLogCount.textContent = String(count);
      renderMcpLog(el.doneMcpLog, job.mcpLog);
      el.doneLogDetails.classList.remove("hidden");
    } else {
      el.doneLogDetails.classList.add("hidden");
    }
    return;
  }

  if (job.status === "error") {
    el.doneBox.classList.add("hidden");
    el.errorBox.textContent = job.error || "Se produjo un error inesperado.";
    el.errorBox.classList.remove("hidden");
  }
}

async function openOptions() {
  await ext.runtime.sendMessage({ type: "OPEN_OPTIONS" });
  window.close();
}

async function triggerGenerate() {
  if (!currentTabId) {
    return;
  }
  el.generateBtn.disabled = true;
  el.errorBox.classList.add("hidden");
  el.doneBox.classList.add("hidden");
  el.progressBox.classList.remove("hidden");
  el.progressStage.textContent = "Iniciando análisis con MCP...";
  el.progressMcpLog.classList.add("hidden");

  try {
    await ext.runtime.sendMessage({
      type: "START_GENERATE_REPLY",
      tabId: currentTabId,
      replyType: el.replyTypeSelect.value,
      extraInstruction: el.extraInstruction.value.trim(),
      modelOverride: el.modelSelect.value
    });
  } catch (err) {
    el.progressBox.classList.add("hidden");
    el.generateBtn.disabled = false;
    el.errorBox.textContent = err?.message || String(err);
    el.errorBox.classList.remove("hidden");
  }
}

ext.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "JOB_UPDATE" && msg.jobKey === currentJobKey) {
    applyJobState(msg.state);
  }
});

el.openOptionsBtn.addEventListener("click", openOptions);
el.goToSetupBtn.addEventListener("click", openOptions);
el.generateBtn.addEventListener("click", triggerGenerate);

async function init() {
  try {
    const tabs = await ext.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab) {
      el.errorBox.textContent = "No se encontró ninguna pestaña activa.";
      el.errorBox.classList.remove("hidden");
      return;
    }

    currentTabId = tab.id;
    currentJobKey = `reply:${currentTabId}`;

    const summary = await ext.runtime.sendMessage({
      type: "GET_DISPLAYED_EMAIL_SUMMARY",
      tabId: currentTabId
    });

    if (!summary?.validation?.valid) {
      el.setupAlertText.textContent =
        summary?.validation?.errors?.[0] || "Falta configurar el MCP o la API Key de IA.";
      el.setupAlert.classList.remove("hidden");
      return;
    }

    if (!summary?.email) {
      el.errorBox.textContent = "Abre o selecciona un correo para poder generar una respuesta.";
      el.errorBox.classList.remove("hidden");
      return;
    }

    const cfg = summary.config;
    const providerLabel = PROVIDER_CATALOG[cfg.provider]?.label || cfg.provider;
    const defaultModel = getActiveModel(cfg);
    const downloaded = getDownloadedModels(cfg);

    el.emailSubject.textContent = summary.email.subject;
    el.emailAuthor.textContent = `De: ${summary.email.author}`;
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

    el.replyTypeSelect.value = cfg.replyType || "replyToSender";
    el.mainContent.classList.remove("hidden");

    if (summary.job) {
      applyJobState(summary.job);
    }

    if (cfg.autoGenerateOnOpen && summary.job?.status !== "running") {
      await triggerGenerate();
    }
  } catch (err) {
    el.errorBox.textContent = err?.message || String(err);
    el.errorBox.classList.remove("hidden");
  }
}

init();
