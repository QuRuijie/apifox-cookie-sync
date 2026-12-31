/**
 * Shared storage schema, URL/domain matching, and team config import/export helpers.
 * Never exports personal Apifox Access Token or Cookie values.
 */

export const STORAGE_KEYS = {
  SETTINGS: 'apifoxCookieSync.v2.settings',
  MAPPINGS: 'apifoxCookieSync.v2.mappings',
  SYNC_STATUS: 'apifoxCookieSync.v2.syncStatus',
  SYNC_LOGS: 'apifoxCookieSync.v2.syncLogs',
  PENDING_AUTO: 'apifoxCookieSync.v2.pendingAutoRules',
  LAST_AUTO_AT: 'apifoxCookieSync.v2.lastAutoSyncAt',
};

export const DEFAULT_SETTINGS = {
  apifoxToken: '',
  apifoxApiBaseUrl: 'https://api.apifox.com',
  autoSyncEnabled: false,
};

export const DEFAULT_MAPPINGS = [];

export function parseSourcePattern(raw) {
  const text = String(raw || '').trim();
  if (!text) {
    return { sourceUrl: '', sourceDomain: '', pathPrefix: '' };
  }
  const hasScheme = /^https?:\/\//i.test(text);
  try {
    const u = new URL(hasScheme ? text : `https://${text}`);
    const domain = u.hostname.toLowerCase().replace(/^\.+/, '');
    const rawPath = u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '';
    const displayUrl = hasScheme
      ? `${u.protocol}//${u.host}${rawPath}`
      : `${domain}${rawPath}`;
    return {
      sourceUrl: displayUrl,
      sourceDomain: domain,
      pathPrefix: rawPath,
    };
  } catch {
    const cleaned = text.toLowerCase().split(/[?#]/)[0];
    const [hostPart, ...rest] = cleaned.split('/');
    const domain = hostPart.split(':')[0].replace(/^\.+/, '');
    const pathPrefix = rest.length ? `/${rest.join('/').replace(/\/+$/, '')}` : '';
    return {
      sourceUrl: domain + pathPrefix,
      sourceDomain: domain,
      pathPrefix: pathPrefix === '/' ? '' : pathPrefix,
    };
  }
}

export function normalizeDomain(raw) {
  return parseSourcePattern(raw).sourceDomain;
}

export function urlMatchesRule(tabUrl, rule) {
  if (!tabUrl || !/^https?:\/\//i.test(tabUrl)) return false;
  let parsed;
  try {
    parsed = new URL(tabUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\.+/, '');
  const ruleDomain = normalizeDomain(rule?.sourceDomain || rule?.sourceUrl);
  if (!host || !ruleDomain) return false;

  const domainOk =
    host === ruleDomain ||
    (rule.matchSubdomains !== false &&
      (host.endsWith(`.${ruleDomain}`) || ruleDomain.endsWith(`.${host}`)));
  if (!domainOk) return false;

  const prefix = String(rule?.pathPrefix || '').trim();
  if (prefix) {
    return parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`);
  }
  return true;
}

export function cookieDomainMatchesRule(cookieDomain, rule) {
  const cDomain = normalizeDomain(cookieDomain);
  const ruleDomain = normalizeDomain(rule?.sourceDomain || rule?.sourceUrl);
  if (!cDomain || !ruleDomain) return false;
  return (
    cDomain === ruleDomain ||
    ruleDomain.endsWith(`.${cDomain}`) ||
    (rule.matchSubdomains !== false && cDomain.endsWith(`.${ruleDomain}`))
  );
}

export function generateRuleId() {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function sanitizeMapping(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const parsed = parseSourcePattern(raw.sourceUrl || raw.sourceDomain);
  if (!parsed.sourceDomain) return null;

  const envs = Array.isArray(raw.environments)
    ? raw.environments
        .filter((e) => e && (e.id || e.name) && !String(e.name || '').toLowerCase().includes('mock'))
        .map((e) => ({
          id: e.id ? Number(e.id) : null,
          name: String(e.name || '').trim(),
          baseUrl: String(e.baseUrl || '').trim(),
        }))
    : [];

  const keys = Array.isArray(raw.cookieKeys)
    ? raw.cookieKeys.map((k) => String(k).trim()).filter(Boolean)
    : String(raw.cookieKeys || '')
        .split(/[,，\s]+/)
        .map((k) => k.trim())
        .filter(Boolean);

  return {
    id: String(raw.id || generateRuleId()),
    name: String(raw.name || parsed.sourceDomain).trim(),
    envGroup: ['prod', 'nonprod', 'custom'].includes(raw.envGroup) ? raw.envGroup : 'custom',
    sourceUrl: parsed.sourceUrl,
    sourceDomain: parsed.sourceDomain,
    pathPrefix: raw.pathPrefix !== undefined ? String(raw.pathPrefix || '').trim() : parsed.pathPrefix,
    matchSubdomains: raw.matchSubdomains !== false,
    projectId: raw.projectId ? Number(raw.projectId) : null,
    projectName: String(raw.projectName || '').trim(),
    teamId: raw.teamId ? Number(raw.teamId) : null,
    teamName: String(raw.teamName || '').trim(),
    environments: envs,
    variableName: String(raw.variableName || 'Cookie').trim() || 'Cookie',
    cookieKeys: keys,
    autoSync: Boolean(raw.autoSync),
    enabled: raw.enabled !== false,
  };
}

export async function loadSettings() {
  const res = await chrome.storage.local.get([STORAGE_KEYS.SETTINGS, 'apifoxCookieSync.settings']);
  const current = res[STORAGE_KEYS.SETTINGS];
  if (current) {
    return { ...DEFAULT_SETTINGS, ...current };
  }
  // Migrate token if upgrading from v1 storage
  const legacy = res['apifoxCookieSync.settings'] || {};
  const migrated = {
    ...DEFAULT_SETTINGS,
    apifoxToken: legacy.apifoxToken || '',
    apifoxApiBaseUrl: legacy.apifoxApiBaseUrl || DEFAULT_SETTINGS.apifoxApiBaseUrl,
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: migrated });
  return migrated;
}

export async function saveSettings(partial) {
  const current = await loadSettings();
  const next = { ...current, ...partial };
  next.apifoxToken = String(next.apifoxToken || '').trim();
  next.apifoxApiBaseUrl = String(next.apifoxApiBaseUrl || DEFAULT_SETTINGS.apifoxApiBaseUrl)
    .trim()
    .replace(/\/+$/, '');
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: next });
  return next;
}

export async function loadMappings() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.MAPPINGS);
  if (!Array.isArray(res[STORAGE_KEYS.MAPPINGS])) {
    await chrome.storage.local.set({ [STORAGE_KEYS.MAPPINGS]: DEFAULT_MAPPINGS });
    return structuredClone(DEFAULT_MAPPINGS);
  }
  return res[STORAGE_KEYS.MAPPINGS];
}

export async function saveMappings(mappings) {
  const clean = mappings.map((m) => sanitizeMapping(m)).filter(Boolean);
  await chrome.storage.local.set({ [STORAGE_KEYS.MAPPINGS]: clean });
  return clean;
}

export function buildTeamExportPayload(mappings) {
  return {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    note: 'Apifox Cookie Sync 团队共享网址映射配置（不含任何个人 Cookie 或 Token，可安全分享给团队成员导入）',
    mappings: mappings.map((m) => sanitizeMapping(m)).filter(Boolean),
  };
}

export function parseTeamImportPayload(text) {
  const parsed = JSON.parse(text);
  const rawList = Array.isArray(parsed) ? parsed : parsed?.mappings;
  if (!Array.isArray(rawList)) {
    throw new Error('JSON 中未找到 mappings 数组');
  }
  const clean = rawList.map((item) => sanitizeMapping(item)).filter(Boolean);
  if (clean.length === 0) {
    throw new Error('导入的映射列表为空或缺少有效网址/域名');
  }
  return clean;
}

export async function loadSyncStatus() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SYNC_STATUS);
  return res[STORAGE_KEYS.SYNC_STATUS] || {};
}

export async function updateSyncStatus(ruleId, statusEntry) {
  const all = await loadSyncStatus();
  all[ruleId] = statusEntry;
  await chrome.storage.local.set({ [STORAGE_KEYS.SYNC_STATUS]: all });
  return all;
}

export async function appendSyncLog(entry) {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SYNC_LOGS);
  const logs = Array.isArray(res[STORAGE_KEYS.SYNC_LOGS]) ? res[STORAGE_KEYS.SYNC_LOGS] : [];
  logs.unshift({ time: new Date().toISOString(), ...entry });
  const trimmed = logs.slice(0, 40);
  await chrome.storage.local.set({ [STORAGE_KEYS.SYNC_LOGS]: trimmed });
  return trimmed;
}

export async function loadSyncLogs() {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SYNC_LOGS);
  return Array.isArray(res[STORAGE_KEYS.SYNC_LOGS]) ? res[STORAGE_KEYS.SYNC_LOGS] : [];
}
