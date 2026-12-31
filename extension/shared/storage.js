/**
 * Shared storage schema, many-to-many URL/target matching, and config import/export.
 * Backward compatible with legacy single-URL / single-project mappings.
 * Never exports personal Apifox Access Token or Cookie values.
 */

export const STORAGE_KEYS = {
  SETTINGS: 'apifoxCookieSync.v2.settings',
  MAPPINGS: 'apifoxCookieSync.v2.mappings',
  SYNC_STATUS: 'apifoxCookieSync.v2.syncStatus',
  SYNC_LOGS: 'apifoxCookieSync.v2.syncLogs',
  PENDING_AUTO: 'apifoxCookieSync.v2.pendingAutoRules',
  LAST_AUTO_AT: 'apifoxCookieSync.v2.lastAutoSyncAt',
  LAST_COOKIE_HASH: 'apifoxCookieSync.v2.lastCookieHash',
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
    const displayUrl = hasScheme ? `${u.protocol}//${u.host}${rawPath}` : `${domain}${rawPath}`;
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

export function getRuleSources(rule) {
  const list = Array.isArray(rule?.sources) && rule.sources.length > 0
    ? rule.sources
    : Array.isArray(rule?.sourceUrls) && rule.sourceUrls.length > 0
      ? rule.sourceUrls
      : rule?.sourceUrl || rule?.sourceDomain
        ? [{ sourceUrl: rule.sourceUrl || rule.sourceDomain, pathPrefix: rule.pathPrefix }]
        : [];

  const seen = new Set();
  const normalized = [];
  for (const item of list) {
    const rawStr = typeof item === 'string' ? item : item?.sourceUrl || item?.sourceDomain || '';
    const parsed = parseSourcePattern(rawStr);
    if (!parsed.sourceDomain) continue;
    const pathPrefix =
      typeof item === 'object' && item?.pathPrefix !== undefined
        ? String(item.pathPrefix || '').trim()
        : parsed.pathPrefix;
    const dedupeKey = `${parsed.sourceDomain}${pathPrefix}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    normalized.push({
      sourceUrl: parsed.sourceUrl,
      sourceDomain: parsed.sourceDomain,
      pathPrefix,
    });
  }
  return normalized;
}

export function getRuleTargets(rule) {
  const rawTargets =
    Array.isArray(rule?.targets) && rule.targets.length > 0
      ? rule.targets
      : rule?.projectId
        ? [
            {
              teamId: rule.teamId,
              teamName: rule.teamName,
              projectId: rule.projectId,
              projectName: rule.projectName,
              environments: rule.environments,
              variableName: rule.variableName,
            },
          ]
        : [];

  const byProject = new Map();
  for (const t of rawTargets) {
    if (!t || !t.projectId) continue;
    const projectId = Number(t.projectId);
    const envs = Array.isArray(t.environments)
      ? t.environments
          .filter((e) => e && (e.id || e.name) && !String(e.name || '').toLowerCase().includes('mock'))
          .map((e) => ({
            id: e.id ? Number(e.id) : null,
            name: String(e.name || '').trim(),
            baseUrl: String(e.baseUrl || '').trim(),
          }))
      : [];
    if (envs.length === 0) continue;

    if (!byProject.has(projectId)) {
      byProject.set(projectId, {
        teamId: t.teamId ? Number(t.teamId) : null,
        teamName: String(t.teamName || '').trim(),
        projectId,
        projectName: String(t.projectName || '').trim(),
        variableName: String(t.variableName || rule?.variableName || 'Cookie').trim() || 'Cookie',
        environments: envs,
      });
    } else {
      // Merge environments if same project listed twice
      const existing = byProject.get(projectId);
      const envIds = new Set(existing.environments.map((e) => Number(e.id)));
      for (const e of envs) {
        if (!envIds.has(Number(e.id))) {
          existing.environments.push(e);
          envIds.add(Number(e.id));
        }
      }
      if (!existing.teamName && t.teamName) {
        existing.teamId = t.teamId ? Number(t.teamId) : existing.teamId;
        existing.teamName = String(t.teamName).trim();
      }
    }
  }
  return Array.from(byProject.values());
}

function singleSourceMatchesUrl(tabUrl, source, matchSubdomains) {
  let parsed;
  try {
    parsed = new URL(tabUrl);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\.+/, '');
  const ruleDomain = normalizeDomain(source?.sourceDomain || source?.sourceUrl);
  if (!host || !ruleDomain) return false;

  const domainOk =
    host === ruleDomain ||
    (matchSubdomains !== false &&
      (host.endsWith(`.${ruleDomain}`) || ruleDomain.endsWith(`.${host}`)));
  if (!domainOk) return false;

  const prefix = String(source?.pathPrefix || '').trim();
  if (prefix) {
    return parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`);
  }
  return true;
}

export function findMatchingSourceForUrl(tabUrl, rule) {
  if (!tabUrl || !/^https?:\/\//i.test(tabUrl)) return null;
  const sources = getRuleSources(rule);
  for (const src of sources) {
    if (singleSourceMatchesUrl(tabUrl, src, rule?.matchSubdomains !== false)) {
      return src;
    }
  }
  return null;
}

export function urlMatchesRule(tabUrl, rule) {
  return Boolean(findMatchingSourceForUrl(tabUrl, rule));
}

export function cookieDomainMatchesRule(cookieDomain, rule) {
  const cDomain = normalizeDomain(cookieDomain);
  if (!cDomain) return false;
  const sources = getRuleSources(rule);
  const allowSub = rule?.matchSubdomains !== false;
  return sources.some((src) => {
    const ruleDomain = normalizeDomain(src.sourceDomain || src.sourceUrl);
    if (!ruleDomain) return false;
    return (
      cDomain === ruleDomain ||
      ruleDomain.endsWith(`.${cDomain}`) ||
      (allowSub && cDomain.endsWith(`.${ruleDomain}`))
    );
  });
}

export function generateRuleId() {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function sanitizeMapping(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const sources = getRuleSources(raw);
  if (sources.length === 0) return null;

  const targets = getRuleTargets(raw);
  const primarySource = sources[0];
  const primaryTarget = targets[0] || null;

  const keys = Array.isArray(raw.cookieKeys)
    ? raw.cookieKeys.map((k) => String(k).trim()).filter(Boolean)
    : String(raw.cookieKeys || '')
        .split(/[,，\s]+/)
        .map((k) => k.trim())
        .filter(Boolean);

  return {
    id: String(raw.id || generateRuleId()),
    name: String(raw.name || primarySource.sourceDomain).trim(),
    sources,
    // Legacy convenience aliases kept in sync for readability/backward compat
    sourceUrl: primarySource.sourceUrl,
    sourceDomain: primarySource.sourceDomain,
    pathPrefix: primarySource.pathPrefix,
    matchSubdomains: raw.matchSubdomains !== false,
    targets,
    teamId: primaryTarget?.teamId || null,
    teamName: primaryTarget?.teamName || '',
    projectId: primaryTarget?.projectId || null,
    projectName: primaryTarget?.projectName || '',
    environments: primaryTarget?.environments || [],
    variableName: primaryTarget?.variableName || String(raw.variableName || 'Cookie').trim() || 'Cookie',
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
  return res[STORAGE_KEYS.MAPPINGS].map((m) => sanitizeMapping(m)).filter(Boolean);
}

export async function saveMappings(mappings) {
  const clean = mappings.map((m) => sanitizeMapping(m)).filter(Boolean);
  await chrome.storage.local.set({ [STORAGE_KEYS.MAPPINGS]: clean });
  return clean;
}

export function buildTeamExportPayload(mappings) {
  return {
    schemaVersion: 3,
    exportedAt: new Date().toISOString(),
    note: 'Apifox Cookie Sync 共享网址映射配置（支持多对多，不含任何个人 Cookie 或 Token）',
    mappings: mappings
      .map((m) => sanitizeMapping(m))
      .filter(Boolean)
      .map((m) => ({
        id: m.id,
        name: m.name,
        sources: m.sources,
        matchSubdomains: m.matchSubdomains,
        targets: m.targets,
        cookieKeys: m.cookieKeys,
        autoSync: m.autoSync,
        enabled: m.enabled,
      })),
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
