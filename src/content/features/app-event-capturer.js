// ============================================================
// app-event-capturer.js — 捕获真实投递（立即沟通）、原生收藏和消息事件
// ============================================================

import { SELECTORS, findElement, resolvePlatform } from '../dom-selectors.js';
import { PAGE_TYPES } from '../../shared/constants.js';
import { MSG, SOURCE, buildMessage } from '../../shared/message-protocol.js';
import { normalizeCity } from '../../shared/job-scorer.js';
import { sendToBackground, extractJobIdFromElement, extractConversationIdFromUrl } from '../../shared/utils.js';

export class AppEventCapturer {
  constructor(pageInfo, observerManager) {
    this.pageInfo = pageInfo;
    this.observerManager = observerManager;
    this.capturedMessages = new Map(); // 消息去重
    this._onDocumentClick = this._onDocumentClick.bind(this);
    this._clickBound = false;
  }

  initialize() {
    const { pageType } = this.pageInfo;

    if (
      pageType === PAGE_TYPES.JOB_DETAIL ||
      pageType === PAGE_TYPES.JOB_LIST ||
      pageType === PAGE_TYPES.CANDIDATE_HOME
    ) {
      this._bindActionButtons();
    }

    if (pageType === PAGE_TYPES.CHAT) {
      this._bindChatObserver();
    }
  }

  /**
   * 绑定"立即沟通"和原生"收藏/感兴趣"按钮点击事件
   */
  _bindActionButtons() {
    if (this._clickBound || typeof document === 'undefined') return;
    this._clickBound = true;
    document.addEventListener('click', this._onDocumentClick, true);
  }

  _onDocumentClick(e) {
    const target = e?.target;
    if (!target) return;
    // 忽略插件自身悬浮窗内部的点击
    if (target.closest?.('#bh-ai-assistant')) return;

    if (this._isCommunicateTrigger(target)) {
      this._onCommunicateClick(e);
      return;
    }

    if (this._isFavoriteTrigger(target)) {
      this._onFavoriteClick(e);
    }
  }

  _isCommunicateTrigger(target) {
    if (target.closest?.('a[ka*="start-im"], a.btn-start-chat, a.btn-start-im')) {
      return true;
    }
    const textEl = target.closest?.('a, button');
    const text = textEl?.textContent?.trim() || '';
    return text.includes('立即沟通') || text.includes('继续沟通');
  }

  _isFavoriteTrigger(target) {
    if (target.closest?.('a[ka*="collect"], .btn-interest, [class*="collect"]')) {
      return true;
    }
    const textEl = target.closest?.('a, button');
    const text = textEl?.textContent?.trim() || '';
    return text === '收藏' || text === '感兴趣' || text.includes('收藏职位');
  }

  /**
   * 处理"立即沟通"点击
   */
  async _onCommunicateClick(event) {
    try {
      const jobInfo = this._extractJobInfo(event?.target);
      window.__bhDebug?.('log', '捕获投递事件: jobId=' + jobInfo.jobId + ' position=' + jobInfo.positionName);

      if (!jobInfo.jobId) {
        window.__bhDebug?.('warn', '无法提取jobId，跳过记录');
        return;
      }

      const key = `apply-${jobInfo.jobId}`;
      if (this._isDuplicate(key, 3000)) return;

      const application = {
        id: `${jobInfo.jobId}_${Date.now()}`,
        jobId: jobInfo.jobId,
        positionId: jobInfo.jobId,
        jobTitle: jobInfo.positionName,
        companyName: jobInfo.companyName,
        companyId: '',
        salary: jobInfo.salary,
        city: jobInfo.city,
        platform: jobInfo.platform,
        jdText: jobInfo.jdText,
        recordSource: 'communicate',
        applyTime: Date.now(),
        status: 'sent',
        lastUpdated: Date.now(),
        url: jobInfo.url,
        conversationId: null,
        greetingUsed: '',
        notes: '',
      };

      const result = await sendToBackground(buildMessage(MSG.RECORD_APPLICATION, application, SOURCE.CONTENT));
      if (result?.success) {
        window.__bhDebug?.('log', '✅ 投递已记录: ' + application.jobTitle + ' @ ' + application.companyName);
      } else {
        window.__bhDebug?.('warn', '投递记录返回失败: ' + JSON.stringify(result));
      }
    } catch (err) {
      window.__bhDebug?.('error', '记录投递失败: ' + (err?.message || JSON.stringify(err) || '未知错误'));
    }
  }

  /**
   * 处理原生"收藏 / 感兴趣"点击
   */
  async _onFavoriteClick(event) {
    try {
      const jobInfo = this._extractJobInfo(event?.target);
      if (!jobInfo.positionName && !jobInfo.companyName && !jobInfo.jobId) return;

      const dedupKey = `fav-${jobInfo.jobId || `${jobInfo.companyName}|${jobInfo.positionName}`}`;
      if (this._isDuplicate(dedupKey, 3000)) return;

      const favoritePayload = {
        jobId: jobInfo.jobId,
        positionName: jobInfo.positionName,
        companyName: jobInfo.companyName,
        salary: jobInfo.salary,
        city: jobInfo.city,
        location: jobInfo.location,
        platform: jobInfo.platform,
        description: jobInfo.jdText,
        jdText: jobInfo.jdText,
        url: jobInfo.url,
        recordSource: 'favorite',
        favoritedAt: Date.now(),
      };

      const result = await sendToBackground(buildMessage(MSG.RECORD_FAVORITE, favoritePayload, SOURCE.CONTENT));
      if (result?.success) {
        window.__bhDebug?.('log', '⭐ 已记录原生收藏: ' + favoritePayload.positionName + ' @ ' + favoritePayload.companyName);
      }
    } catch (err) {
      window.__bhDebug?.('error', '记录收藏失败: ' + (err?.message || '未知错误'));
    }
  }

  /**
   * 绑定聊天页的消息监听
   */
  _bindChatObserver() {
    this.observerManager.register('chat-messages', {
      selector: SELECTORS.chat.messageItems[0],
      callback: (elements) => this._handleNewMessageElements(elements),
      debounce: 500,
    });
  }

  /**
   * 处理新检测到的消息元素
   */
  _handleNewMessageElements(elements) {
    for (const el of elements) {
      if (this._isDuplicate(`msg-${el.dataset?.msgId || el.textContent?.substring(0, 20)}`, 60000)) {
        continue;
      }

      const msgData = this._extractMessageFromElement(el);
      if (!msgData || !msgData.content) continue;

      const conversationId = this.pageInfo.conversationId ||
        extractConversationIdFromUrl(window.location.href);

      const message = {
        id: `${conversationId || 'chat'}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
        conversationId: conversationId || 'unknown',
        role: msgData.role,
        content: msgData.content,
        timestamp: msgData.timestamp || Date.now(),
        classification: null,
        classificationConfidence: 0,
        classificationSource: null,
        replySuggested: null,
        replyUsed: false,
      };

      sendToBackground(buildMessage(MSG.RECORD_MESSAGE, message))
        .catch(err => console.debug('[BossHelper] Message recording deferred:', err.message));
    }
  }

  // ==================== 工具方法 ====================

  /**
   * 从详情页或搜索页右侧详情抽屉提取职位信息
   */
  _extractJobInfo(triggerEl = null) {
    const searchBox = triggerEl?.closest?.('.job-detail-box') ||
      (this.pageInfo.pageType !== PAGE_TYPES.JOB_DETAIL ? document.querySelector?.('.job-detail-box') : null);

    if (searchBox) {
      const sel = SELECTORS.searchDetail;
      const positionName = this._safeText(findElement(sel.positionName, searchBox));
      const companyName = this._safeText(findElement(sel.companyName, searchBox));
      const salary = this._safeText(findElement(sel.salary, searchBox));
      const location = this._safeText(findElement(sel.location, searchBox));
      const jdText = this._safeText(findElement(sel.jobDescription, searchBox)).substring(0, 2000);
      const jobId = extractJobIdFromElement(searchBox) ||
        extractJobIdFromElement(triggerEl) ||
        this.pageInfo.jobId ||
        `unknown_${Date.now()}`;

      return {
        positionName,
        companyName,
        salary,
        location,
        city: normalizeCity(location),
        platform: resolvePlatform(window.location.href),
        jdText,
        jobId,
        url: window.location.href,
      };
    }

    return this._extractJobInfoFromDetail();
  }

  /**
   * 从职位详情页提取职位信息
   */
  _extractJobInfoFromDetail() {
    const positionName = this._safeText(findElement(SELECTORS.jobDetail.positionName));
    const companyName = this._safeText(findElement(SELECTORS.jobDetail.companyName));
    const salary = this._safeText(findElement(SELECTORS.jobDetail.salary));
    const location = this._safeText(findElement(SELECTORS.jobDetail.location));
    const jdEl = findElement(SELECTORS.jobDetail.jobDescription);
    const jdText = (jdEl?.innerText || jdEl?.textContent || '').trim().substring(0, 2000);
    const jobId = extractJobIdFromElement(document.body) ||
      this.pageInfo.jobId ||
      `unknown_${Date.now()}`;

    return {
      positionName,
      companyName,
      salary,
      location,
      city: normalizeCity(location),
      platform: resolvePlatform(window.location.href),
      jdText,
      jobId,
      url: window.location.href,
    };
  }

  /**
   * 从消息 DOM 元素提取消息数据
   */
  _extractMessageFromElement(el) {
    const isHr = el.classList.contains('hr') ||
      el.classList.contains('msg-receive') ||
      el.querySelector('[class*="hr"]') !== null ||
      el.getAttribute('class')?.includes('receive');

    const isUser = el.classList.contains('user') ||
      el.classList.contains('msg-send') ||
      el.getAttribute('class')?.includes('send') ||
      el.getAttribute('class')?.includes('self');

    const textEl = findElement(SELECTORS.chat.messageText, el);
    const content = textEl?.textContent?.trim() || '';

    const timeEl = findElement(SELECTORS.chat.messageTime, el);
    const timeText = timeEl?.textContent?.trim() || '';

    return {
      role: isHr ? 'hr' : (isUser ? 'user' : 'unknown'),
      content,
      timestamp: this._parseTime(timeText) || Date.now(),
    };
  }

  /**
   * 去重检查
   */
  _isDuplicate(key, windowMs) {
    const lastTime = this.capturedMessages.get(key);
    if (lastTime && Date.now() - lastTime < windowMs) return true;
    this.capturedMessages.set(key, Date.now());
    if (this.capturedMessages.size > 500) {
      const cutoff = Date.now() - 60000;
      for (const [k, t] of this.capturedMessages) {
        if (t < cutoff) this.capturedMessages.delete(k);
      }
    }
    return false;
  }

  _safeText(el) {
    return el?.textContent?.trim() || '';
  }

  _parseTime(timeStr) {
    if (!timeStr) return null;
    const now = new Date();
    const match = timeStr.match(/(\d{1,2}):(\d{2})/);
    if (match) {
      const d = new Date(now);
      d.setHours(parseInt(match[1]), parseInt(match[2]), 0, 0);
      return d.getTime();
    }
    return Date.parse(timeStr) || null;
  }

  destroy() {
    this.capturedMessages.clear();
    if (this._clickBound && typeof document !== 'undefined') {
      document.removeEventListener('click', this._onDocumentClick, true);
      this._clickBound = false;
    }
    this.observerManager?.unregister?.('chat-messages');
  }
}
