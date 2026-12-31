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
  projectsCache: [],
  environmentsByProject: {},
  editingSelectedEnvIds: new Set(),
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
  }, 3600);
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
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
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
    badge.className = 'dot-badge offline';
    badge.textContent = '● 未配 Token';
    sub.textContent = '纯插件直连 Apifox，填写 Token 后即可使用';
    banner.classList.remove('hidden');
    return;
  }

  banner.classList.add('hidden');
  if (c?.connected) {
    badge.className = 'dot-badge online';
    badge.textContent = '● 已连接 Apifox';
    const userPart = c.user ? `${c.user} · ` : '';
    sub.textContent = `${userPart}${c.projectCount || 0} 个可用项目（纯插件直连）`;
  } else {
    badge.className = 'dot-badge offline';
    badge.textContent = '● 连接异常';
    sub.textContent = c?.error || '请检查 Token 或网络后重试';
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
    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'toggle-inline';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = rule.enabled !== false;
    chk.addEventListener('change', async () => {
      rule.enabled = chk.checked;
      state.mappings = await saveMappings(state.mappings);
      renderAllLists();
    });
    const span = document.createElement('span');
    span.textContent = '启用';
    toggleLabel.append(chk, span);
    top.appendChild(toggleLabel);
  }
  card.appendChild(top);

  const arrow = document.createElement('div');
  arrow.className = 'rule-arrow';
  const urlSpan = document.createElement('span');
  urlSpan.className = 'mono';
  urlSpan.textContent = rule.sourceUrl || rule.sourceDomain;
  const arrowTxt = document.createElement('span');
  arrowTxt.textContent = '→';
  const projSpan = document.createElement('strong');
  projSpan.textContent = rule.projectName
    ? `${rule.projectName}${rule.projectId ? ` (#${rule.projectId})` : ''}`
    : rule.projectId
      ? `项目 #${rule.projectId}`
      : '未绑定项目';
  const varSpan = document.createElement('span');
  varSpan.className = 'mono';
  varSpan.textContent = `{{${rule.variableName || 'Cookie'}}}`;
  arrow.append(urlSpan, arrowTxt, projSpan, varSpan);
  card.appendChild(arrow);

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
  btnSync.className = 'btn btn-sm btn-primary';
  btnSync.textContent = '同步';
  btnSync.addEventListener('click', async () => {
    btnSync.disabled = true;
    btnSync.textContent = '同步中...';
    try {
      const res = await sendBgMessage({ type: 'SYNC_RULE', ruleId: rule.id });
      state.syncStatus = await loadSyncStatus();
      renderAllLists();
      showToast(res.ok ? `【${rule.name}】${res.message}` : res.message, res.ok ? 'ok' : 'err');
    } catch (err) {
      state.syncStatus = await loadSyncStatus();
      renderAllLists();
      showToast(`【${rule.name}】同步失败：${err.message}`, 'err');
    } finally {
      btnSync.disabled = false;
      btnSync.textContent = '同步';
    }
  });
  btns.appendChild(btnSync);

  const btnCopy = document.createElement('button');
  btnCopy.type = 'button';
  btnCopy.className = 'btn btn-sm btn-ghost';
  btnCopy.textContent = '复制';
  btnCopy.title = '复制该网址最新 Cookie 到剪贴板（可手动粘贴到 Local Value）';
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
  btnEdit.className = 'btn btn-sm btn-ghost';
  btnEdit.textContent = '编辑';
  btnEdit.addEventListener('click', () => {
    switchTab('mappings');
    openRuleEditor(rule);
  });
  btns.appendChild(btnEdit);

  if (showManageBtns) {
    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn btn-sm btn-danger-ghost';
    btnDel.textContent = '删除';
    btnDel.addEventListener('click', async () => {
      state.mappings = state.mappings.filter((m) => m.id !== rule.id);
      state.mappings = await saveMappings(state.mappings);
      renderAllLists();
      showToast(`已删除映射「${rule.name}」`, 'ok');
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
      ? `当前网址尚未配置 Apifox 映射，点击上方「+ 绑定当前网址」即可创建。`
      : '当前标签页不是普通网页，可直接同步下方已配置的映射。';
    matchedContainer.appendChild(empty);
  } else {
    for (const rule of matched) {
      matchedContainer.appendChild(createRuleCardElement(rule, { isMatched: true }));
    }
  }

  if (others.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-inline';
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
    container.innerHTML = '<div class="empty-inline">暂无同步记录</div>';
    return;
  }
  for (const item of logs.slice(0, 15)) {
    const div = document.createElement('div');
    div.className = `log-item${item.ok ? '' : ' err'}`;
    const main = document.createElement('div');
    main.textContent = `${item.ok ? '✓' : '✕'} [${item.ruleName || '-'}] ${item.message || ''}`;
    const meta = document.createElement('div');
    meta.className = 'log-meta';
    meta.textContent = `${formatTime(item.time)} · 触发: ${item.trigger === 'auto' ? '自动' : '手动'}`;
    div.append(main, meta);
    container.appendChild(div);
  }
}

function renderProjectOptions(selectedProjectId = null, filterKeyword = '') {
  const select = $('editProjectSelect');
  const kw = String(filterKeyword || '').trim().toLowerCase();
  const list = state.projectsCache.filter((p) => {
    if (!kw) return true;
    return String(p.name || '').toLowerCase().includes(kw) || String(p.id || '').includes(kw);
  });

  select.innerHTML = '<option value="">-- 请选择 Apifox 项目 --</option>';
  for (const proj of list) {
    const opt = document.createElement('option');
    opt.value = String(proj.id);
    opt.textContent = `${proj.name} (#${proj.id})`;
    if (selectedProjectId && Number(selectedProjectId) === Number(proj.id)) {
      opt.selected = true;
    }
    select.appendChild(opt);
  }
}

function renderEnvironmentCheckboxes(envs) {
  const container = $('envCheckboxList');
  container.innerHTML = '';
  const filtered = Array.isArray(envs)
    ? envs.filter((env) => !env.isMock && !String(env.name || '').toLowerCase().includes('mock'))
    : [];
  if (filtered.length === 0) {
    container.innerHTML = '<div class="empty-inline">请先选择 Apifox 项目以加载环境列表</div>';
    return;
  }
  for (const env of filtered) {
    const label = document.createElement('label');
    label.className = 'env-item';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.value = String(env.id);
    chk.checked = state.editingSelectedEnvIds.has(Number(env.id));
    chk.addEventListener('change', () => {
      if (chk.checked) {
        state.editingSelectedEnvIds.add(Number(env.id));
      } else {
        state.editingSelectedEnvIds.delete(Number(env.id));
      }
    });

    const textWrap = document.createElement('div');
    textWrap.style.minWidth = '0';
    const title = document.createElement('div');
    title.textContent = env.name;
    const meta = document.createElement('div');
    meta.className = 'env-item-meta';
    meta.textContent = env.baseUrl || `ID: ${env.id}`;
    textWrap.append(title, meta);

    label.append(chk, textWrap);
    container.appendChild(label);
  }
}

async function loadProjectsFromApifox(selectedProjectId = null, silent = false) {
  const btn = $('btnRefreshProjects');
  btn.textContent = '拉取中...';
  try {
    const data = await sendBgMessage({ type: 'LIST_PROJECTS' });
    state.projectsCache = data.projects || [];
    renderProjectOptions(selectedProjectId, $('editProjectFilter').value);
    if (!silent) {
      showToast(`已拉取 ${state.projectsCache.length} 个 Apifox 项目`, 'ok');
    }
  } catch (err) {
    if (!silent) {
      showToast(`拉取项目失败：${err.message}`, 'err');
    }
  } finally {
    btn.textContent = '拉取 Apifox 项目';
  }
}

async function loadEnvironmentsForProject(projectId, fallbackEnvs = [], autoDetectVar = true) {
  if (!projectId) {
    renderEnvironmentCheckboxes(fallbackEnvs);
    return;
  }
  const container = $('envCheckboxList');
  container.innerHTML = '<div class="empty-inline">正在加载项目环境...</div>';
  try {
    const data = await sendBgMessage({ type: 'LIST_ENVIRONMENTS', projectId: Number(projectId) });
    const envs = data.environments || [];
    state.environmentsByProject[projectId] = envs;
    renderEnvironmentCheckboxes(envs);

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
      renderEnvironmentCheckboxes(fallbackEnvs);
    } else {
      container.innerHTML = `<div class="empty-inline">加载环境失败：${err.message}</div>`;
    }
  }
}

async function openRuleEditor(rule = null, prefillUrl = '') {
  $('ruleEditor').classList.remove('hidden');
  const isEdit = Boolean(rule);
  const parsedPrefill = parseSourcePattern(prefillUrl);

  $('editorTitle').textContent = isEdit ? `编辑映射：${rule.name}` : '新增网址映射';
  $('editRuleId').value = rule?.id || '';
  $('editRuleName').value = rule?.name || (parsedPrefill.sourceDomain ? `${parsedPrefill.sourceDomain}` : '');
  $('editEnvGroup').value = rule?.envGroup || 'nonprod';
  $('editSourceUrl').value = rule?.sourceUrl || rule?.sourceDomain || parsedPrefill.sourceUrl || '';
  $('editMatchSubdomains').checked = rule ? rule.matchSubdomains !== false : true;
  $('editAutoSync').checked = rule ? Boolean(rule.autoSync) : false;
  $('editVariableName').value = rule?.variableName || 'Cookie';
  $('editCookieKeys').value = Array.isArray(rule?.cookieKeys) ? rule.cookieKeys.join(', ') : '';
  $('editProjectFilter').value = '';

  state.editingSelectedEnvIds = new Set(
    (rule?.environments || []).map((e) => Number(e.id)).filter(Boolean)
  );

  if (state.projectsCache.length === 0 && state.settings.apifoxToken) {
    await loadProjectsFromApifox(rule?.projectId || null, true);
  } else {
    renderProjectOptions(rule?.projectId || null);
  }

  if (rule?.projectId) {
    await loadEnvironmentsForProject(rule.projectId, rule.environments || [], false);
  } else {
    renderEnvironmentCheckboxes(rule?.environments || []);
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
    showToast('请填写有效的网页网址或域名', 'err');
    return;
  }

  const existingRule = state.mappings.find((m) => m.id === existingId);
  const selectedProjId = Number($('editProjectSelect').value || existingRule?.projectId || 0) || null;
  if (!selectedProjId) {
    showToast('请选择目标 Apifox 项目', 'err');
    return;
  }

  const matchedProj = state.projectsCache.find((p) => Number(p.id) === selectedProjId);
  const projectName = matchedProj?.name || existingRule?.projectName || '';

  const availableEnvs = state.environmentsByProject[selectedProjId] || [];
  const envLookup = new Map();
  for (const e of existingRule?.environments || []) {
    if (e.id) envLookup.set(Number(e.id), e);
  }
  for (const e of availableEnvs) {
    if (e.id) envLookup.set(Number(e.id), e);
  }

  const selectedEnvs = [];
  for (const envId of state.editingSelectedEnvIds) {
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
    envGroup: $('editEnvGroup').value,
    sourceUrl: parsed.sourceUrl,
    sourceDomain: parsed.sourceDomain,
    pathPrefix: parsed.pathPrefix,
    matchSubdomains: $('editMatchSubdomains').checked,
    projectId: selectedProjId,
    projectName,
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

async function refreshConnection(overrideToken = null) {
  try {
    state.connStatus = await sendBgMessage({ type: 'VERIFY_CONNECTION', token: overrideToken });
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
    showToast(
      e.target.checked
        ? '已开启自动同步（将对勾选“自动同步”的映射生效）'
        : '已关闭自动同步',
      'ok'
    );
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

  $('btnUseCurrentUrl').addEventListener('click', () => {
    if (!state.currentUrl) {
      showToast('当前标签页不是网页，无法填入网址', 'err');
      return;
    }
    const u = new URL(state.currentUrl);
    $('editSourceUrl').value = u.origin;
  });

  $('btnRefreshProjects').addEventListener('click', async () => {
    const pid = Number($('editProjectSelect').value || 0) || null;
    await loadProjectsFromApifox(pid, false);
  });

  $('editProjectFilter').addEventListener('input', (e) => {
    const currentSelected = Number($('editProjectSelect').value || 0) || null;
    renderProjectOptions(currentSelected, e.target.value);
  });

  $('editProjectSelect').addEventListener('change', async (e) => {
    const pid = Number(e.target.value || 0);
    if (!pid) return;
    state.editingSelectedEnvIds.clear();
    await loadEnvironmentsForProject(pid, [], true);
  });

  $('btnSelectProdEnvs').addEventListener('click', () => {
    const pid = Number($('editProjectSelect').value || 0);
    const envs = state.environmentsByProject[pid] || [];
    state.editingSelectedEnvIds = new Set(
      envs.filter((e) => !e.isMock && isProdEnvName(e.name)).map((e) => Number(e.id))
    );
    $('editEnvGroup').value = 'prod';
    renderEnvironmentCheckboxes(envs);
  });

  $('btnSelectNonProdEnvs').addEventListener('click', () => {
    const pid = Number($('editProjectSelect').value || 0);
    const envs = state.environmentsByProject[pid] || [];
    state.editingSelectedEnvIds = new Set(
      envs.filter((e) => !e.isMock && !isProdEnvName(e.name)).map((e) => Number(e.id))
    );
    $('editEnvGroup').value = 'nonprod';
    renderEnvironmentCheckboxes(envs);
  });

  $('btnClearEnvs').addEventListener('click', () => {
    const pid = Number($('editProjectSelect').value || 0);
    const envs = state.environmentsByProject[pid] || [];
    state.editingSelectedEnvIds.clear();
    renderEnvironmentCheckboxes(envs);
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
    showToast('已导出团队共享映射 JSON（不含 Token 与 Cookie）', 'ok');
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
        state.projectsCache = [];
        showToast(`连接成功！已加载 ${conn.projectCount} 个 Apifox 项目`, 'ok');
      } else {
        showToast(`已保存，但连接验证失败：${conn.error || '请检查 Token'}`, 'err');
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
