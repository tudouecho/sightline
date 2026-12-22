/**
 * SIGHTLINE · 视准 — 本机存档（localStorage，无网络上传）
 */
import { normalizeConfig } from "./config.js";

export const HISTORY_KEY = "sightline.history.v1";
export const PREFS_KEY = "sightline.prefs.v1";
export const HISTORY_LIMIT = 40;

function storage() {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch {
    /* 隐私模式或受限 WebView */
  }
  return null;
}

export function loadHistory() {
  const s = storage();
  if (!s) return [];
  try {
    const raw = s.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((it) => it && typeof it === "object" && typeof it.score === "number" && Array.isArray(it.targets))
      .slice(-HISTORY_LIMIT);
  } catch {
    return [];
  }
}

export function persistHistory(history) {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(HISTORY_KEY, JSON.stringify(history.slice(-HISTORY_LIMIT)));
    return true;
  } catch {
    return false;
  }
}

/** 追加一轮成绩，返回 { history, saved } */
export function appendSession(session) {
  const history = loadHistory();
  history.push(session);
  const trimmed = history.slice(-HISTORY_LIMIT);
  const saved = persistHistory(trimmed);
  return { history: trimmed, saved };
}

export function clearHistory() {
  const s = storage();
  if (!s) return false;
  try {
    s.removeItem(HISTORY_KEY);
    return true;
  } catch {
    return false;
  }
}

export function loadPrefs() {
  const s = storage();
  let raw = null;
  if (s) {
    try {
      raw = s.getItem(PREFS_KEY);
    } catch {
      raw = null;
    }
  }
  try {
    return normalizeConfig(raw ? JSON.parse(raw) : {});
  } catch {
    return normalizeConfig({});
  }
}

export function savePrefs(config) {
  const s = storage();
  const normalized = normalizeConfig(config);
  if (!s) return normalized;
  try {
    s.setItem(PREFS_KEY, JSON.stringify(normalized));
  } catch {
    /* 忽略配额错误：本轮训练仍然可以继续 */
  }
  return normalized;
}