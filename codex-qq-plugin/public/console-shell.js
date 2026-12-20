const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.hash.slice(1));
const incoming = params.get('token');
if (incoming && /^[0-9a-f]{64}$/.test(incoming)) sessionStorage.setItem('qq-local-token', incoming);
if (location.hash) history.replaceState(null, '', '/');
const token = sessionStorage.getItem('qq-local-token');
const descriptions = {
  NOT_SUBSCRIBED: '请先在「连接与账号」选择接收主动通知的私聊账号。',
  GROUP_ORDER_SAVED: '群聊显示顺序已保存。',
  GROUP_ORDER_CHANGED: '群列表或排序已变化，请重新打开排序窗口。',
  GROUP_ORDER_UNAVAILABLE: '无法保存排序，请检查控制台存储。',
  GROUP_COMMAND_COPIED: '匹配指令已复制，请在目标群 @ 机器人后粘贴。',
  GROUP_COPY_MANUALLY: '请选中上方匹配指令手动复制。',
  GROUP_FEATURES_SAVED: '本群设置已保存，即刻生效。',
  GROUP_HELP_NOTE_INVALID: '请检查帮助页备注的内容与长度。',
  GROUP_DISABLED: '这个群已停用。',
  MONITORING_TEST_QUEUED: '已提交监控自检，请查看下方发送状态；不会发送QQ消息。',
  MONITORING_CONFIG_SAVED: '监控设置已加密保存。',
  MONITORING_CONFIG_INVALID: '请检查项目名、区域、工作区ID和Key；首次启用需要Key。',
  MONITORING_CONFIG_UNAVAILABLE: '监控配置暂不可用，请检查加密存储。',
  GRAY_GROUP_ALLOWED: '已加入灰名单：基础聊天与换算。',
  GROUP_ACCESS_CHANGED: '群权限已更新，该群上下文已清除。',
  GROUP_ACCESS_DENIED: '群权限已改变，本次结果未发送。',
  OK: '查询完成，JSON已更新。',
  CAMPUS_CONFIG_SAVED: '校园设置已加密保存。',
  CAMPUS_CONFIG_INVALID: '请检查学号和密码；首次启用或修改账号时需要同时填写两项。',
  CAMPUS_CONFIG_UNAVAILABLE: '校园加密配置暂不可用，请检查本机存储。',
  CAMPUS_NOT_CONFIGURED: '请先在本页填写并保存校园学号密码。',
  CAMPUS_DISABLED: '校园查询未启用。',
  CAMPUS_BUSY: '已有校园查询或浏览器验证正在进行，请稍后再试。',
  CAMPUS_INVALID_DATE: '请选择今天至未来7天内的日期。',
  CAMPUS_AUTH_FAILED: '校园认证未成功，请检查凭据或打开浏览器完成验证。',
  CAMPUS_INTERACTION_REQUIRED: '需要你在专用浏览器完成验证码或二次验证，请点击“打开浏览器完成验证”。',
  CAMPUS_NETWORK_ERROR: '校园网络请求失败，本次没有返回旧数据。',
  CAMPUS_SCHEMA_CHANGED: '校园接口数据格式发生变化，已停止生成。',
  CAMPUS_BROWSER_UNAVAILABLE: '校园查询浏览器未能启动，请检查Edge和本机Python依赖。',
  CAMPUS_QUERY_FAILED: '校园查询未能完成，请检查网络或重新进行浏览器验证。',
  CAMPUS_RENDER_FAILED: '查询或三号楼简报绘制未完成，未发送图片。',
  CAMPUS_OWNER_ONLY: '校园查询仅支持本人或白名单群，当前会话未开放。',
  AGENT_CONFIG_SAVED: '模型设置已保存，下次请求生效。',
  AGENT_CONFIG_INVALID: '请检查模型名、Key 格式；首次启用需要填写 Key。',
  AGENT_CONFIG_UNAVAILABLE: '模型配置暂不可用，请检查本机加密存储。',
  CONFIG_SAVED: '凭据已加密保存。现在可以连接官方 QQ Bot。',
  CONNECTING: '正在连接官方 QQ Bot，请稍候。',
  CONNECT_CANCELLED: '连接请求已被断开操作取消。',
  CONFIG_BUSY: '上一项操作仍在进行，请等待完成后再操作。',
  DISCONNECTED: '官方 QQ Bot 已断开，所有消息发送已暂停。',
  PAIRING_STARTED: '配对码已生成，请用自己的 QQ 私聊机器人。',
  PAIRING_PENDING: '收到了配对请求，请确认本次是你自己的操作。',
  PAIRED: '配对成功。现在可以发送 /ping 或测试通知。',
  SENT: '发送接口返回成功，请到 QQ 核对是否实际收到。',
  DUPLICATE: '这条通知已处理，未重复发送。',
  PAUSED: '已暂停发送。',
  RESUMED: '已恢复发送。',
  NOT_PAIRED: '请先完成本人配对。',
  NOT_CONNECTED: 'QQ 尚未连接。',
  NOT_CONFIGURED: '请先填写并保存机器人凭据。',
  RATE_LIMIT_MINUTE: '已达到本地每分钟尝试上限，请稍后再试。',
  RATE_LIMIT_DAY: '已达到本地今日尝试上限。',
  RATE_LIMIT_REPLY_DAY: '普通回复已达到今日阈值，剩余额度保留给主动通知。',
  INVALID_CREDENTIAL_FORMAT: '请检查 AppID 和 AppSecret 格式。',
  OPERATION_FAILED: '操作失败。请检查配置与本地服务状态；未展示可能包含凭据的原始错误。',
  UNAUTHORIZED: '本地访问口令不正确，请重新运行打开配置页脚本。',
  ALREADY_PAIRED: '已经配对，不能覆盖现有接收人。',
  NO_PAIRING_CANDIDATE: '尚未收到有效配对消息。',
  PAIRING_EXPIRED: '配对码已过期，请重新生成。',
  PAIRED_APP_CHANGE_DENIED: '已配对时不允许更换 AppID，避免把消息发给其他应用下的用户。',
  GROUP_PAIRING_STARTED: '匹配指令已生成。请在目标群 @ 机器人后发送，5 分钟内有效。',
  GROUP_PAIRING_CANCELLED: '已取消待绑定群。',
  GROUP_ALLOWED: '这个群已加入白名单。',
  GROUP_REMOVED: '已移出群权限名单。',
  GROUP_PAIRING_EXPIRED: '群绑定码已过期，请重新生成。',
  NO_GROUP_PAIRING_CANDIDATE: '尚未收到有效的群绑定消息。',
  GROUP_PAIRING_KEY_MISMATCH: '待确认群已变化，请刷新并重新核对。',
  GROUP_ALREADY_ALLOWED: '这个群已在权限名单中，可在列表切换档位。',
  GROUP_LIMIT_REACHED: '所选名单已达10群的本地上限。',
  GROUP_NOT_FOUND: '这个群已不在权限名单中。',
  INVALID_INPUT: '请检查输入内容。',
  WAKE_WORDS_SAVED: '全局唤醒词已保存，所有页面同步。',
  GROUP_WAKE_WORDS_SAVED: '本群唤醒词开关已保存。',
  WAKE_WORDS_CHANGED: '词库已在其他页面更新，请核对最新列表后再保存。',
  INVALID_WAKE_WORD: '请输入 1–24 字、不含空白的唤醒词。',
  WAKE_WORD_EXISTS: '这个唤醒词已经存在（英文不区分大小写）。',
  WAKE_WORD_NOT_FOUND: '该唤醒词已被删除，请刷新列表。',
  WAKE_WORD_LIMIT: '最多可保存 32 个唤醒词。',

  GROUP_DETECTION_QUEUED: '正在刷新两个账号的群内状态。',
  GROUP_PROBE_STARTED: '已开始核验，将向本群发送一条消息。',
  GROUP_PROBE_BUSY: '已有群正在核验。',
  GROUP_PROBE_UNAVAILABLE: '当前无法向本群发送核验消息，请使用群内口令。',
  GROUP_PROBE_COOLDOWN: '刚刚发起过核验，请稍后再试。',
  GROUP_ROUTE_VERIFY: '匹配指令已生成。',
  GROUP_ROUTE_LINKED: '已核实两个账号连接到同一个群。',
  GROUP_ROUTE_SAVED: '本群工作通道已保存。',
  GROUP_ROUTE_OFFLINE: '目标通道离线或当前账号已不在该群。',
  GROUP_ROUTE_UNVERIFIED: '两个通道还未收到同一条有效匹配指令。',
  GROUP_ROUTE_ALREADY_LINKED: '此群已有通道关联，请刷新群设置。',
  GROUP_ROUTE_CHANGED: '工作通道已在其他页面更改，请核对最新状态。',
  GROUP_OPENED: '已打开群设置。',
  GROUP_ROUTE_HAS_SETTINGS:
    '这个普通 QQ 群已有独立设置。要改用官方群的设置，请先在普通 QQ 群设置中移除该记录，再到官方群确认关联。',
  GROUP_ROUTE_UNLINKED: '切换到另一通道前，请先确认两个账号在同一群。',
};
function feedback(data) {
  const success = data?.ok === true;
  $('feedback').className = success ? 'success' : 'error';
  $('feedback').textContent =
    descriptions[data?.code] || (success ? '操作完成：' : '操作未完成：') + (data?.code || 'UNKNOWN');
}
async function api(route, data) {
  const response = await fetch('/api/' + route, {
    method: data === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + token,
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    cache: 'no-store',
    credentials: 'omit',
  });
  return response.json();
}
function createNavigation(onChange) {
  let current;
  const consoleTabs = [...document.querySelectorAll('[data-console-target]')];
  function selectConsolePanel(key) {
    if (!consoleTabs.some((tab) => tab.dataset.consoleTarget === key)) key = 'groups';
    for (const tab of consoleTabs) {
      const active = tab.dataset.consoleTarget === key;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    for (const panel of document.querySelectorAll('[data-console-panel]'))
      panel.classList.toggle('hidden', panel.dataset.consolePanel !== key);
    sessionStorage.setItem('qq-console-panel', key);
    current = key;
    onChange(key);
    const active = consoleTabs.find((t) => t.dataset.consoleTarget === key);
    if (active.parentElement.scrollWidth > active.parentElement.clientWidth)
      active.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  for (const tab of consoleTabs) {
    tab.onclick = () => selectConsolePanel(tab.dataset.consoleTarget);
    tab.onkeydown = (event) => {
      if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(event.key)) return;
      event.preventDefault();
      const step = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : -1;
      const next = consoleTabs[(consoleTabs.indexOf(tab) + step + consoleTabs.length) % consoleTabs.length];
      selectConsolePanel(next.dataset.consoleTarget);
      next.focus();
    };
  }
  selectConsolePanel(sessionStorage.getItem('qq-console-panel') || 'groups');
  return () => current;
}

// Serialize reads. Mutations during a read always get one subsequent snapshot.
function createRefresh(read, render) {
  let job,
    again = false;
  return function refresh() {
    again = true;
    if (!job)
      job = (async () => {
        try {
          while (again) {
            again = false;
            try {
              const state = await read();
              if (!again) render(state);
            } catch {
              if (!again) {
                $('connection').textContent = '官方 QQ Bot 状态未知';
                $('ordinaryConnection').textContent = '普通 QQ 状态未知';
                $('connectionDot').classList.remove('online');
                $('ordinaryDot').classList.remove('online');
                $('stateDetails').textContent = '本地服务不可达';
                $('officialBadge').textContent = '状态未知';
                $('officialBadge').dataset.state = 'offline';
                $('officialState').textContent = '无法读取连接状态，请稍后刷新。';
              }
            }
          }
        } finally {
          job = null;
        }
      })();
    return job;
  };
}
function watchConsole(refresh) {
  let timer;
  function resume() {
    clearInterval(timer);
    if (document.hidden) return;
    void refresh();
    timer = setInterval(refresh, 5000);
  }
  document.addEventListener('visibilitychange', resume);
  resume();
}
