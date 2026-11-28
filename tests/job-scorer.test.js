import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  decodeSalaryText,
  parseSalaryLow,
  parseSalaryHigh,
  normalizeCity,
  scoreJob,
  buildVerifyScheduleScript,
  JobScorer,
} from '../src/shared/job-scorer.js';
import { JobScoreHud } from '../src/content/features/job-score-hud.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');
const SUITE_RULES_REL = 'datasets/public/suite_rules.json';
const SUITE_RULES_PATH = path.join(EXT_ROOT, SUITE_RULES_REL);

function loadRealRules() {
  return JSON.parse(fs.readFileSync(SUITE_RULES_PATH, 'utf8'));
}

test('打包契约：扩展包内含 suite_rules.json 且 manifest 正确声明', () => {
  assert.ok(fs.existsSync(SUITE_RULES_PATH), '缺少 datasets/public/suite_rules.json');
  const rules = loadRealRules();
  assert.ok(rules.pareto_profiles, '缺少 pareto_profiles');
  assert.ok(rules.salary_bands, '缺少 salary_bands');
  assert.ok(Array.isArray(rules.company_blacklist));

  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_ROOT, 'manifest.json'), 'utf8'));
  const war = manifest.web_accessible_resources || [];
  const hit = war.find((entry) => (entry.resources || []).includes(SUITE_RULES_REL));
  assert.ok(hit, 'manifest.web_accessible_resources 必须声明 suite_rules.json');
  const matches = (hit.matches || []).join(' ');
  assert.ok(matches.includes('zhipin.com'));
  assert.ok(matches.includes('boss.cn'));
});

test('薪资解析：BOSS PUA 字体数字解码与多单位换算', () => {
  // 0xE031..0xE03A -> 0..9: 1->E032, 2->E033, 8->E039
  const pua1 = '\uE032\uE033-\uE032\uE039K';
  assert.equal(decodeSalaryText(pua1), '12-18K');
  assert.equal(parseSalaryLow(pua1), 12);
  assert.equal(parseSalaryHigh(pua1), 18);

  // 0xE600..0xE609 -> 0..9: 1->E601, 5->E605, 0->E600
  const pua2 = '\uE601\uE605-\uE602\uE600K·14薪';
  assert.equal(decodeSalaryText(pua2), '15-20K·14薪');
  assert.equal(parseSalaryLow(pua2), 15);
  assert.equal(parseSalaryHigh(pua2), 20);

  // 万·N薪
  assert.equal(parseSalaryLow('1.5-2.5万·14薪'), 15);
  assert.equal(parseSalaryHigh('1.5-2.5万·14薪'), 25);

  // 万/年
  assert.equal(parseSalaryLow('18-24万/年'), 15);
  assert.equal(parseSalaryHigh('18-24万/年'), 20);

  // 元/天 & 元/日
  assert.equal(parseSalaryLow('300-500元/天'), 6.6);
  assert.equal(parseSalaryHigh('300-500元/日'), 11);

  // 元/月 & 元 & 逗号
  assert.equal(parseSalaryLow('8,000-12,000元/月'), 8);
  assert.equal(parseSalaryHigh('8,000-12,000元/月'), 12);
  assert.equal(parseSalaryLow('6000元'), 6);
  assert.equal(parseSalaryHigh('6000元'), 6);

  // 面议
  assert.equal(parseSalaryLow('面议'), 0);
  assert.equal(parseSalaryHigh('面议'), 0);
});

test('城市归一化：提取区县之前的主城市', () => {
  assert.equal(normalizeCity('深圳·南山区·科技园'), '深圳');
  assert.equal(normalizeCity('北京市朝阳区'), '北京');
  assert.equal(normalizeCity('广州 天河区'), '广州');
  assert.equal(normalizeCity('成都'), '成都');
  assert.equal(normalizeCity(''), '');
});

test('JobScorer.loadRules：显式 / 包内 fetch / storage / 无环境静默降级', async () => {
  const rules = loadRealRules();

  // 1. 显式规则
  const s1 = new JobScorer();
  await s1.loadRules(rules);
  assert.equal(s1.loaded, true);

  // 2. chrome.runtime.getURL + fetch
  const savedChrome = globalThis.chrome;
  const savedFetch = globalThis.fetch;
  try {
    globalThis.chrome = { runtime: { getURL: (rel) => 'file://' + path.join(EXT_ROOT, rel) } };
    globalThis.fetch = async (url) => {
      const p = url.replace('file://', '');
      return { ok: true, json: async () => JSON.parse(fs.readFileSync(p, 'utf8')) };
    };
    const s2 = new JobScorer();
    const loaded = await s2.loadRules();
    assert.equal(s2.loaded, true);
    assert.deepEqual(loaded.pareto_profiles.home_local_cities, ['深圳', '广州']);

    // 3. chrome.storage.local 兜底
    globalThis.fetch = async () => ({ ok: false });
    globalThis.chrome = {
      runtime: { getURL: () => 'invalid://url' },
      storage: { local: { get: async () => ({ suite_rules: rules }) } },
    };
    const s3 = new JobScorer();
    await s3.loadRules();
    assert.equal(s3.loaded, true);

    // 4. 无环境静默降级
    delete globalThis.chrome;
    delete globalThis.fetch;
    const s4 = new JobScorer();
    const fallback = await s4.loadRules();
    assert.equal(fallback, null);
    assert.equal(s4.loaded, false);
    assert.equal(s4.score({ title: 'AI应用工程师', city: '深圳', salary: '15-20K' }).tier, 'D');
  } finally {
    globalThis.chrome = savedChrome;
    globalThis.fetch = savedFetch;
  }
});

test('红线过滤：覆盖所有 suite_rules 维度并允许应届生白名单', () => {
  const rules = loadRealRules();

  // 公司黑名单 / 外包 / 行业红线
  assert.equal(scoreJob({ title: 'AI应用', company: '深圳市法本信息技术有限公司', salary: '15K', city: '深圳' }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI应用', company: '中软国际科技', salary: '15K', city: '深圳' }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI应用', company: '某人力资源服务公司', salary: '15K', city: '深圳' }, rules).tier, 'REDLINE');

  // 作息/文化/兼职/多岗外包话术
  const workdayHit = scoreJob({ title: 'AI应用工程师', company: '示例科技', salary: '15K', city: '深圳', description: '接受大小周排班' }, rules);
  assert.equal(workdayHit.tier, 'REDLINE');
  assert.equal(workdayHit.scheduleStatus, 'REDLINE');
  assert.equal(workdayHit.dimCard, true);
  assert.ok(workdayHit.badge.startsWith('⛔ 红线·'));

  assert.equal(scoreJob({ title: 'AI应用', company: '示例科技', salary: '15K', city: '深圳', description: '提倡狼性文化' }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI应用', company: '示例科技', salary: '15K', city: '深圳', tags: ['纯提成'] }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI应用', company: '示例科技', salary: '15K', city: '深圳', description: '多岗急招欢迎投递' }, rules).tier, 'REDLINE');

  // 标题人群与禁区词（校招拦截，应届生放行）
  assert.equal(scoreJob({ title: 'AI应用校招工程师', company: '示例科技', salary: '15K', city: '深圳' }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI应用工程师（应届生可投）', company: '示例科技', salary: '12-16K', city: '深圳' }, rules).tier, 'A');
  assert.equal(scoreJob({ title: '后端开发工程师', company: '示例科技', salary: '15K', city: '深圳' }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI技术总监', company: '示例科技', salary: '40K', city: '深圳' }, rules).tier, 'REDLINE');

  // 正文排除词 & 薪资上下限红线
  assert.equal(scoreJob({ title: 'AI应用工程师', company: '示例科技', salary: '15K', city: '深圳', description: '需长期出差驻场' }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI应用工程师', company: '示例科技', salary: '3-4K', city: '深圳' }, rules).tier, 'REDLINE');
  assert.equal(scoreJob({ title: 'AI应用工程师', company: '示例科技', salary: '65-80K', city: '深圳' }, rules).tier, 'REDLINE');
});

test('帕累托 A/B/C/D 分级：列表卡片无 JD 也可正确分级', () => {
  const rules = loadRealRules();

  // A 档：大湾区核心城市 + 主赛道 + >=8K 或面议
  const a1 = scoreJob({ title: 'AI应用开发工程师', company: '示例创新科技', salary: '12-18K', city: '深圳·南山区' }, rules);
  assert.equal(a1.tier, 'A');
  assert.equal(a1.badge, '🟢 A档·均衡主攻');

  const a2 = scoreJob({ title: '大模型应用交付工程师', company: '示例创新科技', salary: '面议', city: '佛山' }, rules);
  assert.equal(a2.tier, 'A');

  // B 档：远程 >=12K / 一线 >=15K / 新一线 >=12K
  const bRemote = scoreJob({ title: 'AI Agent工程师', company: '示例远程科技', salary: '13-18K', city: '杭州', tags: ['远程办公'] }, rules);
  assert.equal(bRemote.tier, 'B');
  assert.equal(bRemote.badge, '🔵 B档·高薪补距离');

  const bTier1 = scoreJob({ title: 'RAG知识库工程师', company: '示例一线科技', salary: '16-22K', city: '上海市' }, rules);
  assert.equal(bTier1.tier, 'B');

  const bNewTier1 = scoreJob({ title: 'Dify工作流工程师', company: '示例新一线科技', salary: '12-16K', city: '成都·高新区' }, rules);
  assert.equal(bNewTier1.tier, 'B');

  // C 档：广深 + 主/辅赛道 + 双休已确认 + 稳定信号 + 6~8K
  const c1 = scoreJob({
    title: '数字化实施顾问',
    company: '示例国资信息公司',
    salary: '7-8K',
    city: '广州·越秀区',
    description: '国企正式员工，周末双休，准时下班，五险一金齐全',
  }, rules);
  assert.equal(c1.tier, 'C');
  assert.equal(c1.scheduleStatus, 'CONFIRMED_DOUBLE_REST');
  assert.equal(c1.badge, '🟡 C档·低薪换事少');

  // D 档：过红线但不满足 A/B/C
  const d1 = scoreJob({ title: '产品运营专员', company: '示例常规公司', salary: '9-11K', city: '上海' }, rules);
  assert.equal(d1.tier, 'D');
  assert.equal(d1.badge, '⚪ D档·观察');
});

test('buildVerifyScheduleScript：根据作息状态、语气与面议生成核实话术', () => {
  const unknownPro = buildVerifyScheduleScript(
    { positionName: 'AI应用工程师', salary: '12-16K' },
    { scheduleStatus: 'UNKNOWN', salaryLowK: 12 },
    'professional'
  );
  assert.ok(unknownPro.includes('双休'));
  assert.ok(unknownPro.includes('大小周'));
  assert.ok(unknownPro.includes('加班费') || unknownPro.includes('调休'));
  assert.ok(!unknownPro.includes('面议'));

  const confirmedHuman = buildVerifyScheduleScript(
    { positionName: 'Agent开发', salary: '面议' },
    { scheduleStatus: 'CONFIRMED_DOUBLE_REST', salaryLowK: 0 },
    'human'
  );
  assert.ok(confirmedHuman.includes('哈喽'));
  assert.ok(confirmedHuman.includes('双休'));
  assert.ok(confirmedHuman.includes('面议'));

  const redlineScript = buildVerifyScheduleScript(
    { positionName: 'AI交付', salary: '14-18K' },
    { scheduleStatus: 'REDLINE', primaryRedline: '大小周', salaryLowK: 14 },
    'professional'
  );
  assert.ok(redlineScript.includes('大小周'));
  assert.ok(redlineScript.includes('调休'));
});

test('JobScoreHud：列表分级徽章、红线灰显/隐藏切换与详情页 HUD 注入', async () => {
  class MockClassList {
    constructor(el) { this.el = el; }
    _list() { return (this.el.className || '').split(/\s+/).filter(Boolean); }
    add(...names) {
      const s = new Set(this._list());
      for (const n of names) s.add(n);
      this.el.className = Array.from(s).join(' ');
    }
    remove(...names) {
      const s = new Set(this._list());
      for (const n of names) s.delete(n);
      this.el.className = Array.from(s).join(' ');
    }
    toggle(name, force) {
      const has = this.contains(name);
      const next = force !== undefined ? Boolean(force) : !has;
      if (next) this.add(name);
      else this.remove(name);
      return next;
    }
    contains(name) { return this._list().includes(name); }
  }

  class MockNode {
    constructor(tagName = 'div') {
      this.tagName = tagName.toUpperCase();
      this.className = '';
      this.classList = new MockClassList(this);
      this._text = '';
      this.title = '';
      this.type = '';
      this.checked = false;
      this.dataset = {};
      this.style = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
    }
    get textContent() {
      if (this.children.length === 0) return this._text;
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(v) {
      this._text = String(v ?? '');
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    insertBefore(newChild, refChild) {
      newChild.parentNode = this;
      const idx = this.children.indexOf(refChild);
      if (idx === -1) this.children.push(newChild);
      else this.children.splice(idx, 0, newChild);
      return newChild;
    }
    remove() {
      if (this.parentNode) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx !== -1) this.parentNode.children.splice(idx, 1);
        this.parentNode = null;
      }
    }
    addEventListener(ev, fn) { this.listeners.set(ev, fn); }
    _matchSingle(sel) {
      if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
      if (sel === '[class*="company"]') return this.className.includes('company');
      if (sel === '[class*="salary"]') return this.className.includes('salary');
      if (sel === '[class*="location"]') return this.className.includes('location');
      return this.tagName.toLowerCase() === sel.toLowerCase();
    }
    _match(sel) {
      const tokens = sel.trim().split(/\s+/);
      if (tokens.length === 1) return this._matchSingle(tokens[0]);
      if (!this._matchSingle(tokens[tokens.length - 1])) return false;
      let cur = this.parentNode;
      let ti = tokens.length - 2;
      while (cur && ti >= 0) {
        if (cur._matchSingle(tokens[ti])) ti--;
        cur = cur.parentNode;
      }
      return ti < 0;
    }
    querySelector(sel) {
      for (const part of sel.split(',').map(s => s.trim())) {
        const found = this._find(n => n._match(part));
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(sel) {
      const out = [];
      const parts = sel.split(',').map(s => s.trim());
      this._collect(n => parts.some(p => n._match(p)), out);
      return out;
    }
    _find(pred) {
      for (const c of this.children) {
        if (pred(c)) return c;
        const f = c._find(pred);
        if (f) return f;
      }
      return null;
    }
    _collect(pred, out) {
      for (const c of this.children) {
        if (pred(c)) out.push(c);
        c._collect(pred, out);
      }
    }
  }

  const savedDoc = globalThis.document;
  const body = new MockNode('body');
  globalThis.document = {
    body,
    createElement: (tag) => new MockNode(tag),
    querySelector: (s) => body.querySelector(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
  };

  try {
    const rules = loadRealRules();
    const hud = new JobScoreHud({ pageType: 'job_list' }, null, rules);
    await hud.initialize();
    clearTimeout(hud._scanTimer);

    const makeCard = (title, comp, sal, loc) => {
      const card = new MockNode('li');
      card.className = 'job-card-wrapper';
      const tWrap = new MockNode('div');
      tWrap.className = 'job-name';
      const a = new MockNode('a');
      a.textContent = title;
      tWrap.appendChild(a);
      const cWrap = new MockNode('div');
      cWrap.className = 'company-name';
      const ca = new MockNode('a');
      ca.textContent = comp;
      cWrap.appendChild(ca);
      const sWrap = new MockNode('span');
      sWrap.className = 'salary-text';
      sWrap.textContent = sal;
      const lWrap = new MockNode('span');
      lWrap.className = 'job-area';
      lWrap.textContent = loc;
      card.appendChild(tWrap);
      card.appendChild(cWrap);
      card.appendChild(sWrap);
      card.appendChild(lWrap);
      body.appendChild(card);
      return card;
    };

    const cardA = makeCard('AI应用工程师', '示例科技有限公司', '12-18K', '深圳·南山区');
    const cardRed = makeCard('AI应用工程师', '法本信息科技', '12-18K', '深圳·南山区');

    hud._processCards([cardA, cardRed]);

    const badgeA = cardA.querySelector('.boss-helper-tier-badge');
    assert.equal(badgeA.dataset.tier, 'A');
    assert.equal(badgeA.textContent, '🟢 A档·均衡主攻');
    assert.equal(cardA.classList.contains('boss-helper-card-redline'), false);

    const badgeRed = cardRed.querySelector('.boss-helper-tier-badge');
    assert.equal(badgeRed.dataset.tier, 'REDLINE');
    assert.ok(cardRed.classList.contains('boss-helper-card-redline'));
    assert.equal(cardRed.classList.contains('boss-helper-card-redline-hidden'), false);

    // 默认不勾选隐藏红线，勾选后隐藏红线卡片
    const chk = body.querySelector('.boss-helper-hud-hide-redline');
    assert.equal(chk.checked, false);
    hud.setHideRedlines(true);
    assert.equal(cardRed.classList.contains('boss-helper-card-redline-hidden'), true);
    assert.ok(hud.summaryStatsEl.textContent.includes('A: 1'));
    assert.ok(hud.summaryStatsEl.textContent.includes('红线灰显: 1'));

    hud.destroy();
    assert.equal(body.querySelectorAll('.boss-helper-tier-badge').length, 0);
    assert.equal(cardRed.classList.contains('boss-helper-card-redline'), false);

    // 详情页 HUD 测试
    const detailHeader = new MockNode('div');
    detailHeader.className = 'job-detail-header';
    const nameDiv = new MockNode('div');
    nameDiv.className = 'name';
    const h1 = new MockNode('h1');
    h1.textContent = 'AI应用工程师';
    nameDiv.appendChild(h1);
    const sal = new MockNode('span');
    sal.className = 'salary';
    sal.textContent = '12-16K';
    const loc = new MockNode('span');
    loc.className = 'location';
    loc.textContent = '深圳·南山区';
    const comp = new MockNode('a');
    comp.className = 'company-name';
    comp.textContent = '示例创新科技';
    const desc = new MockNode('div');
    desc.className = 'job-desc';
    desc.textContent = '负责AI Agent工作流落地，周末双休';
    detailHeader.appendChild(nameDiv);
    detailHeader.appendChild(sal);
    detailHeader.appendChild(loc);
    detailHeader.appendChild(comp);
    detailHeader.appendChild(desc);
    body.appendChild(detailHeader);

    const detailHud = new JobScoreHud({ pageType: 'job_detail' }, null, rules);
    await detailHud.initialize();
    clearTimeout(detailHud._detailRetryTimer);

    const strip = body.querySelector('.boss-helper-detail-hud');
    assert.ok(strip, '详情页应注入 .boss-helper-detail-hud');
    assert.equal(strip.dataset.tier, 'A');
    assert.ok(strip.textContent.includes('双休已确认'));
    detailHud.destroy();
  } finally {
    globalThis.document = savedDoc;
  }
});
