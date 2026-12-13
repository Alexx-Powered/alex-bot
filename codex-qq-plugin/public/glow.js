function createGlowPanel({ api, refresh }) {
  const target = $('glowTarget'),
    city = $('glowCity'),
    form = $('glowForm'),
    period = $('glowPeriod');
  const preview = $('glowPreview'),
    save = $('glowSave'),
    reset = $('glowReset');
  const feedback = $('glowFeedback'),
    result = $('glowResult');
  const hint = '预览明日朝霞或今日晚霞，不会保存或发送消息。';
  const drafts = new Map(),
    fields = new Map();
  let snapshot,
    request = 0,
    saving = false,
    displayKey,
    signature = '';
  const selection = () => target.value + '/' + city.value;
  const selected = () => snapshot?.targets.find((t) => t.key === target.value);
  const defaults = () => ({ enabled: false, mode: 'map', minimum: '中到大烧' });
  const rules = () => selected()?.subscriptions[city.value] || {};
  function clearPreview() {
    request++;
    result.textContent = hint;
    $('glowOutput').hidden = true;
    $('glowImage').removeAttribute('src');
    $('glowDialog').close();
    preview.disabled = !snapshot;
  }
  function updateOptions(f, minimum) {
    const custom = f.mode.value === 'district';
    const options = snapshot.grades.map((g) => new Option(g, g));
    if (custom) options.push(new Option('自定指数', 'custom'));
    f.minimum.replaceChildren(...options);
    f.minimum.value =
      typeof minimum === 'number' && custom
        ? 'custom'
        : snapshot.grades.includes(minimum)
          ? minimum
          : '中到大烧';
    if (typeof minimum === 'number') f.score.value = minimum;
    f.score.disabled = f.minimum.value !== 'custom';
    f.score.parentElement.hidden = f.score.disabled;
  }
  function read() {
    return Object.fromEntries(
      [...fields].map(([kind, f]) => [
        kind,
        {
          enabled: f.enabled.checked,
          mode: f.mode.value,
          minimum: f.minimum.value === 'custom' ? f.score.valueAsNumber : f.minimum.value,
        },
      ]),
    );
  }
  function buttons() {
    const t = selected(),
      dirty = drafts.has(selection());
    const denied = !t?.allowed && Object.values(read()).some((r) => r.enabled);
    save.disabled = saving || !dirty || !t || denied;
    reset.disabled = saving || !dirty;
    $('glowPermission').textContent = !t
      ? '暂无可用会话，请先配对。'
      : t.allowed
        ? ''
        : '当前群未开放天气功能，只能保存全部关闭的订阅。';
    for (const f of fields.values()) f.enabled.disabled = !t?.allowed && !f.enabled.checked;
  }
  function changed() {
    clearPreview();
    const key = selection();
    drafts.set(key, { rules: read(), revision: drafts.get(key)?.revision ?? snapshot.revision });
    feedback.textContent = '此会话和城市有未保存的修改。';
    buttons();
  }
  function mount(kind) {
    const node = $('glowRule').content.cloneNode(true);
    const find = (s) => node.querySelector(s);
    const f = {
      mode: find('.glow-mode'),
      enabled: find('input[type="checkbox"]'),
      score: find('input[type="number"]'),
      minimum: find('.glow-min'),
    };
    fields.set(kind, f);
    find('legend').textContent = kind;
    const sunrise = kind === '朝霞';
    find('.glow-switch span').textContent = sunrise ? '朝霞 · 前一天 18:00' : '晚霞 · 当天 11:00';
    f.enabled.setAttribute('aria-label', kind);
    if (sunrise) {
      find('.glow-number').firstChild.textContent = '最低条件分（1–100）';
      f.mode.options[1].textContent = '区县评分';
    }
    for (const [field, name] of [
      [f.mode, '判断依据'],
      [f.minimum, '最低门槛'],
      [f.score, '最低指数'],
    ])
      field.setAttribute('aria-label', kind + name);
    find('fieldset').addEventListener('input', (e) => {
      period.value = kind;
      if (e.target === f.mode) updateOptions(f, f.minimum.value);
      if (e.target === f.minimum) {
        f.score.disabled = f.minimum.value !== 'custom';
        f.score.parentElement.hidden = f.score.disabled;
      }
      changed();
    });
    $('glowRules').append(node);
  }
  function display() {
    const key = selection(),
      draft = drafts.get(key);
    displayKey = key;
    clearPreview();
    for (const [kind, f] of fields) {
      const rule = (draft?.rules || rules())[kind] || defaults();
      f.enabled.checked = rule.enabled;
      f.mode.value = rule.mode;
      updateOptions(f, rule.minimum);
    }
    feedback.textContent = draft ? '此会话和城市有未保存的修改。' : '';
    buttons();
  }
  function update(state) {
    if (!state?.ok) {
      snapshot = null;
      signature = '';
      clearPreview();
      save.disabled = true;
      feedback.textContent = '订阅状态暂不可用，已暂停编辑。';
      form.inert = true;
      return;
    }
    form.inert = false;
    const old = snapshot;
    snapshot = state;
    const total = state.targets
      .flatMap((t) => Object.values(t.subscriptions))
      .flatMap((r) => Object.values(r))
      .filter((r) => r.enabled).length;
    $('glowCount').textContent = total ? '已开启 ' + total + ' 项' : '暂未开启';
    const health = state.health;
    $('glowHealth').textContent = health.checkedAt
      ? '上次检查 ' +
        new Date(health.checkedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) +
        (health.code === 'OK'
          ? ''
          : ' · ' + (health.code === 'GLOW_UNAVAILABLE' ? '当日预报暂不可用' : health.code))
      : '';
    const next = JSON.stringify([state.revision, state.targets.map((t) => [t.key, t.name, t.allowed])]);
    if (next === signature) return;
    signature = next;
    if (!fields.size) state.kinds.forEach(mount);
    const prev = target.value;
    target.replaceChildren(
      ...state.targets.map((t) => new Option(t.name + (t.allowed ? '' : '（天气未开启）'), t.key)),
    );
    if (state.targets.some((t) => t.key === prev)) target.value = prev;
    for (const [key, draft] of drafts) {
      const [id, area] = key.split('/');
      const before = old?.targets.find((t) => t.key === id)?.subscriptions[area];
      const after = state.targets.find((t) => t.key === id)?.subscriptions[area];
      if (draft.revision === old?.revision && JSON.stringify(before) === JSON.stringify(after))
        draft.revision = state.revision;
    }
    if (displayKey !== selection() || !drafts.has(displayKey)) display();
    else buttons();
  }
  target.onchange = city.onchange = display;
  period.onchange = clearPreview;
  reset.onclick = () => {
    drafts.delete(selection());
    display();
  };
  document.addEventListener('glow-select', (e) => {
    const item = snapshot?.targets.find((t) => t.groupKey === e.detail);
    if (!item) return;
    target.value = item.key;
    display();
    $('nav-glow').click();
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    const key = selection(),
      draft = drafts.get(key);
    const payload = { targetKey: target.value, city: city.value, revision: draft.revision, rules: read() };
    saving = true;
    buttons();
    try {
      const reply = await api('glow/configure', payload);
      if (reply.ok && drafts.get(key) === draft) drafts.delete(key);
      await refresh();
      if (key === selection() && !drafts.has(key) && reply.ok) feedback.textContent = '订阅已保存。';
      if (key === selection() && !reply.ok)
        feedback.textContent =
          reply.code === 'GLOW_CONFLICT'
            ? '设置已在其他页面修改，请撤销更改后重新核对。'
            : '未能保存，请检查天气权限和门槛。';
    } catch {
      feedback.textContent = '保存失败，请稍后重试。';
    } finally {
      saving = false;
      buttons();
    }
  };
  preview.onclick = async () => {
    const kind = period.value,
      rule = read()[kind];
    if (!fields.get(kind).score.reportValidity()) return;
    clearPreview();
    const version = request;
    preview.disabled = true;
    result.textContent =
      kind === '朝霞' ? '正在核对明早 IFS 和 GFS 预报…' : '正在获取光候晚霞预报并生成图片…';
    try {
      const reply = await api('glow/preview', {
        city: city.value,
        kind,
        mode: rule.mode,
        minimum: rule.minimum,
      });
      if (version !== request) return;
      if (!reply.ok) throw Error();
      result.textContent = [
        reply.day + ' ' + kind,
        reply.source,
        reply.hit ? '达到门槛' : '未达到门槛',
        !rule.enabled ? '订阅未开启' : '',
        reply.past ? '已过推送时段' : '',
        '仅预览',
      ]
        .filter(Boolean)
        .join(' · ');
      $('glowMessage').textContent = reply.caption || '暂无明确高值区，本次不推送。';
      $('glowImage').src = reply.image;
      $('glowOutput').hidden = false;
      $('glowDetails').hidden = !reply.rows.length;
      $('glowRows').replaceChildren(
        ...reply.rows.map((row) => {
          const item = document.createElement('div');
          item.textContent =
            row.name +
            '  ' +
            row.index +
            (kind === '朝霞' ? ' 分' : '%') +
            ' · ' +
            row.grade +
            (kind === '朝霞' ? '（IFS ' + row.ifs + '，GFS ' + row.gfs + '）' : row.cached ? '（缓存）' : '');
          return item;
        }),
      );
    } catch {
      if (version === request)
        result.textContent =
          kind === '朝霞'
            ? '明早的两套气象预报暂不完整，本次不推送。'
            : '光候当天晚霞数据不完整或已过期，请稍后再试。';
    } finally {
      if (version === request) preview.disabled = false;
    }
  };
  $('glowZoom').onclick = () => {
    $('glowFull').src = $('glowImage').src;
    $('glowDialog').showModal();
  };
  $('glowDialog').onclose = () => $('glowFull').removeAttribute('src');
  return { update };
}
