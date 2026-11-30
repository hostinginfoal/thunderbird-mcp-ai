import {
  PROVIDER_CATALOG,
  getActiveModel,
  loadConfig,
  validateConfig
} from "../lib/config.js";

const ext = globalThis.messenger ?? globalThis.browser;

const el = {
  statusPill: document.getElementById("statusPill"),
  mcpUrlValue: document.getElementById("mcpUrlValue"),
  providerValue: document.getElementById("providerValue"),
  modelValue: document.getElementById("modelValue"),
  validationWarning: document.getElementById("validationWarning"),
  testResultBox: document.getElementById("testResultBox"),
  testBtn: document.getElementById("testBtn"),
  optionsBtn: document.getElementById("optionsBtn")
};

async function init() {
  try {
    const cfg = await loadConfig();
    const validation = validateConfig(cfg);
    const providerMeta = PROVIDER_CATALOG[cfg.provider];

    el.mcpUrlValue.textContent = cfg.mcpUrl || "Sin configurar";
    el.providerValue.textContent = providerMeta?.label || cfg.provider;
    el.modelValue.textContent = getActiveModel(cfg) || "—";

    if (validation.valid) {
      el.statusPill.textContent = "Listo";
      el.statusPill.className = "pill pill-ok";
      el.validationWarning.classList.add("hidden");
    } else {
      el.statusPill.textContent = "Pendiente";
      el.statusPill.className = "pill pill-warn";
      el.validationWarning.textContent = validation.errors.join(" ");
      el.validationWarning.classList.remove("hidden");
    }

    el.testBtn.disabled = !cfg.mcpUrl;
  } catch (err) {
    el.testResultBox.className = "status-box status-err";
    el.testResultBox.textContent = err?.message || String(err);
    el.testResultBox.classList.remove("hidden");
  }
}

el.optionsBtn.addEventListener("click", async () => {
  await ext.runtime.sendMessage({ type: "OPEN_OPTIONS" });
  window.close();
});

el.testBtn.addEventListener("click", async () => {
  el.testBtn.disabled = true;
  el.testResultBox.className = "status-box status-running";
  el.testResultBox.textContent = "Conectando con el servidor MCP...";
  el.testResultBox.classList.remove("hidden");

  try {
    const res = await ext.runtime.sendMessage({ type: "TEST_MCP" });
    const count = Array.isArray(res?.tools) ? res.tools.length : 0;
    const name = res?.serverInfo?.name || "Servidor MCP";
    el.testResultBox.className = "status-box status-ok";
    el.testResultBox.textContent = `Conexión correcta con ${name}. ${count} herramientas disponibles.`;
  } catch (err) {
    el.testResultBox.className = "status-box status-err";
    el.testResultBox.textContent = err?.message || "No se pudo conectar al servidor MCP.";
  } finally {
    el.testBtn.disabled = false;
  }
});

init();
