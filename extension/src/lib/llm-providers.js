/**
 * Adaptadores unificados y bucle agéntico multi-proveedor para Claude, Gemini y OpenAI.
 */

import { getActiveApiKey, getActiveModel, PROVIDER_CATALOG } from "./config.js";

const UNSUPPORTED_GEMINI_KEYS = new Set([
  "$schema",
  "additionalProperties",
  "$defs",
  "$id",
  "default",
  "examples",
  "$comment",
  "title"
]);

/**
 * Limpia un JSON Schema para hacerlo compatible con `functionDeclarations` de Gemini.
 * @param {any} schema
 * @returns {object}
 */
export function sanitizeSchemaForGemini(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }

  function cleanNode(node) {
    if (!node || typeof node !== "object") {
      return node;
    }
    if (Array.isArray(node)) {
      return node.map(cleanNode);
    }

    const out = {};
    let isNullable = false;

    for (const [key, value] of Object.entries(node)) {
      if (UNSUPPORTED_GEMINI_KEYS.has(key)) {
        continue;
      }

      if (key === "const") {
        out.enum = [value];
        continue;
      }

      if (key === "type") {
        if (Array.isArray(value)) {
          const nonNull = value.filter((t) => t !== "null");
          if (value.includes("null")) {
            isNullable = true;
          }
          out.type = nonNull[0] || "string";
        } else {
          out.type = value;
        }
        continue;
      }

      if (key === "properties" && value && typeof value === "object") {
        const cleanedProps = {};
        for (const [propName, propSchema] of Object.entries(value)) {
          cleanedProps[propName] = cleanNode(propSchema);
        }
        out.properties = cleanedProps;
        continue;
      }

      if (key === "items") {
        out.items = cleanNode(value);
        continue;
      }

      if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) {
        const nonNullVariants = value.filter(
          (v) => !(v && typeof v === "object" && v.type === "null")
        );
        if (nonNullVariants.length < value.length) {
          isNullable = true;
        }
        if (nonNullVariants.length === 1) {
          Object.assign(out, cleanNode(nonNullVariants[0]));
        } else if (nonNullVariants.length > 1) {
          Object.assign(out, cleanNode(nonNullVariants[0]));
        }
        continue;
      }

      if (key === "required") {
        if (Array.isArray(value) && value.length > 0) {
          out.required = value.filter((item) => typeof item === "string");
        }
        continue;
      }

      out[key] = cleanNode(value);
    }

    if (isNullable && !out.nullable) {
      out.nullable = true;
    }

    if (out.type === "object" && !out.properties) {
      out.properties = {};
    }

    if (Array.isArray(out.required) && out.required.length === 0) {
      delete out.required;
    }

    return out;
  }

  const sanitized = cleanNode(schema);
  if (!sanitized.type) {
    sanitized.type = "object";
  }
  if (sanitized.type === "object" && !sanitized.properties) {
    sanitized.properties = {};
  }
  return sanitized;
}

function normalizeBaseUrl(baseUrl, fallback) {
  const raw = String(baseUrl || "").trim() || fallback;
  return raw.replace(/\/+$/, "");
}

const RETRY_DELAYS_MS = [2000, 4000];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithErrorHandling(url, init, providerLabel, onStatus = null) {
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    let response;
    try {
      response = await fetch(url, init);
    } catch (err) {
      throw new Error(
        `Error de red al conectar con ${providerLabel}: ${err?.message || "comprueba tu conexión a Internet."}`
      );
    }

    if (
      (response.status === 502 || response.status === 503 || response.status === 504) &&
      attempt < RETRY_DELAYS_MS.length
    ) {
      const waitMs = RETRY_DELAYS_MS[attempt];
      onStatus?.(
        `${providerLabel} saturado (HTTP ${response.status}), reintentando (${attempt + 1}/${RETRY_DELAYS_MS.length})...`
      );
      await sleep(waitMs);
      continue;
    }

    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }

    if (!response.ok) {
      const apiMsg =
        data?.error?.message ||
        data?.message ||
        (text ? text.slice(0, 260) : `HTTP ${response.status}`);

      if (response.status === 401 || response.status === 403) {
        throw new Error(
          `API Key inválida o sin permisos en ${providerLabel} (HTTP ${response.status}): ${apiMsg}`
        );
      }
      if (response.status === 404) {
        throw new Error(
          `Modelo o endpoint no encontrado en ${providerLabel} (HTTP 404): ${apiMsg}`
        );
      }
      if (response.status === 429) {
        throw new Error(
          `Límite de peticiones o cuota superado en ${providerLabel} (HTTP 429): ${apiMsg}`
        );
      }
      if (response.status === 503) {
        throw new Error(
          `${providerLabel} está saturado temporalmente (HTTP 503). Reintenta en unos segundos o elige otro modelo en el desplegable.`
        );
      }
      throw new Error(`Error de ${providerLabel} (HTTP ${response.status}): ${apiMsg}`);
    }

    if (!data) {
      throw new Error(`${providerLabel} devolvió una respuesta vacía o no JSON.`);
    }

    return data;
  }

  throw new Error(`No se pudo completar la petición con ${providerLabel}.`);
}

function normalizeInputSchemaForJsonTools(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }
  const cloned = { ...schema };
  if (!cloned.type) {
    cloned.type = "object";
  }
  if (cloned.type === "object" && !cloned.properties) {
    cloned.properties = {};
  }
  return cloned;
}

async function runClaudeLoop({
  model,
  apiKey,
  baseUrl,
  systemPrompt,
  userPrompt,
  mcpTools,
  maxRounds,
  onToolCall,
  onStatus
}) {
  const endpoint = `${normalizeBaseUrl(baseUrl, PROVIDER_CATALOG.claude.defaultBaseUrl)}/v1/messages`;
  const headers = {
    "Content-Type": "application/json",
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true"
  };

  const claudeTools = mcpTools.map((tool) => ({
    name: tool.name,
    description: tool.description || `Herramienta MCP ${tool.name}`,
    input_schema: normalizeInputSchemaForJsonTools(tool.inputSchema)
  }));

  const messages = [{ role: "user", content: userPrompt }];

  for (let round = 0; round < maxRounds; round += 1) {
    onStatus?.(`Consultando a Claude (${model})...`);

    const body = {
      model,
      max_tokens: 4096,
      system: systemPrompt,
      messages
    };
    if (claudeTools.length > 0) {
      body.tools = claudeTools;
    }

    const response = await fetchJsonWithErrorHandling(
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      },
      "Claude (Anthropic)",
      onStatus
    );

    const blocks = Array.isArray(response?.content) ? response.content : [];
    const toolUses = blocks.filter((b) => b?.type === "tool_use");

    if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
      const text = blocks
        .filter((b) => b?.type === "text" && typeof b.text === "string")
        .map((b) => b.text)
        .join("\n\n")
        .trim();
      if (!text) {
        throw new Error("Claude no devolvió texto en la respuesta final.");
      }
      return text;
    }

    messages.push({ role: "assistant", content: blocks });
    const toolResults = [];

    for (const block of toolUses) {
      onStatus?.(`Ejecutando en MCP: ${block.name}...`);
      const toolResult = await onToolCall(block.name, block.input || {});
      toolResults.push({
        type: "tool_result",
        tool_use_id: block.id,
        is_error: Boolean(toolResult.isError),
        content: toolResult.text
      });
    }

    messages.push({ role: "user", content: toolResults });
  }

  throw new Error(
    `Se alcanzó el límite máximo de ${maxRounds} rondas de herramientas MCP con Claude.`
  );
}

async function runGeminiLoop({
  model,
  apiKey,
  baseUrl,
  systemPrompt,
  userPrompt,
  mcpTools,
  maxRounds,
  onToolCall,
  onStatus
}) {
  const base = normalizeBaseUrl(baseUrl, PROVIDER_CATALOG.gemini.defaultBaseUrl);
  const endpoint = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const headers = {
    "Content-Type": "application/json",
    "x-goog-api-key": apiKey
  };

  const functionDeclarations = mcpTools.map((tool) => ({
    name: tool.name,
    description: tool.description || `Herramienta MCP ${tool.name}`,
    parameters: sanitizeSchemaForGemini(tool.inputSchema)
  }));

  const contents = [
    {
      role: "user",
      parts: [{ text: userPrompt }]
    }
  ];

  for (let round = 0; round < maxRounds; round += 1) {
    onStatus?.(`Consultando a Gemini (${model})...`);

    const body = {
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents
    };
    if (functionDeclarations.length > 0) {
      body.tools = [{ functionDeclarations }];
    }

    const response = await fetchJsonWithErrorHandling(
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      },
      "Gemini (Google)",
      onStatus
    );

    const candidate = response?.candidates?.[0];
    if (!candidate) {
      const blockReason = response?.promptFeedback?.blockReason;
      throw new Error(
        blockReason
          ? `Gemini bloqueó la solicitud (${blockReason}).`
          : "Gemini no devolvió candidatos de respuesta."
      );
    }

    const assistantContent = candidate.content || { role: "model", parts: [] };
    const parts = Array.isArray(assistantContent.parts) ? assistantContent.parts : [];
    const functionCalls = parts.filter((p) => p && p.functionCall);

    if (functionCalls.length === 0) {
      const text = parts
        .filter((p) => typeof p?.text === "string" && !p.thought)
        .map((p) => p.text)
        .join("\n\n")
        .trim();
      if (!text) {
        throw new Error("Gemini no devolvió texto en la respuesta final.");
      }
      return text;
    }

    // Preservar candidate.content intacto (incluyendo thoughtSignature)
    contents.push(assistantContent);

    const responseParts = [];
    for (const part of functionCalls) {
      const call = part.functionCall;
      onStatus?.(`Ejecutando en MCP: ${call.name}...`);
      const toolResult = await onToolCall(call.name, call.args || {});
      responseParts.push({
        functionResponse: {
          name: call.name,
          response: {
            result: toolResult.text,
            isError: Boolean(toolResult.isError)
          }
        }
      });
    }

    contents.push({
      role: "user",
      parts: responseParts
    });
  }

  throw new Error(
    `Se alcanzó el límite máximo de ${maxRounds} rondas de herramientas MCP con Gemini.`
  );
}

async function runOpenAiLoop({
  model,
  apiKey,
  baseUrl,
  systemPrompt,
  userPrompt,
  mcpTools,
  maxRounds,
  onToolCall,
  onStatus
}) {
  const endpoint = `${normalizeBaseUrl(baseUrl, PROVIDER_CATALOG.openai.defaultBaseUrl)}/chat/completions`;
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`
  };

  const openaiTools = mcpTools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description || `Herramienta MCP ${tool.name}`,
      parameters: normalizeInputSchemaForJsonTools(tool.inputSchema)
    }
  }));

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt }
  ];

  const isReasoningModel = /^(o\d|gpt-5|gpt-6)/i.test(model);

  for (let round = 0; round < maxRounds; round += 1) {
    onStatus?.(`Consultando a OpenAI (${model})...`);

    const body = {
      model,
      messages
    };
    if (isReasoningModel) {
      body.max_completion_tokens = 4096;
    } else {
      body.max_tokens = 4096;
    }
    if (openaiTools.length > 0) {
      body.tools = openaiTools;
      body.tool_choice = "auto";
    }

    const response = await fetchJsonWithErrorHandling(
      endpoint,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body)
      },
      "OpenAI",
      onStatus
    );

    const message = response?.choices?.[0]?.message;
    if (!message) {
      throw new Error("OpenAI no devolvió ningún mensaje en la respuesta.");
    }

    const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    if (toolCalls.length === 0) {
      const text = String(message.content || "").trim();
      if (!text) {
        throw new Error("OpenAI no devolvió texto en la respuesta final.");
      }
      return text;
    }

    messages.push({
      role: "assistant",
      content: message.content ?? null,
      tool_calls: toolCalls
    });

    for (const tc of toolCalls) {
      const toolName = tc.function?.name;
      let parsedArgs = {};
      if (tc.function?.arguments) {
        try {
          parsedArgs = JSON.parse(tc.function.arguments);
        } catch {
          parsedArgs = { _raw: tc.function.arguments };
        }
      }

      onStatus?.(`Ejecutando en MCP: ${toolName}...`);
      const toolResult = await onToolCall(toolName, parsedArgs);
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: toolResult.text
      });
    }
  }

  throw new Error(
    `Se alcanzó el límite máximo de ${maxRounds} rondas de herramientas MCP con OpenAI.`
  );
}

/**
 * Ejecuta el bucle agéntico completo contra el proveedor configurado.
 * @param {object} params
 * @returns {Promise<string>}
 */
export async function runAgentLoop({
  config,
  modelOverride = "",
  systemPrompt,
  userPrompt,
  mcpTools,
  onToolCall,
  onStatus
}) {
  const provider = config.provider;
  const model = String(modelOverride || "").trim() || getActiveModel(config, provider);
  const apiKey = getActiveApiKey(config, provider);
  const baseUrl = config?.baseUrls?.[provider] || "";
  const maxRounds = config?.maxToolRounds || 8;

  if (!apiKey) {
    throw new Error(`Falta configurar la API Key para ${provider}.`);
  }
  if (!model) {
    throw new Error(`Falta configurar el modelo para ${provider}.`);
  }

  const args = {
    model,
    apiKey,
    baseUrl,
    systemPrompt,
    userPrompt,
    mcpTools: mcpTools || [],
    maxRounds,
    onToolCall,
    onStatus
  };

  if (provider === "claude") {
    return runClaudeLoop(args);
  }
  if (provider === "gemini") {
    return runGeminiLoop(args);
  }
  if (provider === "openai") {
    return runOpenAiLoop(args);
  }

  throw new Error(`Proveedor de IA no soportado: ${provider}`);
}

/**
 * Consulta la API del proveedor para obtener los modelos disponibles en la cuenta/API key.
 * @param {object} params
 * @param {"claude"|"gemini"|"openai"} params.provider
 * @param {string} params.apiKey
 * @param {string} [params.baseUrl]
 * @returns {Promise<{ models: Array<{ id: string, label: string }> }>}
 */
export async function listProviderModels({ provider, apiKey, baseUrl = "" }) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey) {
    throw new Error("Introduce primero la API Key del proveedor seleccionado.");
  }

  const seen = new Set();
  const dedupe = (items) => {
    const out = [];
    for (const item of items) {
      if (item?.id && !seen.has(item.id)) {
        seen.add(item.id);
        out.push(item);
      }
    }
    return out;
  };

  if (provider === "gemini") {
    const base = normalizeBaseUrl(baseUrl, PROVIDER_CATALOG.gemini.defaultBaseUrl);
    const rawModels = [];
    let pageToken = "";

    for (let page = 0; page < 5; page += 1) {
      const qs = pageToken
        ? `pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
        : "pageSize=100";
      const data = await fetchJsonWithErrorHandling(
        `${base}/v1beta/models?${qs}`,
        {
          method: "GET",
          headers: {
            "x-goog-api-key": cleanKey
          }
        },
        "Gemini (Google)"
      );
      if (Array.isArray(data?.models)) {
        rawModels.push(...data.models);
      }
      if (!data?.nextPageToken) {
        break;
      }
      pageToken = data.nextPageToken;
    }

    const filtered = rawModels
      .filter((m) => {
        const methods = Array.isArray(m?.supportedGenerationMethods)
          ? m.supportedGenerationMethods
          : [];
        const id = String(m?.name || "").replace(/^models\//, "");
        return (
          methods.includes("generateContent") &&
          /^gemini-/i.test(id) &&
          !/(embedding|imagen|veo|aqa|tts|audio|image|live|robotics|computer-use|deep-research|lyria|vision)/i.test(
            id
          )
        );
      })
      .map((m) => {
        const id = String(m.name).replace(/^models\//, "");
        const display = m.displayName ? `${m.displayName} (${id})` : id;
        return { id, label: display };
      })
      .sort((a, b) => {
        const score = (id) => {
          const verMatch = id.match(/^gemini-(\d+(?:\.\d+)?)/i);
          const ver = verMatch ? parseFloat(verMatch[1]) : 0;
          const isLatest = /-latest$/i.test(id) ? 0.05 : 0;
          const isFlash = /flash/i.test(id) ? 0.01 : 0;
          return ver + isLatest + isFlash;
        };
        return score(b.id) - score(a.id) || a.id.localeCompare(b.id);
      });

    return { models: dedupe(filtered) };
  }

  if (provider === "claude") {
    const base = normalizeBaseUrl(baseUrl, PROVIDER_CATALOG.claude.defaultBaseUrl);
    const data = await fetchJsonWithErrorHandling(
      `${base}/v1/models?limit=100`,
      {
        method: "GET",
        headers: {
          "x-api-key": cleanKey,
          "anthropic-version": "2023-06-01",
          "anthropic-dangerous-direct-browser-access": "true"
        }
      },
      "Claude (Anthropic)"
    );

    const rawModels = Array.isArray(data?.data) ? data.data : [];
    const mapped = rawModels.map((m) => ({
      id: String(m.id),
      label: m.display_name ? `${m.display_name} (${m.id})` : String(m.id)
    }));
    return { models: dedupe(mapped) };
  }

  if (provider === "openai") {
    const base = normalizeBaseUrl(baseUrl, PROVIDER_CATALOG.openai.defaultBaseUrl);
    const data = await fetchJsonWithErrorHandling(
      `${base}/models`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${cleanKey}`
        }
      },
      "OpenAI"
    );

    const rawModels = Array.isArray(data?.data) ? data.data : [];
    const filtered = rawModels
      .filter((m) => {
        const id = String(m?.id || "");
        return (
          /^(gpt-|o\d|chatgpt-)/i.test(id) &&
          !/(realtime|audio|tts|transcribe|image|embedding|whisper|dall-e|moderation|search-api)/i.test(
            id
          )
        );
      })
      .sort((a, b) => (b.created || 0) - (a.created || 0))
      .map((m) => ({
        id: String(m.id),
        label: String(m.id)
      }));

    return { models: dedupe(filtered) };
  }

  throw new Error(`Proveedor de IA no soportado: ${provider}`);
}
