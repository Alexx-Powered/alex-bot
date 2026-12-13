function createCampusPanel({ api, action, refresh }) {
  let edited = false;
  $('campusConfig').addEventListener('input', () => {
    edited = true;
  });
  let jsonObjectUrl;
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  $('campusDate').value = today;
  $('campusDate').min = today;
  $('campusDate').max = new Date(Date.now() + 8 * 3600000 + 7 * 86400000).toISOString().slice(0, 10);
  $('campusConfig').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = { enabled: $('campusEnabled').checked };
    const username = $('campusUsername').value.trim(),
      password = $('campusPassword').value;
    if (username || password) {
      value.username = username;
      value.password = password;
    }
    $('campusUsername').value = '';
    $('campusPassword').value = '';
    if ((await action('campus/config', value))?.ok) edited = false;
  });
  async function campusAction(mode) {
    const buttons = ['campusQuery', 'campusBriefing', 'campusLogin'];
    buttons.forEach((id) => ($(id).disabled = true));
    if (jsonObjectUrl) {
      URL.revokeObjectURL(jsonObjectUrl);
      jsonObjectUrl = null;
    }
    $('campusDownload').classList.add('hidden');
    $('campusDownload').removeAttribute('href');
    try {
      $('campusOutput').textContent = '正在查询，结果将在完成后显示。';
      const result = await api('campus/' + mode, {
        date: $('campusDate').value,
        ...(mode === 'briefing' ? { requestId: crypto.randomUUID().replaceAll('-', '') } : {}),
      });
      const data = result.data || result;
      if (data.schema_version === 'buaa-classrooms.v1') {
        const json = JSON.stringify(data, null, 2);
        $('campusOutput').textContent = json;
        if (jsonObjectUrl) URL.revokeObjectURL(jsonObjectUrl);
        jsonObjectUrl = URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }));
        $('campusDownload').href = jsonObjectUrl;
        $('campusDownload').download = 'xueyuanlu-' + (data.date || today) + '.json';
        $('campusDownload').classList.remove('hidden');
      } else {
        $('campusOutput').textContent = JSON.stringify(result, null, 2);
      }
      feedback(result);
      await refresh();
    } catch {
      feedback({ ok: false, code: 'CAMPUS_QUERY_FAILED' });
      $('campusOutput').textContent = '本次查询未完成。';
    } finally {
      buttons.forEach((id) => ($(id).disabled = false));
    }
  }
  $('campusQuery').onclick = () => campusAction('query');
  $('campusBriefing').onclick = () => campusAction('briefing');
  $('campusLogin').onclick = () => campusAction('login');
  return (campus) => {
    $('campusState').textContent =
      (campus.configured ? '校园凭据已加密保存' : '尚未保存校园凭据') +
      ' · ' +
      (campus.enabled ? '查询已启用' : '查询未启用') +
      (campus.busy ? ' · 正在查询/验证' : '') +
      (campus.lastCode ? ' · ' + (descriptions[campus.lastCode] || campus.lastCode) : '');
    if (!edited && !document.querySelector('#campusConfig:focus-within'))
      $('campusEnabled').checked = campus.enabled === true;
  };
}
