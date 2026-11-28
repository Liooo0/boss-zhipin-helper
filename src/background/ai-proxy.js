// ============================================================
// ai-proxy.js — 后台 AI 请求代理（唯一外部模型出口）
// 严格白名单：仅允许 deepseek 与 mimo，严禁透传任意 URL
// ============================================================

import { db } from '../shared/db.js';
import { STORE_NAMES } from '../shared/constants.js';

export const AI_PROVIDERS = Object.freeze({
  deepseek: {
    endpoint: 'https://api.deepseek.com/chat/completions',
    model: 'deepseek-flash',
    timeoutMs: 15000,
    defaultMaxTokens: 400,
  },
  mimo: {
    endpoint: 'https://api.xiaomimimo.com/v1/chat/completions',
    model: 'mimo-v2.5-pro',
    timeoutMs: 45000,
    defaultMaxTokens: 800,
  },
});

/**
 * 从 DeepSeek / MiMo 响应体中提取文本内容
 * @param {Object} data
 * @param {string} provider
 * @returns {string}
 */
export function extractChatCompletionContent(data, provider = 'deepseek') {
  const msg = data?.choices?.[0]?.message || {};
  let content =
    msg.content ||
    msg.text ||
    msg.reply ||
    data?.choices?.[0]?.text ||
    data?.reply ||
    data?.data?.reply ||
    data?.message ||
    '';

  if (!content && msg.reasoning_content) {
    content = msg.reasoning_content;
  }

  if (!content && provider === 'mimo') {
    content = msg.reasoning_content || msg.text || msg.reply || '';
  }

  return typeof content === 'string' ? content : String(content || '');
}

async function _loadSettingsFromDB() {
  const rows = await db.getAll(STORE_NAMES.SETTINGS);
  const obj = {};
  for (const row of rows || []) {
    if (row?.key) obj[row.key] = row.value;
  }
  return obj;
}

/**
 * 在 Service Worker 中代发 DeepSeek / MiMo Chat Completions 请求
 * @param {Object} payload
 * @param {Object} [deps] 可选依赖注入（用于单元测试）
 * @returns {Promise<{success: boolean, payload?: Object, error?: string}>}
 */
export async function requestAIChatCompletion(payload = {}, deps = {}) {
  try {
    const safePayload = payload && typeof payload === 'object' ? payload : {};
    const getSettings = deps.getSettings || _loadSettingsFromDB;
    const settings = await getSettings().catch(() => ({}));

    const provider = String(safePayload.provider || settings.aiProvider || 'deepseek').trim().toLowerCase();
    const config = AI_PROVIDERS[provider];
    if (!config) {
      return { success: false, error: `不支持的 AI 提供商: ${provider}` };
    }

    const explicitKey = typeof safePayload.apiKey === 'string' ? safePayload.apiKey.trim() : '';
    const storedKey = provider === 'mimo' ? settings.mimoApiKey : settings.deepseekApiKey;
    const apiKey = explicitKey || String(storedKey || '').trim();
    if (!apiKey) {
      return {
        success: false,
        error: `未配置 ${provider === 'mimo' ? 'MiMo' : 'DeepSeek'} API Key`,
      };
    }

    const messages = Array.isArray(safePayload.messages) ? safePayload.messages : [];
    if (messages.length === 0) {
      return { success: false, error: 'messages 不能为空' };
    }

    const fetchFn = deps.fetch || globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      return { success: false, error: '当前运行环境不支持 fetch' };
    }

    const timeoutMs = Number.isFinite(Number(safePayload.timeoutMs)) && Number(safePayload.timeoutMs) > 0
      ? Math.min(Number(safePayload.timeoutMs), 60000)
      : config.timeoutMs;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetchFn(config.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: config.model,
          messages,
          temperature: Number.isFinite(Number(safePayload.temperature)) ? Number(safePayload.temperature) : 0.7,
          max_tokens: Number.isFinite(Number(safePayload.max_tokens))
            ? Number(safePayload.max_tokens)
            : config.defaultMaxTokens,
        }),
        signal: controller.signal,
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        return {
          success: false,
          error: `HTTP ${resp.status}${errText ? ': ' + errText.substring(0, 200) : ''}`,
        };
      }

      const data = await resp.json();
      const content = extractChatCompletionContent(data, provider);

      return {
        success: true,
        payload: {
          content,
          provider,
          model: config.model,
          raw: data,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    return {
      success: false,
      error: err?.name === 'AbortError' ? 'AI 请求超时' : (err?.message || String(err)),
    };
  }
}
