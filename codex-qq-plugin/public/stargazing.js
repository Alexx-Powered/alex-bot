function createStargazingPanel({ api, refresh }) {
  const el = name => document.getElementById('star' + name);
  const form = el('Form'), target = el('Target'), enabled = el('Enabled');
  const place = el('Place'), second = el('Second'), mode = el('Mode'), dialog = el('Dialog');
  const save = el('Save'), preview = el('Preview'), feedback = el('Feedback');
  const messages = {
    STAR_CONFLICT: '订阅已在别处修改，请核对最新设置后重试。',
    STAR_DENIED: '请先开启这个群的天气预报功能。',
    STAR_STORAGE: '无法读写订阅设置，请检查服务状态。',
    LOCATION_DUPLICATE: '两个观测点相同，请修改第二观测点。',
    LOCATION_NOT_FOUND: '未找到该地点，请补充所在省市或地点全称。',
    LOCATION_AMBIGUOUS: '有多个同名地点，请补充省市。',
    LOCATION_INPUT_INVALID: '请输入不超过 60 个字的地点名称。',
    LOCATION_SOURCE_UNAVAILABLE: '地点查询暂不可用，请稍后重试。',
    STAR_NO_NIGHT: '当地今晚没有完整的天文夜，无法生成观星卡。',
    STAR_UNAVAILABLE: '今晚的观星数据暂不完整，请稍后重试。',
    STAR_TIMEOUT: '获取天气数据超时，请稍后重试。',
  };
  let snapshot, signature, saving = false, loading = false, version = 0;
  const selected = () => snapshot?.targets.find(t => t.key === target.value);
  const location = () => mode.value === 'fixed' ? place.value.trim() : '';
  const secondLocation = () => mode.value === 'fixed' ? second.value.trim() : '';
  const points = () => ({location:location(),...(secondLocation()?{secondLocation:secondLocation()}:{})});
  const names = (a,b) => [a,b].filter(Boolean).map(p=>p.name).join('、');
  const drafts = new Map();
  function clearPreview() {
    version++;
    loading = false;
    dialog.close();
    el('Image').removeAttribute('src');
    el('Output').hidden = true;
    el('Result').textContent = '按当前地点预览，不保存设置，也不向 QQ 发送消息。';
  }
  function sync() {
    const t = selected();
    const fixed = mode.value === 'fixed';
    const valid = !fixed || Boolean(location());
    target.disabled = saving || !t;
    el('Rule').disabled = saving || !t;
    el('PlaceRow').hidden = el('SecondRow').hidden = !fixed;
    enabled.disabled = !t?.allowed && !t?.enabled;
    place.disabled = second.disabled = mode.disabled = !t?.allowed;
    preview.disabled = saving || loading || !t?.allowed || !valid;
    el('Reset').disabled = saving || !drafts.has(target.value);
    const unchanged = t && location()===t.location && secondLocation()===(t.secondLocation??'');
    save.disabled = saving || !t || (enabled.checked ? !valid || !t.allowed ||
      (t.enabled && unchanged) : !t.enabled);
    if (!t) return;
    el('Permission').textContent = t.allowed ? '' : '本群的天气功能已关闭，订阅不会推送。';
    el('Time').textContent = t.time;
    el('ClockHint').textContent = t.scope === 'group' ? '北京时间 · 跟随本群早报' : '北京时间 · 每日早报';
    el('Resolved').textContent = !fixed ? '今天跟随 ' + names(t.defaultPlace,t.defaultSecondPlace) +
      (t.followsCalendar ? '。平日北京，法定假期天津。' : '。修改早报地点后同步更新。') :
      location() && unchanged ? '已定位到 ' + names(t.place,t.secondPlace) :
      '请先预览核对观测点。指定地点只影响观星图。';
  }
  function display() {
    clearPreview();
    const t = selected(), draft = drafts.get(target.value);
    enabled.checked = draft?.enabled ?? t?.enabled ?? false;
    place.value = draft?.location ?? t?.location ?? '';
    second.value = draft?.secondLocation ?? t?.secondLocation ?? '';
    mode.value = draft?.mode ?? (place.value ? 'fixed' : 'follow');
    feedback.textContent = draft ? '此会话有未保存的修改。' : '';
    sync();
  }
  function edit() {
    if (!selected()) return;
    clearPreview();
    drafts.set(target.value, { enabled: enabled.checked, location: place.value, secondLocation:second.value, mode: mode.value,
      revision: drafts.get(target.value)?.revision ?? snapshot.revision });
    feedback.textContent = '此会话有未保存的修改。';
    sync();
  }
  enabled.onchange = mode.onchange = edit;
  place.oninput = second.oninput = edit;
  target.onchange = display;
  el('Reset').onclick = () => { drafts.delete(target.value); display(); };
  document.addEventListener('stars-select', event => {
    if (saving) return;
    const t = snapshot?.targets.find(t => t.groupKey === event.detail);
    if (!t) return;
    target.value = t.key;
    display();
    document.getElementById('nav-stars').click();
  });
  form.onsubmit = async e => {
    e.preventDefault();
    if (save.disabled || saving) return;
    const key = target.value, draft = drafts.get(key);
    saving = true;
    sync();
    try {
      const result = await api('stars/configure', { targetKey:key, enabled:enabled.checked,
        ...points(), revision:draft?.revision ?? snapshot.revision });
      if (result.ok || result.code === 'STAR_CONFLICT') {
        drafts.delete(key);
        signature = null;
        await refresh();
      }
      feedback.textContent = result.ok ? '订阅设置已保存。' : messages[result.code] || '未能保存设置。';
    } catch { feedback.textContent = '保存结果未确认，请刷新页面。'; }
    finally { saving = false; sync(); }
  };
  preview.onclick = async () => {
    if (preview.disabled) return;
    const sequence = ++version;
    loading = true;
    sync();
    el('Result').textContent = '正在计算整夜天气和周边云量…';
    try {
      const result = await api('stars/preview', {targetKey:target.value,...points()});
      if (sequence !== version) return;
      if (!result.ok) {
        el('Result').textContent = messages[result.code] || '预览失败，请稍后重试。';
        el('Output').hidden = true;
        return;
      }
      el('Result').textContent = result.summaries ?
        result.date+' · '+result.summaries.map((r,i)=>[result.place,result.secondPlace][i].name+' '+r.score+' 分（'+r.grade+'）').join(' / ') :
        result.place.name + ' · ' + result.date + ' · ' + result.score + ' 分 · ' + result.grade;
      el('Image').src = result.image;
      el('Output').hidden = false;
    } catch {
      if (sequence === version) el('Result').textContent = '无法预览，请检查网络。';
    } finally {
      if (sequence === version) { loading = false; sync(); }
    }
  };
  el('Zoom').onclick = () => { el('Full').src = el('Image').src; dialog.showModal(); };
  dialog.onclose = () => el('Full').removeAttribute('src');
  function update(state) {
    if (!state) return;
    const next = JSON.stringify(state);
    if (next === signature) return;
    const old = snapshot, prior = target.value;
    snapshot = state;
    signature = next;
    if (!state.ok) {
      form.inert = true;
      preview.disabled = true;
      clearPreview();
      el('Count').textContent = '暂不可用';
      feedback.textContent = messages.STAR_STORAGE;
      return;
    }
    form.inert = false;
    for (const [key, draft] of drafts) {
      const row = list => list?.targets.find(t => t.key === key);
      if (draft.revision === old?.revision && JSON.stringify(row(old)) === JSON.stringify(row(state)))
        draft.revision = state.revision;
    }
    target.replaceChildren(...state.targets.map(t => new Option(
      t.name + (!t.allowed ? '（天气未开启）' : t.enabled ? ' · 已订阅' : ''), t.key)));
    if (state.targets.some(t => t.key === prior)) target.value = prior;
    const count = state.targets.filter(t => t.enabled && t.allowed).length;
    el('Count').textContent = count ? '已开启 ' + count + ' 个会话' : '暂未开启';
    display();
  }
  return { update };
}
