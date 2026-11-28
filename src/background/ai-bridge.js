// ============================================================
// ai-bridge.js — Chrome Prompt API 封装
// 优先使用 Chrome 138+ globalThis.LanguageModel，兼容 legacy ai/chrome.languageModel
// 仅在 availability === 'available' 时创建会话，并确保 session.destroy() 释放
// 不可用时降级为关键词匹配
// ============================================================

import { DEFAULT_KEYWORD_RULES } from '../shared/constants.js';

function _normalizeAvailability(raw) {
  if (!raw || typeof raw !== 'string') return 'unavailable';
  const v = raw.trim().toLowerCase();
  if (v === 'readily' || v === 'available') return 'available';
  if (v === 'after-download' || v === 'downloadable') return 'downloadable';
  if (v === 'downloading') return 'downloading';
  if (v === 'no' || v === 'unavailable') return 'unavailable';
  return 'unavailable';
}

function _getLanguageModelBackend() {
  if (typeof globalThis !== 'undefined' && globalThis.LanguageModel) {
    return { kind: 'modern', api: globalThis.LanguageModel };
  }
  if (typeof globalThis !== 'undefined' && globalThis.ai?.languageModel) {
    return { kind: 'legacy', api: globalThis.ai.languageModel };
  }
  if (typeof chrome !== 'undefined' && chrome?.languageModel) {
    return { kind: 'legacy', api: chrome.languageModel };
  }
  return null;
}

export class AIBridge {
  /**
   * 检查 Prompt API 是否可用
   * @returns {Promise<'available'|'downloadable'|'downloading'|'unavailable'>}
   */
  static async getAvailability() {
    try {
      const backend = _getLanguageModelBackend();
      if (!backend) {
        return 'unavailable';
      }

      if (backend.kind === 'modern' && typeof backend.api.availability === 'function') {
        const raw = await backend.api.availability();
        return _normalizeAvailability(typeof raw === 'string' ? raw : raw?.available);
      }

      if (typeof backend.api.capabilities === 'function') {
        const cap = await backend.api.capabilities();
        return _normalizeAvailability(cap?.available);
      }

      if (typeof backend.api.availability === 'function') {
        const raw = await backend.api.availability();
        return _normalizeAvailability(typeof raw === 'string' ? raw : raw?.available);
      }

      return 'unavailable';
    } catch {
      return 'unavailable';
    }
  }

  /**
   * 对 HR 消息进行 AI 分类
   * @param {string} text - 消息文本
   * @returns {Promise<{intent: string, confidence: number, source: string}>}
   */
  static async classifyMessage(text) {
    if (typeof text !== 'string' || !text.trim()) {
      return this.keywordClassify(text);
    }

    const availability = await this.getAvailability();
    if (availability !== 'available') {
      return this.keywordClassify(text);
    }

    const backend = _getLanguageModelBackend();
    if (!backend || typeof backend.api.create !== 'function') {
      return this.keywordClassify(text);
    }

    let session = null;
    try {
      const sysPrompt = _buildSystemPrompt();
      if (backend.kind === 'modern') {
        session = await backend.api.create({
          initialPrompts: [{ role: 'system', content: sysPrompt }],
          temperature: 0.1,
          topK: 1,
        });
      } else {
        session = await backend.api.create({
          systemPrompt: sysPrompt,
          temperature: 0.1,
          topK: 1,
        });
      }

      const prompt = `请对以下招聘者消息进行分类。只返回 JSON 格式，不要其他内容：
{"intent": "类别", "confidence": 0.0-1.0}

消息：${text}`;

      const response = await session.prompt(prompt);
      const result = this._parseAIResponse(response);
      return {
        intent: result.intent || 'other',
        confidence: result.confidence || 0.5,
        source: 'ai',
      };
    } catch (err) {
      console.debug('[BossHelper] AI classification failed, using keyword fallback:', err?.message || err);
      return this.keywordClassify(text);
    } finally {
      try {
        session?.destroy?.();
      } catch {
        // ignore cleanup error
      }
    }
  }

  /**
   * 关键词分类（同步，作为降级方案）
   */
  static keywordClassify(text) {
    if (typeof text !== 'string' || !text.trim()) {
      return {
        intent: 'other',
        confidence: 0.3,
        source: 'keyword',
      };
    }

    const lower = text.toLowerCase();

    for (const rule of DEFAULT_KEYWORD_RULES) {
      for (const keyword of rule.keywords) {
        if (lower.includes(keyword.toLowerCase())) {
          return {
            intent: rule.intent,
            confidence: 0.7,
            source: 'keyword',
          };
        }
      }
    }

    return {
      intent: 'other',
      confidence: 0.3,
      source: 'keyword',
    };
  }

  /**
   * 解析 AI 返回的 JSON
   */
  static _parseAIResponse(response) {
    if (typeof response !== 'string' || !response.trim()) {
      return { intent: 'other', confidence: 0.3 };
    }

    try {
      const jsonMatch = response.match(/\{[\s\S]*?\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        return {
          intent: _normalizeIntent(parsed.intent),
          confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || 0.5)),
        };
      }
    } catch {
      // JSON 解析失败
    }

    for (const intent of ['ask_resume', 'ask_interview', 'ask_salary', 'spam']) {
      if (response.includes(intent)) {
        return { intent, confidence: 0.6 };
      }
    }

    return { intent: 'other', confidence: 0.3 };
  }
}

function _buildSystemPrompt() {
  return `你是一个求职辅助助手，负责对招聘者发来的消息进行智能分类。

分类类别：
- ask_resume: 索要简历、让发送简历、让提供附件或作品集
- ask_interview: 邀请面试、约时间面谈、约视频/电话面试
- ask_salary: 询问薪资期望、询问当前薪资、谈薪资待遇
- spam: 垃圾消息、兼职广告、中介收费、要求加微信/QQ，要求交押金/培训费
- other: 其他类型消息

规则：
1. 根据消息的主要意图选择最匹配的类别
2. confidence 表示分类置信度（0.0-1.0）
3. 只返回 {"intent": "...", "confidence": 0.XX} 格式的 JSON`;
}

function _normalizeIntent(intent) {
  const validIntents = ['ask_resume', 'ask_interview', 'ask_salary', 'spam', 'other'];
  if (validIntents.includes(intent)) return intent;
  if (typeof intent !== 'string') return 'other';
  if (intent.includes('resume')) return 'ask_resume';
  if (intent.includes('interview')) return 'ask_interview';
  if (intent.includes('salary')) return 'ask_salary';
  if (intent.includes('spam')) return 'spam';
  return 'other';
}
