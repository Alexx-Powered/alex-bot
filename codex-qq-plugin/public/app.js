if (!token) {
  $('locked').classList.remove('hidden');
  $('workspace').classList.add('hidden');
} else {
  startConsole();
}
function startConsole() {
  for (const input of document.querySelectorAll('input[type="checkbox"]')) {
    input.classList.add('ios-switch');
    input.role = 'switch';
  }
  let pendingGroupKey = null;
  const states = {
    disconnected: '未连接',
    connecting: '连接中',
    connected: '已连接',
    reconnecting: '重连中',
    blocked: '平台已断开',
    error: '连接异常',
  };
  const refresh = createRefresh(() => api('status'), render);
  async function action(route, data = {}) {
    try {
      const result = await api(route, data);
      feedback(result);
      await refresh();
      return result;
    } catch {
      feedback({ ok: false, code: 'OPERATION_FAILED' });
    }
  }
  const groupConsole = createGroupConsole({ api, action });
  const weatherAlertsConsole = createWeatherAlertsConsole({ api, refresh });
  const wakeWordConsole = createWakeWordEditor({ container: $('globalWakeWords'), action });
  const ordinaryQQPanel = createOrdinaryQQPanel(api);
  const updateOwnerChannels = createOwnerChannelsPanel(api, refresh);
  const devicePanel = createMcpDevicesPanel(api);
  const updateCampus = createCampusPanel({ api, action, refresh });
  const refreshMonitoring = createMonitoring({ api, action });
  const glow = createGlowPanel({ api, refresh });
  const stars = createStargazingPanel({ api, refresh });
  const inbox = createFeedbackInbox(api);
  const activePanel = createNavigation((key) => {
    inbox.show(key === 'inbox');
    ordinaryQQPanel.show(key === 'connection');
    devicePanel.show(key === 'devices');
    if (key === 'monitoring') void refreshMonitoring();
  });
  let agentEdited = false;
  let credentialPanelInitialized = false;
  $('agentConfig').addEventListener('input', () => {
    agentEdited = true;
  });
  function render(state) {
    if (!state.ok) {
      feedback(state);
      return;
    }
    const transport = state.transport || {},
      core = state.core || {};
    const limits = core.limits;
    $('sendLimits').textContent = limits
      ? `本地今日 ${core.dailyAttempts}/${limits.dailyAttempts} 次、最近一分钟 ${core.minuteAttempts}/${limits.minuteAttempts} 次发送尝试；总计达到 ${limits.replyDailyAttempts} 次后，最后 ${limits.reservedNotifications} 次只供主动通知。`
      : '本地限额暂不可用。';
    const agent = state.agent || {};
    updateCampus(state.campus || {});
    $('agentState').textContent =
      (agent.configured ? '模型 Key 已保存' : '尚未配置模型 Key') +
      ' · ' +
      (agent.enabled ? '自然语言已启用' : '自然语言未启用') +
      ' · ' +
      (agent.model || 'deepseek-flash');
    if (!agentEdited && !document.querySelector('#agentConfig:focus-within')) {
      $('agentEnabled').checked = agent.enabled === true;
      $('agentModel').value = agent.model || 'deepseek-flash';
    }
    const official = states[transport.state] || '状态未知';
    const secondary = state.groupConnections?.ownerPrivate;
    updateOwnerChannels(secondary && { ...secondary, officialOnline: transport.state === 'connected' });
    renderOwnerPairing($, core, transport, secondary, state.privateReplies);
    const ordinary = state.groupConnections?.online;
    const [summary, tone] = ordinarySummary(ordinary, state.groupConnections?.health);
    $('ordinaryConnection').textContent = '普通 QQ ' + summary;
    $('ordinaryDot').classList.toggle('online', tone === 'online');
    $('ordinaryDot').dataset.state = tone;
    $('connection').textContent = '官方 QQ Bot ' + official;
    $('connectionDot').classList.toggle('online', transport.state === 'connected');
    $('stateDetails').textContent =
      (secondary ? '主人私聊已绑定两个账号' : core.paired ? '已配对本人' : '尚未配对') + ' · ' + (core.paused ? '发送暂停' : '全局未暂停');
    $('officialBadge').textContent = official;
    $('officialBadge').dataset.state =
      transport.state === 'connected'
        ? 'online'
        : ['connecting', 'reconnecting'].includes(transport.state)
          ? 'pending'
          : ['error', 'blocked'].includes(transport.state)
            ? 'error'
            : 'offline';
    $('officialState').textContent =
      (!state.configured
        ? '还没有保存凭据，请先配置 AppID 和 AppSecret。'
        : transport.state === 'connected'
          ? '已通过 WebSocket 连接，可接收官方 Bot 的群聊与私聊消息。'
          : '已保存机器人凭据。使用下方按钮连接官方 Bot。') + (transport.code ? ' · ' + transport.code : '');
    if (!credentialPanelInitialized) {
      $('officialCredentials').open = !state.configured;
      credentialPanelInitialized = true;
    }
    $('pairStatus').textContent = core.paired
      ? '配对标识 ' + (core.ownerHint || '已确认')
      : core.pendingPairing
        ? '已收到配对消息 ' + (core.candidateHint || '') + '。确认这是你刚才发送的命令。'
        : '尚未收到配对消息。';
    $('pairConfirm').disabled = !core.pendingPairing || core.paired;
    $('pairStart').disabled = core.paired || transport.state !== 'connected';
    if (core.paired) $('pairBox').classList.add('hidden');
    const pendingGroup = core.pendingGroup;
    pendingGroupKey = pendingGroup?.groupKey || null;
    $('groupStart').disabled = !core.paired || core.paused || transport.state !== 'connected';
    $('groupConfirm').disabled = !pendingGroupKey || core.paused || transport.state !== 'connected';
    $('groupStatus').textContent = pendingGroup
      ? `已收到备注为“${pendingGroup.name}”的群内匹配指令。请确认它来自你刚才操作的目标群。`
      : core.pendingGroupPairing
        ? '等待目标群发送绑定命令。'
        : '尚无待确认群。';
    if (!core.pendingGroupPairing || pendingGroup) $('groupCodeBox').classList.add('hidden');
    groupConsole.update(core, transport, state.groupMorning, state.groupConnections);
    weatherAlertsConsole.update(state.weatherAlerts);
    wakeWordConsole.update(core);
    glow.update(state.glow);
    stars.update(state.stars);
    if (activePanel() === 'monitoring') void refreshMonitoring();
  }
  $('agentConfig').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = { enabled: $('agentEnabled').checked, model: $('agentModel').value.trim() };
    if ($('agentKey').value.trim()) value.apiKey = $('agentKey').value.trim();
    $('agentKey').value = '';
    if ((await action('agent/config', value))?.ok) agentEdited = false;
  });
  $('credentials').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = { appId: $('appId').value.trim(), appSecret: $('appSecret').value.trim() };
    $('appSecret').value = '';
    if ((await action('config', value))?.ok) $('officialCredentials').open = false;
  });
  $('connect').onclick = () => action('connect');
  $('disconnect').onclick = () => action('disconnect');
  $('refresh').onclick = refresh;
  $('pairStart').onclick = async () => {
    const result = await action('pair/start');
    if (result?.ok && result.code) {
      const code = result.pairingCode;
      if (code) {
        $('pairCommand').textContent = '/pair ' + code;
        $('pairBox').classList.remove('hidden');
      }
    }
  };
  $('pairConfirm').onclick = () => action('pair/confirm');
  $('testNotify').onclick = () => action('test-notify');
  $('pause').onclick = () => action('pause', { paused: true });
  $('resume').onclick = () => action('pause', { paused: false });
  $('groupStart').onclick = async () => {
    const result = await action('group/start', {
      name: $('groupName').value.trim(),
      access: $('groupAccess').value,
    });
    if (result?.ok && result.groupPairingCode) {
      $('groupCommand').textContent = '/group-bind ' + result.groupPairingCode;
      $('groupCodeBox').classList.remove('hidden');
    }
  };
  $('groupConfirm').onclick = async () => {
    const groupKey = pendingGroupKey;
    if (!groupKey) return;
    const result = await action('group/confirm', { groupKey, features: groupConsole.enrollmentFeatures() });
    if (result?.ok) groupConsole.selectGroup(groupKey);
  };
  $('groupCopy').onclick = async () => {
    try {
      await navigator.clipboard.writeText($('groupCommand').textContent);
      feedback({ ok: true, code: 'GROUP_COMMAND_COPIED' });
    } catch {
      $('groupCommand').focus();
      feedback({ ok: false, code: 'GROUP_COPY_MANUALLY' });
    }
  };
  $('groupCancel').onclick = () => action('group/cancel');
  $('workspace').classList.remove('hidden');
  watchConsole(refresh);
}
