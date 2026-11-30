/**
 * Almacenamiento persistente en browser.storage.local de sesiones por pestaña de redacción
 * y estado de trabajos en segundo plano (para sobrevivir a cierres de popup o suspensión MV3).
 */

const ext = globalThis.messenger ?? globalThis.browser;
const SESSIONS_KEY = "infoalComposeSessions";
const JOBS_KEY = "infoalActiveJobs";
const MAX_SESSIONS = 30;
const MAX_JOBS = 20;

async function readMap(key) {
  const data = await ext.storage.local.get(key);
  const val = data?.[key];
  return val && typeof val === "object" ? val : {};
}

async function writeMap(key, map) {
  await ext.storage.local.set({ [key]: map });
}

function pruneMap(map, limit) {
  const entries = Object.entries(map);
  if (entries.length <= limit) {
    return map;
  }
  entries.sort((a, b) => (b[1]?.updatedAt || 0) - (a[1]?.updatedAt || 0));
  return Object.fromEntries(entries.slice(0, limit));
}

export async function getComposeSession(tabId) {
  const sessions = await readMap(SESSIONS_KEY);
  return sessions[String(tabId)] || null;
}

export async function saveComposeSession(tabId, sessionData) {
  const sessions = await readMap(SESSIONS_KEY);
  const key = String(tabId);
  sessions[key] = {
    ...(sessions[key] || {}),
    ...sessionData,
    composeTabId: Number(tabId),
    updatedAt: Date.now()
  };
  await writeMap(SESSIONS_KEY, pruneMap(sessions, MAX_SESSIONS));
  return sessions[key];
}

export async function deleteComposeSession(tabId) {
  const sessions = await readMap(SESSIONS_KEY);
  const key = String(tabId);
  if (key in sessions) {
    delete sessions[key];
    await writeMap(SESSIONS_KEY, sessions);
  }
}

export async function getJobState(jobKey) {
  const jobs = await readMap(JOBS_KEY);
  return jobs[String(jobKey)] || null;
}

export async function setJobState(jobKey, state) {
  const jobs = await readMap(JOBS_KEY);
  const key = String(jobKey);
  jobs[key] = {
    ...(jobs[key] || {}),
    ...state,
    updatedAt: Date.now()
  };
  await writeMap(JOBS_KEY, pruneMap(jobs, MAX_JOBS));
  return jobs[key];
}

export async function clearJobState(jobKey) {
  const jobs = await readMap(JOBS_KEY);
  const key = String(jobKey);
  if (key in jobs) {
    delete jobs[key];
    await writeMap(JOBS_KEY, jobs);
  }
}
