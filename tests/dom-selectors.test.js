import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePlatform, getSelectors, SELECTORS } from '../src/content/dom-selectors.js';

test('resolvePlatform: boss 直聘域名', () => {
  assert.equal(resolvePlatform('https://www.zhipin.com/job_detail/123.html'), 'boss');
  assert.equal(resolvePlatform('https://www.boss.cn/job/'), 'boss');
});

test('resolvePlatform: 智联域名', () => {
  assert.equal(resolvePlatform('https://www.zhaopin.com/position/123'), 'zhaopin');
  assert.equal(resolvePlatform('https://sou.zhaopin.cn/jobs'), 'zhaopin');
});

test('resolvePlatform: 无 window 环境默认 boss', () => {
  assert.equal(resolvePlatform(undefined), 'boss');
});

test('getSelectors: boss 返回顶层命名空间', () => {
  const s = getSelectors('https://www.zhipin.com/chat/1');
  assert.equal(s, SELECTORS);
  assert.ok(Array.isArray(s.jobDetail.communicateButton));
});

test('getSelectors: zhaopin 返回平台命名空间', () => {
  const s = getSelectors('https://www.zhaopin.com/position/123');
  assert.notEqual(s, SELECTORS);
  assert.ok(Array.isArray(s.jobDetail.communicateButton));
  assert.ok(Array.isArray(s.jobList.jobCards));
});

test('getSelectors: zhaopin 缺失段回退到顶层', () => {
  const s = getSelectors('https://www.zhaopin.com/');
  assert.equal(SELECTORS.zhaopin.searchDetail, null, 'zhaopin 未定义 searchDetail');
  assert.equal(s.searchDetail, SELECTORS.searchDetail, 'adapter 回退到顶层定义');
  assert.equal(s.common, SELECTORS.common);
});

test('SELECTORS 结构完整性: 每个 section 都是选择器数组', () => {
  for (const [section, subs] of Object.entries(SELECTORS)) {
    if (section === 'zhaopin') continue;
    for (const [name, selectors] of Object.entries(subs)) {
      assert.ok(Array.isArray(selectors), `${section}.${name} 应为数组`);
      assert.ok(selectors.length > 0, `${section}.${name} 不应为空`);
    }
  }
});