import {
  buildTeamExportPayload,
  findMatchingSourceForUrl,
  generateRuleId,
  getRuleSources,
  getRuleTargets,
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
  // Editor working state (many-to-many)
  editingSources: [],
  editingTargets: [],
  selectedTeamId: null,
  selectedProjectId: null,
  selectedEnvIds: new Set(),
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
    badge.textContent = '未配置';
    sub.textContent = '填写 Apifox 令牌后即用';
    banner.classList.remove('hidden');
    return;
  }

  banner.classList.add('hidden');
  if (c?.connected) {
    badge.className = 'status-pill online';
    badge.textContent = '已连接';
    const userPart = c.user ? `${c.user} · ` : '';
    sub.textContent = `${userPart}${c.projectCount || 0} 个项目`;
  } else {
    badge.className = 'status-pill offline';
    badge.textContent = '连接异常';
    sub.textContent = c?.error || '请检查令牌或网络';
  }
}

function createRuleCardElement(rule, { isMatched = false, showManageBtns = false, hideSingleProjectHeader = false } = {}) {
  const status = state.syncStatus[rule.id];
  const sources = getRuleSources(rule);
  const targets = getRuleTargets(rule);
  const hitSource = isMatched && state.currentUrl ? findMatchingSourceForUrl(state.currentUrl, rule) : null;

  const card = document.createElement('div');
  card.className = `rule-card${isMatched ? ' matched' : ''}${rule.enabled ? '' : ' disabled'}`;

  // Header row
  const top = document.createElement('div');
  top.className = 'rule-top';

  const titleRow = document.createElement('div');
  titleRow.className = 'rule-title-row';

  const nameEl = document.createElement('span');
  nameEl.className = 'rule-name';
  nameEl.textContent = rule.name || compactUrl(sources[0]?.sourceUrl);
  titleRow.appendChild(nameEl);

  if (sources.length > 1 || targets.length > 1) {
    const nmTag = document.createElement('span');
    nmTag.className = 'tag-nm';
    const totalEnvs = targets.reduce((acc, t) => acc + t.environments.length, 0);
    nmTag.textContent = `${sources.length} 站 → ${totalEnvs} 环境`;
    titleRow.appendChild(nmTag);
  }

  if (rule.autoSync) {
    const autoTag = document.createElement('span');
    autoTag.className = 'tag-auto';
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

  // Source URLs chips
  const sourcesRow = document.createElement('div');
  sourcesRow.className = 'rule-sources';
  for (const src of sources) {
    const chip = document.createElement('span');
    const isHit =
      hitSource &&
      hitSource.sourceDomain === src.sourceDomain &&
      (hitSource.pathPrefix || '') === (src.pathPrefix || '');
    chip.className = `code-chip${isHit ? ' active-hit' : ''}`;
    chip.textContent = compactUrl(src.sourceUrl || src.sourceDomain);
    sourcesRow.appendChild(chip);
  }
  card.appendChild(sourcesRow);

  // Targets (1 or many projects, each with environments & variable name)
  if (targets.length > 0) {
    const targetsWrap = document.createElement('div');
    targetsWrap.className = 'rule-targets';

    for (const target of targets) {
      const showHeader = !(hideSingleProjectHeader && targets.length === 1);
      if (showHeader) {
        const row = document.createElement('div');
        row.className = 'rule-target-row';

        const head = document.createElement('div');
        head.className = 'rule-target-head';
        const projName = document.createElement('span');
        projName.className = 'rule-target-name';
        const pLabel = target.projectName || `项目 #${target.projectId}`;
        projName.textContent = target.teamName ? `${target.teamName} / ${pLabel}` : pLabel;

        const varChip = document.createElement('span');
        varChip.className = 'code-chip';
        varChip.textContent = `{{${target.variableName || 'Cookie'}}}`;
        head.append(projName, varChip);
        row.appendChild(head);

        const chips = document.createElement('div');
        chips.className = 'env-chips';
        for (const env of target.environments) {
          const chip = document.createElement('span');
          chip.className = 'env-chip';
          chip.textContent = env.name || `#${env.id}`;
          if (env.baseUrl) chip.title = env.baseUrl;
          chips.appendChild(chip);
        }
        row.appendChild(chips);
        targetsWrap.appendChild(row);
      } else {
        // Compact view when already inside single-project group header
        const chips = document.createElement('div');
        chips.className = 'env-chips';
        for (const env of target.environments) {
          const chip = document.createElement('span');
          chip.className = 'env-chip';
          chip.textContent = env.name || `#${env.id}`;
          if (env.baseUrl) chip.title = env.baseUrl;
          chips.appendChild(chip);
        }
        const varChip = document.createElement('span');
        varChip.className = 'code-chip';
        varChip.textContent = `{{${target.variableName || 'Cookie'}}}`;
        chips.appendChild(varChip);
        targetsWrap.appendChild(chips);
      }
    }
    card.appendChild(targetsWrap);
  }

  // Footer row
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
      const res = await sendBgMessage({
        type: 'SYNC_RULE',
        ruleId: rule.id,
        preferredUrl: isMatched ? state.currentUrl : '',
      });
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

  const btnEdit = document.createElement('button');
  btnEdit.type = 'button';
  btnEdit.className = 'btn btn-xs btn-outline';
  btnEdit.textContent = '编辑';
  btnEdit.addEventListener('click', () => openRuleEditor(rule));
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

function getMatchedRules() {
  if (!state.currentUrl) return [];
  return state.mappings.filter((rule) => rule.enabled && urlMatchesRule(state.currentUrl, rule));
}

function renderCurrentPageTab() {
  const matched = getMatchedRules();
  const container = $('matchedRulesList');
  const syncMatchedBtn = $('btnSyncMatched');
  container.innerHTML = '';

  syncMatchedBtn.classList.toggle('hidden', matched.length <= 1);

  if (matched.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-box';
    const msg = document.createElement('div');
    msg.textContent = state.currentDisplayUrl
      ? '当前页面还没有配置 Apifox 映射'
      : '当前标签页不是普通网页，可切换到「映射配置」管理全部映射';
    empty.appendChild(msg);

    if (state.currentUrl) {
      const cta = document.createElement('button');
      cta.type = 'button';
      cta.className = 'btn btn-sm btn-primary';
      cta.textContent = '+ 为当前页创建映射';
      cta.addEventListener('click', () => openRuleEditor(null, new URL(state.currentUrl).origin));
      empty.appendChild(cta);
    }
    container.appendChild(empty);
    return;
  }

  for (const rule of matched) {
    container.appendChild(createRuleCardElement(rule, { isMatched: true }));
  }
}

function renderGroupedMappingsTab() {
  const container = $('groupedMappingsList');
  container.innerHTML = '';

  if (state.mappings.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-box';
    const msg = document.createElement('div');
    msg.textContent = '暂无映射配置，点击上方「+ 新增映射」或「导入」开始';
    empty.appendChild(msg);
    container.appendChild(empty);
    return;
  }

  // Group single-project rules by Team / Project; multi-project rules under "跨项目共用"
  const groups = new Map();
  for (const rule of state.mappings) {
    const targets = getRuleTargets(rule);
    let key;
    let teamName = '';
    let projectName = '未绑定项目';
    let isCrossProject = false;

    if (targets.length > 1) {
      key = '__cross_project__';
      projectName = '跨项目共用';
      isCrossProject = true;
    } else if (targets.length === 1) {
      const t = targets[0];
      key = `p:${t.projectId}`;
      teamName = t.teamName || '';
      projectName = t.projectName || `项目 #${t.projectId}`;
    } else {
      key = '__unbound__';
    }

    if (!groups.has(key)) {
      groups.set(key, { teamName, projectName, isCrossProject, rules: [] });
    } else if (!groups.get(key).teamName && teamName) {
      groups.get(key).teamName = teamName;
    }
    groups.get(key).rules.push(rule);
  }

  for (const group of groups.values()) {
    const section = document.createElement('section');
    section.className = 'project-group';

    const head = document.createElement('div');
    head.className = 'project-group-head';

    const title = document.createElement('div');
    title.className = 'project-group-title';
    if (group.teamName) {
      const teamSpan = document.createElement('span');
      teamSpan.className = 'project-group-team';
      teamSpan.textContent = `${group.teamName} /`;
      title.appendChild(teamSpan);
    }
    const projSpan = document.createElement('span');
    projSpan.textContent = group.projectName;
    title.appendChild(projSpan);

    const countSpan = document.createElement('span');
    countSpan.className = 'project-group-count';
    countSpan.textContent = `${group.rules.length} 条`;

    head.append(title, countSpan);
    section.appendChild(head);

    const list = document.createElement('div');
    list.className = 'rule-list';
    for (const rule of group.rules) {
      list.appendChild(
        createRuleCardElement(rule, {
          showManageBtns: true,
          hideSingleProjectHeader: !group.isCrossProject,
        })
      );
    }
    section.appendChild(list);
    container.appendChild(section);
  }
}

function renderAllLists() {
  $('mappingCount').textContent = String(state.mappings.length);
  renderCurrentPageTab();
  renderGroupedMappingsTab();
}

async function renderLogs() {
  const logs = await loadSyncLogs();
  const container = $('syncLogsList');
  container.innerHTML = '';
  if (logs.length === 0) {
    container.innerHTML = '<div class="placeholder-note">暂无同步记录</div>';
    return;
  }
  for (const item of logs.slice(0, 12)) {
    const div = document.createElement('div');
    div.className = `log-item${item.ok ? '' : ' err'}`;
    const main = document.createElement('div');
    main.textContent = `${item.ok ? '✓' : '✕'} [${item.ruleName || '-'}] ${item.message || ''}`;
    const meta = document.createElement('div');
    meta.className = 'log-meta';
    meta.textContent = `${formatTime(item.time)} · ${item.trigger === 'auto' ? '自动' : '手动'}`;
    div.append(main, meta);
    container.appendChild(div);
  }
}

/* ==================== Many-to-Many Editor ==================== */

function addSourceToEditor(rawText, { silentDuplicate = false } = {}) {
  const parsed = parseSourcePattern(rawText);
  if (!parsed.sourceDomain) return false;
  const exists = state.editingSources.some(
    (s) => s.sourceDomain === parsed.sourceDomain && (s.pathPrefix || '') === (parsed.pathPrefix || '')
  );
  if (exists) {
    if (!silentDuplicate) showToast('该网址已在来源列表中', 'info');
    return false;
  }
  state.editingSources.push(parsed);
  renderSourceChips();
  return true;
}

function renderSourceChips() {
  const container = $('sourceChipList');
  container.innerHTML = '';
  for (let i = 0; i < state.editingSources.length; i += 1) {
    const src = state.editingSources[i];
    const chip = document.createElement('span');
    chip.className = 'source-chip';

    const txt = document.createElement('span');
    txt.className = 'source-chip-text';
    txt.textContent = compactUrl(src.sourceUrl || src.sourceDomain);
    txt.title = src.sourceUrl || src.sourceDomain;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'source-chip-del';
    del.textContent = '×';
    del.title = '移除';
    del.addEventListener('click', () => {
      state.editingSources.splice(i, 1);
      renderSourceChips();
    });

    chip.append(txt, del);
    container.appendChild(chip);
  }
}

function renderBoundTargets() {
  const card = $('boundTargetsCard');
  const list = $('boundTargetsList');
  const count = $('boundTargetsCount');
  list.innerHTML = '';

  if (state.editingTargets.length === 0) {
    card.classList.add('hidden');
    return;
  }

  card.classList.remove('hidden');
  const totalEnvs = state.editingTargets.reduce((acc, t) => acc + t.environments.length, 0);
  count.textContent = `${state.editingTargets.length} 个项目 · ${totalEnvs} 个环境`;

  for (let i = 0; i < state.editingTargets.length; i += 1) {
    const target = state.editingTargets[i];
    const item = document.createElement('div');
    item.className = 'bound-target-item';

    const top = document.createElement('div');
    top.className = 'bound-target-top';

    const title = document.createElement('div');
    title.className = 'bound-target-title';
    const pLabel = target.projectName || `项目 #${target.projectId}`;
    title.textContent = `${target.teamName ? `${target.teamName} / ` : ''}${pLabel} · {{${target.variableName || 'Cookie'}}}`;

    const actions = document.createElement('div');
    actions.className = 'bound-target-actions';

    const btnEditT = document.createElement('button');
    btnEditT.type = 'button';
    btnEditT.className = 'text-btn';
    btnEditT.textContent = '编辑';
    btnEditT.addEventListener('click', async () => {
      await loadTargetIntoSelector(target);
    });

    const btnDelT = document.createElement('button');
    btnDelT.type = 'button';
    btnDelT.className = 'text-btn danger';
    btnDelT.textContent = '移除';
    btnDelT.addEventListener('click', () => {
      state.editingTargets.splice(i, 1);
      renderBoundTargets();
      updateCommitTargetButtonLabel();
    });

    actions.append(btnEditT, btnDelT);
    top.append(title, actions);
    item.appendChild(top);

    const chips = document.createElement('div');
    chips.className = 'env-chips';
    for (const env of target.environments) {
      const chip = document.createElement('span');
      chip.className = 'env-chip';
      chip.textContent = env.name || `#${env.id}`;
      chips.appendChild(chip);
    }
    item.appendChild(chips);
    list.appendChild(item);
  }
}

function updateCommitTargetButtonLabel() {
  const btn = $('btnCommitTarget');
  const exists =
    state.selectedProjectId &&
    state.editingTargets.some((t) => Number(t.projectId) === Number(state.selectedProjectId));
  btn.textContent = exists ? '更新该项目目标' : '+ 加入目标列表';
}

function buildCurrentSelectorTarget() {
  if (!state.selectedProjectId || state.selectedEnvIds.size === 0) {
    return null;
  }
  const projectId = Number(state.selectedProjectId);
  const matchedProj = state.projectsCache.find((p) => Number(p.id) === projectId);
  const existingTarget = state.editingTargets.find((t) => Number(t.projectId) === projectId);
  const teamId = state.selectedTeamId || matchedProj?.teamId || existingTarget?.teamId || null;
  const matchedTeam = state.teamsCache.find((t) => Number(t.id) === Number(teamId));

  const availableEnvs = state.environmentsByProject[projectId] || [];
  const envLookup = new Map();
  for (const e of existingTarget?.environments || []) {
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
  if (selectedEnvs.length === 0) return null;

  return {
    teamId: teamId ? Number(teamId) : null,
    teamName: matchedTeam?.name || existingTarget?.teamName || '',
    projectId,
    projectName: matchedProj?.name || existingTarget?.projectName || '',
    variableName: $('editVariableName').value.trim() || 'Cookie',
    environments: selectedEnvs,
  };
}

function commitSelectorTargetToList({ resetAfter = false } = {}) {
  const target = buildCurrentSelectorTarget();
  if (!target) return false;
  const idx = state.editingTargets.findIndex((t) => Number(t.projectId) === Number(target.projectId));
  if (idx >= 0) {
    state.editingTargets[idx] = target;
  } else {
    state.editingTargets.push(target);
  }
  renderBoundTargets();
  if (resetAfter) {
    state.selectedProjectId = null;
    state.selectedEnvIds.clear();
    renderProjectTiles();
    renderEnvTiles([]);
  }
  updateCommitTargetButtonLabel();
  return true;
}

async function loadTargetIntoSelector(target) {
  let teamId = target.teamId ? Number(target.teamId) : null;
  if (!teamId && target.projectId) {
    const matchedProj = state.projectsCache.find((p) => Number(p.id) === Number(target.projectId));
    if (matchedProj?.teamId) teamId = Number(matchedProj.teamId);
  }
  if (teamId) state.selectedTeamId = teamId;
  state.selectedProjectId = target.projectId ? Number(target.projectId) : null;
  state.selectedEnvIds = new Set(
    (target.environments || []).map((e) => Number(e.id)).filter(Boolean)
  );
  $('editVariableName').value = target.variableName || 'Cookie';

  renderTeamPills();
  renderProjectTiles();
  updateCommitTargetButtonLabel();

  if (state.selectedProjectId) {
    await loadEnvironmentsForProject(state.selectedProjectId, target.environments || [], false);
  } else {
    renderEnvTiles([]);
  }
}

function renderTeamPills() {
  const container = $('teamPillList');
  container.innerHTML = '';
  if (state.teamsCache.length === 0) {
    container.innerHTML = '<div class="placeholder-note">暂未拉取到团队，请确认 Token 后点“刷新”</div>';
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
      updateCommitTargetButtonLabel();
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
    container.innerHTML = '<div class="placeholder-note">请先选择团队</div>';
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

  countLabel.textContent = `${filtered.length} 个`;
  if (filtered.length === 0) {
    container.innerHTML = '<div class="placeholder-note">无匹配项目</div>';
    return;
  }

  for (const proj of filtered) {
    const isSel = Number(state.selectedProjectId) === Number(proj.id);
    const alreadyBound = state.editingTargets.some((t) => Number(t.projectId) === Number(proj.id));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `project-tile${isSel ? ' selected' : ''}`;
    btn.title = `${proj.name} (#${proj.id})`;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'project-tile-name';
    nameSpan.textContent = alreadyBound && !isSel ? `● ${proj.name}` : proj.name;

    const chkSpan = document.createElement('span');
    chkSpan.className = 'project-tile-check';
    chkSpan.textContent = '✓';

    btn.append(nameSpan, chkSpan);
    btn.addEventListener('click', async () => {
      state.selectedProjectId = Number(proj.id);
      const existing = state.editingTargets.find((t) => Number(t.projectId) === Number(proj.id));
      state.selectedEnvIds = new Set(
        (existing?.environments || []).map((e) => Number(e.id)).filter(Boolean)
      );
      if (existing?.variableName) {
        $('editVariableName').value = existing.variableName;
      } else {
        $('editVariableName').value = 'Cookie';
      }
      renderProjectTiles();
      updateCommitTargetButtonLabel();
      await loadEnvironmentsForProject(proj.id, existing?.environments || [], !existing);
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
    container.innerHTML = '<div class="placeholder-note">选择项目后自动加载环境</div>';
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
    btn.textContent = '刷新';
  }
}

async function loadEnvironmentsForProject(projectId, fallbackEnvs = [], autoDetectVar = true) {
  if (!projectId) {
    renderEnvTiles(fallbackEnvs);
    return;
  }
  $('envTileList').innerHTML = '<div class="placeholder-note">正在加载环境...</div>';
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

  $('editorTitle').textContent = isEdit ? `编辑：${rule.name}` : '新增映射';
  $('editRuleId').value = rule?.id || '';
  $('editRuleName').value = rule?.name || '';
  $('editSourceInput').value = '';
  $('editMatchSubdomains').checked = rule ? rule.matchSubdomains !== false : true;
  $('editAutoSync').checked = rule ? Boolean(rule.autoSync) : false;
  $('editVariableName').value = rule?.variableName || 'Cookie';
  $('editCookieKeys').value = Array.isArray(rule?.cookieKeys) ? rule.cookieKeys.join(', ') : '';
  $('editProjectFilter').value = '';

  state.editingSources = isEdit ? structuredClone(getRuleSources(rule)) : [];
  if (!isEdit && prefillUrl) {
    addSourceToEditor(prefillUrl, { silentDuplicate: true });
  } else {
    renderSourceChips();
  }

  state.editingTargets = isEdit ? structuredClone(getRuleTargets(rule)) : [];
  renderBoundTargets();

  state.selectedTeamId = null;
  state.selectedProjectId = null;
  state.selectedEnvIds = new Set();

  if (state.teamsCache.length === 0 && state.settings.apifoxToken) {
    $('teamPillList').innerHTML = '<div class="placeholder-note">正在拉取团队与项目...</div>';
    await loadTeamsAndProjectsCatalog(true);
  }

  if (state.editingTargets.length > 0) {
    await loadTargetIntoSelector(state.editingTargets[0]);
  } else {
    if (state.teamsCache.length > 0) {
      const first = state.teamsCache.find((t) => t.projectCount > 0) || state.teamsCache[0];
      state.selectedTeamId = Number(first.id);
    }
    renderTeamPills();
    renderProjectTiles();
    renderEnvTiles([]);
    updateCommitTargetButtonLabel();
  }
}

function closeRuleEditor() {
  $('ruleEditor').classList.add('hidden');
}

async function handleSaveRule() {
  // Auto-include any pending URL typed into the input box
  const pendingSource = $('editSourceInput').value.trim();
  if (pendingSource) {
    addSourceToEditor(pendingSource, { silentDuplicate: true });
    $('editSourceInput').value = '';
  }

  if (state.editingSources.length === 0) {
    showToast('请至少添加一个来源网址或域名', 'err');
    return;
  }

  // Auto-commit current selector selection so single-project users don't need an extra click
  if (state.selectedProjectId && state.selectedEnvIds.size > 0) {
    commitSelectorTargetToList({ resetAfter: false });
  }

  if (state.editingTargets.length === 0) {
    showToast('请至少选择一个目标项目和环境', 'err');
    return;
  }

  const existingId = $('editRuleId').value.trim();
  const existingRule = state.mappings.find((m) => m.id === existingId);

  const newRule = {
    id: existingId || generateRuleId(),
    name: $('editRuleName').value.trim() || state.editingSources[0].sourceDomain,
    sources: structuredClone(state.editingSources),
    matchSubdomains: $('editMatchSubdomains').checked,
    targets: structuredClone(state.editingTargets),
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
  showToast(`已保存「${newRule.name}」`, 'ok');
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

async function backfillMissingTeamInfo() {
  if (!state.settings.apifoxToken) return;
  const needBackfill = state.mappings.some((m) =>
    getRuleTargets(m).some((t) => t.projectId && !t.teamName)
  );
  if (!needBackfill) return;

  if (state.teamsCache.length === 0 || state.projectsCache.length === 0) {
    await loadTeamsAndProjectsCatalog(true);
  }
  if (state.projectsCache.length === 0) return;

  const teamById = new Map(state.teamsCache.map((t) => [Number(t.id), t.name]));
  const projById = new Map(state.projectsCache.map((p) => [Number(p.id), p]));

  let changed = false;
  const next = state.mappings.map((rule) => {
    const targets = getRuleTargets(rule);
    let ruleChanged = false;
    const nextTargets = targets.map((t) => {
      if (!t.projectId || t.teamName) return t;
      const proj = projById.get(Number(t.projectId));
      if (!proj?.teamId) return t;
      const teamName = teamById.get(Number(proj.teamId)) || '';
      if (!teamName) return t;
      ruleChanged = true;
      changed = true;
      return { ...t, teamId: Number(proj.teamId), teamName };
    });
    return ruleChanged ? { ...rule, targets: nextTargets } : rule;
  });

  if (changed) {
    state.mappings = await saveMappings(next);
    renderAllLists();
  }
}

async function detectCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isHttp = tab?.url && /^https?:\/\//i.test(tab.url);
  state.currentUrl = isHttp ? tab.url : '';
  if (isHttp) {
    const u = new URL(tab.url);
    state.currentDisplayUrl = `${u.host}${u.pathname === '/' ? '' : u.pathname}`;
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

  $('btnQuickAddCurrent').addEventListener('click', () => {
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
        showToast('当前页面无 Cookie', 'err');
        return;
      }
      await navigator.clipboard.writeText(res.cookieHeader);
      showToast(`已复制当前页 Cookie（${res.count} 项）`, 'ok');
    } catch (err) {
      showToast(`复制失败：${err.message}`, 'err');
    }
  });

  $('btnSyncMatched').addEventListener('click', async () => {
    const matched = getMatchedRules();
    if (matched.length === 0) return;
    const btn = $('btnSyncMatched');
    btn.textContent = '同步中...';
    let okCount = 0;
    let failCount = 0;
    for (const rule of matched) {
      try {
        const res = await sendBgMessage({
          type: 'SYNC_RULE',
          ruleId: rule.id,
          preferredUrl: state.currentUrl,
        });
        if (res.ok) okCount += 1;
        else failCount += 1;
      } catch {
        failCount += 1;
      }
    }
    state.syncStatus = await loadSyncStatus();
    renderAllLists();
    btn.textContent = '同步全部命中';
    showToast(`同步完成：成功 ${okCount} 条${failCount ? `，失败 ${failCount} 条` : ''}`, failCount ? 'err' : 'ok');
  });

  $('btnSyncAll').addEventListener('click', async () => {
    const btn = $('btnSyncAll');
    btn.disabled = true;
    btn.textContent = '同步中';
    try {
      const results = await sendBgMessage({ type: 'SYNC_ALL', preferredUrl: state.currentUrl });
      state.syncStatus = await loadSyncStatus();
      renderAllLists();
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.filter((r) => !r.ok).length;
      showToast(
        `全部同步完成：成功 ${okCount} 条${failCount ? `，失败/无 Cookie ${failCount} 条` : ''}`,
        failCount ? 'err' : 'ok'
      );
    } catch (err) {
      showToast(`同步失败：${err.message}`, 'err');
    } finally {
      btn.disabled = false;
      btn.textContent = '全部同步';
    }
  });

  $('btnNewRule').addEventListener('click', () => {
    const prefill = state.currentUrl ? new URL(state.currentUrl).origin : '';
    openRuleEditor(null, prefill);
  });
  $('btnCloseEditor').addEventListener('click', closeRuleEditor);
  $('btnCancelEdit').addEventListener('click', closeRuleEditor);
  $('btnSaveRule').addEventListener('click', handleSaveRule);

  // Multi-source URL events
  $('btnAddSource').addEventListener('click', () => {
    const val = $('editSourceInput').value.trim();
    if (!val) return;
    if (addSourceToEditor(val)) {
      $('editSourceInput').value = '';
    }
  });

  $('editSourceInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const val = $('editSourceInput').value.trim();
      if (val && addSourceToEditor(val)) {
        $('editSourceInput').value = '';
      }
    }
  });

  $('btnAddCurrentSource').addEventListener('click', () => {
    if (!state.currentUrl) {
      showToast('当前标签页不是网页', 'err');
      return;
    }
    addSourceToEditor(new URL(state.currentUrl).origin);
  });

  // Multi-target commit button
  $('btnCommitTarget').addEventListener('click', () => {
    if (!state.selectedProjectId || state.selectedEnvIds.size === 0) {
      showToast('请先选择项目并至少勾选一个环境', 'err');
      return;
    }
    if (commitSelectorTargetToList({ resetAfter: true })) {
      showToast('已加入目标列表，可继续添加其他项目或点保存', 'ok');
    }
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

  $('btnSelectAllEnvs').addEventListener('click', () => {
    const envs = state.environmentsByProject[state.selectedProjectId] || [];
    state.selectedEnvIds = new Set(envs.filter((e) => !e.isMock).map((e) => Number(e.id)));
    renderEnvTiles(envs);
  });

  $('btnInvertEnvs').addEventListener('click', () => {
    const envs = (state.environmentsByProject[state.selectedProjectId] || []).filter((e) => !e.isMock);
    const next = new Set();
    for (const env of envs) {
      const id = Number(env.id);
      if (!state.selectedEnvIds.has(id)) next.add(id);
    }
    state.selectedEnvIds = next;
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
    showToast('已导出配置 JSON（不含 Token 与 Cookie）', 'ok');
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
      showToast(`已导入 ${state.mappings.length} 条映射`, 'ok');
      await backfillMissingTeamInfo();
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
      const conn = await refreshConnection();
      if (conn.connected) {
        state.teamsCache = [];
        state.projectsCache = [];
        showToast(`连接成功，可用 ${conn.projectCount} 个项目`, 'ok');
        await backfillMissingTeamInfo();
      } else {
        showToast(`连接失败：${conn.error || '请检查令牌'}`, 'err');
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '保存并验证';
    }
  });

  $('settingAutoSync').addEventListener('change', async (e) => {
    state.settings = await saveSettings({ autoSyncEnabled: e.target.checked });
    showToast(e.target.checked ? '已开启自动同步' : '已关闭自动同步', 'ok');
  });

  $('btnClearMappings').addEventListener('click', async () => {
    state.mappings = await saveMappings([]);
    renderAllLists();
    showToast('已清空全部映射配置', 'ok');
  });

  $('btnRefreshLogs').addEventListener('click', renderLogs);
}

async function init() {
  state.settings = await loadSettings();
  state.mappings = await loadMappings();
  state.syncStatus = await loadSyncStatus();

  $('settingApifoxToken').value = state.settings.apifoxToken || '';
  $('settingApiBaseUrl').value = state.settings.apifoxApiBaseUrl || 'https://api.apifox.com';
  $('settingAutoSync').checked = Boolean(state.settings.autoSyncEnabled);

  bindEvents();
  await detectCurrentTab();
  renderAllLists();
  const conn = await refreshConnection();
  if (conn?.connected) {
    await backfillMissingTeamInfo();
  }
}

init().catch((err) => {
  showToast(`初始化失败：${err.message}`, 'err');
});
