/**
 * 弹窗原语：一个通用表单弹窗 + 一个确认弹窗。
 *
 * 上层只描述「要收哪些字段」，不关心 DOM 长什么样。
 * 以后想换成侧滑抽屉、内联编辑、甚至第三方组件库，都只需要重写这个文件。
 *
 * 0.10 起不再用浏览器原生 <dialog>：麒麟 V10 上可能是 Firefox 78 ESR，
 * 它没有 showModal()。这里改成"遮罩层 + 面板"的普通 div，行为自己管：
 * Esc 关闭、点遮罩关闭、打开期间锁住页面滚动。所有浏览器表现一致。
 */

import { el, clear } from './dom.js';
import { buildSwatchField } from './swatches.js';

function host() {
  return document.getElementById('dialog');
}

function panel() {
  return host().querySelector('.dialog__panel');
}

function buildField(field) {
  // 色卡不是浏览器原生控件，自己带一个隐藏 input 承载值（FormData 照旧能收）
  if (field.type === 'swatches') return buildSwatchField(field).node;

  const id = `field-${field.name}`;
  let control;

  if (field.type === 'textarea') {
    control = el('textarea', { id, name: field.name, class: 'input', rows: field.rows ?? 3 });
  } else if (field.type === 'select') {
    control = el(
      'select',
      { id, name: field.name, class: 'input' },
      (field.options ?? []).map((option) => el('option', { value: option.value, text: option.label })),
    );
  } else {
    control = el('input', { id, name: field.name, class: 'input', type: field.type ?? 'text' });
  }

  if (field.value !== undefined && field.value !== null) control.value = String(field.value);
  if (field.placeholder) control.placeholder = field.placeholder;
  if (field.required) control.required = true;
  if (field.disabled) control.disabled = true;

  return el('label', { class: 'field' }, [
    el('span', { class: 'field__label', text: field.label + (field.required ? '（必填）' : '') }),
    control,
  ]);
}

/**
 * 打开面板，并把"怎么关"的所有监听挂好。
 * 返回 finish 所需的清理函数。
 */
function mount(form, onClose) {
  const layer = host();
  const body = panel();

  clear(body);
  body.append(form);
  layer.hidden = false;
  document.body.classList.add('is-modal');

  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };
  const onBackdrop = (event) => {
    if (event.target === layer) onClose();
  };

  document.addEventListener('keydown', onKey);
  layer.addEventListener('click', onBackdrop);

  return () => {
    document.removeEventListener('keydown', onKey);
    layer.removeEventListener('click', onBackdrop);
    layer.hidden = true;
    document.body.classList.remove('is-modal');
    clear(body);
  };
}

/**
 * @param {{title:string, description?:string, fields:Array<object>, submitText?:string}} options
 * @returns {Promise<Record<string,string>|null>} 取消或 ESC 返回 null
 */
export function askForm({ title, description = '', fields = [], submitText = '保存' }) {
  return new Promise((resolve) => {
    let settled = false;
    let unmount = null;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (unmount) unmount();
      resolve(value);
    };

    const cancel = el('button', { type: 'button', class: 'btn btn--quiet', text: '取消' });
    const submit = el('button', { type: 'submit', class: 'btn btn--primary', text: submitText });
    const actions = el('div', { class: 'dialog__actions' }, [cancel, submit]);
    const fieldsWrap = el('div', { class: 'dialog__fields' }, fields.map(buildField));

    const form = el('form', { class: 'dialog__form' }, [
      el('h3', { class: 'dialog__title', text: title }),
      description ? el('p', { class: 'dialog__desc', text: description }) : null,
      fieldsWrap,
      actions,
    ]);

    cancel.addEventListener('click', () => finish(null));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const formData = new FormData(form);
      const values = {};
      for (const field of fields) values[field.name] = String(formData.get(field.name) ?? '').trim();
      finish(values);
    });

    unmount = mount(form, () => finish(null));

    const first = form.querySelector('input:not([type="hidden"]), textarea, select');
    if (first) first.focus();
  });
}

/**
 * @param {{title:string, message?:string, confirmText?:string, danger?:boolean,
 *          cancelText?:string, hideCancel?:boolean}} options
 * hideCancel 用于「只是告知一件事」的弹窗：没有取消项，只有一个"知道了"。
 * @returns {Promise<boolean>} 确认 true，取消/Esc false
 */
export function askConfirm({ title, message = '', confirmText = '确定', danger = false, cancelText = '取消', hideCancel = false }) {
  return new Promise((resolve) => {
    let settled = false;
    let unmount = null;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (unmount) unmount();
      resolve(value);
    };

    const cancel = el('button', { type: 'button', class: 'btn btn--quiet', text: cancelText });
    const confirm = el('button', { type: 'submit', class: danger ? 'btn btn--danger' : 'btn btn--primary', text: confirmText });
    const form = el('form', { class: 'dialog__form' }, [
      el('h3', { class: 'dialog__title', text: title }),
      message ? el('p', { class: 'dialog__desc', text: message }) : null,
      el('div', { class: 'dialog__actions' }, hideCancel ? [confirm] : [cancel, confirm]),
    ]);

    cancel.addEventListener('click', () => finish(false));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      finish(true);
    });

    unmount = mount(form, () => finish(false));
    confirm.focus();
  });
}
