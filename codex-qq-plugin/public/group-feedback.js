function createFeedbackInbox(api) {
  const rows = $('inboxRows');
  const status = $('inboxStatus');
  const refresh = $('inboxRefresh');
  const more = $('inboxMore');
  const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  let next, active = false, busy = false, generation = 0, timer;
  function text(tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value;
    if (className) node.className = className;
    return node;
  }
  function row(item) {
    const li = document.createElement('li');
    const [date, hour] = clock.format(item.at).split(' ');
    const time = text('time', hour);
    time.dateTime = new Date(item.at).toISOString();
    time.append(text('small', date));
    const author = document.createElement('div');
    author.append(text('strong', item.author || item.identity));
    if (item.author) author.append(text('small', item.identity));
    li.append(time, author, text('div', item.groupName, 'inbox-group'), text('div', item.content, 'inbox-text'));
    return li;
  }
  async function load(older = false) {
    if (busy || !active) return;
    const id = generation;
    busy = refresh.disabled = more.disabled = true;
    if (!rows.childElementCount) status.textContent = '正在读取反馈…';
    try {
      const page = await api('group/feedback' + (older ? '?before=' + encodeURIComponent(next) : ''));
      if (id !== generation) return;
      if (!page.ok) throw Error();
      const entries = page.items.map(row);
      if (older) rows.append(...entries);
      else rows.replaceChildren(...entries);
      next = page.next;
      more.hidden = !next;
      status.textContent = rows.childElementCount ? '已显示 ' + rows.childElementCount + ' 条反馈，最新在前。' : '暂无群聊反馈。';
    } catch {
      if (id === generation) status.textContent = '暂时无法读取反馈，请稍后刷新。';
    } finally {
      if (id === generation) busy = refresh.disabled = more.disabled = false;
    }
  }
  refresh.onclick = () => load();
  more.onclick = () => load(true);
  return {
    show(visible) {
      clearInterval(timer);
      active = visible;
      generation++;
      busy = false;
      if (!visible) {
        rows.replaceChildren();
        more.hidden = true;
        status.textContent = '';
        return;
      }
      void load();
      timer = setInterval(() => {
        if (!document.hidden && !rows.scrollTop && rows.childElementCount <= 30 && !window.getSelection()?.toString()) void load();
      }, 30000);
    },
  };
}
