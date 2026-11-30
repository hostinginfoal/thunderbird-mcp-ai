/**
 * Extracción de hilos de correo en Thunderbird e inserción/lectura segura
 * de borradores en la ventana de redacción (preservando firmas y citas).
 */

const ext = globalThis.messenger ?? globalThis.browser;
const MAX_SINGLE_BODY_CHARS = 6000;
const MAX_TOTAL_THREAD_CHARS = 24000;
const MAX_THREAD_MESSAGES = 10;
const AI_WRAPPER_ATTR = "data-infoal-ai-reply";

function htmlToPlainText(html) {
  if (!html) {
    return "";
  }
  if (typeof DOMParser !== "undefined") {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(html, "text/html");
      doc.querySelectorAll("script, style, noscript").forEach((el) => el.remove());
      doc.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
      doc.querySelectorAll("p, div, li, tr, h1, h2, h3, h4, h5, h6, blockquote").forEach((el) => {
        el.append("\n");
      });
      const text = doc.body?.textContent || "";
      return text
        .replace(/\u00a0/g, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    } catch {
      // fallback regex abajo
    }
  }
  return String(html)
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function collectParts(part, plainParts, htmlParts) {
  if (!part || typeof part !== "object") {
    return;
  }
  const ctype = String(part.contentType || "").toLowerCase();
  if (typeof part.body === "string" && part.body.trim()) {
    if (ctype.startsWith("text/plain")) {
      plainParts.push(part.body);
    } else if (ctype.startsWith("text/html")) {
      htmlParts.push(part.body);
    }
  }
  if (Array.isArray(part.parts)) {
    for (const child of part.parts) {
      collectParts(child, plainParts, htmlParts);
    }
  }
}

/**
 * Extrae el cuerpo de texto legible de un MessagePart obtenido con messages.getFull().
 * @param {object} fullPart
 * @returns {string}
 */
export function extractBodyFromFullMessage(fullPart) {
  const plainParts = [];
  const htmlParts = [];
  collectParts(fullPart, plainParts, htmlParts);

  let text = "";
  if (plainParts.length > 0) {
    text = plainParts.join("\n\n").trim();
  } else if (htmlParts.length > 0) {
    text = htmlParts.map(htmlToPlainText).filter(Boolean).join("\n\n").trim();
  }

  text = text.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length > MAX_SINGLE_BODY_CHARS) {
    text = `${text.slice(0, MAX_SINGLE_BODY_CHARS)}\n[... contenido recortado por longitud ...]`;
  }
  return text || "(Correo sin contenido textual)";
}

function parseMessageIdsFromHeader(values) {
  if (!Array.isArray(values)) {
    return [];
  }
  const ids = [];
  for (const val of values) {
    const matches = String(val || "").match(/<[^>]+>/g);
    if (matches) {
      for (const m of matches) {
        ids.push(m.slice(1, -1).trim());
      }
    } else if (String(val || "").trim()) {
      ids.push(String(val).trim().replace(/^<|>$/g, ""));
    }
  }
  return ids;
}

function stripSubjectPrefixes(subject) {
  return String(subject || "")
    .replace(/^(\s*(re|rv|fw|fwd|aw|wg)\s*:\s*)+/i, "")
    .trim();
}

async function queryMessagesList(queryInfo) {
  const collected = [];
  try {
    let page = await ext.messages.query(queryInfo);
    while (page) {
      if (Array.isArray(page.messages)) {
        collected.push(...page.messages);
      }
      if (!page.id || collected.length >= 40) {
        break;
      }
      page = await ext.messages.continueList(page.id);
    }
  } catch {
    // Algunas versiones o carpetas virtuales pueden no soportar ciertos filtros
  }
  return collected;
}

async function getMyIdentitiesSummary() {
  try {
    const accounts = await ext.accounts.list(false);
    const identities = [];
    for (const acc of accounts || []) {
      for (const id of acc.identities || []) {
        const label = id.name ? `${id.name} <${id.email}>` : id.email;
        if (label) {
          identities.push(label);
        }
      }
    }
    return [...new Set(identities)];
  } catch {
    return [];
  }
}

/**
 * Recopila el correo abierto y, si `includeThread` es true, los mensajes relacionados del hilo.
 * @param {object} displayedMessage
 * @param {boolean} [includeThread]
 */
export async function getEmailThreadContext(displayedMessage, includeThread = true) {
  const fullCurrent = await ext.messages.getFull(displayedMessage.id);
  const byId = new Map();
  byId.set(displayedMessage.id, { header: displayedMessage, full: fullCurrent });

  if (includeThread) {
    const headers = fullCurrent?.headers || {};
    const refIds = [
      ...parseMessageIdsFromHeader(headers["references"]),
      ...parseMessageIdsFromHeader(headers["in-reply-to"])
    ];
    const uniqueRefIds = [...new Set(refIds)].filter(Boolean).slice(-12);

    for (const msgId of uniqueRefIds) {
      const found = await queryMessagesList({ headerMessageId: msgId });
      for (const msg of found) {
        if (!byId.has(msg.id)) {
          byId.set(msg.id, { header: msg, full: null });
        }
      }
    }

    // Si aún hay pocos mensajes, buscamos por asunto base dentro de la misma carpeta
    const baseSubject = stripSubjectPrefixes(displayedMessage.subject);
    if (byId.size < 2 && baseSubject && displayedMessage.folder?.id) {
      const bySubject = await queryMessagesList({
        folderId: displayedMessage.folder.id,
        subject: baseSubject
      });
      for (const msg of bySubject) {
        if (
          !byId.has(msg.id) &&
          stripSubjectPrefixes(msg.subject).toLowerCase() === baseSubject.toLowerCase()
        ) {
          byId.set(msg.id, { header: msg, full: null });
        }
      }
    }
  }

  let entries = Array.from(byId.values());
  entries.sort((a, b) => {
    const da = new Date(a.header?.date || 0).getTime();
    const db = new Date(b.header?.date || 0).getTime();
    return da - db;
  });

  if (entries.length > MAX_THREAD_MESSAGES) {
    entries = entries.slice(-MAX_THREAD_MESSAGES);
    if (!entries.some((e) => e.header.id === displayedMessage.id)) {
      entries[entries.length - 1] = { header: displayedMessage, full: fullCurrent };
    }
  }

  const enriched = [];
  for (const entry of entries) {
    let full = entry.full;
    if (!full) {
      try {
        full = await ext.messages.getFull(entry.header.id);
      } catch {
        full = null;
      }
    }
    const bodyText = full ? extractBodyFromFullMessage(full) : "(No se pudo leer el cuerpo)";
    enriched.push({
      id: entry.header.id,
      isCurrent: entry.header.id === displayedMessage.id,
      author: entry.header.author || "",
      recipients: entry.header.recipients || [],
      ccList: entry.header.ccList || [],
      date: entry.header.date ? new Date(entry.header.date).toISOString() : "",
      subject: entry.header.subject || "(Sin asunto)",
      bodyText
    });
  }

  // Ajustar presupuesto total priorizando los mensajes más recientes
  let remainingBudget = MAX_TOTAL_THREAD_CHARS;
  const formattedBlocks = new Array(enriched.length);
  for (let i = enriched.length - 1; i >= 0; i -= 1) {
    const m = enriched[i];
    const tag = m.isCurrent ? " [MENSAJE ACTUAL AL QUE RESPONDEMOS]" : "";
    const headerText = [
      `--- Mensaje ${i + 1} de ${enriched.length}${tag} ---`,
      `De: ${m.author}`,
      `Para: ${m.recipients.join(", ")}`,
      m.ccList.length ? `CC: ${m.ccList.join(", ")}` : null,
      `Fecha: ${m.date}`,
      `Asunto: ${m.subject}`
    ]
      .filter(Boolean)
      .join("\n");

    let body = m.bodyText;
    const available = Math.max(400, remainingBudget - headerText.length - 20);
    if (body.length > available) {
      body = `${body.slice(0, available)}\n[... mensaje antiguo resumido por límite ...]`;
    }
    const block = `${headerText}\n\n${body}`;
    remainingBudget = Math.max(0, remainingBudget - block.length);
    formattedBlocks[i] = block;
  }

  const myIdentities = await getMyIdentitiesSummary();

  return {
    messageId: displayedMessage.id,
    subject: displayedMessage.subject || "(Sin asunto)",
    author: displayedMessage.author || "",
    recipients: displayedMessage.recipients || [],
    ccList: displayedMessage.ccList || [],
    date: displayedMessage.date ? new Date(displayedMessage.date).toISOString() : "",
    threadCount: enriched.length,
    myIdentities,
    formattedThread: formattedBlocks.join("\n\n")
  };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Convierte texto plano de respuesta en HTML limpio con párrafos <p> y saltos <br>.
 * @param {string} plainText
 * @returns {string}
 */
export function replyTextToHtml(plainText) {
  const normalized = String(plainText || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    return "<p><br></p>";
  }
  const paragraphs = normalized.split(/\n{2,}/);
  return paragraphs
    .map((para) => {
      const lines = para.split("\n").map(escapeHtml).join("<br>");
      return `<p>${lines}</p>`;
    })
    .join("");
}

/**
 * Inserta o reemplaza el borrador generado dentro de ComposeDetails preservando firma y cita.
 * @param {object} details - Resultado de messenger.compose.getComposeDetails()
 * @param {string} replyText - Texto limpio generado por la IA
 * @param {string|null} [previousOriginalSuffix] - Sufijo guardado en modo texto plano
 * @returns {{ update: object, originalSuffix: string|null }}
 */
export function injectReplyIntoComposeDetails(
  details,
  replyText,
  previousOriginalSuffix = null
) {
  const cleanReply = String(replyText || "").replace(/\r\n/g, "\n").trim();

  if (details?.isPlainText) {
    const suffix =
      previousOriginalSuffix !== null && previousOriginalSuffix !== undefined
        ? previousOriginalSuffix
        : String(details.plainTextBody || "").trimStart();

    const combined = suffix ? `${cleanReply}\n\n${suffix}` : cleanReply;
    return {
      update: { plainTextBody: combined },
      originalSuffix: suffix
    };
  }

  const htmlInput = String(details?.body || "<html><body></body></html>");
  const innerHtml = replyTextToHtml(cleanReply);

  if (typeof DOMParser !== "undefined") {
    const parser = new DOMParser();
    const doc = parser.parseFromString(htmlInput, "text/html");
    const bodyEl = doc.body || doc.documentElement;

    let wrapper = bodyEl.querySelector(`[${AI_WRAPPER_ATTR}="true"]`);
    if (wrapper) {
      wrapper.innerHTML = innerHtml;
    } else {
      wrapper = doc.createElement("div");
      wrapper.setAttribute(AI_WRAPPER_ATTR, "true");
      wrapper.innerHTML = innerHtml;

      const spacer = doc.createElement("p");
      spacer.innerHTML = "<br>";

      const anchor = bodyEl.querySelector(
        ".moz-cite-prefix, .moz-signature, blockquote[type='cite'], blockquote"
      );
      if (anchor) {
        bodyEl.insertBefore(wrapper, anchor);
        bodyEl.insertBefore(spacer, anchor);
      } else if (bodyEl.firstChild) {
        bodyEl.insertBefore(spacer, bodyEl.firstChild);
        bodyEl.insertBefore(wrapper, spacer);
      } else {
        bodyEl.appendChild(wrapper);
      }
    }

    return {
      update: { body: `<!DOCTYPE html>\n${doc.documentElement.outerHTML}` },
      originalSuffix: null
    };
  }

  // Fallback si DOMParser no estuviera disponible
  const wrapped = `<div ${AI_WRAPPER_ATTR}="true">${innerHtml}</div><p><br></p>`;
  const updatedHtml = htmlInput.replace(/<body([^>]*)>/i, `<body$1>${wrapped}`);
  return {
    update: { body: updatedHtml },
    originalSuffix: null
  };
}

/**
 * Extrae el borrador actual de la ventana de redacción (incluyendo cambios manuales del usuario),
 * excluyendo la firma y la cita del correo original.
 * @param {object} details
 * @param {string|null} [originalSuffix]
 * @returns {string}
 */
export function extractCurrentDraftFromComposeDetails(details, originalSuffix = null) {
  if (details?.isPlainText) {
    const fullPlain = String(details.plainTextBody || "");
    if (originalSuffix && fullPlain.endsWith(originalSuffix)) {
      return fullPlain.slice(0, fullPlain.length - originalSuffix.length).trim();
    }
    return fullPlain.trim();
  }

  const html = String(details?.body || "");
  if (!html) {
    return "";
  }

  if (typeof DOMParser !== "undefined") {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, "text/html");
    const wrapper = doc.body?.querySelector(`[${AI_WRAPPER_ATTR}="true"]`);
    if (wrapper) {
      return htmlToPlainText(wrapper.innerHTML);
    }

    // Si es un correo redactado manualmente o sin wrapper, quitamos firma/cita
    doc.body
      ?.querySelectorAll(".moz-cite-prefix, .moz-signature, blockquote[type='cite'], blockquote")
      .forEach((el) => el.remove());
    return htmlToPlainText(doc.body?.innerHTML || "");
  }

  return htmlToPlainText(html);
}
