/**
 * 弹窗原语：一个通用表单弹窗 + 一个确认弹窗。
 *
 * 上层只描述「要收哪些字段」，不关心 DOM 长什么样。
 * 以后想换成侧滑抽屉、内联编辑、甚至第三方组件库，都只需要重写这个文件。
 *
 * 用原生 <dialog>.showModal()：目标浏览器（龙芯浏览器 3.4 / Chromium 138）原生支持，
 * 自带焦点陷阱、Esc 取消、背景不可交互，比自己写遮罩层更稳。
 * 另外补两件原生不管的事：
 *   1. 点弹窗外的遮罩 = 取消（只有按下与抬起都在遮罩上才算，拖选文字滑出去不会误关）；
 *   2. 关窗后浏览器会把焦点还给触发按钮——如果它是任务行/卡片操作区里的按钮，
 *      那排按钮会因此被 :focus-within / :focus-visible 留住、盖在任务名上。
 *      所以每次关窗后都把落在这两处的焦点主动放掉。
 */

import { el } from './dom.js';
import { buildSwatchField } from './swatches.js';

function host() {
  return document.getElementById('dialog');
}

/**
 * 关窗后，把浏览器“还给”页面里那排操作按钮的焦点放掉。
 * 不论取消、Esc 还是点遮罩关窗都走这里：焦点留在行里，那排按钮就会一直盖着任务名。
 * （放掉后焦点回到页面根，Tab 仍可从头继续键盘操作。）
 */
function releaseRowFocus() {
  const active = document.activeElement;
  if (!active || typeof active.closest !== 'function') return;
  if (active.closest('.task, .card__tools')) active.blur();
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
 * @param {{title:string, description?:string, fields:Array<object>, submitText?:string}} options
 * @returns {Promise<Record<string,string>|null>} 取消或 ESC 返回 null
 */
export function askForm({ title, description = '', fields = [], submitText = '保存' }) {
  const dialog = host();

  return new Promise((resolve) => {
    let settled = false;
    let onCancel = null;
    let pressedBackdrop = false;   // pointerdown 是否落在遮罩上

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (onCancel) dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('click', onBackdropClick);
      if (dialog.open) dialog.close();
      releaseRowFocus();
      resolve(value);
    };

    onCancel = () => finish(null);

    // 点遮罩 = 取消。按下和抬起都得在遮罩（event.target === dialog）上才算，
    // 防止在输入框里拖选文字、松手滑到遮罩上时被误关。
    const onPointerDown = (event) => { pressedBackdrop = event.target === dialog; };
    const onBackdropClick = (event) => {
      const hit = pressedBackdrop && event.target === dialog;
      pressedBackdrop = false;
      if (hit) finish(null);
    };

    dialog.replaceChildren();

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

    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('click', onBackdropClick);
    dialog.append(form);
    if (dialog.open) dialog.close();
    dialog.showModal();

    const first = form.querySelector('input:not([type="hidden"]), textarea, select');
    first?.focus();
  });
}

/**
 * @param {{title:string, message?:string, confirmText?:string, danger?:boolean,
 *          cancelText?:string, hideCancel?:boolean}} options
 * hideCancel 用于「只是告知一件事」的弹窗：没有取消项，只有一个"知道了"。
 * @returns {Promise<boolean>} 确认 true，取消/Esc false
 */
export function askConfirm({ title, message = '', confirmText = '确定', danger = false, cancelText = '取消', hideCancel = false }) {
  const dialog = host();

  return new Promise((resolve) => {
    let settled = false;
    let onCancel = null;
    let pressedBackdrop = false;

    const finish = (value) => {
      if (settled) return;
      settled = true;
      if (onCancel) dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('click', onBackdropClick);
      if (dialog.open) dialog.close();
      releaseRowFocus();
      resolve(value);
    };

    onCancel = () => finish(false);

    const onPointerDown = (event) => { pressedBackdrop = event.target === dialog; };
    const onBackdropClick = (event) => {
      const hit = pressedBackdrop && event.target === dialog;
      pressedBackdrop = false;
      if (hit) finish(false);
    };

    dialog.replaceChildren();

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

    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('click', onBackdropClick);
    dialog.append(form);
    if (dialog.open) dialog.close();
    dialog.showModal();
    confirm.focus();
  });
}
