import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CompanyRiskChecker, CompanyRiskBadgeInjector } from '../src/content/features/company-risk-badge.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 读取扩展包内的公开规则（打包副本；不要读仓外路径 —— 那样测不出扩展包里到底有没有这个文件）
const blacklistJsonPath = path.resolve(__dirname, '../datasets/public/blacklist.json');

// 简易 Node 原生 DOM 模拟器（供无浏览器环境验证 DOM 徽章注入逻辑）
class MockElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.className = '';
    this.textContent = '';
    this.dataset = {};
    this.style = {};
    this.children = [];
    this.parentNode = null;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(newChild, refChild) {
    newChild.parentNode = this;
    const idx = this.children.indexOf(refChild);
    if (idx === -1) {
      this.children.push(newChild);
    } else {
      this.children.splice(idx, 0, newChild);
    }
    return newChild;
  }

  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  querySelector(selector) {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this._findChild(el => el.className.split(/\s+/).includes(cls));
    }
    if (selector.includes('[class*="company"]')) {
      return this._findChild(el => el.className.includes('company'));
    }
    return null;
  }

  querySelectorAll(selector) {
    const results = [];
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      this._collectChildren(el => el.className.split(/\s+/).includes(cls), results);
    }
    return results;
  }

  _findChild(predicate) {
    for (const child of this.children) {
      if (predicate(child)) return child;
      const found = child._findChild(predicate);
      if (found) return found;
    }
    return null;
  }

  _collectChildren(predicate, out) {
    for (const child of this.children) {
      if (predicate(child)) out.push(child);
      child._collectChildren(predicate, out);
    }
  }
}

// 模拟全局 document
function setupMockDocument() {
  const allCreated = [];
  const root = new MockElement('html');
  const body = new MockElement('body');
  root.appendChild(body);

  globalThis.document = {
    createElement(tag) {
      const el = new MockElement(tag);
      allCreated.push(el);
      return el;
    },
    querySelectorAll(selector) {
      return body.querySelectorAll(selector);
    },
    querySelector(selector) {
      return body.querySelector(selector);
    },
    body,
  };
  return { body, allCreated };
}

test('CompanyRiskChecker: 缺失规则时静默降级', async () => {
  const checker = new CompanyRiskChecker();
  await checker.loadRules(); // 无任何外部环境，静默回退
  assert.equal(checker.loaded, false);
  const result = checker.check('某测试公司');
  assert.equal(result.hit, false);
});

test('CompanyRiskChecker: 载入真实导出的 10 条黑名单规则', () => {
  assert.ok(fs.existsSync(blacklistJsonPath), 'blacklist.json 必须存在');
  const raw = fs.readFileSync(blacklistJsonPath, 'utf-8');
  const rules = JSON.parse(raw);
  assert.equal(rules.length, 10, '导出的规则应恰好包含 10 家公司');

  const checker = new CompanyRiskChecker(rules);
  assert.equal(checker.loaded, true);

  // 1. 命中黑名单 (blacklist)
  const r1 = checker.check('深圳市法本信息技术股份有限公司');
  assert.equal(r1.hit, true);
  assert.equal(r1.name, '法本');
  assert.equal(r1.type, 'blacklist');

  const r2 = checker.check('上海珍岛信息技术有限公司');
  assert.equal(r2.hit, true);
  assert.equal(r2.name, '珍岛');
  assert.equal(r2.type, 'blacklist');

  // 2. 命中外包/人服 (outsourcing)
  const r3 = checker.check('北京中软国际科技服务有限公司');
  assert.equal(r3.hit, true);
  assert.equal(r3.name, '中软国际');
  assert.equal(r3.type, 'outsourcing');

  const r4 = checker.check('软通动力信息技术（集团）股份有限公司');
  assert.equal(r4.hit, true);
  assert.equal(r4.name, '软通动力');
  assert.equal(r4.type, 'outsourcing');

  const r5 = checker.check('外企德科人力资源服务深圳有限公司');
  assert.equal(r5.hit, true);
  assert.equal(r5.name, '外企德科');

  // 3. 未命中安全公司
  const rSafe1 = checker.check('深圳市腾讯计算机系统有限公司');
  assert.equal(rSafe1.hit, false);

  const rSafe2 = checker.check('阿里巴巴（中国）网络技术有限公司');
  assert.equal(rSafe2.hit, false);
});

test('CompanyRiskChecker: 边界输入防御', () => {
  const checker = new CompanyRiskChecker([{ name: '测试公司', type: 'blacklist', reason: '测试' }]);
  assert.equal(checker.check(null).hit, false);
  assert.equal(checker.check('').hit, false);
  assert.equal(checker.check(undefined).hit, false);
});

test('CompanyRiskBadgeInjector: DOM 探针测试（卡片识别与徽章物理注入）', async () => {
  const { body } = setupMockDocument();

  // 载入真实规则
  const raw = fs.readFileSync(blacklistJsonPath, 'utf-8');
  const rules = JSON.parse(raw);
  assert.equal(rules.length, 10);

  const injector = new CompanyRiskBadgeInjector({ pageType: 'JOB_LIST' }, null, rules);
  await injector.initialize();
  assert.equal(injector.checker.loaded, true);

  // 构造 3 个真实 DOM 职位卡片
  // 1. 卡片 A: 法本 (命中黑名单)
  const cardA = new MockElement('li');
  cardA.className = 'job-card-wrapper';
  const compA = new MockElement('div');
  compA.className = 'company-name';
  compA.textContent = '深圳市法本信息技术股份有限公司';
  cardA.appendChild(compA);
  body.appendChild(cardA);

  // 2. 卡片 B: 中软国际 (命中外包)
  const cardB = new MockElement('li');
  cardB.className = 'job-card-wrapper';
  const compB = new MockElement('div');
  compB.className = 'company-name';
  compB.textContent = '北京中软国际科技服务有限公司';
  cardB.appendChild(compB);
  body.appendChild(cardB);

  // 3. 卡片 C: 腾讯 (未命中，安全)
  const cardC = new MockElement('li');
  cardC.className = 'job-card-wrapper';
  const compC = new MockElement('div');
  compC.className = 'company-name';
  compC.textContent = '深圳市腾讯计算机系统有限公司';
  cardC.appendChild(compC);
  body.appendChild(cardC);

  // 执行卡片批处理处理
  injector._processCards([cardA, cardB, cardC]);

  // 验证 卡片 A 注入黑名单避坑徽章
  const badgeA = cardA.querySelector('.boss-helper-risk-badge');
  assert.ok(badgeA, '卡片 A 应包含 .boss-helper-risk-badge');
  assert.equal(badgeA.dataset.riskCompany, '法本');
  assert.equal(badgeA.dataset.riskType, 'blacklist');
  assert.ok(badgeA.textContent.includes('⛔ 避坑: 法本'));

  // 验证 卡片 B 注入外包预警徽章
  const badgeB = cardB.querySelector('.boss-helper-risk-badge');
  assert.ok(badgeB, '卡片 B 应包含 .boss-helper-risk-badge');
  assert.equal(badgeB.dataset.riskCompany, '中软国际');
  assert.equal(badgeB.dataset.riskType, 'outsourcing');
  assert.ok(badgeB.textContent.includes('⚠️ 外包: 中软国际'));

  // 验证 卡片 C 未注入任何徽章
  const badgeC = cardC.querySelector('.boss-helper-risk-badge');
  assert.equal(badgeC, null, '未命中企业严禁注入任何风险徽章');

  // 防重复注入测试：二次调用 _processCards 不应生成重复徽章
  injector._processCards([cardA, cardB]);
  const badgesInA = cardA.querySelectorAll('.boss-helper-risk-badge');
  assert.equal(badgesInA.length, 1, '重复扫描不应导致徽章重复注入');

  // 销毁测试：调用 destroy() 应清理所有徽章
  injector.destroy();
  const remainingBadges = body.querySelectorAll('.boss-helper-risk-badge');
  assert.equal(remainingBadges.length, 0, 'destroy 应清除所有已注入的徽章');
});
