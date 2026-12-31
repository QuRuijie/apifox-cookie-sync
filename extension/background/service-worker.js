import {
  STORAGE_KEYS,
  appendSyncLog,
  cookieDomainMatchesRule,
  findMatchingSourceForUrl,
  getRuleSources,
  getRuleTargets,
  loadMappings,
  loadSettings,
  normalizeDomain,
  updateSyncStatus,
} from '../shared/storage.js';

const AUTO_SYNC_ALARM = 'apifoxCookieSync.v2.autoSyncFlush';
const AUTO_SYNC_DEBOUNCE_MS = 5000;
const AUTO_SYNC_COOLDOWN_MS = 60000;
const APIFOX_API_VERSION = '2026-05-28';
const APIFOX_CLI_VERSION = '2.2.7';

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const ENV_UPDATE_ALLOWED_FIELDS = [
  'name',
  'baseUrl',
  'baseUrls',
  'websocketBaseUrls',
  'socketioBaseUrls',
  'parameters',
  'type',
  'visibility',
  'variables',
  'ordering',
  'tags',
  'registrationCenters',
  'servers',
  'advancedSettings',
];

chrome.runtime.onInstalled.addListener(async () => {
  await loadSettings();
  await loadMappings();
});

async function collectCookiesForSource(source, cookieKeys = []) {
  const domain = normalizeDomain(source?.sourceDomain || source?.sourceUrl);
  if (!domain) {
    return { cookieHeader: '', count: 0, keys: [], sourceDomain: '' };
  }

  const pathPrefix = source?.pathPrefix ? `${source.pathPrefix.replace(/\/+$/, '')}/` : '';
  const queryPromises = [
    chrome.cookies.getAll({ url: `https://${domain}/` }),
    chrome.cookies.getAll({ url: `https://${domain}/api/` }),
    chrome.cookies.getAll({ url: `http://${domain}/` }),
    chrome.cookies.getAll({ domain }),
  ];
  if (pathPrefix) {
    queryPromises.push(chrome.cookies.getAll({ url: `https://${domain}${pathPrefix}` }));
    queryPromises.push(chrome.cookies.getAll({ url: `http://${domain}${pathPrefix}` }));
  }

  const results = await Promise.all(queryPromises);
  const allCookies = results.flat().filter((c) => c && c.name);

  allCookies.sort((a, b) => {
    const da = normalizeDomain(a.domain).length;
    const db = normalizeDomain(b.domain).length;
    if (da !== db) return da - db;
    return (a.path || '').length - (b.path || '').length;
  });

  const mergedMap = new Map();
  for (const c of allCookies) {
    mergedMap.set(c.name, c.value);
  }

  const allowKeys =
    Array.isArray(cookieKeys) && cookieKeys.length > 0
      ? new Set(cookieKeys.map((k) => k.trim()).filter(Boolean))
      : null;

  const pairs = [];
  const keys = [];
  for (const [name, value] of mergedMap.entries()) {
    if (allowKeys && !allowKeys.has(name)) continue;
    pairs.push(`${name}=${value}`);
    keys.push(name);
  }

  return {
    cookieHeader: pairs.join('; '),
    count: pairs.length,
    keys,
    sourceDomain: domain,
  };
}

/**
 * Collect cookies for a multi-source rule.
 * Priority:
 * 1) Preferred URL / domain (e.g., the active tab the user is clicking Sync on, or the domain whose cookie just changed).
 * 2) Otherwise, pick the configured source with the richest non-empty cookie set.
 */
async function collectCookiesForRule(rule, { preferredUrl = '', preferredDomain = '' } = {}) {
  const sources = getRuleSources(rule);
  if (sources.length === 0) {
    return { cookieHeader: '', count: 0, keys: [], sourceDomain: '' };
  }

  const orderedSources = [];
  const added = new Set();
  const pushUnique = (src) => {
    if (!src) return;
    const key = `${src.sourceDomain}${src.pathPrefix || ''}`;
    if (added.has(key)) return;
    added.add(key);
    orderedSources.push(src);
  };

  if (preferredUrl) {
    const matched = findMatchingSourceForUrl(preferredUrl, rule);
    if (matched) pushUnique(matched);
  }
  if (preferredDomain) {
    const normPref = normalizeDomain(preferredDomain);
    const matched = sources.find(
      (s) =>
        s.sourceDomain === normPref ||
        s.sourceDomain.endsWith(`.${normPref}`) ||
        normPref.endsWith(`.${s.sourceDomain}`)
    );
    if (matched) pushUnique(matched);
  }
  for (const src of sources) {
    pushUnique(src);
  }

  // If a preferred source was matched and has cookies, use it directly.
  if ((preferredUrl || preferredDomain) && orderedSources.length > 0) {
    const firstRes = await collectCookiesForSource(orderedSources[0], rule.cookieKeys);
    if (firstRes.cookieHeader) {
      return firstRes;
    }
  }

  // Otherwise check all sources and pick the one with the most cookies.
  const allResults = await Promise.all(
    orderedSources.map((src) => collectCookiesForSource(src, rule.cookieKeys))
  );
  let best = { cookieHeader: '', count: 0, keys: [], sourceDomain: orderedSources[0].sourceDomain };
  for (const res of allResults) {
    if (res.count > best.count) {
      best = res;
    }
  }
  return best;
}

async function callApifoxApi(settings, path, { method = 'GET', projectId = null, payload = null } = {}) {
  const token = (settings.apifoxToken || '').trim();
  if (!token) {
    throw new Error('请先在「设置」中填写 Apifox 访问令牌（APS-...）');
  }

  const baseUrl = (settings.apifoxApiBaseUrl || 'https://api.apifox.com').replace(/\/+$/, '');
  const headers = {
    Authorization: `Bearer ${token}`,
    'X-apifox-Api-Version': APIFOX_API_VERSION,
    'X-apifox-cli-version': APIFOX_CLI_VERSION,
    Accept: 'application/json',
  };
  if (projectId) {
    headers['X-Project-Id'] = String(projectId);
  }

  const init = { method, headers };
  if (payload !== null) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(payload);
  }

  const resp = await fetch(`${baseUrl}/api/v1${path}`, init);
  const raw = await resp.text();
  let parsed = {};
  try {
    parsed = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`Apifox API 返回非 JSON 响应 (HTTP ${resp.status})`);
  }

  if (resp.status === 401) {
    throw new Error('Apifox Access Token 无效或已过期，请在「设置」中重新填写');
  }
  if (!resp.ok || parsed.success === false) {
    throw new Error(parsed.errorMessage || parsed.message || `Apifox API 错误 (HTTP ${resp.status})`);
  }
  return parsed.data !== undefined ? parsed.data : parsed;
}

function buildEnvUpdatePayload(currentEnv, variableName, variableValue) {
  const payload = {};
  for (const field of ENV_UPDATE_ALLOWED_FIELDS) {
    if (currentEnv[field] !== undefined && currentEnv[field] !== null) {
      payload[field] = currentEnv[field];
    }
  }

  const existing = Array.isArray(currentEnv.variables)
    ? currentEnv.variables
        .filter((item) => item && typeof item === 'object')
        .map((item) => ({ ...item }))
    : [];

  let targetIdx = existing.findIndex((item) => item.name === variableName);
  if (targetIdx === -1) {
    const lowerTarget = String(variableName || '').toLowerCase();
    targetIdx = existing.findIndex((item) => String(item.name || '').toLowerCase() === lowerTarget);
  }

  let actualName = variableName;
  if (targetIdx !== -1) {
    actualName = existing[targetIdx].name || variableName;
    existing[targetIdx] = {
      ...existing[targetIdx],
      value: variableValue,
      initialValue: variableValue,
      isSync: true,
    };
  } else {
    existing.push({
      name: variableName,
      value: variableValue,
      initialValue: variableValue,
      description: 'Synced by Apifox Cookie Sync',
      isSync: true,
    });
  }

  payload.variables = existing;
  return { payload, actualName };
}

async function verifyApifoxConnection(overrideToken = null) {
  const settings = await loadSettings();
  const effective = overrideToken !== null ? { ...settings, apifoxToken: overrideToken } : settings;
  if (!effective.apifoxToken) {
    return { connected: false, reason: 'missing_token' };
  }
  const [user, projects] = await Promise.all([
    callApifoxApi(effective, '/current-user').catch(() => null),
    callApifoxApi(effective, '/user-projects'),
  ]);
  return {
    connected: true,
    user: user?.name || user?.username || (user?.id ? `ID:${user.id}` : ''),
    projectCount: Array.isArray(projects) ? projects.length : 0,
  };
}

async function listTeamsAndProjects() {
  const settings = await loadSettings();
  const [rawTeams, rawProjects] = await Promise.all([
    callApifoxApi(settings, '/user-teams').catch(() => []),
    callApifoxApi(settings, '/user-projects'),
  ]);

  const projects = Array.isArray(rawProjects)
    ? rawProjects.map((p) => ({
        id: Number(p.id),
        name: String(p.name || ''),
        teamId: p.teamId ? Number(p.teamId) : 0,
        description: String(p.description || ''),
      }))
    : [];

  const teamMap = new Map();
  if (Array.isArray(rawTeams)) {
    for (const t of rawTeams) {
      if (!t || !t.id) continue;
      teamMap.set(Number(t.id), {
        id: Number(t.id),
        name: String(t.name || `团队 #${t.id}`),
        description: String(t.description || ''),
      });
    }
  }

  for (const p of projects) {
    if (p.teamId && !teamMap.has(p.teamId)) {
      teamMap.set(p.teamId, {
        id: p.teamId,
        name: `团队 #${p.teamId}`,
        description: '',
      });
    }
  }

  const countByTeam = new Map();
  for (const p of projects) {
    countByTeam.set(p.teamId, (countByTeam.get(p.teamId) || 0) + 1);
  }

  const teams = Array.from(teamMap.values()).map((t) => ({
    ...t,
    projectCount: countByTeam.get(t.id) || 0,
  }));

  return { teams, projects };
}

async function listEnvironments(projectId) {
  const settings = await loadSettings();
  const raw = await callApifoxApi(settings, `/projects/${projectId}/environments`, { projectId });
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const baseUrls = item.baseUrls || {};
      const envType = String(item.type || 'normal');
      const name = String(item.name || '');
      const isMock = envType !== 'normal' || name.toLowerCase().includes('mock');
      const variables = Array.isArray(item.variables) ? item.variables : [];
      const variableNames = variables
        .filter((v) => v && typeof v === 'object' && v.name)
        .map((v) => String(v.name));
      return {
        id: item.id,
        name,
        type: envType,
        isMock,
        baseUrl: item.baseUrl || baseUrls.default || '',
        baseUrls,
        variableNames,
      };
    })
    .filter((env) => !env.isMock);
}

async function syncRuleToApifox(
  rule,
  { trigger = 'manual', preferredUrl = '', preferredDomain = '' } = {}
) {
  const settings = await loadSettings();
  const targets = getRuleTargets(rule);
  if (targets.length === 0) {
    throw new Error('请先为该映射添加至少一个目标项目与环境');
  }

  const { cookieHeader, count, sourceDomain } = await collectCookiesForRule(rule, {
    preferredUrl,
    preferredDomain,
  });
  if (!cookieHeader) {
    const status = {
      ok: false,
      trigger,
      cookieCount: 0,
      message: `${sourceDomain || rule.name} 当前无 Cookie，请先在 Chrome 登录`,
      updatedAt: new Date().toISOString(),
    };
    await updateSyncStatus(rule.id, status);
    return status;
  }

  // Content deduplication for auto-sync: skip network calls when cookie string is unchanged
  const cookieHash = await sha256Hex(cookieHeader);
  const hashStore = await chrome.storage.local.get(STORAGE_KEYS.LAST_COOKIE_HASH);
  const lastHashes = hashStore[STORAGE_KEYS.LAST_COOKIE_HASH] || {};
  if (trigger === 'auto' && lastHashes[rule.id] === cookieHash) {
    return {
      ok: true,
      skipped: true,
      trigger,
      cookieCount: count,
      message: 'Cookie 内容无变化，已跳过自动同步',
      updatedAt: new Date().toISOString(),
    };
  }

  const updated = [];
  const errors = [];

  for (const target of targets) {
    for (const env of target.environments) {
      if (!env.id) continue;
      try {
        const current = await callApifoxApi(
          settings,
          `/projects/${target.projectId}/environments/${env.id}`,
          { projectId: target.projectId }
        );
        const { payload, actualName } = buildEnvUpdatePayload(
          current,
          target.variableName || 'Cookie',
          cookieHeader
        );
        await callApifoxApi(settings, `/projects/${target.projectId}/environments/${env.id}`, {
          method: 'PUT',
          projectId: target.projectId,
          payload,
        });
        updated.push({
          projectId: target.projectId,
          projectName: target.projectName,
          environmentId: env.id,
          environmentName: env.name,
          variableName: actualName,
        });
      } catch (err) {
        errors.push({
          projectId: target.projectId,
          projectName: target.projectName,
          environmentId: env.id,
          environmentName: env.name,
          error: err.message,
        });
      }
    }
  }

  if (errors.length > 0 && updated.length === 0) {
    const errStatus = {
      ok: false,
      trigger,
      cookieCount: count,
      message: errors[0].error,
      updatedAt: new Date().toISOString(),
    };
    await updateSyncStatus(rule.id, errStatus);
    await appendSyncLog({
      ok: false,
      ruleName: rule.name,
      sourceDomain,
      trigger,
      message: errors[0].error,
    });
    throw new Error(errors[0].error);
  }

  const projectCount = new Set(updated.map((u) => u.projectId)).size;
  const scopeText =
    projectCount > 1
      ? `${projectCount} 个项目 / ${updated.length} 个环境`
      : `${updated.length} 个环境`;
  const message = `已同步 ${scopeText}（${count} 项 Cookie）${
    errors.length ? `，失败 ${errors.length} 个` : ''
  }`;

  const status = {
    ok: true,
    trigger,
    cookieCount: count,
    sourceDomain,
    message,
    updated,
    errors,
    updatedAt: new Date().toISOString(),
  };
  await updateSyncStatus(rule.id, status);
  lastHashes[rule.id] = cookieHash;
  await chrome.storage.local.set({ [STORAGE_KEYS.LAST_COOKIE_HASH]: lastHashes });
  await appendSyncLog({
    ok: true,
    ruleName: rule.name,
    sourceDomain,
    trigger,
    message,
  });

  await chrome.action.setBadgeText({ text: 'OK' });
  await chrome.action.setBadgeBackgroundColor({ color: '#10b981' });

  return status;
}

// Auto-sync listener (MV3 safe: persisted in chrome.storage.local + chrome.alarms)
chrome.cookies.onChanged.addListener(async (changeInfo) => {
  if (changeInfo.removed) return;
  const settings = await loadSettings();
  if (!settings.autoSyncEnabled || !settings.apifoxToken) return;

  const changedDomain = normalizeDomain(changeInfo.cookie?.domain);
  if (!changedDomain) return;

  const mappings = await loadMappings();
  const matchedRules = mappings.filter(
    (rule) => rule.enabled && rule.autoSync && cookieDomainMatchesRule(changedDomain, rule)
  );
  if (matchedRules.length === 0) return;

  const stored = await chrome.storage.local.get(STORAGE_KEYS.PENDING_AUTO);
  const pendingMap =
    stored[STORAGE_KEYS.PENDING_AUTO] && typeof stored[STORAGE_KEYS.PENDING_AUTO] === 'object' && !Array.isArray(stored[STORAGE_KEYS.PENDING_AUTO])
      ? stored[STORAGE_KEYS.PENDING_AUTO]
      : {};

  for (const rule of matchedRules) {
    pendingMap[rule.id] = changedDomain;
  }

  await chrome.storage.local.set({ [STORAGE_KEYS.PENDING_AUTO]: pendingMap });
  await chrome.alarms.create(AUTO_SYNC_ALARM, { when: Date.now() + AUTO_SYNC_DEBOUNCE_MS });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== AUTO_SYNC_ALARM) return;
  const stored = await chrome.storage.local.get([STORAGE_KEYS.PENDING_AUTO, STORAGE_KEYS.LAST_AUTO_AT]);
  const pendingRaw = stored[STORAGE_KEYS.PENDING_AUTO];
  const pendingEntries =
    pendingRaw && typeof pendingRaw === 'object' && !Array.isArray(pendingRaw)
      ? Object.entries(pendingRaw)
      : Array.isArray(pendingRaw)
        ? pendingRaw.map((id) => [id, ''])
        : [];
  const lastAt = stored[STORAGE_KEYS.LAST_AUTO_AT] || {};
  await chrome.storage.local.set({ [STORAGE_KEYS.PENDING_AUTO]: {} });
  if (pendingEntries.length === 0) return;

  const mappings = await loadMappings();
  const now = Date.now();
  for (const [id, changedDomain] of pendingEntries) {
    const rule = mappings.find((r) => r.id === id && r.enabled && r.autoSync);
    if (!rule) continue;
    if (now - (lastAt[id] || 0) < AUTO_SYNC_COOLDOWN_MS) continue;
    lastAt[id] = now;
    try {
      await syncRuleToApifox(rule, { trigger: 'auto', preferredDomain: changedDomain });
    } catch {
      // Failure persisted in syncStatus & syncLogs
    }
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.LAST_AUTO_AT]: lastAt });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'VERIFY_CONNECTION': {
          const data = await verifyApifoxConnection(message.token ?? null);
          sendResponse({ ok: true, data });
          return;
        }
        case 'GET_COOKIE_FOR_URL': {
          const data = await collectCookiesForSource(
            {
              sourceUrl: message.url || '',
              sourceDomain: normalizeDomain(message.url || message.domain || ''),
              pathPrefix: message.pathPrefix || '',
            },
            message.cookieKeys || []
          );
          sendResponse({ ok: true, data });
          return;
        }
        case 'GET_RULE_COOKIE': {
          const mappings = await loadMappings();
          const rule = mappings.find((m) => m.id === message.ruleId);
          if (!rule) throw new Error('未找到对应的映射规则');
          const data = await collectCookiesForRule(rule, {
            preferredUrl: message.preferredUrl || '',
          });
          sendResponse({ ok: true, data });
          return;
        }
        case 'SYNC_RULE': {
          const mappings = await loadMappings();
          const rule = mappings.find((m) => m.id === message.ruleId);
          if (!rule) throw new Error('未找到对应的映射规则');
          const data = await syncRuleToApifox(rule, {
            trigger: 'manual',
            preferredUrl: message.preferredUrl || '',
          });
          sendResponse({ ok: true, data });
          return;
        }
        case 'SYNC_ALL': {
          const mappings = await loadMappings();
          const results = [];
          for (const rule of mappings) {
            if (!rule.enabled) continue;
            try {
              const status = await syncRuleToApifox(rule, {
                trigger: 'manual',
                preferredUrl: message.preferredUrl || '',
              });
              results.push({ ruleId: rule.id, ruleName: rule.name, ...status });
            } catch (err) {
              results.push({ ruleId: rule.id, ruleName: rule.name, ok: false, message: err.message });
            }
          }
          sendResponse({ ok: true, data: results });
          return;
        }
        case 'LIST_TEAMS_AND_PROJECTS': {
          const data = await listTeamsAndProjects();
          sendResponse({ ok: true, data });
          return;
        }
        case 'LIST_PROJECTS': {
          const { projects } = await listTeamsAndProjects();
          sendResponse({ ok: true, data: { projects } });
          return;
        }
        case 'LIST_ENVIRONMENTS': {
          const environments = await listEnvironments(Number(message.projectId));
          sendResponse({ ok: true, data: { environments } });
          return;
        }
        default:
          sendResponse({ ok: false, error: `未知消息类型: ${message?.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});
