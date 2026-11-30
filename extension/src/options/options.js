import {
  DEFAULT_CONFIG,
  PROVIDER_CATALOG,
  getDownloadedModels,
  loadConfig,
  saveConfig,
  validateConfig
} from "../lib/config.js";

const ext = globalThis.messenger ?? globalThis.browser;

let currentConfig = structuredClone(DEFAULT_CONFIG);
let activeProvider = "claude";

const el = {
  form: document.getElementById("optionsForm"),
  statusBadge: document.getElementById("configStatusBadge"),
  mcpUrl: document.getElementById("mcpUrl"),
  mcpAuthType: document.getElementById("mcpAuthType"),
  mcpHeaderNameGroup: document.getElementById("mcpHeaderNameGroup"),
  mcpAuthHeader: document.getElementById("mcpAuthHeader"),
  mcpTokenGroup: document.getElementById("mcpTokenGroup"),
  mcpAuthToken: document.getElementById("mcpAuthToken"),
  testMcpBtn: document.getElementById("testMcpBtn"),
  mcpTestStatus: document.getElementById("mcpTestStatus"),
  mcpToolsBox: document.getElementById("mcpToolsBox"),
  mcpToolsCount: document.getElementById("mcpToolsCount"),
  mcpToolsList: document.getElementById("mcpToolsList"),
  providerRadios: Array.from(document.querySelectorAll('input[name="provider"]')),
  activeProviderLabel: document.getElementById("activeProviderLabel"),
  modelSelect: document.getElementById("modelSelect"),
  customModel: document.getElementById("customModel"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  refreshModelsBtn: document.getElementById("refreshModelsBtn"),
  modelsStatus: document.getElementById("modelsStatus"),
  baseUrlInput: document.getElementById("baseUrlInput"),
  replyType: document.getElementById("replyType"),
  maxToolRounds: document.getElementById("maxToolRounds"),
  includeThread: document.getElementById("includeThread"),
  autoSaveEmailKnowledge: document.getElementById("autoSaveEmailKnowledge"),
  autoSaveCorrections: document.getElementById("autoSaveCorrections"),
  autoGenerateOnOpen: document.getElementById("autoGenerateOnOpen"),
  customInstructions: document.getElementById("customInstructions"),
  includeKeysOnExport: document.getElementById("includeKeysOnExport"),
  exportConfigBtn: document.getElementById("exportConfigBtn"),
  importConfigBtn: document.getElementById("importConfigBtn"),
  importFileInput: document.getElementById("importFileInput"),
  saveMessage: document.getElementById("saveMessage"),
  saveBtn: document.getElementById("saveBtn")
};

function updateAuthVisibility() {
  const authType = el.mcpAuthType.value;
  el.mcpTokenGroup.classList.toggle("hidden", authType === "none");
  el.mcpHeaderNameGroup.classList.toggle("hidden", authType !== "header");
}

function storeCurrentProviderInputsIntoDraft() {
  currentConfig.provider = activeProvider;
  currentConfig.models[activeProvider] = el.modelSelect.value;
  currentConfig.customModels[activeProvider] = el.customModel.value.trim();
  currentConfig.apiKeys[activeProvider] = el.apiKeyInput.value.trim();
  currentConfig.baseUrls[activeProvider] = el.baseUrlInput.value.trim();
}

function renderProviderFields(provider) {
  activeProvider = provider;
  const meta = PROVIDER_CATALOG[provider] || PROVIDER_CATALOG.claude;
  el.activeProviderLabel.textContent = meta.label;

  for (const radio of el.providerRadios) {
    radio.checked = radio.value === provider;
  }

  const downloaded = getDownloadedModels(currentConfig, provider);
  const savedModel = String(currentConfig.models?.[provider] || "").trim();

  el.modelSelect.innerHTML = "";
  if (downloaded.length === 0) {
    if (savedModel) {
      const opt = document.createElement("option");
      opt.value = savedModel;
      opt.textContent = `${savedModel} (pulsa «Cargar modelos de la API»)`;
      el.modelSelect.appendChild(opt);
      el.modelSelect.value = savedModel;
      el.modelSelect.disabled = false;
    } else {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Pulsa «Cargar modelos de la API» para ver los modelos";
      el.modelSelect.appendChild(opt);
      el.modelSelect.value = "";
      el.modelSelect.disabled = true;
    }
  } else {
    el.modelSelect.disabled = false;
    for (const model of downloaded) {
      const opt = document.createElement("option");
      opt.value = model.id;
      opt.textContent = model.label;
      el.modelSelect.appendChild(opt);
    }
    el.modelSelect.value = downloaded.some((m) => m.id === savedModel)
      ? savedModel
      : downloaded[0].id;
  }

  el.customModel.value = currentConfig.customModels[provider] || "";
  el.apiKeyInput.value = currentConfig.apiKeys[provider] || "";
  el.baseUrlInput.value = currentConfig.baseUrls[provider] || "";
  el.baseUrlInput.placeholder = `Por defecto: ${meta.defaultBaseUrl}`;
  el.modelsStatus.textContent = "";
  el.modelsStatus.className = "inline-status";
}

function collectFormToConfig() {
  storeCurrentProviderInputsIntoDraft();
  return {
    ...currentConfig,
    mcpUrl: el.mcpUrl.value.trim(),
    mcpAuthType: el.mcpAuthType.value,
    mcpAuthHeader: el.mcpAuthHeader.value.trim() || "X-API-Key",
    mcpAuthToken: el.mcpAuthToken.value.trim(),
    provider: activeProvider,
    replyType: el.replyType.value,
    maxToolRounds: Math.min(20, Math.max(1, Number(el.maxToolRounds.value) || 8)),
    includeThread: el.includeThread.checked,
    autoSaveEmailKnowledge: el.autoSaveEmailKnowledge.checked,
    autoSaveCorrections: el.autoSaveCorrections.checked,
    autoGenerateOnOpen: el.autoGenerateOnOpen.checked,
    customInstructions: el.customInstructions.value
  };
}

function renderStatusBadge(cfg) {
  const { valid } = validateConfig(cfg);
  el.statusBadge.textContent = valid ? "Configurado" : "Configuración incompleta";
  el.statusBadge.className = `badge ${valid ? "badge-ok" : "badge-warn"}`;
}

function applyConfigToUi(cfg) {
  currentConfig = structuredClone(cfg);
  el.mcpUrl.value = cfg.mcpUrl || "";
  el.mcpAuthType.value = cfg.mcpAuthType || "none";
  el.mcpAuthHeader.value = cfg.mcpAuthHeader || "X-API-Key";
  el.mcpAuthToken.value = cfg.mcpAuthToken || "";
  el.replyType.value = cfg.replyType || "replyToSender";
  el.maxToolRounds.value = String(cfg.maxToolRounds || 8);
  el.includeThread.checked = Boolean(cfg.includeThread);
  el.autoSaveEmailKnowledge.checked = Boolean(cfg.autoSaveEmailKnowledge);
  el.autoSaveCorrections.checked = Boolean(cfg.autoSaveCorrections);
  el.autoGenerateOnOpen.checked = Boolean(cfg.autoGenerateOnOpen);
  el.customInstructions.value = cfg.customInstructions || "";

  updateAuthVisibility();
  renderProviderFields(cfg.provider || "claude");
  renderStatusBadge(cfg);
}

function setSaveMessage(text, isError = false) {
  el.saveMessage.textContent = text;
  el.saveMessage.className = `save-message ${isError ? "err" : "ok"}`;
}

async function handleTestMcp() {
  const draft = collectFormToConfig();
  el.testMcpBtn.disabled = true;
  el.mcpTestStatus.textContent = "Conectando...";
  el.mcpTestStatus.className = "inline-status";
  el.mcpToolsBox.classList.add("hidden");
  el.mcpToolsList.innerHTML = "";

  try {
    const res = await ext.runtime.sendMessage({
      type: "TEST_MCP",
      config: draft
    });
    const name = res?.serverInfo?.name || "Servidor MCP";
    const version = res?.serverInfo?.version ? ` v${res.serverInfo.version}` : "";
    const tools = Array.isArray(res?.tools) ? res.tools : [];

    el.mcpTestStatus.textContent = `Conectado a ${name}${version} (${tools.length} herramientas).`;
    el.mcpTestStatus.className = "inline-status ok";

    el.mcpToolsCount.textContent = String(tools.length);
    for (const tool of tools) {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = tool.name;
      li.appendChild(strong);
      if (tool.description) {
        li.appendChild(document.createTextNode(` — ${tool.description}`));
      }
      el.mcpToolsList.appendChild(li);
    }
    el.mcpToolsBox.classList.remove("hidden");
  } catch (err) {
    el.mcpTestStatus.textContent = err?.message || "Error al conectar con el servidor MCP.";
    el.mcpTestStatus.className = "inline-status err";
  } finally {
    el.testMcpBtn.disabled = false;
  }
}

async function handleSave(event) {
  event.preventDefault();
  el.saveBtn.disabled = true;
  setSaveMessage("");

  try {
    const draft = collectFormToConfig();
    const saved = await saveConfig(draft);
    applyConfigToUi(saved);

    const validation = validateConfig(saved);
    if (validation.valid) {
      setSaveMessage("Configuración guardada y lista para usar.");
    } else {
      setSaveMessage(`Guardada con avisos: ${validation.errors[0]}`, true);
    }
  } catch (err) {
    setSaveMessage(err?.message || "No se pudo guardar la configuración.", true);
  } finally {
    el.saveBtn.disabled = false;
  }
}

function handleExport() {
  const draft = collectFormToConfig();
  const payload = structuredClone(draft);
  if (!el.includeKeysOnExport.checked) {
    payload.mcpAuthToken = "";
    payload.apiKeys = { claude: "", gemini: "", openai: "" };
  }

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "infoal-mcp-ai-config.json";
  a.click();
  URL.revokeObjectURL(url);
  setSaveMessage("Archivo JSON exportado.");
}

async function handleImportFile(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) {
    return;
  }
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const saved = await saveConfig(parsed);
    applyConfigToUi(saved);
    setSaveMessage("Configuración importada y guardada correctamente.");
  } catch (err) {
    setSaveMessage(`Error al importar JSON: ${err?.message || "archivo inválido"}`, true);
  }
}

async function handleRefreshModels() {
  storeCurrentProviderInputsIntoDraft();
  el.refreshModelsBtn.disabled = true;
  el.modelsStatus.textContent = "Cargando modelos...";
  el.modelsStatus.className = "inline-status";

  try {
    const res = await ext.runtime.sendMessage({
      type: "LIST_MODELS",
      provider: activeProvider,
      apiKey: el.apiKeyInput.value.trim(),
      baseUrl: el.baseUrlInput.value.trim()
    });
    const models = Array.isArray(res?.models) ? res.models : [];
    if (models.length === 0) {
      el.modelsStatus.textContent = "La API no devolvió modelos compatibles.";
      el.modelsStatus.className = "inline-status err";
      return;
    }

    const previousSelected = el.modelSelect.value;
    currentConfig.fetchedModels[activeProvider] = models;
    currentConfig.models[activeProvider] = models.some((m) => m.id === previousSelected)
      ? previousSelected
      : models[0].id;
    renderProviderFields(activeProvider);

    const saved = await saveConfig(collectFormToConfig());
    applyConfigToUi(saved);

    el.modelsStatus.textContent = `${models.length} modelos cargados y guardados. Elige el modelo por defecto.`;
    el.modelsStatus.className = "inline-status ok";
  } catch (err) {
    el.modelsStatus.textContent = err?.message || "No se pudieron cargar los modelos de la API.";
    el.modelsStatus.className = "inline-status err";
  } finally {
    el.refreshModelsBtn.disabled = false;
  }
}

function wireEvents() {
  el.mcpAuthType.addEventListener("change", updateAuthVisibility);

  for (const radio of el.providerRadios) {
    radio.addEventListener("change", () => {
      if (radio.checked) {
        storeCurrentProviderInputsIntoDraft();
        renderProviderFields(radio.value);
      }
    });
  }

  for (const btn of document.querySelectorAll(".toggle-secret")) {
    btn.addEventListener("click", () => {
      const target = document.getElementById(btn.dataset.target);
      if (!target) {
        return;
      }
      const hidden = target.type === "password";
      target.type = hidden ? "text" : "password";
      btn.textContent = hidden ? "Ocultar" : "Ver";
    });
  }

  el.testMcpBtn.addEventListener("click", handleTestMcp);
  el.refreshModelsBtn.addEventListener("click", handleRefreshModels);
  el.form.addEventListener("submit", handleSave);
  el.exportConfigBtn.addEventListener("click", handleExport);
  el.importConfigBtn.addEventListener("click", () => el.importFileInput.click());
  el.importFileInput.addEventListener("change", handleImportFile);
}

async function init() {
  wireEvents();
  const cfg = await loadConfig();
  applyConfigToUi(cfg);
}

init();
