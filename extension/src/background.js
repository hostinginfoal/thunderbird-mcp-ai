/**
 * Script de fondo (MV3 Event Page) para Infoal MCP AI.
 * Ejecuta todas las llamadas al MCP y a los proveedores de IA para que
 * el proceso continúe aunque el usuario cierre el popup.
 */

import { loadConfig, saveConfig, validateConfig } from "./lib/config.js";
import { listProviderModels } from "./lib/llm-providers.js";
import { McpClient } from "./lib/mcp-client.js";
import {
  extractCurrentDraftFromComposeDetails,
  getEmailThreadContext,
  injectReplyIntoComposeDetails
} from "./lib/email-thread.js";
import {
  clearJobState,
  deleteComposeSession,
  getComposeSession,
  getJobState,
  saveComposeSession,
  setJobState
} from "./lib/session-store.js";
import { generateEmailReply, reviseEmailReply } from "./lib/agent.js";

const ext = globalThis.messenger ?? globalThis.browser;
const runningPromises = new Map();

async function getDisplayedMessageSafe(tabId) {
  if (typeof ext.messageDisplay?.getDisplayedMessages === "function") {
    const result = await ext.messageDisplay.getDisplayedMessages(tabId);
    if (Array.isArray(result)) {
      return result[0] || null;
    }
    return result?.messages?.[0] || null;
  }
  if (typeof ext.messageDisplay?.getDisplayedMessage === "function") {
    return ext.messageDisplay.getDisplayedMessage(tabId);
  }
  return null;
}

async function setActionBadge(apiNamespace, tabId, text, color = "#2563eb") {
  try {
    if (!apiNamespace?.setBadgeText) {
      return;
    }
    await apiNamespace.setBadgeText({ tabId, text });
    if (text && apiNamespace.setBadgeBackgroundColor) {
      await apiNamespace.setBadgeBackgroundColor({ tabId, color });
    }
  } catch {
    // La pestaña puede haberse cerrado o la API de badge no estar disponible
  }
}

function broadcastJobUpdate(jobKey, state) {
  ext.runtime
    .sendMessage({
      type: "JOB_UPDATE",
      jobKey,
      state
    })
    .catch(() => {
      // No hay ningún popup escuchando en este momento
    });
}

async function updateJob(jobKey, partial) {
  const next = await setJobState(jobKey, partial);
  broadcastJobUpdate(jobKey, next);
  return next;
}

ext.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === "install") {
    try {
      await ext.runtime.openOptionsPage();
    } catch {
      // Ignorar si no hay ventana activa aún
    }
  }
});

ext.tabs.onRemoved.addListener((tabId) => {
  deleteComposeSession(tabId).catch(() => {});
  clearJobState(`compose:${tabId}`).catch(() => {});
  clearJobState(`reply:${tabId}`).catch(() => {});
});

async function runGenerateReplyJob({ tabId, replyType, extraInstruction, modelOverride }) {
  const jobKey = `reply:${tabId}`;
  const config = await loadConfig();
  const validation = validateConfig(config);
  if (!validation.valid) {
    throw new Error(validation.errors[0]);
  }

  await setActionBadge(ext.messageDisplayAction, tabId, "...", "#2563eb");
  await updateJob(jobKey, {
    status: "running",
    stage: "Leyendo correo y su hilo...",
    mcpLog: [],
    error: null,
    composeTabId: null
  });

  try {
    const displayed = await getDisplayedMessageSafe(tabId);
    if (!displayed) {
      throw new Error("No hay ningún correo visible en esta pestaña.");
    }

    const threadContext = await getEmailThreadContext(displayed, config.includeThread);

    const result = await generateEmailReply({
      config,
      threadContext,
      extraInstruction,
      modelOverride,
      onProgress: ({ stage, mcpLog }) => {
        updateJob(jobKey, {
          status: "running",
          stage,
          mcpLog: [...mcpLog]
        }).catch(() => {});
      }
    });

    await updateJob(jobKey, {
      status: "running",
      stage: "Abriendo ventana de respuesta en Thunderbird...",
      mcpLog: result.mcpLog
    });

    const effectiveReplyType = replyType || config.replyType || "replyToSender";
    const composeTab = await ext.compose.beginReply(displayed.id, effectiveReplyType);
    const details = await ext.compose.getComposeDetails(composeTab.id);

    const { update, originalSuffix } = injectReplyIntoComposeDetails(
      details,
      result.draft,
      null
    );
    await ext.compose.setComposeDetails(composeTab.id, update);

    await saveComposeSession(composeTab.id, {
      sourceMessageId: displayed.id,
      subject: threadContext.subject,
      author: threadContext.author,
      threadContext,
      lastDraft: result.draft,
      originalSuffix,
      mcpLog: result.mcpLog,
      history: []
    });

    await setActionBadge(ext.messageDisplayAction, tabId, "", "#2563eb");
    await updateJob(jobKey, {
      status: "done",
      stage: "Borrador listo en la ventana de redacción.",
      mcpLog: result.mcpLog,
      composeTabId: composeTab.id,
      provider: result.provider,
      model: result.model
    });
  } catch (err) {
    await setActionBadge(ext.messageDisplayAction, tabId, "!", "#dc2626");
    await updateJob(jobKey, {
      status: "error",
      stage: "Error al generar la respuesta.",
      error: err?.message || String(err)
    });
  }
}

async function runReviseReplyJob({ tabId, correction, saveToMcp, modelOverride }) {
  const jobKey = `compose:${tabId}`;
  const config = await loadConfig();
  const validation = validateConfig(config);
  if (!validation.valid) {
    throw new Error(validation.errors[0]);
  }

  await setActionBadge(ext.composeAction, tabId, "...", "#2563eb");
  await updateJob(jobKey, {
    status: "running",
    stage: "Leyendo borrador actual...",
    mcpLog: [],
    error: null
  });

  try {
    const details = await ext.compose.getComposeDetails(tabId);
    const session = (await getComposeSession(tabId)) || {
      composeTabId: tabId,
      threadContext: null,
      originalSuffix: null,
      mcpLog: [],
      history: []
    };

    const currentDraft = extractCurrentDraftFromComposeDetails(
      details,
      session.originalSuffix ?? null
    );

    const result = await reviseEmailReply({
      config,
      threadContext: session.threadContext,
      currentDraft,
      composeMeta: {
        subject: details.subject || session.subject || "",
        to: details.to || []
      },
      correction,
      saveToMcp,
      previousHistory: session.history || [],
      modelOverride,
      onProgress: ({ stage, mcpLog }) => {
        updateJob(jobKey, {
          status: "running",
          stage,
          mcpLog: [...mcpLog]
        }).catch(() => {});
      }
    });

    await updateJob(jobKey, {
      status: "running",
      stage: "Actualizando borrador en Thunderbird...",
      mcpLog: result.mcpLog
    });

    const latestDetails = await ext.compose.getComposeDetails(tabId);
    const { update, originalSuffix } = injectReplyIntoComposeDetails(
      latestDetails,
      result.draft,
      session.originalSuffix ?? null
    );
    await ext.compose.setComposeDetails(tabId, update);

    const combinedLog = [...(session.mcpLog || []), ...result.mcpLog];
    const updatedHistory = [
      ...(session.history || []),
      {
        correction,
        savedToMcp: Boolean(saveToMcp),
        mcpToolsUsed: result.mcpLog.map((item) => item.tool),
        timestamp: Date.now()
      }
    ];

    await saveComposeSession(tabId, {
      ...session,
      subject: latestDetails.subject || session.subject || "",
      lastDraft: result.draft,
      originalSuffix,
      mcpLog: combinedLog,
      history: updatedHistory
    });

    await setActionBadge(ext.composeAction, tabId, "", "#2563eb");
    await updateJob(jobKey, {
      status: "done",
      stage: "Borrador reescrito y actualizado.",
      mcpLog: result.mcpLog,
      savedToMcp: Boolean(saveToMcp),
      provider: result.provider,
      model: result.model
    });
  } catch (err) {
    await setActionBadge(ext.composeAction, tabId, "!", "#dc2626");
    await updateJob(jobKey, {
      status: "error",
      stage: "Error al corregir el borrador.",
      error: err?.message || String(err)
    });
  }
}

function startBackgroundJob(jobKey, runner) {
  if (runningPromises.has(jobKey)) {
    return;
  }
  const promise = Promise.resolve()
    .then(runner)
    .finally(() => {
      runningPromises.delete(jobKey);
    });
  runningPromises.set(jobKey, promise);
}

ext.runtime.onMessage.addListener((message) => {
  if (!message || typeof message !== "object") {
    return undefined;
  }

  switch (message.type) {
    case "GET_CONFIG":
      return loadConfig();

    case "SAVE_CONFIG":
      return saveConfig(message.config || {});

    case "OPEN_OPTIONS":
      return ext.runtime.openOptionsPage();

    case "TEST_MCP":
      return (async () => {
        const cfg = message.config ? message.config : await loadConfig();
        const client = new McpClient({
          url: cfg.mcpUrl,
          authType: cfg.mcpAuthType,
          authHeader: cfg.mcpAuthHeader,
          authToken: cfg.mcpAuthToken
        });
        try {
          return await client.testConnection();
        } finally {
          await client.close();
        }
      })();

    case "LIST_MODELS":
      return listProviderModels({
        provider: message.provider,
        apiKey: message.apiKey,
        baseUrl: message.baseUrl
      });

    case "GET_DISPLAYED_EMAIL_SUMMARY":
      return (async () => {
        const config = await loadConfig();
        const validation = validateConfig(config);
        const displayed = await getDisplayedMessageSafe(message.tabId);
        const job = await getJobState(`reply:${message.tabId}`);
        return {
          config,
          validation,
          job,
          email: displayed
            ? {
                id: displayed.id,
                subject: displayed.subject || "(Sin asunto)",
                author: displayed.author || "(Remitente desconocido)",
                date: displayed.date ? new Date(displayed.date).toLocaleString("es-ES") : ""
              }
            : null
        };
      })();

    case "GET_JOB_STATE":
      return getJobState(message.jobKey);

    case "CLEAR_JOB_STATE":
      return clearJobState(message.jobKey);

    case "START_GENERATE_REPLY": {
      const jobKey = `reply:${message.tabId}`;
      startBackgroundJob(jobKey, () =>
        runGenerateReplyJob({
          tabId: message.tabId,
          replyType: message.replyType,
          extraInstruction: message.extraInstruction || "",
          modelOverride: message.modelOverride || ""
        })
      );
      return Promise.resolve({ started: true, jobKey });
    }

    case "GET_COMPOSE_STATE":
      return (async () => {
        const config = await loadConfig();
        const validation = validateConfig(config);
        const details = await ext.compose.getComposeDetails(message.tabId);
        const session = await getComposeSession(message.tabId);
        const job = await getJobState(`compose:${message.tabId}`);
        const currentDraft = extractCurrentDraftFromComposeDetails(
          details,
          session?.originalSuffix ?? null
        );
        return {
          config,
          validation,
          job,
          composeMeta: {
            subject: details.subject || "(Sin asunto)",
            to: details.to || [],
            isPlainText: Boolean(details.isPlainText)
          },
          currentDraftPreview: currentDraft.slice(0, 260),
          hasDraftContent: Boolean(currentDraft.trim()),
          session
        };
      })();

    case "START_REVISE_REPLY": {
      const jobKey = `compose:${message.tabId}`;
      startBackgroundJob(jobKey, () =>
        runReviseReplyJob({
          tabId: message.tabId,
          correction: message.correction || "",
          saveToMcp: Boolean(message.saveToMcp),
          modelOverride: message.modelOverride || ""
        })
      );
      return Promise.resolve({ started: true, jobKey });
    }

    default:
      return undefined;
  }
});
