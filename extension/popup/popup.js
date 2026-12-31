import {
  buildTeamExportPayload,
  generateRuleId,
  loadMappings,
  loadSettings,
  loadSyncLogs,
  loadSyncStatus,
  parseSourcePattern,
  parseTeamImportPayload,
  saveMappings,
  saveSettings,
  urlMatchesRule,
} from '../shared/storage.js';

const state = {
  settings: null,
  mappings: [],
  syncStatus: {},
  currentUrl: '',
  currentDisplayUrl: '',
  currentCookieCount: 0,
  connStatus: null,
  teamsCache: [],
  projectsCache: [],
  environmentsByProject: {},
  // Editor working selections
  editEnvGroup: 'nonprod',
  selectedTeamId: null,
  selectedProjectId: null,
  selectedEnvIds: new Set(),
};

const GROUP_LABELS = {
  prod: '线上',
  nonprod: '线下共用',
  custom: '自定义',
};

function $(id) {
  return document.getElementById(id);
}

function showToast(text, kind = 'info') {
  const el = $('toast');
  el.textContent = text;
  el.className = `toast ${kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : ''}`;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.classList.add('hidden');
  }, 3000);
}

async function sendBgMessage(message) {
  const resp = await chrome.runtime.sendMessage(message);
  if (!resp || !resp.ok) {
    throw new Error(resp?.error || '扩展后台调用失败');
  }
  return resp.data;
}

function formatTime(iso) {
  if (!iso) return '未同步';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function compactUrl(url) {
  return String(url || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

function switchTab(tabName) {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  if (tabName === 'settings') {
    renderLogs();
  }
}

function renderConnectionStatus() {
  const badge = $('connBadge');
  const sub = $('connStatusText');
  const banner = $('tokenBanner');
  const c = state.connStatus;

  if (!state.settings.apifoxToken) {
    badge.className = 'status-pill offline';
    badge.textContent = '未配令牌';
    sub.textContent = '纯插件直连 Apifox，填写令牌后即用';
    banner.classList.remove('hidden');
    return;
  }

  banner.classList.add('hidden');
  if (c?.connected) {
    badge.className = 'status-pill online';
    badge.textContent = '已连接';
    const userPart = c.user ? `${c.user} · ` : '';
    sub.textContent = `${userPart}${c.projectCount || 0} 个可用项目`;
  } else {
    badge.className = 'status-pill offline';
    badge.textContent = '连接异常';
    sub.textContent = c?.error || '请检查令牌或网络';
  }
}

function createRuleCardElement(rule, { isMatched = false, showManageBtns = false } = {}) {
  const status = state.syncStatus[rule.id];

  const card = document.createElement('div');
  card.className = `rule-card${isMatched ? ' matched' : ''}${rule.enabled ? '' : ' disabled'}`;

  const top = document.createElement('div');
  top.className = 'rule-top';

  const titleRow = document.createElement('div');
  titleRow.className = 'rule-title-row';

  const nameEl = document.createElement('span');
  nameEl.className = 'rule-name';
  nameEl.textContent = rule.name;
  titleRow.appendChild(nameEl);

  const groupTag = document.createElement('span');
  groupTag.className = `tag tag-${rule.envGroup || 'custom'}`;
  groupTag.textContent = GROUP_LABELS[rule.envGroup] || '自定义';
  titleRow.appendChild(groupTag);

  if (rule.autoSync) {
    const autoTag = document.createElement('span');
    autoTag.className = 'tag tag-auto';
    autoTag.textContent = '自动';
    titleRow.appendChild(autoTag);
  }
  top.appendChild(titleRow);

  if (showManageBtns) {
    const swWrap = document.createElement('label');
    swWrap.className = 'switch-wrap';
    swWrap.title = rule.enabled ? '已启用' : '已停用';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'switch-input';
    chk.checked = rule.enabled !== false;
    chk.addEventListener('change', async () => {
      rule.enabled = chk.checked;
      state.mappings = await saveMappings(state.mappings);
      renderAllLists();
    });
    const track = document.createElement('span');
    track.className = 'switch-track';
    swWrap.append(chk, track);
    top.appendChild(swWrap);
  }
  card.appendChild(top);

  const route = document.createElement('div');
  route.className = 'rule-route';
  const urlChip = document.createElement('span');
  urlChip.className = 'code-chip';
  urlChip.textContent = compactUrl(rule.sourceUrl || rule.sourceDomain);

  const arrowTxt = document.createElement('span');
  arrowTxt.textContent = '→';

  const targetSpan = document.createElement('span');
  targetSpan.className = 'route-target';
  const projLabel = rule.projectName || (rule.projectId ? `#${rule.projectId}` : '未绑定项目');
  targetSpan.textContent = rule.teamName ? `${rule.teamName} / ${projLabel}` : projLabel;

  const varChip = document.createElement('span');
  varChip.className = 'code-chip';
  varChip.textContent = `{{${rule.variableName || 'Cookie'}}}`;

  route.append(urlChip, arrowTxt, targetSpan, varChip);
  card.appendChild(route);

  if (Array.isArray(rule.environments) && rule.environments.length > 0) {
    const chips = document.createElement('div');
    chips.className = 'env-chips';
    for (const env of rule.environments) {
      const chip = document.createElement('span');
      chip.className = 'env-chip';
      chip.textContent = env.name || `#${env.id}`;
      if (env.baseUrl) chip.title = env.baseUrl;
      chips.appendChild(chip);
    }
    card.appendChild(chips);
  }

  const footer = document.createElement('div');
  footer.className = 'rule-footer';

  const statusEl = document.createElement('div');
  statusEl.className = `rule-status${status ? (status.ok ? ' ok' : ' err') : ''}`;
  statusEl.textContent = status ? `${formatTime(status.updatedAt)} · ${status.message}` : '尚未同步';
  statusEl.title = statusEl.textContent;
  footer.appendChild(statusEl);

  const btns = document.createElement('div');
  btns.className = 'rule-btns';

  const btnSync = document.createElement('button');
  btnSync.type = 'button';
  btnSync.className = 'btn btn-xs btn-primary';
  btnSync.textContent = '同步';
  btnSync.addEventListener('click', async () => {
    btnSync.disabled = true;
    btnSync.textContent = '同步中';
    try {
      const res = await sendBgMessage({ type: 'SYNC_RULE', ruleId: rule.id });
      state.syncStatus = await loadSyncStatus();
      renderAllLists();
      showToast(res.ok ? `【${rule.name}】${res.message}` : res.message, res.ok ? 'ok' : 'err');
    } catch (err) {
      state.syncStatus = await loadSyncStatus();
      renderAllLists();
      showToast(`同步失败：${err.message}`, 'err');
    } finally {
      btnSync.disabled = false;
      btnSync.textContent = '同步';
    }
  });
  btns.appendChild(btnSync);

  const btnCopy = document.createElement('button');
  btnCopy.type = 'button';
  btnCopy.className = 'btn btn-xs btn-outline';
  btnCopy.textContent = '复制';
  btnCopy.title = '复制该网址最新 Cookie 到剪贴板';
  btnCopy.addEventListener('click', async () => {
    try {
      const data = await sendBgMessage({ type: 'GET_RULE_COOKIE', ruleId: rule.id });
      if (!data.cookieHeader) {
        showToast(`${rule.sourceDomain} 下当前无 Cookie`, 'err');
        return;
      }
      await navigator.clipboard.writeText(data.cookieHeader);
      showToast(`已复制【${rule.name}】Cookie（${data.count} 项）`, 'ok');
    } catch (err) {
      showToast(`复制失败：${err.message}`, 'err');
    }
  });
  btns.appendChild(btnCopy);

  const btnEdit = document.createElement('button');
  btnEdit.type = 'button';
  btnEdit.className = 'btn btn-xs btn-outline';
  btnEdit.textContent = '编辑';
  btnEdit.addEventListener('click', () => {
    switchTab('mappings');
    openRuleEditor(rule);
  });
  btns.appendChild(btnEdit);

  if (showManageBtns) {
    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn btn-xs btn-danger-outline';
    btnDel.textContent = '删除';
    btnDel.addEventListener('click', async () => {
      state.mappings = state.mappings.filter((m) => m.id !== rule.id);
      state.mappings = await saveMappings(state.mappings);
      renderAllLists();
      showToast(`已删除「${rule.name}」`, 'ok');
    });
    btns.appendChild(btnDel);
  }

  footer.appendChild(btns);
  card.appendChild(footer);
  return card;
}

function renderAllLists() {
  $('mappingCount').textContent = String(state.mappings.length);

  const matchedContainer = $('matchedRulesList');
  const otherContainer = $('otherRulesList');
  const allContainer = $('allMappingsList');
  matchedContainer.innerHTML = '';
  otherContainer.innerHTML = '';
  allContainer.innerHTML = '';

  const matched = [];
  const others = [];
  for (const rule of state.mappings) {
    if (rule.enabled && state.currentUrl && urlMatchesRule(state.currentUrl, rule)) {
      matched.push(rule);
    } else if (rule.enabled) {
      others.push(rule);
    }
  }

  if (matched.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-box';
    empty.textContent = state.currentDisplayUrl
      ? '当前网址尚未配置 Apifox 映射，点击上方「+ 绑定当前网址」即可快速创建。'
      : '当前标签页不是普通网页，可直接同步下方已配置的映射。';
    matchedContainer.appendChild(empty);
  } else {
    for (const rule of matched) {
      matchedContainer.appendChild(createRuleCardElement(rule, { isMatched: true }));
    }
  }

  if (others.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'placeholder-note';
    empty.textContent = '暂无其他启用映射';
    otherContainer.appendChild(empty);
  } else {
    for (const rule of others) {
      otherContainer.appendChild(createRuleCardElement(rule));
    }
  }

  if (state.mappings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-box';
    empty.textContent = '暂无网址映射，点击「+ 新增网址映射」或「导入配置」开始。';
    allContainer.appendChild(empty);
  } else {
    for (const rule of state.mappings) {
      allContainer.appendChild(createRuleCardElement(rule, { showManageBtns: true }));
    }
  }
}

async function renderLogs() {
  const logs = await loadSyncLogs();
  const container = $('syncLogsList');
  container.innerHTML = '';
  if (logs.length === 0) {
    container.innerHTML = '<div class="placeholder-note">暂无同步记录</div>';
    return;
  }
  for (const item of logs.slice(0, 15)) {
    const div = document.createElement('div');
    div.className = `log-item${item.ok ? '' : ' err'}`;
    const main = document.createElement('div');
    main.textContent = `${item.ok ? '✓' : '✕'} [${item.ruleName || '-'}] ${item.message || ''}`;
    const meta = document.createElement('div');
    meta.className = 'log-meta';
    meta.textContent = `${formatTime(item.time)} · ${item.trigger === 'auto' ? '自动同步' : '手动同步'}`;
    div.append(main, meta);
    container.appendChild(div);
  }
}

/* ==================== 3-Step Editor Renderers ==================== */

function renderEnvGroupSegment() {
  document.querySelectorAll('#editEnvGroupSegment .seg-opt').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.group === state.editEnvGroup);
  });
}

function renderTeamPills() {
  const container = $('teamPillList');
  container.innerHTML = '';
  if (state.teamsCache.length === 0) {
    container.innerHTML = '<div class="placeholder-note">暂未拉取到团队，请确认 Token 有效后点“刷新列表”</div>';
    return;
  }

  for (const team of state.teamsCache) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `team-pill${Number(state.selectedTeamId) === Number(team.id) ? ' selected' : ''}`;

    const nameSpan = document.createElement('span');
    nameSpan.textContent = team.name;
    const countSpan = document.createElement('span');
    countSpan.className = 'team-pill-count';
    countSpan.textContent = String(team.projectCount ?? 0);

    btn.append(nameSpan, countSpan);
    btn.addEventListener('click', () => {
      if (Number(state.selectedTeamId) === Number(team.id)) return;
      state.selectedTeamId = Number(team.id);
      state.selectedProjectId = null;
      state.selectedEnvIds.clear();
      $('editProjectFilter').value = '';
      renderTeamPills();
      renderProjectTiles();
      renderEnvTiles([]);
    });
    container.appendChild(btn);
  }
}

function renderProjectTiles() {
  const container = $('projectTileList');
  const countLabel = $('projectCountLabel');
  container.innerHTML = '';

  if (!state.selectedTeamId) {
    countLabel.textContent = '';
    container.innerHTML = '<div class="placeholder-note">请先在 Step 1 选择一个团队</div>';
    return;
  }

  const kw = $('editProjectFilter').value.trim().toLowerCase();
  const teamProjects = state.projectsCache.filter(
    (p) => Number(p.teamId) === Number(state.selectedTeamId)
  );
  const filtered = teamProjects.filter((p) => {
    if (!kw) return true;
    return p.name.toLowerCase().includes(kw) || String(p.id).includes(kw);
  });

  countLabel.textContent = `${filtered.length} 个项目`;
  if (filtered.length === 0) {
    container.innerHTML = '<div class="placeholder-note">该团队下无匹配项目</div>';
    return;
  }

  for (const proj of filtered) {
    const isSel = Number(state.selectedProjectId) === Number(proj.id);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `project-tile${isSel ? ' selected' : ''}`;
    btn.title = `${proj.name} (#${proj.id})`;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'project-tile-name';
    nameSpan.textContent = proj.name;

    const chkSpan = document.createElement('span');
    chkSpan.className = 'project-tile-check';
    chkSpan.textContent = '✓';

    btn.append(nameSpan, chkSpan);
    btn.addEventListener('click', async () => {
      state.selectedProjectId = Number(proj.id);
      state.selectedEnvIds.clear();
      renderProjectTiles();
      await loadEnvironmentsForProject(proj.id, [], true);
    });
    container.appendChild(btn);
  }
}

function updateEnvCounter(total) {
  const selCount = state.selectedEnvIds.size;
  $('envSelectedCounter').textContent = total > 0 ? `已选 ${selCount} / ${total}` : `已选 ${selCount}`;
}

function renderEnvTiles(envs) {
  const container = $('envTileList');
  container.innerHTML = '';
  const filtered = Array.isArray(envs)
    ? envs.filter((env) => !env.isMock && !String(env.name || '').toLowerCase().includes('mock'))
    : [];

  updateEnvCounter(filtered.length);
  if (filtered.length === 0) {
    container.innerHTML = '<div class="placeholder-note">选择项目后自动加载环境（已自动隐藏 Mock 环境）</div>';
    return;
  }

  for (const env of filtered) {
    const envId = Number(env.id);
    const isSel = state.selectedEnvIds.has(envId);

    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = `env-tile${isSel ? ' selected' : ''}`;
    tile.title = env.baseUrl ? `${env.name}\n${env.baseUrl}` : env.name;

    const box = document.createElement('span');
    box.className = 'env-check-box';
    box.textContent = '✓';

    const info = document.createElement('div');
    info.className = 'env-tile-info';

    const nameDiv = document.createElement('div');
    nameDiv.className = 'env-tile-name';
    nameDiv.textContent = env.name;

    const urlDiv = document.createElement('div');
    urlDiv.className = 'env-tile-url';
    urlDiv.textContent = compactUrl(env.baseUrl) || `ID: ${envId}`;

    info.append(nameDiv, urlDiv);
    tile.append(box, info);

    tile.addEventListener('click', () => {
      if (state.selectedEnvIds.has(envId)) {
        state.selectedEnvIds.delete(envId);
      } else {
        state.selectedEnvIds.add(envId);
      }
      tile.classList.toggle('selected', state.selectedEnvIds.has(envId));
      updateEnvCounter(filtered.length);
    });

    container.appendChild(tile);
  }
}

async function loadTeamsAndProjectsCatalog(silent = false) {
  const btn = $('btnRefreshCatalog');
  btn.textContent = '拉取中...';
  try {
    const data = await sendBgMessage({ type: 'LIST_TEAMS_AND_PROJECTS' });
    state.teamsCache = data.teams || [];
    state.projectsCache = data.projects || [];
    if (!silent) {
      showToast(`已拉取 ${state.teamsCache.length} 个团队，${state.projectsCache.length} 个项目`, 'ok');
    }
  } catch (err) {
    if (!silent) {
      showToast(`拉取失败：${err.message}`, 'err');
    }
  } finally {
    btn.textContent = '刷新列表';
  }
}

async function loadEnvironmentsForProject(projectId, fallbackEnvs = [], autoDetectVar = true) {
  if (!projectId) {
    renderEnvTiles(fallbackEnvs);
    return;
  }
  $('envTileList').innerHTML = '<div class="placeholder-note">正在加载环境列表...</div>';
  try {
    const data = await sendBgMessage({ type: 'LIST_ENVIRONMENTS', projectId: Number(projectId) });
    const envs = data.environments || [];
    state.environmentsByProject[projectId] = envs;
    renderEnvTiles(envs);

    if (autoDetectVar) {
      const currentVar = $('editVariableName').value.trim();
      if (!currentVar || currentVar.toLowerCase() === 'cookie') {
        const detected = envs
          .flatMap((e) => e.variableNames || [])
          .find((name) => String(name).toLowerCase() === 'cookie');
        if (detected) {
          $('editVariableName').value = detected;
        }
      }
    }
  } catch (err) {
    if (fallbackEnvs.length > 0) {
      renderEnvTiles(fallbackEnvs);
    } else {
      $('envTileList').innerHTML = `<div class="placeholder-note">加载环境失败：${err.message}</div>`;
    }
  }
}

async function openRuleEditor(rule = null, prefillUrl = '') {
  $('ruleEditor').classList.remove('hidden');
  const isEdit = Boolean(rule);
  const parsedPrefill = parseSourcePattern(prefillUrl);

  $('editorTitle').textContent = isEdit ? `编辑：${rule.name}` : '新增网址映射';
  $('editRuleId').value = rule?.id || '';
  $('editRuleName').value = rule?.name || parsedPrefill.sourceDomain || '';
  $('editSourceUrl').value = rule?.sourceUrl || rule?.sourceDomain || parsedPrefill.sourceUrl || '';
  $('editMatchSubdomains').checked = rule ? rule.matchSubdomains !== false : true;
  $('editAutoSync').checked = rule ? Boolean(rule.autoSync) : false;
  $('editVariableName').value = rule?.variableName || 'Cookie';
  $('editCookieKeys').value = Array.isArray(rule?.cookieKeys) ? rule.cookieKeys.join(', ') : '';
  $('editProjectFilter').value = '';

  state.editEnvGroup = rule?.envGroup || 'nonprod';
  state.selectedTeamId = rule?.teamId ? Number(rule.teamId) : null;
  state.selectedProjectId = rule?.projectId ? Number(rule.projectId) : null;
  state.selectedEnvIds = new Set(
    (rule?.environments || []).map((e) => Number(e.id)).filter(Boolean)
  );
  renderEnvGroupSegment();

  if (state.teamsCache.length === 0 && state.settings.apifoxToken) {
    $('teamPillList').innerHTML = '<div class="placeholder-note">正在拉取团队与项目...</div>';
    await loadTeamsAndProjectsCatalog(true);
  }

  // Infer teamId from existing projectId if migrating old rule, or default to first team with projects
  if (!state.selectedTeamId && state.selectedProjectId) {
    const matchedProj = state.projectsCache.find((p) => Number(p.id) === Number(state.selectedProjectId));
    if (matchedProj?.teamId) {
      state.selectedTeamId = Number(matchedProj.teamId);
    }
  }
  if (!state.selectedTeamId && state.teamsCache.length > 0) {
    const firstWithProjects = state.teamsCache.find((t) => t.projectCount > 0) || state.teamsCache[0];
    state.selectedTeamId = Number(firstWithProjects.id);
  }

  renderTeamPills();
  renderProjectTiles();

  if (state.selectedProjectId) {
    await loadEnvironmentsForProject(state.selectedProjectId, rule?.environments || [], false);
  } else {
    renderEnvTiles([]);
  }
}

function closeRuleEditor() {
  $('ruleEditor').classList.add('hidden');
}

function isProdEnvName(name) {
  const lower = String(name || '').toLowerCase();
  return lower.includes('正式') || lower.includes('线上') || lower.includes('prod') || lower.includes('online');
}

async function handleSaveRule() {
  const existingId = $('editRuleId').value.trim();
  const parsed = parseSourcePattern($('editSourceUrl').value);
  if (!parsed.sourceDomain) {
    showToast('请填写网页网址或域名', 'err');
    return;
  }

  const existingRule = state.mappings.find((m) => m.id === existingId);
  const projectId = state.selectedProjectId || existingRule?.projectId || null;
  if (!projectId) {
    showToast('请按步骤选择团队和目标项目', 'err');
    return;
  }

  const matchedProj = state.projectsCache.find((p) => Number(p.id) === Number(projectId));
  const teamId = state.selectedTeamId || matchedProj?.teamId || existingRule?.teamId || null;
  const matchedTeam = state.teamsCache.find((t) => Number(t.id) === Number(teamId));

  const availableEnvs = state.environmentsByProject[projectId] || [];
  const envLookup = new Map();
  for (const e of existingRule?.environments || []) {
    if (e.id) envLookup.set(Number(e.id), e);
  }
  for (const e of availableEnvs) {
    if (e.id) envLookup.set(Number(e.id), e);
  }

  const selectedEnvs = [];
  for (const envId of state.selectedEnvIds) {
    const found = envLookup.get(Number(envId));
    if (found) {
      selectedEnvs.push({ id: Number(found.id), name: found.name, baseUrl: found.baseUrl || '' });
    }
  }
  if (selectedEnvs.length === 0) {
    showToast('请至少勾选一个目标环境', 'err');
    return;
  }

  const newRule = {
    id: existingId || generateRuleId(),
    name: $('editRuleName').value.trim() || parsed.sourceDomain,
    envGroup: state.editEnvGroup,
    sourceUrl: parsed.sourceUrl,
    sourceDomain: parsed.sourceDomain,
    pathPrefix: parsed.pathPrefix,
    matchSubdomains: $('editMatchSubdomains').checked,
    teamId,
    teamName: matchedTeam?.name || existingRule?.teamName || '',
    projectId: Number(projectId),
    projectName: matchedProj?.name || existingRule?.projectName || '',
    environments: selectedEnvs,
    variableName: $('editVariableName').value.trim() || 'Cookie',
    cookieKeys: $('editCookieKeys').value,
    autoSync: $('editAutoSync').checked,
    enabled: existingRule ? existingRule.enabled !== false : true,
  };

  if (existingId) {
    state.mappings = state.mappings.map((m) => (m.id === existingId ? newRule : m));
  } else {
    state.mappings = [newRule, ...state.mappings];
  }
  state.mappings = await saveMappings(state.mappings);
  closeRuleEditor();
  renderAllLists();
  showToast(`已保存映射「${newRule.name}」`, 'ok');
}

async function refreshConnection() {
  try {
    state.connStatus = await sendBgMessage({ type: 'VERIFY_CONNECTION' });
  } catch (err) {
    state.connStatus = { connected: false, error: err.message };
  }
  renderConnectionStatus();
  return state.connStatus;
}

async function detectCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isHttp = tab?.url && /^https?:\/\//i.test(tab.url);
  state.currentUrl = isHttp ? tab.url : '';
  if (isHttp) {
    const u = new URL(tab.url);
    state.currentDisplayUrl = `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
    try {
      const res = await sendBgMessage({ type: 'GET_COOKIE_FOR_URL', url: tab.url });
      state.currentCookieCount = res.count || 0;
    } catch {
      state.currentCookieCount = 0;
    }
  } else {
    state.currentDisplayUrl = '';
    state.currentCookieCount = 0;
  }
  $('currentUrlText').textContent = state.currentDisplayUrl || '当前非网页标签页';
  $('currentUrlText').title = state.currentUrl || '';
  $('currentCookieCount').textContent = `${state.currentCookieCount} Cookies`;
}

function bindEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btnGoSettings').addEventListener('click', () => {
    switchTab('settings');
    $('settingApifoxToken').focus();
  });

  $('toggleAutoSync').addEventListener('change', async (e) => {
    state.settings = await saveSettings({ autoSyncEnabled: e.target.checked });
    $('settingAutoSync').checked = state.settings.autoSyncEnabled;
    showToast(e.target.checked ? '已开启自动同步' : '已关闭自动同步', 'ok');
  });

  $('btnQuickAddCurrent').addEventListener('click', () => {
    switchTab('mappings');
    const prefill = state.currentUrl ? new URL(state.currentUrl).origin : '';
    openRuleEditor(null, prefill);
  });

  $('btnCopyCurrentCookie').addEventListener('click', async () => {
    if (!state.currentUrl) {
      showToast('当前标签页不是网页', 'err');
      return;
    }
    try {
      const res = await sendBgMessage({ type: 'GET_COOKIE_FOR_URL', url: state.currentUrl });
      if (!res.cookieHeader) {
        showToast('当前网址下无 Cookie', 'err');
        return;
      }
      await navigator.clipboard.writeText(res.cookieHeader);
      showToast(`已复制当前页 Cookie（${res.count} 项）`, 'ok');
    } catch (err) {
      showToast(`复制失败：${err.message}`, 'err');
    }
  });

  $('btnSyncAll').addEventListener('click', async () => {
    const btn = $('btnSyncAll');
    btn.disabled = true;
    btn.textContent = '同步中...';
    try {
      const results = await sendBgMessage({ type: 'SYNC_ALL' });
      state.syncStatus = await loadSyncStatus();
      renderAllLists();
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.filter((r) => !r.ok).length;
      showToast(
        `批量同步完成：成功 ${okCount} 条${failCount ? `，失败/无 Cookie ${failCount} 条` : ''}`,
        failCount ? 'err' : 'ok'
      );
    } catch (err) {
      showToast(`批量同步失败：${err.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '全部一键同步';
    }
  });

  $('btnNewRule').addEventListener('click', () => {
    const prefill = state.currentUrl ? new URL(state.currentUrl).origin : '';
    openRuleEditor(null, prefill);
  });
  $('btnCloseEditor').addEventListener('click', closeRuleEditor);
  $('btnCancelEdit').addEventListener('click', closeRuleEditor);
  $('btnSaveRule').addEventListener('click', handleSaveRule);

  document.querySelectorAll('#editEnvGroupSegment .seg-opt').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.editEnvGroup = btn.dataset.group;
      renderEnvGroupSegment();
    });
  });

  $('btnUseCurrentUrl').addEventListener('click', () => {
    if (!state.currentUrl) {
      showToast('当前标签页不是网页', 'err');
      return;
    }
    $('editSourceUrl').value = new URL(state.currentUrl).origin;
  });

  $('btnRefreshCatalog').addEventListener('click', async () => {
    await loadTeamsAndProjectsCatalog(false);
    if (!state.selectedTeamId && state.teamsCache.length > 0) {
      const first = state.teamsCache.find((t) => t.projectCount > 0) || state.teamsCache[0];
      state.selectedTeamId = Number(first.id);
    }
    renderTeamPills();
    renderProjectTiles();
  });

  $('editProjectFilter').addEventListener('input', () => renderProjectTiles());

  $('btnSelectProdEnvs').addEventListener('click', () => {
    const envs = state.environmentsByProject[state.selectedProjectId] || [];
    state.selectedEnvIds = new Set(
      envs.filter((e) => !e.isMock && isProdEnvName(e.name)).map((e) => Number(e.id))
    );
    state.editEnvGroup = 'prod';
    renderEnvGroupSegment();
    renderEnvTiles(envs);
  });

  $('btnSelectNonProdEnvs').addEventListener('click', () => {
    const envs = state.environmentsByProject[state.selectedProjectId] || [];
    state.selectedEnvIds = new Set(
      envs.filter((e) => !e.isMock && !isProdEnvName(e.name)).map((e) => Number(e.id))
    );
    state.editEnvGroup = 'nonprod';
    renderEnvGroupSegment();
    renderEnvTiles(envs);
  });

  $('btnClearEnvs').addEventListener('click', () => {
    const envs = state.environmentsByProject[state.selectedProjectId] || [];
    state.selectedEnvIds.clear();
    renderEnvTiles(envs);
  });

  $('btnExportConfig').addEventListener('click', () => {
    const payload = buildTeamExportPayload(state.mappings);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'apifox-cookie-mappings.json';
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出团队配置 JSON（不含 Token 与 Cookie）', 'ok');
  });

  $('btnImportConfig').addEventListener('click', () => {
    $('importFileInput').value = '';
    $('importFileInput').click();
  });

  $('importFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseTeamImportPayload(text);
      state.mappings = await saveMappings(imported);
      renderAllLists();
      showToast(`已导入 ${state.mappings.length} 条网址映射`, 'ok');
    } catch (err) {
      showToast(`导入失败：${err.message}`, 'err');
    }
  });

  $('btnSaveSettings').addEventListener('click', async () => {
    const btn = $('btnSaveSettings');
    btn.disabled = true;
    btn.textContent = '验证中...';
    try {
      state.settings = await saveSettings({
        apifoxToken: $('settingApifoxToken').value.trim(),
        apifoxApiBaseUrl: $('settingApiBaseUrl').value.trim(),
        autoSyncEnabled: $('settingAutoSync').checked,
      });
      $('toggleAutoSync').checked = state.settings.autoSyncEnabled;
      const conn = await refreshConnection();
      if (conn.connected) {
        state.teamsCache = [];
        state.projectsCache = [];
        showToast(`连接成功！可用 ${conn.projectCount} 个项目`, 'ok');
      } else {
        showToast(`连接失败：${conn.error || '请检查令牌'}`, 'err');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '保存并验证连接';
    }
  });

  $('btnClearMappings').addEventListener('click', async () => {
    state.mappings = await saveMappings([]);
    renderAllLists();
    showToast('已清空全部网址映射', 'ok');
  });

  $('btnRefreshLogs').addEventListener('click', renderLogs);
}

async function init() {
  state.settings = await loadSettings();
  state.mappings = await loadMappings();
  state.syncStatus = await loadSyncStatus();

  $('toggleAutoSync').checked = Boolean(state.settings.autoSyncEnabled);
  $('settingApifoxToken').value = state.settings.apifoxToken || '';
  $('settingApiBaseUrl').value = state.settings.apifoxApiBaseUrl || 'https://api.apifox.com';
  $('settingAutoSync').checked = Boolean(state.settings.autoSyncEnabled);

  bindEvents();
  await detectCurrentTab();
  renderAllLists();
  await refreshConnection();
}

init().catch((err) => {
  showToast(`初始化失败：${err.message}`, 'err');
});
