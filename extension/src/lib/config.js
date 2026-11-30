/**
 * Configuración centralizada y catálogo de proveedores/modelos para Infoal MCP AI.
 */

const ext = globalThis.messenger ?? globalThis.browser;
const CONFIG_STORAGE_KEY = "infoalMcpConfig";

export const PROVIDER_CATALOG = {
  claude: {
    id: "claude",
    label: "Claude (Anthropic)",
    defaultBaseUrl: "https://api.anthropic.com",
    models: []
  },
  gemini: {
    id: "gemini",
    label: "Gemini (Google)",
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    models: []
  },
  openai: {
    id: "openai",
    label: "OpenAI (GPT)",
    defaultBaseUrl: "https://api.openai.com/v1",
    models: []
  }
};

export const DEFAULT_CONFIG = {
  mcpUrl: "",
  mcpAuthType: "none", // "none" | "bearer" | "header"
  mcpAuthHeader: "X-API-Key",
  mcpAuthToken: "",
  provider: "claude",
  models: {
    claude: "",
    gemini: "",
    openai: ""
  },
  customModels: {
    claude: "",
    gemini: "",
    openai: ""
  },
  fetchedModels: {
    claude: [],
    gemini: [],
    openai: []
  },
  apiKeys: {
    claude: "",
    gemini: "",
    openai: ""
  },
  baseUrls: {
    claude: "",
    gemini: "",
    openai: ""
  },
  replyType: "replyToSender", // "replyToSender" | "replyToAll"
  includeThread: true,
  autoSaveEmailKnowledge: true,
  autoSaveCorrections: true,
  autoGenerateOnOpen: false,
  maxToolRounds: 8,
  customInstructions: ""
};

/**
 * Normaliza la URL del servidor MCP asegurando esquema http(s) válido.
 * @param {string} rawUrl
 * @returns {string}
 */
export function normalizeMcpUrl(rawUrl) {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) {
    return "";
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error("La URL del servidor MCP no tiene un formato válido.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("La URL del servidor MCP debe usar http:// o https://.");
  }
  return parsed.toString();
}

function mergeConfig(stored) {
  const data = stored && typeof stored === "object" ? stored : {};
  const maxRounds = Number(data.maxToolRounds);
  return {
    ...DEFAULT_CONFIG,
    ...data,
    models: { ...DEFAULT_CONFIG.models, ...(data.models || {}) },
    customModels: { ...DEFAULT_CONFIG.customModels, ...(data.customModels || {}) },
    fetchedModels: { ...DEFAULT_CONFIG.fetchedModels, ...(data.fetchedModels || {}) },
    apiKeys: { ...DEFAULT_CONFIG.apiKeys, ...(data.apiKeys || {}) },
    baseUrls: { ...DEFAULT_CONFIG.baseUrls, ...(data.baseUrls || {}) },
    maxToolRounds:
      Number.isFinite(maxRounds) && maxRounds >= 1 && maxRounds <= 20
        ? Math.round(maxRounds)
        : DEFAULT_CONFIG.maxToolRounds
  };
}

/**
 * Carga la configuración desde browser.storage.local.
 * @returns {Promise<typeof DEFAULT_CONFIG>}
 */
export async function loadConfig() {
  const result = await ext.storage.local.get(CONFIG_STORAGE_KEY);
  return mergeConfig(result?.[CONFIG_STORAGE_KEY]);
}

/**
 * Guarda la configuración (total o parcial) en browser.storage.local.
 * @param {Partial<typeof DEFAULT_CONFIG>} partialOrFull
 * @returns {Promise<typeof DEFAULT_CONFIG>}
 */
export async function saveConfig(partialOrFull) {
  const current = await loadConfig();
  const next = mergeConfig({
    ...current,
    ...partialOrFull,
    models: { ...current.models, ...(partialOrFull?.models || {}) },
    customModels: { ...current.customModels, ...(partialOrFull?.customModels || {}) },
    fetchedModels: { ...current.fetchedModels, ...(partialOrFull?.fetchedModels || {}) },
    apiKeys: { ...current.apiKeys, ...(partialOrFull?.apiKeys || {}) },
    baseUrls: { ...current.baseUrls, ...(partialOrFull?.baseUrls || {}) }
  });

  if (next.mcpUrl) {
    next.mcpUrl = normalizeMcpUrl(next.mcpUrl);
  }

  await ext.storage.local.set({ [CONFIG_STORAGE_KEY]: next });
  return next;
}

/**
 * Devuelve el modelo activo (prioriza el modelo personalizado si no está vacío).
 * @param {typeof DEFAULT_CONFIG} config
 * @param {string} [providerOverride]
 * @returns {string}
 */
export function getActiveModel(config, providerOverride) {
  const provider = providerOverride || config?.provider || "claude";
  const custom = String(config?.customModels?.[provider] ?? "").trim();
  if (custom) {
    return custom;
  }
  return (
    String(config?.models?.[provider] ?? "").trim() ||
    DEFAULT_CONFIG.models[provider] ||
    ""
  );
}

/**
 * Devuelve la lista deduplicada de modelos descargados para el proveedor indicado.
 * @param {typeof DEFAULT_CONFIG} config
 * @param {string} [providerOverride]
 * @returns {Array<{ id: string, label: string }>}
 */
export function getDownloadedModels(config, providerOverride) {
  const provider = providerOverride || config?.provider || "claude";
  const raw = Array.isArray(config?.fetchedModels?.[provider])
    ? config.fetchedModels[provider]
    : [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const id = String(item?.id ?? "").trim();
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push({ id, label: String(item?.label || id) });
    }
  }
  return out;
}

/**
 * Devuelve la API Key del proveedor activo.
 * @param {typeof DEFAULT_CONFIG} config
 * @param {string} [providerOverride]
 * @returns {string}
 */
export function getActiveApiKey(config, providerOverride) {
  const provider = providerOverride || config?.provider || "claude";
  return String(config?.apiKeys?.[provider] ?? "").trim();
}

/**
 * Valida si la configuración tiene lo mínimo indispensable para operar.
 * @param {typeof DEFAULT_CONFIG} config
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateConfig(config) {
  const errors = [];
  if (!String(config?.mcpUrl ?? "").trim()) {
    errors.push("Falta configurar la URL del servidor MCP (ej. https://mcp.tudominio.com/mcp).");
  } else {
    try {
      normalizeMcpUrl(config.mcpUrl);
    } catch (err) {
      errors.push(err.message);
    }
  }

  if (config?.mcpAuthType === "bearer" && !String(config?.mcpAuthToken ?? "").trim()) {
    errors.push("Has seleccionado autenticación Bearer, pero falta el token MCP.");
  }
  if (config?.mcpAuthType === "header") {
    if (!String(config?.mcpAuthHeader ?? "").trim()) {
      errors.push("Falta el nombre de la cabecera HTTP para autenticar el MCP.");
    }
    if (!String(config?.mcpAuthToken ?? "").trim()) {
      errors.push("Falta el token o API key de la cabecera MCP.");
    }
  }

  const provider = config?.provider;
  if (!PROVIDER_CATALOG[provider]) {
    errors.push("Proveedor de IA no válido.");
  } else {
    if (!getActiveApiKey(config, provider)) {
      errors.push(`Falta la API Key de ${PROVIDER_CATALOG[provider].label}.`);
    }
    if (!getActiveModel(config, provider)) {
      errors.push(
        `Carga los modelos desde la API y selecciona un modelo por defecto para ${PROVIDER_CATALOG[provider].label}.`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}
