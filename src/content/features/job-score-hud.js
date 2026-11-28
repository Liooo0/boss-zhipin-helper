// ============================================================
// job-score-hud.js — 列表页/详情页岗位帕累托分级 + 红线灰显 HUD
// 安全 DOM API（createElement + textContent），零 raw innerHTML
// ============================================================

import { SELECTORS, findElement, findAllElements } from '../dom-selectors.js';
import { PAGE_TYPES } from '../../shared/constants.js';
import { JobScorer } from '../../shared/job-scorer.js';

const SCHEDULE_LABELS = Object.freeze({
  CONFIRMED_DOUBLE_REST: '✅ 双休已确认',
  REDLINE: '⛔ 作息红线',
  UNKNOWN: '❔ 作息待核实',
});

export class JobScoreHud {
  constructor(pageInfo, observerManager, rules = null) {
    this.pageInfo = pageInfo || {};
    this.observerManager = observerManager;
    this.scorer = new JobScorer(rules);
    this.hideRedlines = false;
    this.collapsed = false;
    this.summaryEl = null;
    this.summaryStatsEl = null;
    this.summaryBodyEl = null;
    this.detailObserver = null;
    this._detailTimer = null;
    this._scanTimer = null;
    this._detailRetryTimer = null;
  }

  async initialize() {
    try {
      await this.scorer.loadRules();
    } catch {
      return;
    }

    if (!this.scorer.loaded || !this.scorer.rules) {
      return;
    }

    const { pageType } = this.pageInfo;
    if (pageType === PAGE_TYPES.JOB_LIST || pageType === PAGE_TYPES.CANDIDATE_HOME || pageType === 'JOB_LIST') {
      this._renderSummaryHud();

      if (this.observerManager && SELECTORS?.jobList?.jobCards?.[0]) {
        this.observerManager.register('job-score-hud-cards', {
          selector: SELECTORS.jobList.jobCards[0],
          callback: (elements) => this._processCards(elements),
          debounce: 400,
        });
      }

      this._watchSearchDetailBox();
      this._scanTimer = setTimeout(() => this._scanExistingCards(), 600);
    }

    if (pageType === PAGE_TYPES.JOB_DETAIL || pageType === 'JOB_DETAIL') {
      this._scoreDetailPage();
      this._detailRetryTimer = setTimeout(() => this._scoreDetailPage(), 800);
    }
  }

  _scanExistingCards() {
    if (typeof document === 'undefined') return;
    const cards = findAllElements(SELECTORS.jobList.jobCards);
    if (cards.length > 0) {
      this._processCards(cards);
    }
  }

  _extractCardJob(card) {
    const titleEl = findElement(SELECTORS.jobList.jobCardTitle, card) ||
      card.querySelector?.('.job-name') ||
      card.querySelector?.('.job-title') ||
      card.querySelector?.('[class*="job-name"]');
    const companyEl = findElement(SELECTORS.jobList.jobCardCompany, card) ||
      card.querySelector?.('.company-name') ||
      card.querySelector?.('.company-text') ||
      card.querySelector?.('[class*="company"]');
    const salaryEl = findElement(SELECTORS.jobList.jobCardSalary, card) ||
      card.querySelector?.('.salary') ||
      card.querySelector?.('[class*="salary"]');
    const locEl = findElement(SELECTORS.jobList.jobCardLocation, card) ||
      card.querySelector?.('.job-area') ||
      card.querySelector?.('.job-location') ||
      card.querySelector?.('[class*="location"]');
    const tagEls = findAllElements(SELECTORS.jobList.jobCardTags, card);

    return {
      titleEl,
      job: {
        title: titleEl?.textContent?.trim() || '',
        company: companyEl?.textContent?.trim() || '',
        salary: salaryEl?.textContent?.trim() || '',
        city: locEl?.textContent?.trim() || '',
        description: '',
        tags: tagEls.map(el => el?.textContent?.trim()).filter(Boolean),
      },
    };
  }

  _processCards(cards) {
    if (!Array.isArray(cards) || !this.scorer.rules) return;

    for (const card of cards) {
      if (!card || card.querySelector?.('.boss-helper-tier-badge')) continue;

      const { titleEl, job } = this._extractCardJob(card);
      if (!job.title && !job.company) continue;

      const result = this.scorer.score(job);
      const badge = document.createElement('span');
      badge.className = `boss-helper-tier-badge boss-helper-tier-${result.tier.toLowerCase()}`;
      badge.dataset.tier = result.tier;
      badge.textContent = result.badge;

      const salaryNote = result.salaryLowK > 0 ? ` | 薪资约${result.salaryLowK}-${result.salaryHighK}K` : '';
      badge.title = `${result.reason}${salaryNote}`;

      if (titleEl?.parentNode) {
        titleEl.parentNode.insertBefore(badge, titleEl.nextSibling);
      } else {
        card.appendChild(badge);
      }

      if (card.dataset) {
        card.dataset.bhTier = result.tier;
      }

      if (result.isRedline) {
        card.classList?.add('boss-helper-card-redline');
        if (this.hideRedlines) {
          card.classList?.add('boss-helper-card-redline-hidden');
        }
      }
    }

    this._refreshSummaryCounts();
  }

  _refreshSummaryCounts() {
    if (!this.summaryStatsEl || typeof document === 'undefined') return;
    const counts = { A: 0, B: 0, C: 0, D: 0, REDLINE: 0 };
    const badges = document.querySelectorAll('.boss-helper-tier-badge');
    for (const b of badges) {
      const t = b?.dataset?.tier;
      if (t && Object.prototype.hasOwnProperty.call(counts, t)) {
        counts[t] += 1;
      }
    }
    this.summaryStatsEl.textContent =
      `A: ${counts.A} · B: ${counts.B} · C: ${counts.C} · D: ${counts.D} · 红线灰显: ${counts.REDLINE}`;
  }

  _renderSummaryHud() {
    if (typeof document === 'undefined' || !document.body) return;
    if (document.querySelector('.boss-helper-hud-summary')) return;

    const root = document.createElement('div');
    root.className = 'boss-helper-hud-summary';

    const header = document.createElement('div');
    header.className = 'boss-helper-hud-header';

    const title = document.createElement('span');
    title.className = 'boss-helper-hud-title';
    title.textContent = '📊 岗位分级';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'boss-helper-hud-collapse';
    toggleBtn.textContent = '−';
    toggleBtn.title = '折叠/展开分级统计';

    header.appendChild(title);
    header.appendChild(toggleBtn);

    const body = document.createElement('div');
    body.className = 'boss-helper-hud-body';

    const stats = document.createElement('div');
    stats.className = 'boss-helper-hud-stats';
    stats.textContent = 'A: 0 · B: 0 · C: 0 · D: 0 · 红线灰显: 0';

    const filterLabel = document.createElement('label');
    filterLabel.className = 'boss-helper-hud-filter';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'boss-helper-hud-hide-redline';
    checkbox.checked = false;

    const labelText = document.createElement('span');
    labelText.textContent = '隐藏红线';

    filterLabel.appendChild(checkbox);
    filterLabel.appendChild(labelText);

    body.appendChild(stats);
    body.appendChild(filterLabel);

    root.appendChild(header);
    root.appendChild(body);
    document.body.appendChild(root);

    toggleBtn.addEventListener('click', () => {
      this.collapsed = !this.collapsed;
      body.style.display = this.collapsed ? 'none' : '';
      toggleBtn.textContent = this.collapsed ? '+' : '−';
    });

    checkbox.addEventListener('change', (e) => {
      this.setHideRedlines(Boolean(e.target.checked));
    });

    this.summaryEl = root;
    this.summaryStatsEl = stats;
    this.summaryBodyEl = body;
  }

  setHideRedlines(hide) {
    this.hideRedlines = Boolean(hide);
    if (typeof document === 'undefined') return;
    const redlineCards = document.querySelectorAll('.boss-helper-card-redline');
    for (const card of redlineCards) {
      card.classList.toggle('boss-helper-card-redline-hidden', this.hideRedlines);
    }
  }

  _watchSearchDetailBox() {
    if (typeof document === 'undefined' || !document.body || typeof MutationObserver !== 'function') {
      return;
    }

    this.detailObserver?.disconnect();
    this.detailObserver = new MutationObserver(() => {
      clearTimeout(this._detailTimer);
      this._detailTimer = setTimeout(() => {
        const box = document.querySelector('.job-detail-box');
        if (box) {
          this._scoreSearchDetailBox(box);
        }
      }, 300);
    });
    this.detailObserver.observe(document.body, { childList: true, subtree: true });
  }

  _scoreSearchDetailBox(box) {
    if (!box || !this.scorer.rules) return;
    const sel = SELECTORS.searchDetail;
    const title = findElement(sel.positionName, box)?.textContent?.trim() || '';
    const company = findElement(sel.companyName, box)?.textContent?.trim() || '';
    const salary = findElement(sel.salary, box)?.textContent?.trim() || '';
    const city = findElement(sel.location, box)?.textContent?.trim() || '';
    const description = findElement(sel.jobDescription, box)?.innerText?.trim() ||
      findElement(sel.jobDescription, box)?.textContent?.trim() || '';

    if (!title && !description) return;

    const result = this.scorer.score({ title, company, salary, city, description });
    const anchor = findElement(sel.positionName, box)?.parentNode || box;
    this._renderDetailHudStrip(box, anchor, result);
  }

  _scoreDetailPage() {
    if (typeof document === 'undefined' || !this.scorer.rules) return;
    const titleEl = findElement(SELECTORS.jobDetail.positionName);
    const compEl = findElement(SELECTORS.jobDetail.companyName);
    const salEl = findElement(SELECTORS.jobDetail.salary);
    const locEl = findElement(SELECTORS.jobDetail.location);
    const descEl = findElement(SELECTORS.jobDetail.jobDescription);

    const title = titleEl?.textContent?.trim() || '';
    const company = compEl?.textContent?.trim() || '';
    const salary = salEl?.textContent?.trim() || '';
    const city = locEl?.textContent?.trim() || '';
    const description = descEl?.innerText?.trim() || descEl?.textContent?.trim() || '';

    if (!title && !description) return;

    const result = this.scorer.score({ title, company, salary, city, description });
    const container = document.querySelector('.job-detail-header') ||
      document.querySelector('.detail-content') ||
      titleEl?.parentNode ||
      document.body;
    this._renderDetailHudStrip(document, container, result);
  }

  _renderDetailHudStrip(scope, container, result) {
    if (!container || typeof document === 'undefined') return;
    const existing = scope.querySelector?.('.boss-helper-detail-hud');
    if (existing) existing.remove();

    const strip = document.createElement('div');
    strip.className = `boss-helper-detail-hud boss-helper-detail-tier-${result.tier.toLowerCase()}`;
    strip.dataset.tier = result.tier;

    const tierSpan = document.createElement('span');
    tierSpan.className = `boss-helper-tier-badge boss-helper-tier-${result.tier.toLowerCase()}`;
    tierSpan.textContent = result.badge;

    const schedSpan = document.createElement('span');
    schedSpan.className = 'boss-helper-detail-pill';
    schedSpan.textContent = SCHEDULE_LABELS[result.scheduleStatus] || SCHEDULE_LABELS.UNKNOWN;

    const salarySpan = document.createElement('span');
    salarySpan.className = 'boss-helper-detail-pill';
    salarySpan.textContent = result.salaryLowK > 0
      ? `💰 ${result.salaryLowK}-${result.salaryHighK}K`
      : '💰 面议/待确认';

    const reasonSpan = document.createElement('span');
    reasonSpan.className = 'boss-helper-detail-reason';
    reasonSpan.textContent = result.reason;

    strip.appendChild(tierSpan);
    strip.appendChild(schedSpan);
    strip.appendChild(salarySpan);
    strip.appendChild(reasonSpan);

    container.appendChild(strip);
  }

  destroy() {
    clearTimeout(this._scanTimer);
    clearTimeout(this._detailTimer);
    clearTimeout(this._detailRetryTimer);
    this.detailObserver?.disconnect?.();
    this.observerManager?.unregister?.('job-score-hud-cards');

    if (typeof document !== 'undefined') {
      document.querySelectorAll('.boss-helper-tier-badge, .boss-helper-hud-summary, .boss-helper-detail-hud')
        .forEach(el => el.remove());
      document.querySelectorAll('.boss-helper-card-redline').forEach(card => {
        card.classList.remove('boss-helper-card-redline', 'boss-helper-card-redline-hidden');
      });
    }
  }
}
