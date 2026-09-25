// ============================================================
// blacklist-packaging.test.js — 「黑名单 → 扩展」这条链路的打包契约与真实消费验证
//
// 为什么要单独一个文件：原有 company-risk-badge.test.js 把数据源写成
// ../../projects/job-hunter/datasets/public/blacklist.json（仓外路径），
// 于是它绿了也**证明不了扩展包里有这个文件** —— 实测扩展目录里根本没有该文件、
// manifest 也没声明它为 web_accessible_resource，而测试照样 4/4 通过。
// 这就是「文件存在 ≠ 跑通」：消耗端拿不到数据时是**静默降级**（无徽章、无报错）。
//
// 本文件断言三件事，缺一不可：
//   ① 打包契约：扩展包内 datasets/public/blacklist.json 存在、是合法数组、条目有 name/type
//   ② 可访问性：manifest 的 web_accessible_resources 覆盖该路径（否则 content script 的
//      fetch(chrome.runtime.getURL(...)) 必然失败，且失败是静默的）
//   ③ 真实消费：用真实文件喂给 CompanyRiskChecker.loadRules()，断言命中/不命中
// ============================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompanyRiskChecker } from '../src/content/features/company-risk-badge.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');

// 消费端请求的相对路径（打包契约的一部分，必须与 company-risk-badge.js 里 getURL 的参数一致）
const REL = 'datasets/public/blacklist.json';
const PKG = path.join(EXT_ROOT, REL);

const readManifest = () => JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));

test('打包契约：扩展包内含 blacklist.json 且结构合法', () => {
  assert.ok(fs.existsSync(PKG), `扩展包缺少 ${REL} —— 消耗端会静默降级成无徽章`);
  const rules = JSON.parse(fs.readFileSync(PKG, 'utf8'));
  assert.ok(Array.isArray(rules), '应为数组');
  assert.ok(rules.length > 0, '不应为空（空数组等于无功能）');
  for (const r of rules) {
    assert.equal(typeof r?.name, 'string', '每条规则必须有 name');
    assert.ok(r.name.length > 0, 'name 不应为空');
    assert.ok(['blacklist', 'outsourcing'].includes(r.type), `未知 type: ${r.type}`);
  }
});

test('可访问性：manifest 声明该资源，且覆盖招聘站点', () => {
  const m = readManifest();
  const entries = m.web_accessible_resources || [];
  const hit = entries.find((e) => (e.resources || []).includes(REL));
  assert.ok(hit, `manifest.web_accessible_resources 未声明 ${REL} —— fetch 会失败且无报错`);
  const matches = (hit.matches || []).join(' ');
  for (const host of ['boss.cn', 'zhipin.com']) {
    assert.ok(matches.includes(host), `该资源未覆盖 ${host}，对应的招聘页面拿不到名单`);
  }
});

test('真实消费：把真实文件喂给 loadRules()，命中黑名单且不误伤普通公司', async () => {
  const fileRules = JSON.parse(fs.readFileSync(PKG, 'utf8'));
  const known = fileRules[0].name;

  // 模拟扩展运行环境：getURL 返回真实文件路径，fetch 真的去读磁盘上的那个文件
  const savedChrome = globalThis.chrome;
  const savedFetch = globalThis.fetch;
  globalThis.chrome = { runtime: { getURL: (rel) => 'file://' + path.join(EXT_ROOT, rel) } };
  globalThis.fetch = async (url) => {
    const p = url.replace('file://', '');
    if (!fs.existsSync(p)) return { ok: false, json: async () => null };
    return { ok: true, json: async () => JSON.parse(fs.readFileSync(p, 'utf8')) };
  };

  try {
    const checker = new CompanyRiskChecker();
    const rules = await checker.loadRules();
    assert.equal(rules.length, fileRules.length, '应加载到与包内文件相同条数的规则');
    assert.equal(checker.loaded, true, 'loadRules 后应为已加载状态');

    // 命中：真实公司名带上后缀也要能命中（check 用的是 includes）
    const hit = checker.check(`${known}（北京）有限公司`);
    assert.equal(hit.hit, true, `应命中包内第一条规则「${known}」`);
    assert.equal(hit.name, known);

    // 不误伤
    assert.equal(checker.check('一家不存在的正常科技有限公司').hit, false);
    assert.equal(checker.check('').hit, false);
    assert.equal(checker.check(null).hit, false);
  } finally {
    globalThis.chrome = savedChrome;
    globalThis.fetch = savedFetch;
  }
});

test('降级安全：没有 chrome 环境时不抛错、返回空规则', async () => {
  const savedChrome = globalThis.chrome;
  const savedFetch = globalThis.fetch;
  delete globalThis.chrome;
  delete globalThis.fetch;
  try {
    const checker = new CompanyRiskChecker();
    const rules = await checker.loadRules();
    assert.deepEqual(rules, [], '应静默降级为空规则而不是抛错');
    assert.equal(checker.check('中软国际').hit, false, '无规则时不应误报');
  } finally {
    globalThis.chrome = savedChrome;
    globalThis.fetch = savedFetch;
  }
});
