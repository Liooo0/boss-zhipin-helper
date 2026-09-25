// ============================================================
// company-risk-badge.js — 公司避坑与风险提示徽章（只读消费方）
// 来源：job-hunter datasets/public/blacklist.json 单向规则导出
// 约束：只读、不写回、不联网外联、缺失时静默降级为无功能、不阻塞页面
// ============================================================

import { SELECTORS, findElement, findAllElements } from '../dom-selectors.js';

export class CompanyRiskChecker {
  /**
   * @param {Array<Object>|null} rules 可选初始化规则列表
   */
  constructor(rules = null) {
    this.rules = Array.isArray(rules) ? rules : [];
    this.loaded = Array.isArray(rules) && rules.length > 0;
  }

  /**
   * 安全加载规则：优先传入规则，其次尝试 chrome 本地包内资源或本地 storage，
   * 出现任何异常一律静默降级为空规则，绝不抛错。
   */
  async loadRules(explicitRules = null) {
    if (Array.isArray(explicitRules)) {
      this.rules = explicitRules;
      this.loaded = true;
      return this.rules;
    }

    if (this.loaded && this.rules.length > 0) {
      return this.rules;
    }

    // 1. 尝试从扩展包内静态资源读取
    try {
      if (typeof chrome !== 'undefined' && chrome?.runtime?.getURL) {
        const url = chrome.runtime.getURL('datasets/public/blacklist.json');
        const resp = await fetch(url);
        if (resp.ok) {
          const data = await resp.json();
          if (Array.isArray(data)) {
            this.rules = data;
            this.loaded = true;
            return this.rules;
          }
        }
      }
    } catch {
      // 静默降级
    }

    // 2. 尝试从 chrome.storage.local 读取用户自定义列表
    try {
      if (typeof chrome !== 'undefined' && chrome?.storage?.local?.get) {
        const stored = await chrome.storage.local.get('blacklist_rules');
        if (Array.isArray(stored?.blacklist_rules)) {
          this.rules = stored.blacklist_rules;
          this.loaded = true;
          return this.rules;
        }
      }
    } catch {
      // 静默降级
    }

    // 缺失或失败时静默降级为无功能
    this.rules = [];
    this.loaded = false;
    return this.rules;
  }

  /**
   * 检查公司名称是否命中黑名单/外包名单
   * @param {string} companyName 公司名
   * @returns {{hit: boolean, name?: string, type?: string, reason?: string}}
   */
  check(companyName) {
    if (!companyName || typeof companyName !== 'string' || this.rules.length === 0) {
      return { hit: false };
    }

    const trimmed = companyName.trim();
    for (const rule of this.rules) {
      if (rule?.name && trimmed.includes(rule.name)) {
        return {
          hit: true,
          name: rule.name,
          type: rule.type || 'risk',
          reason: rule.reason || '风险企业',
        };
      }
    }
    return { hit: false };
  }

  /**
   * 构建避坑徽章 DOM 节点
   */
  createBadgeElement(riskInfo) {
    if (!riskInfo?.hit) return null;

    if (typeof document === 'undefined') {
      return null;
    }

    const badge = document.createElement('div');
    badge.className = 'boss-helper-risk-badge';
    badge.dataset.riskCompany = riskInfo.name;
    badge.dataset.riskType = riskInfo.type;

    const label = riskInfo.type === 'blacklist' ? '⛔ 避坑' : '⚠️ 外包';
    badge.textContent = `${label}: ${riskInfo.name} (${riskInfo.reason})`;

    badge.style.cssText = `
      display: inline-block;
      margin-left: 8px;
      padding: 1px 6px;
      font-size: 11px;
      font-weight: 500;
      color: #fff;
      background: ${riskInfo.type === 'blacklist' ? 'rgba(245, 34, 45, 0.92)' : 'rgba(250, 140, 22, 0.92)'};
      border-radius: 3px;
      line-height: 1.4;
      pointer-events: none;
      vertical-align: middle;
      box-shadow: 0 1px 2px rgba(0,0,0,0.1);
    `;
    return badge;
  }
}

export class CompanyRiskBadgeInjector {
  constructor(pageInfo, observerManager, rules = null) {
    this.pageInfo = pageInfo;
    this.observerManager = observerManager;
    this.checker = new CompanyRiskChecker(rules);
    this.processing = false;
  }

  async initialize() {
    try {
      await this.checker.loadRules();
    } catch {
      return;
    }

    if (!this.checker.loaded || this.checker.rules.length === 0) {
      return;
    }

    // 1. 注册列表卡片观察器
    if (this.observerManager && SELECTORS?.jobList?.jobCards?.[0]) {
      this.observerManager.register('risk-badge-job-cards', {
        selector: SELECTORS.jobList.jobCards[0],
        callback: (elements) => this._processCards(elements),
        debounce: 500,
      });
    }

    // 2. 详情页即时检查
    if (this.pageInfo?.pageType === 'JOB_DETAIL') {
      this._checkDetailCompany();
    }

    // 3. 初始扫描已有卡片
    setTimeout(() => this._scanExistingCards(), 600);
  }

  _scanExistingCards() {
    if (typeof document === 'undefined') return;
    const cards = findAllElements(SELECTORS.jobList.jobCards);
    if (cards.length > 0) {
      this._processCards(cards);
    }
  }

  _processCards(cards) {
    if (this.processing || !Array.isArray(cards)) return;
    this.processing = true;

    try {
      for (const card of cards) {
        if (!card || card.querySelector?.('.boss-helper-risk-badge')) continue;

        const companyEl = findElement(SELECTORS.jobList.jobCardCompany, card) ||
                          card.querySelector?.('.company-name') ||
                          card.querySelector?.('.company-text') ||
                          card.querySelector?.('[class*="company"]');
        const companyName = companyEl?.textContent?.trim() || '';
        if (!companyName) continue;

        const risk = this.checker.check(companyName);
        if (risk.hit) {
          const badge = this.checker.createBadgeElement(risk);
          if (badge) {
            if (companyEl.parentNode) {
              companyEl.parentNode.insertBefore(badge, companyEl.nextSibling);
            } else {
              card.appendChild(badge);
            }
          }
        }
      }
    } catch {
      // 静默降级
    } finally {
      this.processing = false;
    }
  }

  _checkDetailCompany() {
    try {
      if (typeof document === 'undefined') return;
      if (document.querySelector('.boss-helper-risk-badge')) return;

      const compEl = findElement(SELECTORS.jobDetail.companyName);
      const companyName = compEl?.textContent?.trim() || '';
      if (!companyName) return;

      const risk = this.checker.check(companyName);
      if (risk.hit) {
        const badge = this.checker.createBadgeElement(risk);
        if (badge && compEl.parentNode) {
          compEl.parentNode.insertBefore(badge, compEl.nextSibling);
        }
      }
    } catch {
      // 静默降级
    }
  }

  destroy() {
    try {
      this.observerManager?.unregister?.('risk-badge-job-cards');
      if (typeof document !== 'undefined') {
        document.querySelectorAll('.boss-helper-risk-badge').forEach(b => b.remove());
      }
    } catch {
      // ignore
    }
  }
}
