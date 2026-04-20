/**
 * 自动填简历 - Content Script
 * 核心功能：检测表单字段、渲染悬浮按钮/面板、AI 自动填写
 */

'use strict';

// ============ Page World 桥接 ============
// Content script 在 isolated world，无法访问 __vue__ 等页面 JS 属性
// 通过 postMessage 与 pageworld.js（MAIN world）通信
function callPageWorld(msgType, data) {
  return new Promise((resolve) => {
    const callbackId = 'qzfz_cb_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    const handler = (event) => {
      if (event.data?.type === callbackId) {
        window.removeEventListener('message', handler);
        resolve(event.data.result);
      }
    };
    window.addEventListener('message', handler);
    window.postMessage({ type: msgType, callbackId, ...data }, '*');
    setTimeout(() => {
      window.removeEventListener('message', handler);
      resolve({ error: 'timeout' });
    }, 3000);
  });
}

function fillElDatePickerViaPageWorld(inputIndex, dateStr) {
  return callPageWorld('QZFZ_FILL_DATE', { inputIndex, dateStr });
}

// ============ 全局状态 ============
let gState = {
  resume: null,
  settings: {},
  smartMemory: {},
  floatMode: 'smart',
  isPanelOpen: false,
  isFilling: false,
  fillSnapshot: null,
  hasPreprocessed: false,
  panelShadow: null,
};

const MAX_FILE_SIZE = 5 * 1024 * 1024;

// ============ 拖拽状态（隔离，避免冲突） ============
let btnDragState = { active: false, moved: false, offset: { x: 0, y: 0 } };
let panelDragState = { active: false, startX: 0, startY: 0 };
let panelResizeState = null;

// ============ 工具函数 ============
function $(sel, ctx = document) { return ctx.querySelector(sel); }
function $$(sel, ctx = document) { return [...ctx.querySelectorAll(sel)]; }
function panelQ(id) { return gState.panelShadow?.querySelector('#' + id) || null; }

function toast(msg, type = 'info') {
  const id = 'qzfz-toast';
  $('#' + id)?.remove();
  const el = document.createElement('div');
  el.id = id;
  el.className = `qzfz-toast qzfz-toast-${type}`;
  el.textContent = msg;
  el.addEventListener('click', () => el.remove());
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

function debounce(fn, ms = 300) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============ 存储交互 ============
async function getStorageData() {
  return new Promise(resolve => {
    chrome.storage.local.get(['resumes', 'currentResumeId', 'settings', 'smartMemory'], result => {
      const resumes = result.resumes || {};
      const currentId = result.currentResumeId;
      resolve({
        resumes,
        currentResumeId: currentId,
        resume: currentId && resumes[currentId] ? resumes[currentId] : null,
        settings: result.settings || {},
        smartMemory: result.smartMemory || {},
      });
    });
  });
}

// ============ AI 调用（经过 background 代理） ============
async function callAI(messages, opts = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        type: 'AI_REQUEST',
        payload: { messages, temperature: opts.temperature, max_tokens: opts.max_tokens, model: opts.model },
      },
      resp => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else if (resp && resp.error) {
          reject(new Error(resp.error));
        } else if (resp && resp.content) {
          resolve(resp.content);
        } else {
          reject(new Error('AI 请求无响应'));
        }
      }
    );
  });
}

// ============ 文件解析 ============
async function parseFileContent(file) {
  const name = file.name.toLowerCase();

  if (name.endsWith('.txt') || name.endsWith('.md')) {
    return await file.text();
  }

  if (name.endsWith('.pdf')) {
    return await parsePDFFile(file);
  }

  if (name.endsWith('.docx') || name.endsWith('.doc')) {
    return await parseDOCXFile(file);
  }

  return await file.text();
}

async function parsePDFFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const textParts = [];
  let currentStr = '';

  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 0x28) {
      currentStr = '';
      let depth = 1;
      i++;
      while (i < bytes.length && depth > 0) {
        if (bytes[i] === 0x28 && bytes[i - 1] !== 0x5C) depth++;
        else if (bytes[i] === 0x29 && bytes[i - 1] !== 0x5C) depth--;
        if (depth > 0) {
          currentStr += String.fromCharCode(bytes[i]);
        }
        i++;
      }
      if (currentStr.trim()) {
        textParts.push(currentStr);
      }
    }
  }

  if (textParts.length > 0) {
    return textParts.join(' ');
  }

  let textContent = '';
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const rawText = decoder.decode(arrayBuffer);
  const streamMatches = rawText.match(/stream\s*\n([\s\S]*?)endstream/g);
  if (streamMatches) {
    for (const match of streamMatches) {
      const inner = match.replace(/^stream\s*\n/, '').replace(/endstream$/, '');
      const tjMatches = inner.match(/\(([^)]*)\)/g);
      if (tjMatches) {
        for (const tj of tjMatches) {
          const clean = tj.slice(1, -1).trim();
          if (clean && !/^[\x00-\x1F]+$/.test(clean)) {
            textContent += clean + ' ';
          }
        }
      }
    }
  }

  if (textContent.trim()) {
    return textContent.trim();
  }

  throw new Error('PDF 解析失败：无法提取文本。建议将简历内容复制为纯文本后粘贴上传');
}

async function parseDOCXFile(file) {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);

  const PK_SIGNATURE = [0x50, 0x4B, 0x03, 0x04];
  if (bytes[0] !== PK_SIGNATURE[0] || bytes[1] !== PK_SIGNATURE[1]) {
    throw new Error('不支持旧版 .doc 格式，请将文件另存为 .docx 或复制文本粘贴');
  }

  const entries = [];
  let offset = 0;
  while (offset < bytes.length - 4) {
    if (bytes[offset] === 0x50 && bytes[offset + 1] === 0x4B &&
        bytes[offset + 2] === 0x03 && bytes[offset + 3] === 0x04) {
      const nameLen = bytes[offset + 26] | (bytes[offset + 27] << 8);
      const extraLen = bytes[offset + 28] | (bytes[offset + 29] << 8);
      const compSize = bytes[offset + 18] | (bytes[offset + 19] << 8) |
                       (bytes[offset + 20] << 16) | (bytes[offset + 21] << 24);
      const nameBytes = bytes.slice(offset + 30, offset + 30 + nameLen);
      const fileName = new TextDecoder().decode(nameBytes);
      const dataStart = offset + 30 + nameLen + extraLen;
      entries.push({
        name: fileName,
        data: bytes.slice(dataStart, dataStart + compSize),
        compressed: bytes[offset + 8] !== 0,
      });
      offset = dataStart + compSize;
    } else {
      offset++;
    }
  }

  const docEntry = entries.find(e => e.name === 'word/document.xml' && !e.compressed);
  if (!docEntry) {
    throw new Error('DOCX 解析失败：建议将简历内容复制为纯文本后粘贴上传');
  }

  const xmlText = new TextDecoder('utf-8').decode(docEntry.data);
  const textContent = xmlText
    .replace(/<w:p[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!textContent) {
    throw new Error('DOCX 中未找到文本内容，建议复制文本后粘贴上传');
  }

  return textContent;
}

// ============ 表单字段检测 ============
const FIELD_PATTERNS = {
  name:             ['姓名', 'name', '真实姓名', 'your name', 'full name', 'fullname'],
  phone:            ['手机', '电话', 'phone', 'mobile', 'tel', 'telephone', '联系方式', '手機'],
  email:            ['邮箱', '邮件', 'email', 'e-mail', 'mail', '电子邮件', '信箱'],
  gender:           ['性别', 'gender', 'sex', 'male', 'female'],
  birthDate:        ['出生', '生日', 'birth', 'birthday', 'birthdate', '出生日期', '出生年月', '出生年月日'],
  idCard:           ['身份证', '证件号', 'idcard', 'id number', '证件号码', '身份证号'],
  education:        ['学历', '学位', 'education', 'degree', 'highest degree'],
  school:           ['学校', '毕业院校', 'university', 'college', 'school', 'academy'],
  major:            ['专业', 'major', 'discipline', 'field of study'],
  gradYear:         ['毕业', '毕业年份', 'graduation', 'graduation year', 'class of'],
  workYears:        ['工作年限', '工作经历', 'work experience', 'years of work', 'working years'],
  company:          ['公司', '工作单位', 'company', 'employer', 'organization'],
  position:         ['职位', '岗位', 'position', 'job title', 'title', 'role', 'post'],
  salary:           ['薪资', '工资', 'salary', 'compensation', 'expected salary', '期望薪资'],
  city:             ['城市', '所在城市', 'city', 'location', '工作地点', '期望工作地点'],
  politicalStatus:  ['政治面貌', '党员', '党派', 'party', 'political status'],
  maritalStatus:    ['婚姻', 'married', 'marital', 'marriage'],
  ethnicity:        ['民族', 'ethnicity', 'nation'],
  nativePlace:      ['籍贯', 'native', 'hometown', 'birthplace'],
  height:           ['身高', 'height', 'tall'],
  weight:           ['体重', 'weight'],
  healthStatus:     ['健康', 'health'],
  emergencyContact: ['紧急联系人', 'emergency contact', 'emergency person'],
};

function detectFieldType(input) {
  const wrapper = input.closest('[data-form-field-i18n-name]');
  if (wrapper) {
    const i18nName = wrapper.getAttribute('data-form-field-i18n-name') || '';
    const matched = matchFieldPattern(i18nName);
    if (matched) return matched;
  }

  const fieldId = input.getAttribute('data-form-field-id') ||
                  (wrapper && wrapper.getAttribute('data-form-field-id')) || '';
  if (fieldId) {
    const matched = matchFieldPattern(fieldId);
    if (matched) return matched;
  }

  const label = findLabelFor(input);
  const placeholder = (input.placeholder || '').toLowerCase();
  const name = (input.name || '').toLowerCase();
  const elId = (input.id || '').toLowerCase();
  const ariaLabel = (input.getAttribute('aria-label') || '').toLowerCase();

  const combined = [label, placeholder, name, elId, ariaLabel].join(' ');
  return matchFieldPattern(combined);
}

function matchFieldPattern(text) {
  const lower = text.toLowerCase();
  for (const [type, patterns] of Object.entries(FIELD_PATTERNS)) {
    for (const pat of patterns) {
      if (lower.includes(pat.toLowerCase())) return type;
    }
  }
  return null;
}

function findLabelFor(input) {
  if (input.id) {
    const label = document.querySelector(`label[for="${CSS.escape(input.id)}"]`);
    if (label) return label.textContent.trim();
  }
  let el = input.parentElement;
  while (el) {
    if (el.tagName === 'LABEL') return el.textContent.trim();
    el = el.parentElement;
  }
  if (input.getAttribute('aria-labelledby')) {
    const ref = document.getElementById(input.getAttribute('aria-labelledby'));
    if (ref) return ref.textContent.trim();
  }

  const labelSelectors = '.subtitle, .send_name, .el-form-item__label, div.label, [class*="form-label"], [class*="item-label"]:not([class*="nolabel"]), label';
  let parent = input.parentElement;
  for (let depth = 0; depth < 10 && parent; depth++) {
    const labelEl = parent.querySelector(labelSelectors);
    if (labelEl && !labelEl.contains(input)) {
      const text = labelEl.textContent.trim()
        .replace(/[*＊]\s*$/,'').replace(/^\s*[*＊]/,'')
        .replace(/\s*\(.*?\)\s*$/,'').replace(/\s*①.*$/,'')
        .trim();
      if (text && text.length > 0 && text.length < 40) return text;
    }
    parent = parent.parentElement;
  }

  const wrapper = input.closest('[data-form-field-i18n-name]');
  if (wrapper) {
    return wrapper.getAttribute('data-form-field-i18n-name') || '';
  }
  return '';
}

function findFormInputs() {
  const allInputs = [];

  $$('[data-form-field-i18n-name]').forEach(wrapper => {
    const inputs = wrapper.querySelectorAll(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="file"])'
    );
    inputs.forEach(inp => {
      if (!allInputs.includes(inp)) allInputs.push(inp);
    });
    if (wrapper.tagName === 'INPUT' && !allInputs.includes(wrapper)) {
      allInputs.push(wrapper);
    }
  });

  const standardSelectors = [
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="file"])',
    'textarea:not([disabled]):not([readonly])',
    'select:not([disabled])',
  ].join(',');

  $$(standardSelectors).forEach(el => {
    if (el.closest('.ud__select__selector')) return;
    if (el.type === 'checkbox') return;
    if (el.closest('[data-form-field-i18n-name]') && allInputs.includes(el)) return;
    if (!allInputs.includes(el)) allInputs.push(el);
  });

  return allInputs.filter(el => {
    if (el.disabled || el.readOnly) return false;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (style?.display === 'none' || style?.visibility === 'hidden') return false;
    const type = el.type?.toLowerCase();
    if (['password', 'date'].includes(type)) return true;
    if (type === 'search') return false;
    return true;
  });
}

// ============ 拖拽悬浮按钮（隔离状态） ============
function makeDraggable(el) {
  el.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    btnDragState.active = true;
    btnDragState.moved = false;
    el.classList.add('dragging');
    const rect = el.getBoundingClientRect();
    btnDragState.offset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    e.preventDefault();
  });
  document.addEventListener('mousemove', e => {
    if (!btnDragState.active) return;
    btnDragState.moved = true;
    el.style.right = 'auto';
    el.style.left = (e.clientX - btnDragState.offset.x) + 'px';
    el.style.top = (e.clientY - btnDragState.offset.y) + 'px';
    el.style.bottom = 'auto';
  });
  document.addEventListener('mouseup', () => {
    if (btnDragState.active) {
      btnDragState.active = false;
      el.classList.remove('dragging');
    }
  });
}

// ============ 面板拖拽（通过 header，隔离状态） ============
function makePanelDraggable(panel) {
  const header = (panel.shadowRoot || panel).querySelector('.qzfz-panel-header, .hdr');
  if (!header) return;

  header.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    if (e.target.closest('button')) return;
    const rect = panel.getBoundingClientRect();
    panel.style.left = rect.left + 'px';
    panel.style.top = rect.top + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    panelDragState = { active: true, startX: e.clientX, startY: e.clientY };
    e.preventDefault();
  });

  document.addEventListener('mousemove', e => {
    if (!panelDragState.active) return;
    const dx = e.clientX - panelDragState.startX;
    const dy = e.clientY - panelDragState.startY;
    const rect = panel.getBoundingClientRect();
    panel.style.left = (rect.left + dx) + 'px';
    panel.style.top = (rect.top + dy) + 'px';
    panelDragState.startX = e.clientX;
    panelDragState.startY = e.clientY;
  });

  document.addEventListener('mouseup', () => {
    panelDragState.active = false;
  });
}

// ============ 面板调整大小（隔离状态） ============
function makePanelResizable(panel) {
  const handle = (panel.shadowRoot || panel).querySelector('.qzfz-resize-handle, .rz');
  if (!handle) return;

  handle.addEventListener('mousedown', e => {
    if (e.button !== 0) return;
    panelResizeState = {
      startX: e.clientX,
      startY: e.clientY,
      origW: panel.offsetWidth,
      origH: panel.offsetHeight,
    };
    panel.classList.add('resizing');
    e.preventDefault();
    e.stopPropagation();
  });

  document.addEventListener('mousemove', e => {
    if (!panelResizeState) return;
    const dx = e.clientX - panelResizeState.startX;
    const dy = e.clientY - panelResizeState.startY;
    const newW = Math.max(280, panelResizeState.origW + dx);
    const newH = Math.max(200, panelResizeState.origH + dy);
    panel.style.width = newW + 'px';
    panel.style.height = newH + 'px';
  });

  document.addEventListener('mouseup', () => {
    if (panelResizeState) {
      panelResizeState = null;
      panel.classList.remove('resizing');
    }
  });
}

// ============ 渲染悬浮按钮 ============
function renderFloatButton() {
  if ($('#qzfz-float-btn')) return;
  const btn = document.createElement('button');
  btn.id = 'qzfz-float-btn';
  btn.innerHTML = '&#x1F4BC;';
  btn.title = '自动填简历 - 点击打开面板';
  document.body.appendChild(btn);
  makeDraggable(btn);
  btn.addEventListener('click', () => {
    if (btnDragState.moved) return;
    togglePanel();
  });
}

// ============ 渲染主面板 ============
function renderPanel() {
  if ($('#qzfz-panel')) return;
  const panel = document.createElement('div');
  panel.id = 'qzfz-panel';
  const shadow = panel.attachShadow({ mode: 'open' });
  gState.panelShadow = shadow;
  shadow.innerHTML = '<style>:host{all:initial}*{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif}.root{display:flex;flex-direction:column;height:100%;color:#1e293b;font-size:13px;line-height:1.5;border-radius:16px;overflow:hidden;background:#fff}.hdr{display:flex;align-items:center;justify-content:space-between;padding:14px 16px;background:linear-gradient(135deg,#6366f1,#8b5cf6);flex-shrink:0;cursor:move}.hdr h3{color:#fff;font-size:15px;font-weight:600}.x{background:none;border:none;color:rgba(255,255,255,.85);font-size:18px;cursor:pointer;width:28px;height:28px;display:flex;align-items:center;justify-content:center;border-radius:50%}.x:hover{background:rgba(255,255,255,.15);color:#fff}.prog{display:none;padding:8px 14px;background:#eef2ff;border-bottom:1px solid #c7d2fe;font-size:12px;color:#4338ca;align-items:center;gap:8px}.prog.visible{display:flex}.sp{width:14px;height:14px;border:2px solid #c7d2fe;border-top-color:#6366f1;border-radius:50%;animation:spin .6s linear infinite;flex-shrink:0}@keyframes spin{to{transform:rotate(360deg)}}.bd{padding:14px;overflow-y:auto;flex:1;min-height:0;background:#fff}.f{margin-bottom:14px}.fl{display:block;font-size:11px;font-weight:600;color:#475569;margin-bottom:5px;text-transform:uppercase;letter-spacing:.3px}.fh{color:#94a3b8;font-weight:400;text-transform:none;letter-spacing:0}.sr{display:flex;gap:6px;align-items:center}.sr select{flex:1}select,input[type=text],textarea{width:100%;padding:8px 10px;border:1px solid #e2e8f0;border-radius:8px;font-size:13px;color:#1e293b;background:#f8fafc;outline:none;transition:border-color .15s}select:focus,input[type=text]:focus,textarea:focus{border-color:#818cf8;box-shadow:0 0 0 2px rgba(129,140,248,.12)}textarea{min-height:120px;resize:vertical;line-height:1.5}input[type=file]{font-size:12px;color:#64748b;padding:4px 0;width:100%}input[type=checkbox]{width:15px;height:15px;accent-color:#6366f1}.db{width:34px;height:34px;border:1px solid #e2e8f0;border-radius:8px;background:#fff;color:#94a3b8;font-size:14px;cursor:pointer;display:flex;align-items:center;justify-content:center;flex-shrink:0}.db:hover{background:#fef2f2;border-color:#fca5a5;color:#ef4444}.db:disabled{opacity:.3;cursor:default}.cr{display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;color:#475569}.br{display:flex;gap:8px;margin-top:2px}.ft{padding:10px 14px;border-top:1px solid #f1f5f9;display:flex;gap:8px;flex-shrink:0;background:#fafbfc}.b{padding:8px 14px;border-radius:8px;font-size:13px;font-weight:500;cursor:pointer;border:none;display:inline-flex;align-items:center;justify-content:center;gap:4px;transition:all .15s}.b:disabled{opacity:.4;cursor:default}.bg{background:#f1f5f9;color:#64748b;border:1px solid #e2e8f0}.bg:hover:not(:disabled){background:#e2e8f0}.bp{background:linear-gradient(135deg,#6366f1,#8b5cf6);color:#fff;flex:1;font-size:14px;font-weight:600;padding:10px 16px;box-shadow:0 2px 8px rgba(99,102,241,.25)}.bp:hover:not(:disabled){box-shadow:0 4px 16px rgba(99,102,241,.4);transform:translateY(-1px)}.rz{position:absolute;right:0;bottom:0;width:16px;height:16px;cursor:se-resize}.rz::after{content:"";position:absolute;right:4px;bottom:4px;width:6px;height:6px;border-right:2px solid #cbd5e1;border-bottom:2px solid #cbd5e1}</style><div class="root"><div class="hdr"><h3>\u{1F4CB} \u81EA\u52A8\u586B\u7B80\u5386</h3><button class="x" id="close-btn">\u2715</button></div><div class="prog" id="progress"><span class="sp"></span><span id="progress-text">\u6B63\u5728\u8BC6\u522B\u8868\u5355\u2026</span></div><div class="bd"><div class="f"><label class="fl">\u5F53\u524D\u7B80\u5386</label><div class="sr"><select id="resume-select"><option value="">-- \u4E0A\u4F20\u7B80\u5386 --</option></select><button class="db" id="delete-btn" disabled>\u2715</button></div></div><div class="f"><label class="fl">\u4E0A\u4F20\u6587\u4EF6 <span class="fh">PDF / DOCX / TXT \u22645MB</span></label><input type="file" id="file-upload" accept=".pdf,.docx,.doc,.txt,.md"></div><div class="f"><label class="fl">\u7B80\u5386\u5185\u5BB9 <span class="fh">\u53EF\u7F16\u8F91</span></label><textarea id="resume-preview" rows="5" placeholder="\u7C98\u8D34\u6216\u4E0A\u4F20\u7B80\u5386\u2026"></textarea></div><div class="br"><button class="b bg" id="save-btn">\u4FDD\u5B58</button></div><div class="f" style="margin-top:10px"><label class="fl">\u4E13\u5C97\u7F8E\u5316 <span class="fh">\u53EF\u9009</span></label><input type="text" id="company" placeholder="\u76EE\u6807\u516C\u53F8"><input type="text" id="job-title" placeholder="\u76EE\u6807\u804C\u4F4D" style="margin-top:6px"><div class="cr"><input type="checkbox" id="beautify"><label for="beautify">AI \u7F8E\u5316</label></div></div></div><div class="ft"><button class="b bg" id="undo-btn" disabled>\u21A9 \u64A4\u9500</button><button class="b bp" id="start-btn" disabled>\u25B6 \u4E00\u952E\u586B\u5199</button></div><div class="rz" id="resize-handle"></div></div>';
  document.body.appendChild(panel);
  makePanelDraggable(panel);
  makePanelResizable(panel);
  panelQ('close-btn').addEventListener('click', togglePanel);
  panelQ('start-btn').addEventListener('click', startAutoFill);
  panelQ('save-btn').addEventListener('click', panelSaveResume);
  panelQ('undo-btn').addEventListener('click', undoFill);
  panelQ('delete-btn').addEventListener('click', panelDeleteResume);
  panelQ('file-upload').addEventListener('change', panelUploadFile);
  panelQ('resume-preview').addEventListener('input', () => { if (gState.resume) gState.resume._dirty = true; });
  panelQ('resume-select').addEventListener('change', async (e) => {
    const resumeId = e.target.value;
    if (!resumeId) return;
    const data = await getStorageData();
    if (data.resumes[resumeId]) {
      gState.resume = data.resumes[resumeId];
      gState.resume._dirty = false;
      const preview = panelQ('resume-preview');
      if (preview) preview.value = data.resumes[resumeId].content || '';
      await chrome.storage.local.set({ currentResumeId: resumeId });
      updateDeleteButtonState();
    }
  });
}

// ============ 面板功能函数 ============
async function panelUploadFile(e) {
  const file = e.target.files[0];
  if (!file) return;

  if (file.size > MAX_FILE_SIZE) {
    toast(`文件过大（${(file.size / 1024 / 1024).toFixed(1)}MB），最大支持 5MB`, 'error');
    return;
  }

  try {
    showProgress('正在解析文件…');
    const text = await parseFileContent(file);
    hideProgress();

    if (!text || text.trim().length < 10) {
      toast('文件内容为空或过短，请检查文件', 'error');
      return;
    }

    const resumeId = 'resume_' + Date.now();
    const result = await chrome.storage.local.get('resumes');
    const resumes = result.resumes || {};
    resumes[resumeId] = { name: file.name, content: text, createdAt: new Date().toISOString() };
    await chrome.storage.local.set({ resumes, currentResumeId: resumeId });
    gState.resume = resumes[resumeId];
    await refreshPanelResumes();
    const preview = panelQ('resume-preview');
    if (preview) preview.value = text;
    toast('简历上传成功', 'success');
  } catch (err) {
    hideProgress();
    toast('上传失败: ' + err.message, 'error');
  }
}

async function panelSaveResume() {
  let resumeId = panelQ('resume-select')?.value;
  const content = panelQ('resume-preview')?.value?.trim();
  if (!content) { toast('简历内容为空', 'error'); return; }

  const result = await chrome.storage.local.get('resumes');
  const resumes = result.resumes || {};

  if (!resumeId) {
    resumeId = 'resume_' + Date.now();
    resumes[resumeId] = { name: '手动编辑简历_' + new Date().toLocaleDateString('zh-CN'), createdAt: new Date().toISOString() };
  }
  resumes[resumeId].content = content;
  resumes[resumeId]._dirty = false;
  await chrome.storage.local.set({ resumes, currentResumeId: resumeId });
  gState.resume = resumes[resumeId];
  await refreshPanelResumes();
  toast('简历已保存', 'success');
}

async function panelDeleteResume() {
  const resumeId = panelQ('resume-select')?.value;
  if (!resumeId) return;
  if (!confirm('确定删除当前简历？')) return;

  await new Promise(resolve => {
    chrome.runtime.sendMessage({ type: 'DELETE_RESUME', resumeId }, resolve);
  });

  const data = await getStorageData();
  gState.resume = data.resume;
  await refreshPanelResumes();
  const preview = panelQ('resume-preview');
  if (preview) preview.value = gState.resume?.content || '';
  toast('简历已删除', 'success');
}

function updateDeleteButtonState() {
  const deleteBtn = panelQ('delete-btn');
  const select = panelQ('resume-select');
  if (deleteBtn && select) {
    deleteBtn.disabled = !select.value;
  }
}



async function refreshPanelResumes() {
  const data = await getStorageData();
  const resumes = data.resumes || {};
  const keys = Object.keys(resumes);
  const select = panelQ('resume-select');
  const preview = panelQ('resume-preview');
  const startBtn = panelQ('start-btn');

  if (select) {
    select.innerHTML = '';
    if (keys.length === 0) {
      select.innerHTML = '<option value="">-- 请先上传简历 --</option>';
    } else {
      keys.forEach(k => {
        const opt = document.createElement('option');
        opt.value = k;
        opt.textContent = resumes[k].name || k;
        select.appendChild(opt);
      });
      const targetId = data.currentResumeId && resumes[data.currentResumeId]
        ? data.currentResumeId
        : keys[keys.length - 1];
      select.value = targetId;
      if (!gState.resume && resumes[targetId]) {
        gState.resume = resumes[targetId];
      }
    }
  }
  if (preview && gState.resume) preview.value = gState.resume.content || '';
  if (startBtn) startBtn.disabled = keys.length === 0;
  updateDeleteButtonState();
}

function togglePanel() {
  const panel = $('#qzfz-panel');
  if (!panel) return;
  gState.isPanelOpen = !gState.isPanelOpen;
  panel.classList.toggle('visible', gState.isPanelOpen);
}

function showProgress(text) {
  const el = panelQ('progress');
  const txt = panelQ('progress-text');
  if (el && txt) { el.classList.add('visible'); txt.textContent = text; }
}

function hideProgress() {
  const el = panelQ('progress');
  if (el) el.classList.remove('visible');
}

async function loadResumeToPanel() {
  const data = await getStorageData();
  gState.resume = data.resume;
  gState.smartMemory = data.smartMemory || {};
  gState.settings = data.settings || {};
  gState.floatMode = gState.settings.floatMode || 'smart';

  renderFloatButton();
  renderPanel();
  updateFloatButtonVisibility();
  await refreshPanelResumes();
}

function updateFloatButtonVisibility() {
  const btn = $('#qzfz-float-btn');
  if (!btn) return;
  if (gState.floatMode === 'hidden') {
    btn.style.display = 'none';
  } else if (gState.floatMode === 'always') {
    btn.style.display = '';
  } else {
    btn.style.display = '';
  }
}

// ============ 专岗美化简历 ============
async function beautifyResume(resumeText, company, jobTitle) {
  const systemPrompt = `你是一个简历美化助手。根据用户提供的简历内容和目标公司/职位，针对性地优化简历措辞，使简历更贴合目标岗位要求。
要求：
1. 保留真实信息，只优化表达方式和措辞
2. 突出与目标岗位相关的经历和技能
3. 使用更有力的动词和量化数据
4. 输出格式与输入格式保持一致（markdown 或纯文本）
5. 不要虚构任何信息`;
  const userPrompt = `目标公司：${company}\n目标职位：${jobTitle}\n\n我的简历：\n${resumeText}`;

  return callAI([
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ], { temperature: 0.75 });
}

// ============ 安全的展开/添加按钮检测 ============
const DANGEROUS_BUTTON_PATTERNS = /提交|submit|删除|delete|remove|取消|cancel|退出|logout|注销|登出|确认提交|下一步|next/i;
const SAFE_EXPAND_PATTERNS = /展开|显示更多|show\s*more|expand|collapse/i;
const SAFE_ADD_PATTERNS = /^(添加|新增|增加)\s*(工作|教育|项目|实习|校园|经历|经验|技能|证书|语言|培训)/i;

function expandCollapsedSections() {
  if (gState.hasPreprocessed) return 0;
  const toggles = [];

  $$('[class*="collapse"], [class*="expand"], [class*="toggle"]').forEach(el => {
    const text = (el.textContent || '').trim();
    if (SAFE_EXPAND_PATTERNS.test(text) && !DANGEROUS_BUTTON_PATTERNS.test(text) && !el.disabled) {
      toggles.push(el);
    }
  });

  $$('[data-form-field-i18n-name]').forEach(wrapper => {
    const parent = wrapper.closest('[class*="collapse"], [style*="display: none"]');
    if (parent) {
      const toggleBtn = parent.querySelector('button, [role="button"]');
      if (toggleBtn && !toggles.includes(toggleBtn) && !DANGEROUS_BUTTON_PATTERNS.test(toggleBtn.textContent || '')) {
        toggles.push(toggleBtn);
      }
    }
  });

  toggles.forEach(btn => {
    try { btn.click(); } catch {}
  });
  return toggles.length;
}

function clickSafeAddButtons() {
  return 0;
}

function getAddButtonMap() {
  const map = {};
  $$('button, [role="button"]').forEach(el => {
    if (el.disabled) return;
    const text = (el.textContent || '').trim();
    const match = text.match(/^[+＋]?\s*(添加|新增|增加)\s*(.+)/);
    if (match && !DANGEROUS_BUTTON_PATTERNS.test(text)) {
      const entryType = match[2].replace(/经历|信息|链接/g, '').trim();
      map[text] = { button: el, entryType, fullText: text };
    }
  });
  return map;
}

function countCurrentEntries(sectionKeyword) {
  const regex = new RegExp(sectionKeyword + '[-–]\\d+', 'g');
  return (document.body.innerText.match(regex) || []).length;
}

async function addEntries(buttonText, count) {
  if (count <= 0) return;
  const btns = $$('button');
  let targetBtn = null;
  for (const b of btns) {
    if (b.textContent.trim() === buttonText && !b.disabled) {
      targetBtn = b;
      break;
    }
  }
  if (!targetBtn) return;
  for (let i = 0; i < count; i++) {
    targetBtn.click();
    await sleep(400);
  }
}

function collectCustomDropdowns() {
  const dropdowns = [];

  $$('.ud__select__selector').forEach(trigger => {
    const wrapper = trigger.closest('.ud__select');
    if (!wrapper) return;
    const input = trigger.querySelector('input');
    if (!input) return;
    const placeholder = input.placeholder || '';
    const label = findLabelFor(input) || placeholder;
    dropdowns.push({ name: label, trigger, wrapper, type: 'ud-select' });
  });

  $$('[class*="select"][class*="trigger"], [class*="dropdown"][class*="trigger"], [data-toggle="dropdown"]').forEach(el => {
    if (el.closest('.ud__select')) return;
    const input = el.querySelector('input');
    if (input) {
      dropdowns.push({ name: input.placeholder || findLabelFor(input) || '', trigger: el, wrapper: el, type: 'custom-dropdown' });
    }
  });

  return dropdowns;
}

async function preprocessBeforeFill() {
  showProgress('正在展开折叠区域…');
  const expandCount = expandCollapsedSections();
  await sleep(300);

  showProgress('正在展开多条目表单…');
  const addCount = clickSafeAddButtons();
  await sleep(300);

  showProgress('正在识别下拉选项…');
  const dropdowns = collectCustomDropdowns();
  await sleep(200);

  gState.hasPreprocessed = true;
  return { expandCount, addCount, dropdownCount: dropdowns.length };
}

// ============ 收集页面表单描述 ============
function collectFormDescription() {
  const fields = [];

  $$('[data-form-field-i18n-name]').forEach(wrapper => {
    const i18nName = wrapper.getAttribute('data-form-field-i18n-name') || '';
    const fieldId = wrapper.getAttribute('data-form-field-id') || '';
    const input = wrapper.querySelector(
      'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="file"])'
    ) || wrapper.querySelector('textarea') || wrapper.querySelector('select');

    if (input && !input.closest('.ud__select__selector')) {
      const tag = input.tagName.toUpperCase();
      const type = (input.type || '').toLowerCase();
      const placeholder = input.placeholder || '';
      const label = findLabelFor(input) || i18nName;
      const selector = buildSelector(input, wrapper);
      const fieldName = label || fieldId || i18nName || placeholder;
      fields.push({ name: fieldName, i18nName, fieldId, selector, tag, type, placeholder, element: input });
    }
  });

  const standardSelectors = [
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="reset"]):not([type="file"])',
    'textarea:not([disabled]):not([readonly])',
    'select:not([disabled])',
  ].join(',');

  const seenRadios = new Set();
  const seenCheckboxes = new Set();
  const seenElements = new Set(fields.map(f => f.element));

  $$(standardSelectors).forEach(el => {
    if (seenElements.has(el)) return;
    if (el.closest('.ud__select__selector')) return;
    if (el.disabled || el.readOnly) return;
    const style = el.ownerDocument.defaultView?.getComputedStyle(el);
    if (style?.display === 'none' || style?.visibility === 'hidden') return;
    if (el.type === 'search') return;
    if (el.closest('[data-form-field-i18n-name]')) return;

    const type = (el.type || '').toLowerCase();

    if (type === 'radio') {
      if (style?.opacity === '0') return;
      const groupKey = el.name || el.closest('.info_box, .el-radio-group, [class*="radio"]')?.className || 'radio_' + fields.length;
      if (seenRadios.has(groupKey)) return;
      seenRadios.add(groupKey);
      const label = findLabelFor(el) || '';
      const placeholder = el.placeholder || '';
      const radioContainer = el.closest('.info_box, .el-radio-group, [class*="radio-group"]');
      const radioGroup = radioContainer
        ? [...radioContainer.querySelectorAll('.el-radio, input[type="radio"]')]
        : [...document.querySelectorAll(`input[type="radio"][name="${el.name}"]`)];
      const fieldName = label || el.name || el.id || '性别';
      fields.push({ name: fieldName, i18nName: '', fieldId: '', selector: '', tag: 'INPUT', type: 'radio', placeholder, element: el, radioGroup });
      return;
    }

    if (type === 'checkbox') {
      const checkKey = el.name || 'cb_' + fields.length;
      if (seenCheckboxes.has(checkKey)) return;
      seenCheckboxes.add(checkKey);
    }

    const label = findLabelFor(el) || '';
    const placeholder = el.placeholder || '';
    const elName = el.name || '';
    const elId = el.id || '';
    const selector = buildSelector(el);
    const fieldName = label || elName || elId || placeholder;
    if (!fieldName) return;

    fields.push({ name: fieldName, i18nName: '', fieldId: '', selector, tag: el.tagName.toUpperCase(), type, placeholder, element: el });
  });

  return fields;
}

function buildSelector(el, wrapper) {
  if (wrapper?.getAttribute('data-form-field-id')) {
    return `[data-form-field-id="${wrapper.getAttribute('data-form-field-id')}"]`;
  }
  if (el.id) return `#${CSS.escape(el.id)}`;

  const parts = [];
  let cur = el;
  while (cur && cur !== document.body && parts.length < 5) {
    let selector = cur.tagName.toLowerCase();
    if (cur.id) {
      selector = `#${CSS.escape(cur.id)}`;
      parts.unshift(selector);
      break;
    }
    if (cur.className && typeof cur.className === 'string') {
      const cls = cur.className.trim().split(/\s+/)[0];
      if (cls) selector += `.${CSS.escape(cls)}`;
    }
    const siblings = cur.parentElement ? [...cur.parentElement.children].filter(e => e.tagName === cur.tagName) : [];
    if (siblings.length > 1) {
      const idx = siblings.indexOf(cur) + 1;
      selector += `:nth-child(${idx})`;
    }
    parts.unshift(selector);
    cur = cur.parentElement;
  }
  return parts.join(' > ');
}

function preprocessResume(text) {
  const sections = [];
  const lines = text.split('\n');
  let currentSection = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const dateMatch = trimmed.match(/^[\d]{4}[.年][\d]{1,2}[-–~][\d]{4}[.年][\d]{1,2}/);
    const isHeading = /^[【\[『]?(工作经历|项目经历|教育背景|校园经历|实习经历|个人技能)/.test(trimmed) ||
                      /^[A-Za-z0-9\u4e00-\u9fa5]{2,20}\s*(有限公司|集团|科技|企业)/.test(trimmed) ||
                      dateMatch;

    if (isHeading) {
      if (currentSection) sections.push(currentSection);
      currentSection = { heading: trimmed, content: '' };
    } else if (currentSection) {
      currentSection.content += trimmed + '\n';
    } else {
      currentSection = { heading: '基本信息', content: trimmed + '\n' };
    }
  }
  if (currentSection) sections.push(currentSection);

  return sections.map((s, i) => `--- 第${i + 1}段：${s.heading} ---\n${s.content.trim()}`).join('\n\n');
}

function parseAIFillResponse(raw) {
  const jsonMatch = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const jsonStr = jsonMatch ? jsonMatch[1] : raw;
  const cleaned = jsonStr.replace(/```\s*/g, '').replace(/^[\s\n]+|[\s\n]+$/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const braceMatch = cleaned.match(/\{[\s\S]*\}/);
    if (braceMatch) {
      try { return JSON.parse(braceMatch[0]); } catch {}
    }
    return null;
  }
}

// ============ 字段匹配（重写 normalizeFieldName） ============
function normalizeFieldName(name) {
  return name.toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeFieldMatchScore(aiFieldName, pageFieldName, pageField) {
  const aiLower = aiFieldName.toLowerCase();
  const pageLower = (pageFieldName || '').toLowerCase();
  const phLower = (pageField.placeholder || '').toLowerCase();

  if (pageLower === aiLower) return 100;
  if (phLower === aiLower) return 95;

  if (pageField.i18nName) {
    const i18nLower = pageField.i18nName.toLowerCase();
    if (i18nLower === aiLower) return 95;
    if (i18nLower.includes(aiLower) || aiLower.includes(i18nLower)) return 80;
  }

  if (pageLower.includes(aiLower) || aiLower.includes(pageLower)) {
    const lenRatio = Math.min(aiLower.length, pageLower.length) / Math.max(aiLower.length, pageLower.length);
    return 55 + lenRatio * 20;
  }

  if (phLower.includes(aiLower) || aiLower.includes(phLower)) {
    const lenRatio = Math.min(aiLower.length, phLower.length) / Math.max(aiLower.length, phLower.length);
    return 50 + lenRatio * 20;
  }

  const aiNorm = normalizeFieldName(aiFieldName);
  const pageNorm = normalizeFieldName(pageFieldName);
  if (aiNorm === pageNorm && aiNorm.length > 0) return 85;

  const phNorm = normalizeFieldName(pageField.placeholder || '');
  if (aiNorm === phNorm && aiNorm.length > 0) return 80;

  const allPageText = (pageLower + ' ' + phLower).trim();
  const aiWords = aiNorm.split(' ').filter(w => w.length > 0);
  const pageWords = normalizeFieldName(allPageText).split(' ').filter(w => w.length > 0);
  if (aiWords.length > 0 && pageWords.length > 0) {
    const matchWords = aiWords.filter(w => pageWords.some(pw => pw.includes(w) || w.includes(pw)));
    if (matchWords.length > 0) {
      return (matchWords.length / Math.max(aiWords.length, pageWords.length)) * 55;
    }
  }

  return 0;
}

function getFieldCurrentValue(field) {
  const el = field.element;
  if (!el) return '';

  const mtdSelect = el.closest('.mtd-select');
  if (mtdSelect) {
    const labelEl = mtdSelect.querySelector('.mtd-select-filter-label');
    const text = labelEl?.getAttribute('title') || labelEl?.textContent?.trim() || '';
    if (text && text !== '请选择') return text;
  }

  const elSelect = el.closest('.el-select');
  if (elSelect) {
    const labelEl = elSelect.querySelector('.el-input__inner');
    const text = labelEl?.value?.trim() || '';
    if (text && text !== '请选择') return text;
  }

  if (el.type === 'radio' || el.type === 'checkbox') {
    return el.checked ? 'checked' : '';
  }

  return el.value || '';
}

function isFieldFilled(field) {
  const value = getFieldCurrentValue(field);
  return !!(value && String(value).trim());
}

// ============ 填写前快照 + 撤销 ============
function snapshotFormFields() {
  const snapshot = [];
  const allInputs = $$('input, textarea, select');
  for (const el of allInputs) {
    if (el.closest('#qzfz-panel') || el.closest('#qzfz-float-btn')) continue;
    if (el.type === 'radio' || el.type === 'checkbox') {
      snapshot.push({ element: el, value: el.checked });
    } else if (el.tagName === 'SELECT') {
      snapshot.push({ element: el, value: el.selectedIndex });
    } else {
      snapshot.push({ element: el, value: el.value });
    }
  }
  return snapshot;
}

async function undoFill() {
  if (!gState.fillSnapshot || gState.fillSnapshot.length === 0) {
    toast('没有可撤销的填写', 'info');
    return;
  }

  for (const item of gState.fillSnapshot) {
    try {
      if (item.element.type === 'radio' || item.element.type === 'checkbox') {
        item.element.checked = item.value;
      } else if (item.element.tagName === 'SELECT') {
        item.element.selectedIndex = item.value;
      } else {
        item.element.value = item.value;
      }
      item.element.dispatchEvent(new Event('input', { bubbles: true }));
      item.element.dispatchEvent(new Event('change', { bubbles: true }));
      item.element.classList.remove('qzfz-field-filled');
    } catch {}
  }

  gState.fillSnapshot = null;
  const undoBtn = panelQ('undo-btn');
  if (undoBtn) undoBtn.disabled = true;
  toast('已撤销填写', 'success');
}

// ============ 核心：自动填写主流程 ============
async function startAutoFill() {
  if (gState.isFilling) return;

  const resume = gState.resume;
  if (!resume || !resume.content) {
    toast('请先上传简历', 'error');
    return;
  }

  const beautify = panelQ('beautify')?.checked;
  const company = panelQ('company')?.value?.trim();
  const jobTitle = panelQ('job-title')?.value?.trim();
  let currentContent = panelQ('resume-preview')?.value || resume.content;

  if (beautify && company && jobTitle) {
    showProgress('AI 正在美化简历…');
    try {
      currentContent = await beautifyResume(currentContent, company, jobTitle);
      const preview = panelQ('resume-preview');
      if (preview) preview.value = currentContent;
    } catch (err) {
      toast('简历美化失败，将使用原简历: ' + err.message, 'error');
    }
    hideProgress();
  }

  gState.isFilling = true;
  gState.fillSnapshot = snapshotFormFields();

  try {
    // ===== Phase 0: Auto-parse resume if not already parsed =====
    if (resume && resume.content && !resume.parsed) {
      showProgress('AI 正在解析简历…');
      try {
        const parseResult = await callAI([
          {
            role: 'system',
            content: `你是一个简历解析助手。请将用户的简历内容解析为结构化 JSON 数据。
输出格式（严格 JSON，不要多余文字）：
{
  "name": "姓名", "phone": "手机号", "email": "邮箱", "gender": "性别", "birthDate": "出生日期",
  "education": [{ "school": "学校", "major": "专业", "degree": "学历", "startDate": "开始时间", "endDate": "结束时间" }],
  "workExperience": [{ "company": "公司名", "position": "职位", "startDate": "开始时间", "endDate": "结束时间", "description": "工作描述" }],
  "projectExperience": [{ "name": "项目名", "role": "角色", "startDate": "开始时间", "endDate": "结束时间", "description": "项目描述" }],
  "skills": ["技能1"], "awards": ["奖项1"], "selfEvaluation": "自我评价"
}
如果某个字段无法识别，设置为空字符串或空数组。`
          },
          { role: 'user', content: resume.content },
        ], { temperature: 0.3 });
        const cleaned = parseResult.replace(/```json?\s*/g, '').replace(/```\s*/g, '').trim();
        try {
          resume.parsed = JSON.parse(cleaned);
          const resumeId = panelQ('resume-select')?.value;
          if (resumeId) {
            const storageResult = await chrome.storage.local.get('resumes');
            const resumes = storageResult.resumes || {};
            if (resumes[resumeId]) {
              resumes[resumeId].parsed = resume.parsed;
              await chrome.storage.local.set({ resumes });
            }
          }
        } catch {}
      } catch {}
    }

    await preprocessBeforeFill();

    // ===== Phase 1: Auto-add entries based on parsed resume data =====
    showProgress('正在检测多条目…');
    const addBtnMap = getAddButtonMap();

    if (Object.keys(addBtnMap).length > 0 && resume.parsed) {
      const parsed = resume.parsed;
      const entryMapping = [
        { btnText: '添加实习经历', dataKey: 'workExperience', fallbackKeys: ['internship', 'work'] },
        { btnText: '添加项目经历', dataKey: 'projectExperience', fallbackKeys: ['projects', 'project'] },
        { btnText: '添加获奖信息', dataKey: 'awards', fallbackKeys: ['award', 'honors'] },
        { btnText: '添加学历',     dataKey: 'education', fallbackKeys: ['edu'] },
        { btnText: '添加作品链接', dataKey: 'portfolio', fallbackKeys: ['works', 'links'] },
      ];

      for (const mapping of entryMapping) {
        if (!addBtnMap[mapping.btnText]) continue;

        let dataArray = parsed[mapping.dataKey];
        if (!Array.isArray(dataArray)) {
          for (const fk of mapping.fallbackKeys) {
            if (Array.isArray(parsed[fk])) { dataArray = parsed[fk]; break; }
          }
        }
        if (!Array.isArray(dataArray)) continue;

        const resumeCount = dataArray.length;
        const extraNeeded = resumeCount - 1;

        if (extraNeeded > 0 && extraNeeded <= 10) {
          showProgress(`正在添加：${mapping.btnText} ×${extraNeeded}…`);
          await addEntries(mapping.btnText, extraNeeded);
        }
      }
      await sleep(300);
    }

    // ===== Phase 2: Collect all fields (including newly added ones) =====
    showProgress('正在分析页面结构…');
    const fields = collectFormDescription();
    if (fields.length === 0) {
      toast('未检测到简历相关表单字段', 'error');
      gState.isFilling = false;
      return;
    }

    const emptyFields = fields.filter(f => {
      if (f.type === 'radio' || f.type === 'checkbox') return true;
      return !isFieldFilled(f);
    });

    if (emptyFields.length === 0) {
      toast('所有字段已有内容，无需填写', 'info');
      gState.isFilling = false;
      return;
    }

    // Add index to distinguish duplicate field names
    const nameCount = {};
    const indexedFields = emptyFields.map(f => {
      const baseName = f.name;
      nameCount[baseName] = (nameCount[baseName] || 0) + 1;
      const count = nameCount[baseName];
      const displayName = count > 1 ? `${baseName}#${count}` : baseName;
      return { ...f, displayName };
    });

    const fieldDescriptions = indexedFields.map((f, i) =>
      `字段${i + 1}: 名称="${f.displayName}" 占位符="${f.placeholder}" 类型=${f.tag}[${f.type}]`
    ).join('\n');

    let parsedDataSection = '';
    if (resume.parsed && typeof resume.parsed === 'object') {
      parsedDataSection = `\n## 简历结构化数据（AI 已解析）：\n${JSON.stringify(resume.parsed, null, 2)}\n`;
    }

    const resumeStructured = preprocessResume(currentContent);

    const aiPrompt = `你是一个专业的招聘网站表单填写助手。你的任务是根据简历内容，智能填写表单字段。

## 简历内容（已结构化分段）：
${resumeStructured}
${parsedDataSection}
${Object.keys(gState.smartMemory).length > 0 ? `## 历史记忆（曾填写过的数据）：
${Object.entries(gState.smartMemory).map(([k,v]) => k + ': ' + v).join('\n')}

` : ''}## 页面表单字段列表（仅空字段）：
${fieldDescriptions}

## 输出格式要求：
严格输出 JSON，不要输出任何解释文字。
**JSON 的 key 必须严格使用上面字段列表中的"名称"值**，不要自己编造 key。
格式：
{
  "字段名称值1": "填写值1",
  "字段名称值2": "填写值2"
}

## 填写规则：
1. JSON 的 key 必须是字段列表中"名称="后面引号里的值，原样复制，不要修改
2. 只填写简历中明确有的信息，不要编造
3. 找不到的字段不要出现在 JSON 中
4. 日期格式：YYYY-MM-DD
5. 手机号只保留数字
6. 性别：男/女
7. 下拉框：输出显示文本（如"本科"而非代码值）
8. 带 #2、#3 后缀的字段表示同类型的第2、第3个条目，用简历中对应的第2、第3段经历填写

请直接输出 JSON：`;

    // ===== Phase 3: AI generates fill data =====
    showProgress('AI 正在分析页面和简历…');
    let raw;
    try {
      raw = await callAI([{ role: 'user', content: aiPrompt }], { temperature: 0.3, max_tokens: 8192 });
    } catch (err) {
      throw new Error('AI 请求失败: ' + err.message);
    }

    const fillData = parseAIFillResponse(raw);
    if (!fillData || typeof fillData !== 'object' || Object.keys(fillData).length === 0) {
      throw new Error('AI 返回格式错误，无法解析填写指令');
    }

    // ===== Phase 4: Execute fill with indexed field matching =====
    showProgress('正在填写表单…');
    const { filledCount, missedCount } = await fillFromAIIndexed(fillData, indexedFields);

    showProgress('更新智能记忆…');
    const newMemory = {};
    for (const [k, v] of Object.entries(fillData)) {
      if (v !== null && v !== undefined && v !== '' && v !== 'null') {
        newMemory[k] = String(v);
      }
    }
    if (Object.keys(newMemory).length > 0) {
      chrome.runtime.sendMessage({ type: 'SAVE_SMART_MEMORY', data: newMemory });
    }

    hideProgress();
    const undoBtn = panelQ('undo-btn');
    if (undoBtn) undoBtn.disabled = false;
    toast(`填写完成！已填写 ${filledCount} 个字段，${missedCount} 个未匹配`, 'success');

  } catch (err) {
    hideProgress();
    toast('填写失败: ' + err.message, 'error');
  } finally {
    gState.isFilling = false;
  }
}

async function fillFromAIIndexed(fieldMap, indexedFields) {
  if (indexedFields.length === 0) {
    throw new Error('页面中未找到可填写的表单字段');
  }

  let filledCount = 0;
  let missedCount = 0;
  const usedElements = new Set();

  const displayNameIndex = new Map();
  indexedFields.forEach(f => {
    if (!displayNameIndex.has(f.displayName.toLowerCase())) {
      displayNameIndex.set(f.displayName.toLowerCase(), f);
    }
  });

  for (const [fieldName, value] of Object.entries(fieldMap)) {
    if (value === null || value === undefined || value === '' || value === 'null') continue;
    const valStr = String(value);
    const keyLower = fieldName.toLowerCase();

    let matched = null;

    if (displayNameIndex.has(keyLower) && !usedElements.has(displayNameIndex.get(keyLower).element)) {
      matched = displayNameIndex.get(keyLower);
    }

    if (!matched) {
      for (const field of indexedFields) {
        if (usedElements.has(field.element)) continue;
        const nm = field.displayName.toLowerCase();
        const ph = (field.placeholder || '').toLowerCase();
        if (nm === keyLower || ph.includes(keyLower) || keyLower.includes(nm) || keyLower.includes(ph)) {
          matched = field;
          break;
        }
      }
    }

    if (!matched) {
      let bestMatch = null;
      let bestScore = 0;
      for (const field of indexedFields) {
        if (usedElements.has(field.element)) continue;
        const score = computeFieldMatchScore(fieldName, field.displayName, field);
        if (score > bestScore) {
          bestScore = score;
          bestMatch = field;
        }
      }
      if (bestMatch && bestScore >= 40) {
        matched = bestMatch;
      }
    }

    if (matched) {
      try {
        await fillInput(matched.element, valStr);
        matched.element.classList.add('qzfz-field-filled');
        usedElements.add(matched.element);
        filledCount++;
        await sleep(50);
      } catch {
        missedCount++;
      }
    } else {
      missedCount++;
    }
  }

  return { filledCount, missedCount };
}

// ============ 填写单个输入框 ============
function setInputValue(el, value) {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
  const nativeSetter = Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set;
  if (nativeSetter) {
    nativeSetter.call(el, value);
  } else {
    el.value = value;
  }
}

function isPhoneField(el) {
  const ph = (el.placeholder || '').toLowerCase();
  const fieldType = detectFieldType(el);
  return fieldType === 'phone' || /手机|phone|mobile|tel/.test(ph);
}


function fillElDatePicker(el, value) {
  const dateEditor = el.closest('.el-date-editor');
  if (!dateEditor) return false;

  const allDateInputs = [...document.querySelectorAll('input[placeholder="选择日期"], input[placeholder="请选择获奖时间"]')];
  const inputIndex = allDateInputs.indexOf(el);
  if (inputIndex === -1) return false;

  fillElDatePickerViaPageWorld(inputIndex, value);
  return true;
}

async function fillInput(el, value) {
  const tag = el.tagName.toUpperCase();
  const type = (el.type || '').toLowerCase();
  const fieldType = detectFieldType(el);

  if (el.closest('.el-date-editor')) {
    if (fillElDatePicker(el, value)) return;
  }

  const elSelectWrapper = el.closest?.('.el-select, .mtd-select');
  const dropdownWrapper = el.closest?.('.ud__select, [class*="combobox"], [role="combobox"]');
  const isDropdownInput = (elSelectWrapper || dropdownWrapper) && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');

  if (isDropdownInput) {
    await fillCustomDropdown(el, value);
    return;
  }

  if (tag === 'SELECT') {
    const options = [...el.querySelectorAll('option')];
    const lowerVal = value.toLowerCase();
    const matched = options.findIndex(opt =>
      opt.textContent.toLowerCase().includes(lowerVal) ||
      opt.value.toLowerCase().includes(lowerVal)
    );
    if (matched >= 0) {
      el.selectedIndex = matched;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return;
  }

  if (type === 'date' || type === 'datetime-local') {
    await fillDatePicker(el, value);
    return;
  }

  const isDateTextField = fieldType === 'birthDate' || fieldType === 'gradYear' ||
    /date|time|日期|选择日期/.test(el.placeholder?.toLowerCase() || '');

  if (isDateTextField) {
    el.focus();
    el.select?.();
    setInputValue(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    let finalVal = value.replace(/年/g, '-').replace(/月/g, '').replace(/\./g, '-').replace(/日/g, '');
    if (/^\d{4}-\d{2}$/.test(finalVal)) finalVal = finalVal + '-01';
    setInputValue(el, finalVal);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return;
  }

  if (type === 'radio') {
    const lowerVal = value.toLowerCase();
    const elRadioContainer = el.closest?.('.el-radio');
    if (elRadioContainer) {
      const allRadios = el.closest('.el-radio-group, .info_box, [class*="radio"]')
        ?.querySelectorAll('.el-radio') || [elRadioContainer];
      for (const radioEl of allRadios) {
        const text = radioEl.textContent.trim().toLowerCase();
        if (text.includes(lowerVal) || lowerVal.includes(text)) {
          radioEl.click();
          break;
        }
      }
      return;
    }
    const radioGroup = el.radioGroup || document.querySelectorAll(`input[type="radio"][name="${el.name}"]`);
    for (const radio of radioGroup) {
      const label = findLabelFor(radio) || '';
      const radioLabel = (radio.value || '').toLowerCase();
      if (label.toLowerCase().includes(lowerVal) || radioLabel.includes(lowerVal) ||
          lowerVal.includes(label.toLowerCase()) || lowerVal.includes(radioLabel)) {
        if (!radio.disabled) {
          const wrapper = radio.closest('.el-radio');
          if (wrapper) {
            wrapper.click();
          } else {
            radio.checked = true;
            radio.dispatchEvent(new Event('change', { bubbles: true }));
            radio.dispatchEvent(new Event('click', { bubbles: true }));
          }
        }
        break;
      }
    }
    return;
  }

  if (type === 'checkbox') {
    const isChecked = value === true || value === 'true' || value === '是' || value === 'yes' || value === '1';
    el.checked = isChecked;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  el.focus();
  el.select?.();
  setInputValue(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  setInputValue(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  if (!isPhoneField(el)) {
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }
}

// ============ 填写自定义下拉框 ============
async function fillCustomDropdown(inputEl, value) {
  inputEl.focus();
  inputEl.click();
  await sleep(600);

  const elSelectWrapper = inputEl.closest('.el-select, .mtd-select');
  const wrapper = elSelectWrapper || inputEl.closest('.ud__select, [class*="select"], [class*="dropdown"], [class*="combobox"]');
  if (!wrapper) return;

  let options = [];

  if (elSelectWrapper) {
    await sleep(100);
    const allDropdownItems = document.querySelectorAll('.el-select-dropdown__item, .mtd-select-option, .mtd-option');
    options = [...allDropdownItems].filter(item => {
      const style = window.getComputedStyle(item);
      return style.display !== 'none' && style.visibility !== 'hidden';
    });
  }

  if (options.length === 0) {
    let optionsList = null;
    const listSelectors = [
      '.el-select-dropdown__list',
      '.ud__select__options',
      '[class*="options"]:not([class*="select"])',
      '[class*="list"]:not([class*="select"])',
      '[class*="dropdown-menu"]',
      '[role="listbox"]',
      'ul',
    ];
    for (const sel of listSelectors) {
      optionsList = wrapper.querySelector(sel);
      if (optionsList) break;
    }

    if (!optionsList) {
      const allDropdowns = document.querySelectorAll('[role="listbox"], [class*="dropdown-menu"], .el-select-dropdown, .mtd-select-dropdown, .mtd-picker-dropdown');
      for (const dd of allDropdowns) {
        const ddStyle = window.getComputedStyle(dd);
        if (ddStyle.display !== 'none' && ddStyle.visibility !== 'hidden') {
          optionsList = dd;
          break;
        }
      }
    }

    if (optionsList) {
      const optionSelectors = [
        '.el-select-dropdown__item:not(.is-disabled)',
        '.mtd-select-option:not(.is-disabled)',
        '.mtd-option:not(.is-disabled)',
        '[class*="option"]:not([class*="disabled"]):not([class*="hidden"])',
        '[role="option"]:not([class*="disabled"])',
        '[class*="item"]:not([class*="disabled"])',
        'li:not([class*="disabled"])',
      ];
      for (const sel of optionSelectors) {
        const found = optionsList.querySelectorAll(sel);
        if (found.length > 0) {
          options = [...found].filter(o => {
            const style = window.getComputedStyle(o);
            return style.display !== 'none' && style.visibility !== 'hidden' && !o.hasAttribute('disabled');
          });
          break;
        }
      }
    }
  }

  if (options.length === 0) return;

  const lowerVal = value.toLowerCase();
  let bestOption = null;
  let bestScore = 0;

  for (const opt of options) {
    const text = (opt.textContent || '').trim();
    if (!text) continue;
    const optLower = text.toLowerCase();
    let score = 0;

    if (optLower === lowerVal) score = 100;
    else if (optLower.includes(lowerVal) || lowerVal.includes(optLower)) score = 70;
    else {
      const valWords = lowerVal.split(/[\s\-_,，]+/).filter(w => w.length >= 1);
      const optWords = optLower.split(/[\s\-_,，]+/).filter(w => w.length >= 1);
      const matchedWords = valWords.filter(vw =>
        optWords.some(ow => ow.includes(vw) || vw.includes(ow) || levenshtein(vw, ow) <= 2)
      );
      if (matchedWords.length > 0) {
        score = (matchedWords.length / Math.max(valWords.length, optWords.length)) * 60;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestOption = opt;
    }
  }

  if (bestOption && bestScore >= 20) {
    bestOption.scrollIntoView({ block: 'center', behavior: 'instant' });
    await sleep(100);
    bestOption.click();
    await sleep(300);
    await closeDropdown(wrapper);
  }
}

async function closeDropdown(wrapper) {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
  await sleep(150);
  document.body.click();
  await sleep(100);
}

function levenshtein(a, b) {
  if (!a || !b) return Math.max(a?.length || 0, b?.length || 0);
  const matrix = [];
  for (let i = 0; i <= b.length; i++) matrix[i] = [i];
  for (let j = 0; j <= a.length; j++) matrix[0][j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b[i - 1] === a[j - 1]) matrix[i][j] = matrix[i - 1][j - 1];
      else matrix[i][j] = Math.min(matrix[i - 1][j - 1], matrix[i][j - 1], matrix[i - 1][j]) + 1;
    }
  }
  return matrix[b.length][a.length];
}

// ============ 填写日期选择器 ============
async function fillDatePicker(inputEl, value) {
  let dateVal = value.replace(/年/g, '-').replace(/月/g, '').replace(/\./g, '-').replace(/日/g, '').trim();

  const yearMatch = dateVal.match(/^(\d{4})/);
  const monthMatch = dateVal.match(/[-](\d{1,2})/);
  const year = yearMatch ? parseInt(yearMatch[1]) : null;
  const month = monthMatch ? parseInt(monthMatch[1]) : null;

  if (!year || !month) {
    inputEl.value = value;
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  inputEl.focus();
  inputEl.click();
  await sleep(600);

  const picker = findDatePickerPanel();
  if (!picker) {
    inputEl.value = `${year}-${String(month).padStart(2, '0')}`;
    inputEl.dispatchEvent(new Event('input', { bubbles: true }));
    inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  await ensureYear(picker, year);
  await selectMonth(picker, month);
  await clickConfirmButton(picker);

  await sleep(200);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
}

function findDatePickerPanel() {
  const allPanels = document.querySelectorAll('[class*="picker"], [class*="date-range"], [class*="calendar"], [role="dialog"]');
  for (const panel of allPanels) {
    const style = window.getComputedStyle(panel);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const rect = panel.getBoundingClientRect();
    if (rect.width < 200 || rect.height < 100) continue;
    if (panel.querySelector('[class*="cell"]')) return panel;
  }

  const dropdown = document.querySelector('.ud__dropdown[class*="placement"]');
  if (dropdown) {
    const style = window.getComputedStyle(dropdown);
    if (style.display !== 'none' && style.visibility !== 'hidden') {
      const rect = dropdown.getBoundingClientRect();
      if (rect.width > 200 && rect.height > 100) return dropdown;
    }
  }
  return null;
}

async function ensureYear(picker, targetYear) {
  const yearDisplay = picker.querySelector('.ud__picker-panel-header-btn, [class*="header-btn"]');
  if (!yearDisplay) return;
  const yearText = yearDisplay.textContent || '';
  const currentYear = parseInt((yearText.match(/\d{4}/) || [])[0]);
  if (currentYear === targetYear) return;

  const yearDropdownBtn = picker.querySelector('.ud__picker-panel-header-collapse, [class*="collapse"]');
  if (yearDropdownBtn) {
    yearDropdownBtn.click();
    await sleep(400);
    const yearList = document.querySelector('.ud__picker-year-panel, [class*="year-panel"], [class*="year-list"]');
    if (yearList) {
      const yearOptions = yearList.querySelectorAll('[class*="cell"], td, [class*="option"]');
      for (const opt of yearOptions) {
        if (opt.textContent?.includes(String(targetYear))) {
          opt.click();
          await sleep(300);
          return;
        }
      }
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  const allIcons = picker.querySelectorAll('.ud__picker-panel-header-icon');
  let prevBtn = null, nextBtn = null;
  for (const icon of allIcons) {
    const svg = icon.querySelector('svg');
    const dataIcon = svg?.getAttribute('data-icon') || '';
    if (dataIcon.includes('Left')) prevBtn = icon;
    if (dataIcon.includes('Right')) nextBtn = icon;
  }

  const diff = targetYear - (currentYear || targetYear);
  if (diff === 0) return;
  const btn = diff > 0 ? nextBtn : prevBtn;
  if (btn) {
    for (let i = 0; i < Math.abs(diff); i++) {
      btn.click();
      await sleep(150);
    }
  }
}

async function selectMonth(picker, month) {
  const monthStr = String(month).padStart(2, '0');
  const monthLabel = `${month}月`;

  const interactiveAreas = picker.querySelectorAll('.ud__picker__cell-interactive-area, [class*="cell-interactive-area"]');
  for (const area of interactiveAreas) {
    const text = (area.textContent || '').trim();
    if (text === `${monthStr}月` || text === monthLabel || text === monthStr) {
      area.click();
      await sleep(300);
      return;
    }
  }

  const allCells = picker.querySelectorAll('[class*="cell"]');
  for (const cell of allCells) {
    const text = (cell.textContent || '').trim();
    if (text.includes(monthStr) || text === monthLabel) {
      const interactive = cell.querySelector('[class*="interactive"], [class*="inner"]') || cell;
      interactive.click();
      await sleep(300);
      return;
    }
  }
}

async function clickConfirmButton(picker) {
  const allBtns = picker.querySelectorAll('button');
  for (const btn of allBtns) {
    const style = window.getComputedStyle(btn);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const text = (btn.textContent || '').trim();
    if (text.includes('确定') || text.includes('确认') || text.includes('OK') || text.includes('Confirm')) {
      btn.click();
      await sleep(200);
      return;
    }
  }
}

// ============ 页面变化检测 ============
const formObserver = new MutationObserver(debounce(async () => {
  if (gState.floatMode === 'smart') {
    const inputs = findFormInputs();
    const btn = $('#qzfz-float-btn');
    if (btn) {
      btn.style.display = inputs.length > 0 ? '' : 'none';
    }
  }
}, 500));

// ============ 消息监听 ============
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'RESUME_UPDATED' || msg?.type === 'SETTINGS_UPDATED') {
    loadResumeToPanel();
  }
});

// ============ 初始化 ============
async function init() {
  await loadResumeToPanel();
  formObserver.observe(document.body, { childList: true, subtree: true });
}

init();
