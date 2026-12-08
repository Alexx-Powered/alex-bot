function createMcpDevicesPanel(api) {
  const get = id => document.getElementById(id);
  const form = get('mcpIssueForm'), list = get('mcpDeviceList'), note = get('mcpDeviceStatus');
  const output = get('mcpIssued'), secret = get('mcpSecret');
  const errors = {INVALID_DEVICE_NAME:'设备名称需为 1–64 个字符，以字母、汉字或数字开头。',DEVICE_NAME_IN_USE:'已有同名授权，请使用其他名称。',ADMIN_DEVICE_PROTECTED:'本机管理员的授权始终有效。'};
  let generation = 0, busy = false;
  function clearSecret() {
    secret.value = '';
    output.hidden = true;
  }
  function renderRow(device) {
    const item = document.createElement('li'), title = document.createElement('strong'), details = document.createElement('p');
    title.textContent = device.name;
    const date = value => new Date(value).toLocaleString('zh-CN',{hour12:false});
    const role = device.administrator ? '本机管理员 · 永久授权' : device.revokedAt ? '已撤销 · ' + date(device.revokedAt) : '已授权';
    details.textContent = role + ' · 编号 ' + device.id + ' · 签发于 ' + date(device.createdAt);
    item.append(title,details);
    if (!device.administrator && !device.revokedAt) {
      const revoke = document.createElement('button');
      revoke.type = 'button'; revoke.className = 'subtle'; revoke.textContent = '撤销授权';
      revoke.setAttribute('aria-label','撤销 ' + device.name + ' 的授权');
      revoke.onclick = async () => {
        if (busy || !confirm('撤销「' + device.name + '」的授权？该设备的令牌将立即失效。')) return;
        busy = true; revoke.disabled = true;
        try {
          const reply = await api('mcp/devices/revoke',{id:device.id});
          if (!reply.ok) throw Error(reply.code);
          clearSecret(); await refresh(); note.textContent = '已撤销 ' + device.name + ' 的授权。';
        } catch (error) { note.textContent = errors[error.message] || '撤销结果待核对，请刷新设备列表。'; }
        finally { busy = false; revoke.disabled = false; }
      };
      item.append(revoke);
    }
    return item;
  }
  async function refresh() {
    const version = ++generation;
    try {
      const data = await api('mcp/devices');
      if (version !== generation) return;
      if (!data.ok) throw Error();
      list.replaceChildren(...data.devices.map(renderRow));
      get('mcpEndpoint').textContent = data.url;
      note.textContent = '';
    } catch { if (version === generation) note.textContent = '读取授权失败，请确认以本机管理员身份打开了控制台。'; }
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy) return;
    const name = get('mcpDeviceName').value.trim(), version = generation;
    clearSecret(); busy = true; get('mcpSubmit').disabled = true;
    try {
      const result = await api('mcp/devices/issue',{name});
      if (!result.ok) throw Error(result.code);
      form.reset();
      if (version === generation) {
        output.hidden = false; secret.value = result.token; secret.focus(); secret.select();
      }
      await refresh();
    } catch (error) { note.textContent = errors[error.message] || '未取得令牌。请刷新列表核对签发结果。'; }
    finally { busy = false; get('mcpSubmit').disabled = false; }
  };
  get('mcpDismiss').onclick = clearSecret;
  get('mcpReload').onclick = refresh;
  window.addEventListener('pagehide',clearSecret);
  return {show(active) { if (active) void refresh(); else { generation++; clearSecret(); } }};
}
