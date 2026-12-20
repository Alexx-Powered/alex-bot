function ordinarySummary(online, health, now = Date.now()) {
  if (health?.accountOffline) return ['账号已下线', 'error'];
  if (!online) return [online === false ? '未连接' : '状态未知', 'offline'];
  if (!health) return ['已连接', 'online'];
  if (health.send === 'uncertain') return ['已连接 · 回执未确认', 'pending'];
  if (health.failures > 0) return ['已连接 · 发送异常', 'error'];
  if (health.storageOk === false) return ['已连接 · 记录异常', 'pending'];
  if (health.send === 'unverified' || !health.lastSuccessAt || now - health.lastSuccessAt > 86400000) return ['已连接 · 发送待验证', 'pending'];
  return ['已连接 · 最近发送成功', 'online'];
}

function renderOwnerPairing(el, core, transport, secondary, replies = {}) {
  const paired = Boolean(core.paired);
  const accounts = [
    { id: 'Official', name: '官方 Bot', paired, online: transport.state === 'connected',
      enabled: secondary?.official ?? true, reply: replies.official },
    { id: 'Ordinary', name: '小瘦鱼', paired: paired && Boolean(secondary), online: secondary?.online,
      enabled: secondary?.milky, reply: replies.milky },
  ];
  const clock = (ms) => new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit',
    minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format(ms);
  for (const account of accounts) {
    const field = (part) => el('pair' + account.id + part);
    const badge = field('Badge');
    badge.dataset.state = !account.paired ? 'offline' : account.online ? 'online' : 'pending';
    badge.textContent = !account.paired ? '未绑定' : account.online ? '已绑定 · 在线' : '已绑定 · 离线';
    field('Info').textContent = account.paired ? '主动通知' + (account.enabled ? '已开启' : '未开启') :
      account.id === 'Official' ? '等待主人配对' : '仅接受已核验的主人好友私聊';
    field('Reply').textContent = !account.paired ? '' : account.reply
      ? '最近成功回复 · ' + clock(account.reply) + '（北京时间）' : '近期暂无成功回复记录';
  }
  el('officialPairSetup').hidden = paired;
  const selected = accounts.filter(a => a.paired && a.enabled);
  el('testNotify').disabled = Boolean(core.paused || !selected.length || selected.some(a => !a.online));
  el('testNotifyHint').textContent = !paired ? '请先完成主人配对。' : !selected.length
    ? '尚未选择接收主动通知的账号。'
    : '测试通知将发给' + selected.map(a => a.name).join('和') + '。' +
      (selected.some(a => !a.online) ? '请等待已选账号上线。' : '');
}

function createOwnerChannelsPanel(api, refresh) {
  const el = (name) => document.getElementById(name);
  const fields = { official: el('ownerOfficialNotices'), milky: el('ownerOrdinaryNotices') };
  const status = el('ownerNoticeStatus');
  let busy = false, current;
  function render(state) {
    el('ownerPrivate').classList.toggle('hidden', !state);
    if (!state || busy) return;
    current = state;
    const badge = el('ownerPrivateState');
    badge.textContent = '官方 Bot ' + (state.officialOnline ? '在线' : '离线') + ' · 小瘦鱼 ' + (state.online ? '在线' : '离线');
    for (const [key, field] of Object.entries(fields)) field.checked = state[key];
  }
  async function save() {
    if (busy || !current) return;
    busy = true;
    for (const field of Object.values(fields)) field.disabled = true;
    const next = { official: fields.official.checked, milky: fields.milky.checked };
    status.textContent = '正在保存…';
    try {
      const result = await api('owner/notifications', next);
      if (!result.ok) throw Error();
      current = { ...current, ...next };
      status.textContent = '已保存';
    } catch {
      status.textContent = '未能保存，请检查连接后重试。';
    } finally {
      busy = false;
      render(current);
      for (const field of Object.values(fields)) field.disabled = false;
    }
    await refresh();
  }
  for (const field of Object.values(fields)) field.addEventListener('change', save);
  return render;
}

function createOrdinaryQQPanel(api) {
  const stateText = document.getElementById('ordinaryState');
  const badge = document.getElementById('ordinaryBadge');
  const services = document.getElementById('ordinaryServices');
  const refresh = document.getElementById('ordinaryRefresh');
  const login = document.getElementById('ordinaryLogin');
  const figure = document.getElementById('ordinaryScan');
  const canvas = document.getElementById('ordinaryQr');
  const labels = {
    online: '已读取当前账号的群列表。新加入的群会自动显示在「群聊与功能」。',
    offline: '普通 QQ 未连接。可以检查服务状态，或重新登录。',
    verifying: '正在等待 NoneBot 确认当前账号的群列表…',
    starting: '正在启动登录，等待 ECS 返回二维码或恢复已有会话…',
    waiting_scan: '等待手机扫码确认。',
    expired: '本次登录已超时。点击「重新登录」可重新检查会话并获取新码。',
    failed: 'QQ 登录验证失败。请检查手机上的提示后重试。',
    unavailable: '暂时无法读取 ECS 状态。请稍后点击「检查状态」。',
  };
  const badges = {
    online: ['已连接', 'online'],
    offline: ['未连接', 'offline'],
    verifying: ['验证中', 'pending'],
    starting: ['登录中', 'pending'],
    waiting_scan: ['等待扫码', 'pending'],
    expired: ['已过期', 'error'],
    failed: ['登录失败', 'error'],
    unavailable: ['状态未知', 'offline'],
  };
  function present(state, message = labels[state]) {
    const [label, tone] = badges[state];
    setText(badge, label);
    badge.dataset.state = tone;
    setText(stateText, message);
  }
  const unitNames = {
    active: '运行中',
    inactive: '已停止',
    failed: '失败',
    activating: '启动中',
    deactivating: '停止中',
    reloading: '重新加载中',
    unknown: '未知',
  };
  let visible = false,
    sequence = 0,
    timer,
    expiry,
    pixels,
    busy = false;

  function hideQr() {
    clearTimeout(expiry);
    figure.classList.add('hidden');
    canvas.width = 0;
    pixels = null;
  }
  function setText(element, text) {
    if (element.textContent !== text) element.textContent = text;
  }
  function showHealth(state, health) {
    const area = document.getElementById('ordinaryHealth');
    if (!health) {
      area.classList.add('hidden');
      return;
    }
    area.classList.remove('hidden');
    const clock = (at) => at ? new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).format(new Date(at)) : '';
    const field = (id, text, tone = '') => {
      const el = document.getElementById('ordinary' + id);
      setText(el, text);
      el.dataset.state = tone;
    };
    const reasons = { signature: '签名服务暂不可用', rejected: '网关拒绝发送',
      uncertain: '投递结果未确认', unavailable: '通道不可用' };
    const ok = state === 'online' && !health.accountOffline;
    const problem = health.failures > 0;
    const prior = health.lastFailureAt && !problem;
    const [title, tone] = ordinarySummary(ok, health);
    if (state === 'online') {
      setText(badge, title);
      badge.dataset.state = tone;
      setText(stateText, health.accountOffline ? '账号已上报下线，请检查登录状态。' :
        problem ? '群目录仍在同步。发送异常将通过官方 Bot 私聊提醒，收到新的成功回执后更新。' :
        '收发状态依据真实消息和回执，时间为北京时间。检查状态不会向群内发消息。');
    }
    field('Account', health.accountOffline ? '已上报下线' : ok ? '已连接' : badges[state]?.[0] || '未确认',
      ok ? 'online' : health.accountOffline ? 'error' : 'pending');
    field('Roster', health.rosterFresh ? '已同步 · ' + clock(health.rosterAt) :
      health.rosterAt ? '已过期 · ' + clock(health.rosterAt) : '等待同步', health.rosterFresh ? 'online' : 'pending');
    field('Receive', health.receivedAt ? '最近收到 · ' + clock(health.receivedAt) : '尚无接收记录');
    const last = health.lastSuccessAt;
    field('Send', problem ? (reasons[health.send] || '未成功') + ' · ' + clock(health.lastFailureAt) :
      last ? '上次成功 · ' + clock(last) : '尚无成功回执', problem ? (health.send === 'uncertain' ? 'pending' : 'error') : last && ok ? tone : 'pending');
    const history = prior ? '上次异常 · ' + clock(health.lastFailureAt) + '　' + (reasons[health.lastFailureCode] || '') :
      problem ? '连续异常 ' + health.failures + ' 次' + (last ? '，上次成功于 ' + clock(last) : '') : '';
    setText(document.getElementById('ordinaryHistory'), history);
    const notices = { waiting: '等待发送', claimed: '已提交，未确认', sent: '已取得成功回执',
      failed: '未成功', uncertain: '未确认，未重复提交' };
    setText(document.getElementById('ordinaryNotice'), health.storageOk === false ? '收发记录保存异常，正在重试。' :
      health.notice && notices[health.notice] ? '官方 Bot 私聊提醒 · ' + notices[health.notice] : '');
  }
  async function update(start = false) {
    if (!visible || document.hidden || busy) return;
    const id = ++sequence;
    const requested = performance.now();
    clearTimeout(timer);
    busy = true;
    refresh.disabled = login.disabled = true;
    let interval = 20_000;
    if (start) {
      hideQr();
      present('starting', '正在请求 ECS 重新登录…');
    }
    try {
      const result = start ? await api('ordinary-qq/login/start', {}) : await api('ordinary-qq/status');
      if (id !== sequence) return;
      if (!result.ok || !Object.hasOwn(labels, result.state)) throw Error();
      const state = result.state,
        details = result.services;
      const pending = ['starting', 'waiting_scan', 'verifying'].includes(state);
      interval = pending ? 2500 : 20_000;
      setText(
        services,
        'Yogurt ' +
          unitNames[details.yogurt] +
          ' · NoneBot ' +
          unitNames[details.nonebot] +
          ' · Milky 19437 ' +
          (details.listening ? '正在监听' : '未监听'),
      );
      if (state === 'waiting_scan') {
        if (pixels !== result.png) {
          hideQr();
          const bytes = Uint8Array.from(atob(result.png), (c) => c.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          try {
            if (id !== sequence) return;
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.getContext('2d').drawImage(bitmap, 0, 0);
            pixels = result.png;
          } finally {
            bitmap.close();
          }
        }
        const remaining = result.remainingMs - (performance.now() - requested);
        if (!(remaining > 0)) {
          hideQr();
          present('expired');
          login.disabled = false;
          return;
        }
        figure.classList.remove('hidden');
        clearTimeout(expiry);
        expiry = setTimeout(() => {
          hideQr();
          present('expired');
          login.disabled = false;
        }, remaining);
      } else hideQr();
      present(state);
      showHealth(state, result.health);
      login.disabled =
        state === 'starting' || state === 'waiting_scan' || (state === 'verifying' && !!result.expiresAt);
    } catch {
      if (id !== sequence) return;
      hideQr();
      setText(services, '');
      showHealth('unavailable');
      present('unavailable');
      login.disabled = false;
    } finally {
      if (id === sequence) {
        busy = false;
        refresh.disabled = false;
        timer = setTimeout(update, interval);
      }
    }
  }
  function reset() {
    sequence++;
    clearTimeout(timer);
    hideQr();
    busy = false;
    if (visible && !document.hidden) {
      setText(badge, '检查中');
      badge.dataset.state = 'pending';
      setText(stateText, '正在检查登录状态…');
      update();
    }
  }
  login.addEventListener('click', () => {
    if (window.confirm('重新登录会短暂断开普通 QQ。继续吗？')) update(true);
  });
  refresh.addEventListener('click', () => update());
  document.addEventListener('visibilitychange', reset);
  window.addEventListener('pagehide', () => {
    visible = false;
    reset();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      visible = !document.getElementById('panel-connection').classList.contains('hidden');
      reset();
    }
  });
  return {
    show(active) {
      visible = active;
      reset();
    },
  };
}
