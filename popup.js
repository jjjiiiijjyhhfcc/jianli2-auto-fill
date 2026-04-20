/**
 * 自动填简历 - Popup 脚本
 * 仅负责设置管理，简历管理移至悬浮面板
 */

const $ = (s) => document.querySelector(s);
const floatMode    = $('#float-mode');
const apiKeyInput  = $('#api-key-override');
const apiBaseInput = $('#api-base-override');
const modelInput   = $('#model-override');
const btnSaveSet   = $('#btn-save-settings');
const btnClear     = $('#btn-clear-data');
const statusText   = $('#status-text');
const resumeStatus = $('#resume-status');

function setStatus(text, type = '') {
  statusText.textContent = text;
  statusText.className = type ? `status-${type}` : '';
}

async function loadData() {
  try {
    const result = await chrome.storage.local.get(['settings', 'resumes', 'currentResumeId']);
    const settings = result.settings || {};
    const resumes = result.resumes || {};
    const keys = Object.keys(resumes);

    floatMode.value = settings.floatMode || 'smart';
    apiKeyInput.value = settings.apiKey || '';
    apiBaseInput.value = settings.apiBase || '';
    modelInput.value = settings.model || '';

    if (keys.length === 0) {
      resumeStatus.textContent = '暂无简历，请在悬浮面板上传';
      resumeStatus.style.color = '#9ca3af';
    } else {
      const currentId = result.currentResumeId;
      const current = currentId && resumes[currentId];
      resumeStatus.textContent = current
        ? `已上传 ${keys.length} 份简历，当前：${current.name || '未命名'}`
        : `已上传 ${keys.length} 份简历`;
      resumeStatus.style.color = '#10b981';
    }

    const hasKey = settings.apiKey && settings.apiKey.trim().length > 0;
    const keyStatus = $('#api-key-status');
    if (keyStatus) {
      keyStatus.textContent = hasKey ? '✓ 已配置' : '⚠ 未配置（必填）';
      keyStatus.style.color = hasKey ? '#10b981' : '#f59e0b';
    }

    setStatus('就绪');
  } catch (e) {
    setStatus(`加载失败: ${e.message}`, 'error');
  }
}

btnSaveSet.addEventListener('click', async () => {
  const settings = {
    floatMode: floatMode.value,
    apiKey: apiKeyInput.value.trim(),
    apiBase: apiBaseInput.value.trim(),
    model: modelInput.value.trim(),
  };
  await chrome.storage.local.set({ settings });
  setStatus('设置已保存', 'ok');
  notifyAllContentScripts();
  await loadData();
});

btnClear.addEventListener('click', async () => {
  if (!confirm('确定要清除所有简历和设置数据吗？此操作不可恢复。')) return;
  await chrome.storage.local.clear();
  await loadData();
  setStatus('已清除全部数据', 'ok');
  notifyAllContentScripts();
});

async function notifyAllContentScripts() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id && tab.url?.startsWith('http')) {
        chrome.tabs.sendMessage(tab.id, { type: 'SETTINGS_UPDATED' }).catch(() => {});
      }
    }
  } catch {}
}

loadData();
