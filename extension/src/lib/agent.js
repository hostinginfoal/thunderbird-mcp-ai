/**
 * Orquestador de alto nivel entre el servidor MCP y los modelos de IA
 * para redactar respuestas iniciales, consultar/guardar conocimiento y aprender de correcciones.
 */

import { getActiveModel } from "./config.js";
import { McpClient } from "./mcp-client.js";
import { runAgentLoop } from "./llm-providers.js";

function sanitizeDraftOutput(text) {
  let out = String(text || "").trim();
  // Si el modelo envolvió la respuesta en bloques markdown ```...```
  const fenced = out.match(/^```(?:\w+)?\n([\s\S]*?)\n```$/);
  if (fenced) {
    out = fenced[1].trim();
  }
  return out;
}

function buildReplySystemPrompt(config, threadContext, mcpTools) {
  const toolListText =
    mcpTools.length > 0
      ? mcpTools.map((t) => `- ${t.name}: ${t.description || "(sin descripción)"}`).join("\n")
      : "(No hay herramientas MCP disponibles en este servidor)";

  const identityNote =
    threadContext.myIdentities?.length > 0
      ? `Identidad(es) del usuario que responde: ${threadContext.myIdentities.join(", ")}.`
      : "";

  const saveRule = config.autoSaveEmailKnowledge
    ? `3. GUARDADO AUTOMÁTICO DE CONOCIMIENTO: Si en el hilo del correo hay información nueva, útil y duradera (por ejemplo: nuevos datos técnicos de un cliente, decisiones tomadas, accesos no sensibles, acuerdos, fechas de entrega o contexto relevante de proyecto), guárdala en el MCP usando la herramienta de escritura/guardado disponible ANTES de dar la respuesta final. No guardes saludos ni obviedades sin valor futuro.`
    : `3. Solo guarda información en el MCP si el usuario lo pide explícitamente en las instrucciones adicionales.`;

  const customNotes = String(config.customInstructions || "").trim()
    ? `\nINSTRUCCIONES PERSONALIZADAS DEL EQUIPO:\n${config.customInstructions.trim()}\n`
    : "";

  return `Eres el asistente inteligente de correo electrónico del equipo.
${identityNote}

HERRAMIENTAS MCP DISPONIBLES:
${toolListText}

REGLAS DE OBLIGADO CUMPLIMIENTO:
1. CONSULTA SIEMPRE EL MCP ANTES DE REDACTAR: Usa las herramientas MCP disponibles para buscar conocimiento previo, procedimientos, precios, datos del cliente o correcciones/lecciones aprendidas anteriormente relacionadas con el asunto o remitente.
2. NO INVENTES DATOS: No inventes precios, fechas, procedimientos ni información que no esté respaldada por el hilo del correo o por las herramientas MCP. Si falta algún dato imprescindible, indícalo con claridad y educación en el borrador o sugiere confirmarlo.
${saveRule}
4. FORMATO DE SALIDA:
   - Devuelve ÚNICAMENTE el cuerpo del correo de respuesta listo para insertar en Thunderbird.
   - NO incluyas líneas de "Asunto:", "Para:", ni encabezados técnicos.
   - NO incluyas explicaciones meta como "Aquí tienes el borrador:" ni bloques de código markdown.
   - NO repitas el historial citado del correo ni añadas una firma corporativa completa si Thunderbird ya añade la suya (puedes cerrar con una despedida breve y natural).
   - Responde en el mismo idioma que el correo recibido (español por defecto).
${customNotes}`.trim();
}

function buildReviseSystemPrompt(config, mcpTools, saveToMcp) {
  const toolListText =
    mcpTools.length > 0
      ? mcpTools.map((t) => `- ${t.name}: ${t.description || "(sin descripción)"}`).join("\n")
      : "(No hay herramientas MCP disponibles en este servidor)";

  const saveStep = saveToMcp
    ? `1. PASO OBLIGATORIO — GUARDAR APRENDIZAJE EN EL MCP:
   El usuario acaba de corregir el borrador. Antes de reescribir la respuesta, identifica el dato actualizado, regla, criterio, tono o lección que se desprende de su corrección y GUÁRDALO AUTOMÁTICAMENTE en el MCP usando la herramienta de guardado/actualización correspondiente para que futuras respuestas ya apliquen este conocimiento.`
    : `1. En esta revisión el usuario ha desactivado el guardado automático en el MCP; NO modifiques la base de conocimiento del MCP salvo que sea imprescindible consultar datos.`;

  const customNotes = String(config.customInstructions || "").trim()
    ? `\nINSTRUCCIONES PERSONALIZADAS DEL EQUIPO:\n${config.customInstructions.trim()}\n`
    : "";

  return `Eres el asistente inteligente de correo electrónico del equipo. Tu tarea es corregir y reescribir un borrador existente siguiendo las indicaciones exactas del usuario.

HERRAMIENTAS MCP DISPONIBLES:
${toolListText}

REGLAS DE OBLIGADO CUMPLIMIENTO:
${saveStep}
2. Si la corrección requiere verificar algún dato adicional en el MCP, consulta primero las herramientas pertinentes.
3. Reescribe el borrador completo incorporando todas las correcciones solicitadas, manteniendo coherencia con el hilo original (si lo hay) y el resto del texto que siga siendo válido.
4. FORMATO DE SALIDA:
   - Devuelve ÚNICAMENTE el texto final del cuerpo del correo corregido.
   - NO incluyas "Asunto:", explicaciones previas ("He guardado la corrección y aquí tienes..."), ni bloques markdown.
   - Responde en el mismo idioma que el borrador/correo.
${customNotes}`.trim();
}

/**
 * Conecta con el MCP, analiza el hilo y genera el borrador inicial.
 */
export async function generateEmailReply({
  config,
  threadContext,
  extraInstruction = "",
  modelOverride = "",
  onProgress
}) {
  const mcpClient = new McpClient({
    url: config.mcpUrl,
    authType: config.mcpAuthType,
    authHeader: config.mcpAuthHeader,
    authToken: config.mcpAuthToken
  });

  const mcpLog = [];

  try {
    onProgress?.({ stage: "Conectando con el servidor MCP...", mcpLog });
    await mcpClient.initialize();

    onProgress?.({ stage: "Descubriendo herramientas MCP...", mcpLog });
    const mcpTools = await mcpClient.listTools();

    const systemPrompt = buildReplySystemPrompt(config, threadContext, mcpTools);
    const extraBlock = String(extraInstruction || "").trim()
      ? `\n\nINSTRUCCIÓN ADICIONAL DEL USUARIO PARA ESTA RESPUESTA:\n${extraInstruction.trim()}`
      : "";

    const userPrompt = `Analiza el siguiente ${
      threadContext.threadCount > 1 ? "hilo de correo" : "correo"
    }, consulta el MCP para obtener todo el contexto/conocimiento relevante (y guarda datos nuevos útiles si procede) y redacta el borrador de respuesta.\n\n${threadContext.formattedThread}${extraBlock}`;

    const rawDraft = await runAgentLoop({
      config,
      modelOverride,
      systemPrompt,
      userPrompt,
      mcpTools,
      onStatus: (stage) => onProgress?.({ stage, mcpLog }),
      onToolCall: async (toolName, args) => {
        let result;
        try {
          result = await mcpClient.callTool(toolName, args);
        } catch (err) {
          result = {
            text: `Error al ejecutar la herramienta ${toolName}: ${err.message}`,
            isError: true
          };
        }
        mcpLog.push({
          tool: toolName,
          args,
          resultPreview: result.text.slice(0, 320),
          isError: Boolean(result.isError),
          timestamp: Date.now()
        });
        onProgress?.({ stage: `MCP ejecutó: ${toolName}`, mcpLog });
        return result;
      }
    });

    return {
      draft: sanitizeDraftOutput(rawDraft),
      mcpLog,
      provider: config.provider,
      model: String(modelOverride || "").trim() || getActiveModel(config),
      toolsAvailableCount: mcpTools.length
    };
  } finally {
    await mcpClient.close();
  }
}

/**
 * Conecta con el MCP, guarda automáticamente la corrección (si saveToMcp=true)
 * y reescribe el borrador actual.
 */
export async function reviseEmailReply({
  config,
  threadContext,
  currentDraft,
  composeMeta,
  correction,
  saveToMcp,
  previousHistory = [],
  modelOverride = "",
  onProgress
}) {
  const mcpClient = new McpClient({
    url: config.mcpUrl,
    authType: config.mcpAuthType,
    authHeader: config.mcpAuthHeader,
    authToken: config.mcpAuthToken
  });

  const mcpLog = [];

  try {
    onProgress?.({ stage: "Conectando con el servidor MCP...", mcpLog });
    await mcpClient.initialize();

    onProgress?.({ stage: "Descubriendo herramientas MCP...", mcpLog });
    const mcpTools = await mcpClient.listTools();

    const systemPrompt = buildReviseSystemPrompt(config, mcpTools, Boolean(saveToMcp));

    const historyText =
      Array.isArray(previousHistory) && previousHistory.length > 0
        ? `\nHISTORIAL DE CORRECCIONES PREVIAS EN ESTE BORRADOR:\n${previousHistory
            .map((h, idx) => `${idx + 1}. "${h.correction}"`)
            .join("\n")}\n`
        : "";

    const threadSection = threadContext?.formattedThread
      ? `CONTEXTO DEL CORREO / HILO ORIGINAL:\n${threadContext.formattedThread}`
      : `METADATOS DEL CORREO EN REDACCIÓN:\nAsunto: ${composeMeta?.subject || "(Sin asunto)"}\nPara: ${(composeMeta?.to || []).join(", ")}`;

    const userPrompt = `${threadSection}
${historyText}
BORRADOR ACTUAL EN LA VENTANA DE REDACCIÓN:
"""
${currentDraft || "(Borrador vacío)"}
"""

CORRECCIÓN / INSTRUCCIÓN DEL USUARIO:
"""
${correction}
"""

${
  saveToMcp
    ? "Recuerda: primero guarda en el MCP el conocimiento o regla derivada de esta corrección, y después devuelve el borrador reescrito."
    : "Reescribe el borrador aplicando la corrección."
}`;

    const rawDraft = await runAgentLoop({
      config,
      modelOverride,
      systemPrompt,
      userPrompt,
      mcpTools,
      onStatus: (stage) => onProgress?.({ stage, mcpLog }),
      onToolCall: async (toolName, args) => {
        let result;
        try {
          result = await mcpClient.callTool(toolName, args);
        } catch (err) {
          result = {
            text: `Error al ejecutar la herramienta ${toolName}: ${err.message}`,
            isError: true
          };
        }
        mcpLog.push({
          tool: toolName,
          args,
          resultPreview: result.text.slice(0, 320),
          isError: Boolean(result.isError),
          timestamp: Date.now()
        });
        onProgress?.({ stage: `MCP ejecutó: ${toolName}`, mcpLog });
        return result;
      }
    });

    return {
      draft: sanitizeDraftOutput(rawDraft),
      mcpLog,
      provider: config.provider,
      model: String(modelOverride || "").trim() || getActiveModel(config),
      toolsAvailableCount: mcpTools.length
    };
  } finally {
    await mcpClient.close();
  }
}
