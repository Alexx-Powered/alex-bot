window.createGroupOrderEditor = ({action, groupInfo}) => {
  const dialog = document.getElementById('groupOrderDialog');
  const list = document.getElementById('groupOrderRows');
  const message = document.getElementById('groupOrderMessage');
  const save = document.getElementById('groupOrderSave');
  const cancel = document.getElementById('groupOrderCancel');
  let initial, revision, drag, saving = false;
  const keys = () => Array.from(list.children, row => row.dataset.key);

  function update(row) {
    const ids = keys();
    save.disabled = saving || !ids.some((id, i) => id !== initial[i]);
    if (row) message.textContent = '已移至第 ' + (ids.indexOf(row.dataset.key) + 1) + ' 位';
    for (const item of list.children) {
      item.querySelector('.order-up').disabled = !item.previousElementSibling;
      item.querySelector('.order-down').disabled = !item.nextElementSibling;
    }
  }

  function step(row, up) {
    if (drag || saving) return;
    const sibling = up ? row.previousElementSibling : row.nextElementSibling;
    if (!sibling) return;
    const focused = document.activeElement;
    list.insertBefore(row, up ? sibling : sibling.nextElementSibling);
    update(row);
    const target = row.contains(focused) && !focused.disabled ? focused : row.querySelector('.order-grip');
    target.focus({preventScroll:true});
    row.scrollIntoView({block:'nearest'});
  }

  function makeRow(group) {
    const row = document.createElement('li');
    row.dataset.key = group.groupKey;
    const button = (style, icon, label) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = style;
      node.title = label;
      node.setAttribute('aria-label', label + ' ' + group.name);
      node.textContent = icon;
      return node;
    };
    const grip = button('order-grip', '⠿', '拖动排序或使用上下方向键');
    const info = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = group.name;
    const meta = document.createElement('span');
    meta.textContent = groupInfo(group);
    info.append(name, meta);
    const up = button('order-up', '↑', '上移');
    const down = button('order-down', '↓', '下移');
    up.onclick = () => step(row, true);
    down.onclick = () => step(row, false);
    row.onkeydown = event => {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        step(row, event.key === 'ArrowUp');
      }
    };
    row.append(grip, info, up, down);
    return row;
  }

  // Capture on the list, which stays mounted even when the dragged row moves.
  list.addEventListener('touchstart', event => {
    if (event.target.closest('.order-grip') && event.cancelable) event.preventDefault();
  }, {passive:false});
  list.onpointerdown = event => {
    const grip = event.target.closest('.order-grip');
    if (!grip || event.button !== 0 || !event.isPrimary || drag || saving) return;
    if (event.pointerType === 'mouse') event.preventDefault();
    const row = grip.closest('li');
    drag = {row, id:event.pointerId, restore:row.nextElementSibling};
    list.setPointerCapture(event.pointerId);
    row.classList.add('moving');
  };
  list.onpointermove = event => {
    if (drag?.id !== event.pointerId) return;
    const bounds = list.getBoundingClientRect();
    const y = event.clientY;
    if (y < bounds.top + 25) list.scrollTop -= 14;
    if (y > bounds.bottom - 25) list.scrollTop += 14;
    const target = document.elementFromPoint(bounds.left + bounds.width / 2,
      Math.max(bounds.top + 2, Math.min(bounds.bottom - 2, y)))?.closest('li');
    if (!target || target.parentNode !== list || target === drag.row) return;
    const down = drag.row.getBoundingClientRect().top < target.getBoundingClientRect().top;
    list.insertBefore(drag.row, down ? target.nextElementSibling : target);
  };
  function finishDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const {row, restore} = drag;
    drag = null;
    if (event.type !== 'pointerup') list.insertBefore(row, restore);
    row.classList.remove('moving');
    update(row);
  }
  list.onpointerup = list.onpointercancel = list.onlostpointercapture = finishDrag;

  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => { drag = null; list.replaceChildren(); };
  save.onclick = async () => {
    if (saving || drag) return;
    saving = list.inert = cancel.disabled = save.disabled = true;
    message.textContent = '正在保存…';
    const result = await action('group/order', {keys:keys(), revision});
    saving = list.inert = cancel.disabled = false;
    if (result?.ok) {
      dialog.close();
    } else if (result?.code === 'GROUP_ORDER_CHANGED') {
      message.textContent = '群列表已变化，请取消后重新排序。';
    } else {
      message.textContent = '保存失败，请重试。';
      save.disabled = false;
    }
  };

  return {
    open(groups, version) {
      if (!version || groups.length < 2 || dialog.open) return;
      initial = groups.map(g => g.groupKey);
      revision = version;
      message.textContent = '';
      list.replaceChildren(...groups.map(makeRow));
      update();
      dialog.showModal();
      list.scrollTop = 0;
    },
  };
};
