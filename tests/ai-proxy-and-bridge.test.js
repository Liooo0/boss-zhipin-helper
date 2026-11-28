import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestAIChatCompletion, extractChatCompletionContent, AI_PROVIDERS } from '../src/background/ai-proxy.js';
import { AIBridge } from '../src/background/ai-bridge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

test('静态约束：content script 与 options 页无直连 fetch() 调用', () => {
  const assistantSrc = fs.readFileSync(path.join(EXT_ROOT, 'src/content/features/ai-reply-assistant.js'), 'utf8');
  const optionsSrc = fs.readFileSync(path.join(EXT_ROOT, 'src/options/options.js'), 'utf8');
  assert.equal(/\bfetch\s*\(/.test(assistantSrc), false, 'ai-reply-assistant.js 不得直接调用 fetch()');
  assert.equal(/\bfetch\s*\(/.test(optionsSrc), false, 'options.js 不得直接调用 fetch()');
});

test('AI Proxy：严格白名单路由 DeepSeek 与 MiMo，拒绝未知提供商与任意 URL', async () => {
  const captured = [];
  const mockFetch = async (url, init) => {
    captured.push({ url, init: JSON.parse(init.body), headers: init.headers });
    if (url === AI_PROVIDERS.deepseek.endpoint) {
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: '你好，这是测试回复' } }] }),
      };
    }
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: '', reasoning_content: 'MiMo 推理结果' } }] }),
    };
  };

  // 1. DeepSeek 走设置库里的 Key，且忽略外部传入的恶意 endpoint
  const r1 = await requestAIChatCompletion(
    {
      provider: 'deepseek',
      endpoint: 'https://evil.example.invalid/steal',
      messages: [{ role: 'user', content: 'hi' }],
    },
    {
      fetch: mockFetch,
      getSettings: async () => ({ deepseekApiKey: 'sk-test-placeholder-deepseek' }),
    }
  );
  assert.equal(r1.success, true);
  assert.equal(r1.payload.content, '你好，这是测试回复');
  assert.equal(captured[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(captured[0].init.model, 'deepseek-flash');
  assert.equal(captured[0].headers.Authorization, 'Bearer sk-test-placeholder-deepseek');

  // 2. MiMo 兼容 reasoning_content 回退
  const r2 = await requestAIChatCompletion(
    {
      provider: 'mimo',
      messages: [{ role: 'user', content: 'hi' }],
    },
    {
      fetch: mockFetch,
      getSettings: async () => ({ mimoApiKey: 'sk-test-placeholder-mimo' }),
    }
  );
  assert.equal(r2.success, true);
  assert.equal(r2.payload.content, 'MiMo 推理结果');
  assert.equal(captured[1].url, 'https://api.xiaomimimo.com/v1/chat/completions');
  assert.equal(captured[1].init.model, 'mimo-v2.5-pro');

  // 3. 未知提供商拒绝
  const rBad = await requestAIChatCompletion(
    { provider: 'custom-url', messages: [{ role: 'user', content: 'hi' }] },
    { fetch: mockFetch, getSettings: async () => ({ deepseekApiKey: 'sk-test-placeholder-key' }) }
  );
  assert.equal(rBad.success, false);
  assert.ok(rBad.error.includes('不支持'));

  // 4. 缺失 Key 与 HTTP 错误处理
  const rNoKey = await requestAIChatCompletion(
    { provider: 'deepseek', messages: [{ role: 'user', content: 'hi' }] },
    { fetch: mockFetch, getSettings: async () => ({}) }
  );
  assert.equal(rNoKey.success, false);
  assert.ok(rNoKey.error.includes('未配置'));

  const rHttpErr = await requestAIChatCompletion(
    { provider: 'deepseek', apiKey: 'sk-test-placeholder-key', messages: [{ role: 'user', content: 'hi' }] },
    {
      fetch: async () => ({ ok: false, status: 429, text: async () => 'rate limit' }),
      getSettings: async () => ({}),
    }
  );
  assert.equal(rHttpErr.success, false);
  assert.ok(rHttpErr.error.includes('HTTP 429'));
});

test('extractChatCompletionContent：兼容 DeepSeek 与 MiMo 多种字段', () => {
  assert.equal(extractChatCompletionContent({ choices: [{ message: { content: 'ok' } }] }, 'deepseek'), 'ok');
  assert.equal(extractChatCompletionContent({ choices: [{ message: { content: '', reasoning_content: 'r' } }] }, 'mimo'), 'r');
  assert.equal(extractChatCompletionContent({ choices: [{ message: { text: 't' } }] }, 'mimo'), 't');
  assert.equal(extractChatCompletionContent({ choices: [{ message: { reply: 'rp' } }] }, 'mimo'), 'rp');
});

test('AIBridge：支持现代 LanguageModel API、仅 available 时调用并确保 destroy 释放', async () => {
  const savedLM = globalThis.LanguageModel;
  const savedAi = globalThis.ai;
  const savedChrome = globalThis.chrome;

  try {
    let destroyed = 0;
    let createdCount = 0;

    // 1. 现代 globalThis.LanguageModel (available)
    globalThis.LanguageModel = {
      availability: async () => 'available',
      create: async (opts) => {
        createdCount++;
        assert.ok(Array.isArray(opts.initialPrompts));
        return {
          prompt: async () => '{"intent": "ask_interview", "confidence": 0.92}',
          destroy: () => { destroyed++; },
        };
      },
    };

    assert.equal(await AIBridge.getAvailability(), 'available');
    const res = await AIBridge.classifyMessage('方便约个时间面试吗');
    assert.equal(res.intent, 'ask_interview');
    assert.equal(res.source, 'ai');
    assert.equal(destroyed, 1);

    // 2. prompt 抛错时依然调用 session.destroy() 并降级到关键词
    globalThis.LanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        prompt: async () => { throw new Error('boom'); },
        destroy: () => { destroyed++; },
      }),
    };
    const resErr = await AIBridge.classifyMessage('请发我一份简历');
    assert.equal(resErr.intent, 'ask_resume');
    assert.equal(resErr.source, 'keyword');
    assert.equal(destroyed, 2);

    // 3. downloadable 时不得调用 create()
    globalThis.LanguageModel = {
      availability: async () => 'downloadable',
      create: async () => {
        createdCount++;
        throw new Error('should not create when downloadable');
      },
    };
    const beforeCount = createdCount;
    const resDownloadable = await AIBridge.classifyMessage('请问期望薪资多少');
    assert.equal(createdCount, beforeCount);
    assert.equal(resDownloadable.intent, 'ask_salary');
    assert.equal(resDownloadable.source, 'keyword');

    // 4. legacy chrome.languageModel 兼容 ('readily' -> 'available')
    delete globalThis.LanguageModel;
    delete globalThis.ai;
    globalThis.chrome = {
      languageModel: {
        capabilities: async () => ({ available: 'readily' }),
        create: async () => ({
          prompt: async () => '{"intent":"spam","confidence":0.88}',
          destroy: () => { destroyed++; },
        }),
      },
    };
    assert.equal(await AIBridge.getAvailability(), 'available');
    const resLegacy = await AIBridge.classifyMessage('在家日结兼职加微信');
    assert.equal(resLegacy.intent, 'spam');
    assert.equal(resLegacy.source, 'ai');
    assert.equal(destroyed, 3);
  } finally {
    globalThis.LanguageModel = savedLM;
    globalThis.ai = savedAi;
    globalThis.chrome = savedChrome;
  }
});

test('AIBridge：边界空输入防护（null / undefined / 非字符串）', () => {
  assert.equal(AIBridge.keywordClassify(null).intent, 'other');
  assert.equal(AIBridge.keywordClassify(undefined).intent, 'other');
  assert.equal(AIBridge.keywordClassify(12345).intent, 'other');
  assert.equal(AIBridge._parseAIResponse(null).intent, 'other');
  assert.equal(AIBridge._parseAIResponse(undefined).intent, 'other');
  assert.equal(AIBridge._parseAIResponse({ bad: true }).intent, 'other');
});
