/**
 * Cliente MCP (Model Context Protocol) sobre Streamable HTTP (JSON-RPC 2.0).
 * Soporta respuestas JSON directas y Server-Sent Events (text/event-stream),
 * gestión de Mcp-Session-Id, renovación tras HTTP 404 y paginación en tools/list.
 */

import { normalizeMcpUrl } from "./config.js";

const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export class McpClient {
  /**
   * @param {object} options
   * @param {string} options.url
   * @param {"none"|"bearer"|"header"} [options.authType]
   * @param {string} [options.authHeader]
   * @param {string} [options.authToken]
   * @param {number} [options.timeoutMs]
   */
  constructor({
    url,
    authType = "none",
    authHeader = "X-API-Key",
    authToken = "",
    timeoutMs = 30000
  }) {
    this.url = normalizeMcpUrl(url);
    this.authType = authType;
    this.authHeader = String(authHeader || "X-API-Key").trim();
    this.authToken = String(authToken || "").trim();
    this.timeoutMs = timeoutMs;

    this.sessionId = null;
    this.protocolVersion = DEFAULT_PROTOCOL_VERSION;
    this.serverInfo = null;
    this.capabilities = null;
    this.initialized = false;
    this._nextId = 1;
  }

  /**
   * Construye cabeceras base incluyendo autenticación y sesión MCP.
   * @param {boolean} includeSession
   * @returns {Record<string, string>}
   */
  _buildHeaders(includeSession = true) {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream"
    };

    if (this.authType === "bearer" && this.authToken) {
      headers["Authorization"] = `Bearer ${this.authToken}`;
    } else if (this.authType === "header" && this.authHeader && this.authToken) {
      headers[this.authHeader] = this.authToken;
    }

    if (includeSession && this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
    }
    if (this.initialized && this.protocolVersion) {
      headers["MCP-Protocol-Version"] = this.protocolVersion;
    }

    return headers;
  }

  /**
   * Parsea una respuesta SSE (`text/event-stream`) y extrae los mensajes JSON-RPC.
   * @param {string} sseText
   * @param {number|string|null} targetId
   * @returns {object|null}
   */
  _parseSseResponse(sseText, targetId) {
    const normalized = sseText.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const blocks = normalized.split("\n\n");
    const parsedMessages = [];

    for (const block of blocks) {
      if (!block.trim()) {
        continue;
      }
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (!line || line.startsWith(":")) {
          continue;
        }
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) {
        continue;
      }
      const payload = dataLines.join("\n").trim();
      if (!payload || payload === "[DONE]") {
        continue;
      }
      try {
        const msg = JSON.parse(payload);
        if (Array.isArray(msg)) {
          parsedMessages.push(...msg);
        } else {
          parsedMessages.push(msg);
        }
      } catch {
        // Ignorar eventos no JSON (keepalives o texto informativo)
      }
    }

    if (targetId !== null && targetId !== undefined) {
      const exact = parsedMessages.find((m) => m && m.id === targetId);
      if (exact) {
        return exact;
      }
    }
    // Último mensaje que contenga result o error
    for (let i = parsedMessages.length - 1; i >= 0; i -= 1) {
      const m = parsedMessages[i];
      if (m && ("result" in m || "error" in m)) {
        return m;
      }
    }
    return parsedMessages[0] || null;
  }

  /**
   * Ejecuta una petición POST JSON-RPC contra el endpoint MCP.
   * @param {object} payload
   * @param {object} [opts]
   * @param {boolean} [opts.isNotification]
   * @param {boolean} [opts.retryOnSessionExpired]
   * @returns {Promise<any>}
   */
  async _postJsonRpc(payload, { isNotification = false, retryOnSessionExpired = true } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let response;
    try {
      response = await fetch(this.url, {
        method: "POST",
        headers: this._buildHeaders(payload.method !== "initialize"),
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (err) {
      if (err?.name === "AbortError") {
        throw new Error(`Tiempo de espera agotado al conectar con el MCP (${this.url}).`);
      }
      throw new Error(
        `No se pudo conectar con el servidor MCP (${this.url}): ${err?.message || "error de red"}.`
      );
    } finally {
      clearTimeout(timer);
    }

    const newSessionId = response.headers.get("Mcp-Session-Id");
    if (newSessionId) {
      this.sessionId = newSessionId.trim();
    }

    // Si la sesión caducó en el servidor (404 con sesión previa), re-inicializamos una vez
    if (
      response.status === 404 &&
      this.sessionId &&
      retryOnSessionExpired &&
      payload.method !== "initialize"
    ) {
      this.sessionId = null;
      this.initialized = false;
      await this.initialize();
      return this._postJsonRpc(payload, { isNotification, retryOnSessionExpired: false });
    }

    if (response.status === 401 || response.status === 403) {
      throw new Error(
        `Acceso denegado por el servidor MCP (HTTP ${response.status}). Revisa el token o cabecera de autenticación.`
      );
    }

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      throw new Error(
        `El servidor MCP devolvió HTTP ${response.status}${errorBody ? `: ${errorBody.slice(0, 240)}` : "."}`
      );
    }

    if (response.status === 202 || response.status === 204 || isNotification) {
      return null;
    }

    const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
    const rawText = await response.text();
    if (!rawText.trim()) {
      return null;
    }

    let rpcMessage = null;
    if (contentType.includes("text/event-stream") || rawText.trimStart().startsWith("event:") || rawText.trimStart().startsWith("data:")) {
      rpcMessage = this._parseSseResponse(rawText, payload.id);
    } else {
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new Error(`Respuesta no válida del servidor MCP (no es JSON ni SSE): ${rawText.slice(0, 180)}`);
      }
      if (Array.isArray(parsed)) {
        rpcMessage = parsed.find((item) => item && item.id === payload.id) || parsed[0];
      } else {
        rpcMessage = parsed;
      }
    }

    if (!rpcMessage) {
      throw new Error("El servidor MCP devolvió una respuesta vacía sin resultado JSON-RPC.");
    }

    if (rpcMessage.error) {
      const msg = rpcMessage.error.message || JSON.stringify(rpcMessage.error);
      throw new Error(`Error del servidor MCP (${rpcMessage.error.code ?? "RPC"}): ${msg}`);
    }

    return rpcMessage.result;
  }

  async _request(method, params = {}) {
    const id = this._nextId++;
    return this._postJsonRpc({
      jsonrpc: "2.0",
      id,
      method,
      params
    });
  }

  async _notify(method, params) {
    const payload = {
      jsonrpc: "2.0",
      method
    };
    if (params !== undefined) {
      payload.params = params;
    }
    return this._postJsonRpc(payload, { isNotification: true });
  }

  /**
   * Ejecuta el handshake MCP (`initialize` + `notifications/initialized`).
   */
  async initialize() {
    this.sessionId = null;
    this.initialized = false;

    const result = await this._request("initialize", {
      protocolVersion: DEFAULT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: {
        name: "infoal-thunderbird-addon",
        version: "1.0.0"
      }
    });

    if (result?.protocolVersion) {
      this.protocolVersion = result.protocolVersion;
    }
    this.serverInfo = result?.serverInfo || { name: "Servidor MCP", version: "" };
    this.capabilities = result?.capabilities || {};
    this.initialized = true;

    try {
      await this._notify("notifications/initialized");
    } catch {
      // Algunos servidores no requieren o ignoran notificaciones; no es fatal tras initialize OK
    }

    return result;
  }

  /**
   * Lista todas las tools disponibles en el servidor MCP (con soporte de cursor).
   * @returns {Promise<Array<{ name: string, description: string, inputSchema: object }>>}
   */
  async listTools() {
    if (!this.initialized) {
      await this.initialize();
    }

    const allTools = [];
    let cursor = undefined;

    for (let page = 0; page < 20; page += 1) {
      const params = cursor ? { cursor } : {};
      const result = await this._request("tools/list", params);
      const tools = Array.isArray(result?.tools) ? result.tools : [];
      for (const tool of tools) {
        allTools.push({
          name: String(tool.name),
          description: String(tool.description || ""),
          inputSchema:
            tool.inputSchema && typeof tool.inputSchema === "object"
              ? tool.inputSchema
              : { type: "object", properties: {} }
        });
      }
      if (!result?.nextCursor) {
        break;
      }
      cursor = result.nextCursor;
    }

    return allTools;
  }

  /**
   * Ejecuta una tool en el servidor MCP y normaliza su salida en texto legible.
   * @param {string} name
   * @param {object} [args]
   * @returns {Promise<{ raw: any, text: string, isError: boolean }>}
   */
  async callTool(name, args = {}) {
    if (!this.initialized) {
      await this.initialize();
    }

    const result = await this._request("tools/call", {
      name,
      arguments: args && typeof args === "object" ? args : {}
    });

    const isError = Boolean(result?.isError);
    const contentBlocks = Array.isArray(result?.content) ? result.content : [];
    const parts = [];

    for (const block of contentBlocks) {
      if (!block || typeof block !== "object") {
        continue;
      }
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (block.type === "resource" && block.resource) {
        const resText = block.resource.text || JSON.stringify(block.resource);
        parts.push(resText);
      } else if (block.type === "image") {
        parts.push(`[Imagen ${block.mimeType || "binaria"}]`);
      } else {
        parts.push(JSON.stringify(block));
      }
    }

    if (parts.length === 0 && result?.structuredContent !== undefined) {
      parts.push(JSON.stringify(result.structuredContent, null, 2));
    }

    const text = parts.length > 0 ? parts.join("\n\n") : JSON.stringify(result ?? {});
    return {
      raw: result,
      text,
      isError
    };
  }

  /**
   * Prueba la conexión MCP completa y devuelve metadatos y herramientas descubiertas.
   */
  async testConnection() {
    await this.initialize();
    const tools = await this.listTools();
    return {
      ok: true,
      serverInfo: this.serverInfo,
      protocolVersion: this.protocolVersion,
      tools
    };
  }

  /**
   * Cierra la sesión HTTP MCP si existe `Mcp-Session-Id` (mejor esfuerzo).
   */
  async close() {
    if (!this.sessionId) {
      return;
    }
    const sid = this.sessionId;
    this.sessionId = null;
    this.initialized = false;
    try {
      await fetch(this.url, {
        method: "DELETE",
        headers: {
          ...this._buildHeaders(false),
          "Mcp-Session-Id": sid
        }
      });
    } catch {
      // Muchos servidores MCP no implementan DELETE; ignorar
    }
  }
}
