/**
 * 自动填简历 - Page World Script
 * 运行在页面 JS 上下文中，可访问 Vue 组件实例（__vue__）
 * 通过 window.postMessage 与 content script 通信
 */

'use strict';

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (!event.data || event.data.type !== 'QZFZ_FILL_DATE') return;

  const { inputIndex, dateStr, callbackId } = event.data;

  try {
    const inputs = document.querySelectorAll(
      'input[placeholder="选择日期"], input[placeholder="请选择获奖时间"]'
    );
    const el = inputs[inputIndex];
    if (!el) {
      respond(callbackId, { error: 'NO_INPUT' });
      return;
    }

    const dateEditor = el.closest('.el-date-editor');
    if (!dateEditor) {
      respond(callbackId, { error: 'NO_EDITOR' });
      return;
    }

    const picker = findDatePicker(dateEditor);
    if (!picker) {
      respond(callbackId, { error: 'NO_PICKER' });
      return;
    }

    let ds = dateStr
      .replace(/年/g, '-').replace(/月/g, '').replace(/\./g, '-').replace(/日/g, '')
      .trim();
    const parts = ds.split('-').map(Number);
    const year = parts[0];
    const month = (parts[1] || 1) - 1;
    const day = parts[2] || 1;

    if (!year || year < 1900) {
      respond(callbackId, { error: 'BAD_DATE' });
      return;
    }

    picker.$emit('input', new Date(year, month, day));
    picker.userInput = null;
    picker.pickerVisible = false;

    respond(callbackId, { value: el.value || 'SET' });
  } catch (err) {
    respond(callbackId, { error: err.message });
  }
});

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  if (!event.data || event.data.type !== 'QZFZ_FILL_SELECT') return;

  const { inputIndex, optionText, callbackId } = event.data;

  try {
    const selects = document.querySelectorAll('.el-select');
    const selectEl = selects[inputIndex];
    if (!selectEl) {
      respond(callbackId, { error: 'NO_SELECT' });
      return;
    }

    const vue = selectEl.__vue__;
    if (!vue) {
      respond(callbackId, { error: 'NO_VUE' });
      return;
    }

    const options = vue.options || vue.cachedOptions || [];
    const lowerText = optionText.toLowerCase();
    let matched = null;

    for (const opt of options) {
      const label = (opt.label || opt.currentLabel || '').toLowerCase();
      const val = String(opt.value || '').toLowerCase();
      if (label === lowerText || label.includes(lowerText) || lowerText.includes(label)) {
        matched = opt;
        break;
      }
    }

    if (matched) {
      vue.$emit('input', matched.value);
      vue.$emit('change', matched.value);
      respond(callbackId, { value: matched.label || matched.currentLabel || matched.value });
    } else {
      respond(callbackId, { error: 'NO_MATCH', optionCount: options.length });
    }
  } catch (err) {
    respond(callbackId, { error: err.message });
  }
});

function findDatePicker(dateEditor) {
  const elInput = dateEditor.__vue__;
  if (!elInput) return null;

  let comp = elInput;
  for (let i = 0; i < 6 && comp; i++) {
    if (comp.$options?.name === 'ElDatePicker' || typeof comp.showPicker === 'function') {
      return comp;
    }
    comp = comp.$parent;
  }
  return null;
}

function respond(callbackId, data) {
  window.postMessage({ type: callbackId, result: data }, '*');
}
