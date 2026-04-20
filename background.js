/**
 * 自动填简历 - Background Service Worker
 * 协调 popup / content 之间的消息，管理全局状态
 */

// ============ 默认配置 ============
const DEFAULT_SETTINGS = {
  floatMode: 'smart',
  apiKey: '',
  apiBase: 'https://resonance.fun/v1',
  model: 'MiniMax-M2.7',
};

const SMART_MEMORY_MAX_KEYS = 200;
const AI_MAX_RETRIES = 2;

// ============ 安装 / 更新 ============
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get('settings', (result) => {
    if (!result.settings) {
      chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
    }
  });
});

// ============ 消息处理 ============
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  switch (msg.type) {
    case 'GET_RESUME_DATA':
      chrome.storage.local.get(
        ['resumes', 'currentResumeId', 'settings', 'smartMemory'],
        (result) => {
          const resumes = result.resumes || {};
          const currentId = result.currentResumeId;
          const memory = result.smartMemory || {};
          sendResponse({
            resumes,
            currentResumeId: currentId,
            resume: currentId && resumes[currentId] ? resumes[currentId] : null,
            settings: result.settings || DEFAULT_SETTINGS,
            smartMemory: memory,
          });
        }
      );
      return true;

    case 'SAVE_SMART_MEMORY': {
      chrome.storage.local.get('smartMemory', (result) => {
        const memory = result.smartMemory || {};
        Object.assign(memory, msg.data || {});
        const keys = Object.keys(memory);
        if (keys.length > SMART_MEMORY_MAX_KEYS) {
          const toRemove = keys.slice(0, keys.length - SMART_MEMORY_MAX_KEYS);
          toRemove.forEach(k => delete memory[k]);
        }
        chrome.storage.local.set({ smartMemory: memory });
        sendResponse({ ok: true });
      });
      return true;
    }

    case 'AI_REQUEST':
      handleAIRequestWithRetry(msg.payload)
        .then(sendResponse)
        .catch(err => sendResponse({ error: friendlyError(err.message) }));
      return true;

    case 'UPDATE_SETTINGS': {
      chrome.storage.local.get('settings', (result) => {
        const settings = Object.assign(result.settings || DEFAULT_SETTINGS, msg.data || {});
        chrome.storage.local.set({ settings });
        sendResponse({ ok: true });
      });
      return true;
    }

    case 'DELETE_RESUME': {
      chrome.storage.local.get(['resumes', 'currentResumeId'], (result) => {
        const resumes = result.resumes || {};
        const idToDelete = msg.resumeId;
        if (resumes[idToDelete]) {
          delete resumes[idToDelete];
          const remaining = Object.keys(resumes);
          const newCurrentId = remaining.length > 0 ? remaining[remaining.length - 1] : '';
          chrome.storage.local.set({
            resumes,
            currentResumeId: result.currentResumeId === idToDelete ? newCurrentId : result.currentResumeId,
          });
        }
        sendResponse({ ok: true });
      });
      return true;
    }

    default:
      break;
  }
});

// ============ AI 请求代理（带重试） ============
async function handleAIRequestWithRetry(payload) {
  let lastError;
  for (let attempt = 0; attempt <= AI_MAX_RETRIES; attempt++) {
    try {
      return await handleAIRequest(payload);
    } catch (err) {
      lastError = err;
      if (attempt < AI_MAX_RETRIES) {
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
  }
  throw lastError;
}

async function handleAIRequest(payload) {
  const result = await chrome.storage.local.get('settings');
  const settings = result.settings || DEFAULT_SETTINGS;
  const apiKey = settings.apiKey;
  const apiBase = settings.apiBase || DEFAULT_SETTINGS.apiBase;
  const model = settings.model || DEFAULT_SETTINGS.model;

  if (!apiKey) {
    throw new Error('请先在扩展设置中配置 API Key');
  }

  let resp;
  try {
    resp = await fetch(`${apiBase}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: payload.model || model,
        messages: payload.messages,
        temperature: payload.temperature ?? 0.7,
        max_tokens: payload.max_tokens ?? 4096,
      }),
    });
  } catch (err) {
    throw new Error(`网络请求失败: ${err.message}`);
  }

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`API ${resp.status}: ${errText}`);
  }
  const data = await resp.json();
  if (!data.choices || !data.choices[0] || !data.choices[0].message) {
    throw new Error('AI 返回数据格式异常');
  }
  return { content: data.choices[0].message.content };
}

// ============ 友好化错误信息 ============
function friendlyError(msg) {
  if (/401|unauthorized/i.test(msg)) return 'API Key 无效或已过期，请在设置中更新';
  if (/429|rate.?limit/i.test(msg)) return 'AI 请求过于频繁，请稍后再试';
  if (/403|forbidden/i.test(msg)) return 'API 访问被拒绝，请检查 API Key 权限';
  if (/500|502|503|504/i.test(msg)) return 'AI 服务暂时不可用，请稍后再试';
  if (/timeout|ETIMEDOUT/i.test(msg)) return '请求超时，请检查网络连接';
  if (/network|fetch|ERR_/i.test(msg)) return '网络连接失败，请检查网络';
  if (/请先.*配置.*API/i.test(msg)) return msg;
  return msg;
}
