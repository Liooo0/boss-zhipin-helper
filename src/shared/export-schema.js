// ============================================================
// export-schema.js — 与 job-hunter applications_v2 对齐的数据导出构建器
// 只导出真实沟通过（communicate）和明确收藏（favorite / pinned）的岗位
// 严格剔除路过浏览（browse）噪音
// ============================================================

import { normalizeCity, scoreJob } from './job-scorer.js';

function _normalizeCompany(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[\s·\-—_()（）]+/g, '');
}

function _inferPlatform(record) {
  const explicit = String(record?.platform || '').trim().toLowerCase();
  if (explicit === 'boss' || explicit === 'zhaopin') return explicit;
  const url = String(record?.url || '').toLowerCase();
  if (url.includes('zhaopin.cn') || url.includes('zhaopin.com')) return 'zhaopin';
  return 'boss';
}

function _toIsoOrNull(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function _isRealFavorite(job) {
  if (!job || typeof job !== 'object') return false;
  if (job.recordSource === 'favorite') return true;
  if (job.pinned === true) return true;
  if (job.favoritedAt) return true;
  return false;
}

function _isRealCommunicated(job) {
  if (!job || typeof job !== 'object') return false;
  return job.recordSource === 'communicate';
}

function _buildDedupKey(item) {
  const jobId = String(item.jobId || item.positionId || '').trim();
  if (jobId && !jobId.startsWith('unknown_')) {
    return `id:${jobId}`;
  }
  const compNorm = _normalizeCompany(item.companyName || item.company);
  const title = String(item.jobTitle || item.positionName || item.title || '').trim().toLowerCase();
  return `ct:${compNorm}|${title}`;
}

/**
 * 构建对齐 job-hunter applications_v2 的导出对象
 * @param {Object} params
 * @param {Array} [params.applications]
 * @param {Array} [params.savedJobs]
 * @param {Array} [params.conversations]
 * @param {Array} [params.messages]
 * @param {Array} [params.templates]
 * @param {Object|null} [params.rules]
 * @returns {Object}
 */
export function buildAlignedExport({
  applications = [],
  savedJobs = [],
  conversations = [],
  messages = [],
  templates = [],
  rules = null,
} = {}) {
  const merged = new Map();
  const convMap = new Map();
  for (const c of conversations || []) {
    if (c?.id) convMap.set(c.id, c);
  }
  const msgByConv = new Map();
  for (const m of messages || []) {
    if (!m?.conversationId) continue;
    const list = msgByConv.get(m.conversationId) || [];
    list.push(m);
    msgByConv.set(m.conversationId, list);
  }

  // 1. 先纳入真实投递/沟通记录（IndexedDB applications）
  for (const app of applications || []) {
    if (!app || typeof app !== 'object') continue;
    const key = _buildDedupKey(app);
    const conv = app.conversationId ? convMap.get(app.conversationId) : null;
    const convMsgs = app.conversationId ? (msgByConv.get(app.conversationId) || []) : [];
    const hasHrReply = convMsgs.some(m => m.role === 'hr');
    const status = app.status || 'sent';

    merged.set(key, {
      application_id: String(app.id || `${app.jobId || 'app'}_${app.applyTime || Date.now()}`),
      job_id: String(app.jobId || app.positionId || ''),
      platform: _inferPlatform(app),
      city: normalizeCity(app.city || app.location || ''),
      company: String(app.companyName || app.company || '').trim(),
      company_norm: _normalizeCompany(app.companyName || app.company),
      title: String(app.jobTitle || app.positionName || app.title || '').trim(),
      salary: String(app.salary || '').trim(),
      jd_text: String(app.jdText || app.description || '').trim(),
      url: String(app.url || '').trim(),
      record_type: 'communicate',
      status,
      read: Boolean(app.read),
      replied: Boolean(app.replied || hasHrReply || status === 'replied' || status === 'interview' || conv?.lastClassification),
      interview: Boolean(app.interview || status === 'interview'),
      offer: Boolean(app.offer || status === 'offer'),
      tier: app.tier || '',
      applied_at: _toIsoOrNull(app.applyTime),
      created_at: _toIsoOrNull(app.applyTime) || new Date().toISOString(),
      updated_at: _toIsoOrNull(app.lastUpdated || app.applyTime) || new Date().toISOString(),
    });
  }

  // 2. 纳入 savedJobs 中仅限真实沟通或明确收藏的岗位（严格过滤 browse 路过记录）
  for (const job of savedJobs || []) {
    if (!_isRealCommunicated(job) && !_isRealFavorite(job)) {
      continue;
    }

    const key = _buildDedupKey(job);
    const existing = merged.get(key);
    const isComm = _isRealCommunicated(job);
    const title = String(job.positionName || job.jobTitle || job.title || '').trim();
    const company = String(job.companyName || job.company || '').trim();
    const city = normalizeCity(job.city || job.location || '');
    const jdText = String(job.description || job.jdText || '').trim();
    const ts = job.favoritedAt || job.savedAt || Date.now();

    if (existing) {
      if (!existing.jd_text && jdText) existing.jd_text = jdText;
      if (!existing.city && city) existing.city = city;
      if (!existing.salary && job.salary) existing.salary = String(job.salary).trim();
      if (!existing.url && job.url) existing.url = String(job.url).trim();
      if (!existing.job_id && job.jobId) existing.job_id = String(job.jobId).trim();
      const updatedTs = Math.max(
        Date.parse(existing.updated_at) || 0,
        Number(job.favoritedAt || job.savedAt || 0)
      );
      if (updatedTs > 0) existing.updated_at = new Date(updatedTs).toISOString();
    } else {
      merged.set(key, {
        application_id: String(job.id || `fav_${job.jobId || _normalizeCompany(company) + '_' + ts}`),
        job_id: String(job.jobId || ''),
        platform: _inferPlatform(job),
        city,
        company,
        company_norm: _normalizeCompany(company),
        title,
        salary: String(job.salary || '').trim(),
        jd_text: jdText,
        url: String(job.url || '').trim(),
        record_type: isComm ? 'communicate' : 'favorite',
        status: isComm ? (job.status || 'sent') : 'favorited',
        read: Boolean(job.read),
        replied: Boolean(job.replied),
        interview: Boolean(job.interview),
        offer: Boolean(job.offer),
        tier: job.tier || '',
        applied_at: isComm ? _toIsoOrNull(job.applyTime || job.savedAt) : null,
        created_at: _toIsoOrNull(ts) || new Date().toISOString(),
        updated_at: _toIsoOrNull(job.updatedAt || ts) || new Date().toISOString(),
      });
    }
  }

  // 3. 补齐 tier 与 decision
  const records = [];
  for (const rec of merged.values()) {
    const scored = rules
      ? scoreJob(
          {
            title: rec.title,
            company: rec.company,
            salary: rec.salary,
            city: rec.city,
            description: rec.jd_text,
          },
          rules
        )
      : null;

    const tier = rec.tier || scored?.tier || '';
    const decision = tier === 'REDLINE'
      ? 'SKIP'
      : rec.record_type === 'communicate'
        ? 'APPLY'
        : 'FAVORITE';

    records.push({
      application_id: rec.application_id,
      job_id: rec.job_id,
      platform: rec.platform,
      city: rec.city,
      company: rec.company,
      company_norm: rec.company_norm,
      title: rec.title,
      salary: rec.salary,
      jd_text: rec.jd_text,
      url: rec.url,
      decision,
      status: rec.status,
      record_type: rec.record_type,
      read: rec.read,
      replied: rec.replied,
      interview: rec.interview,
      offer: rec.offer,
      tier,
      applied_at: rec.applied_at,
      created_at: rec.created_at,
      updated_at: rec.updated_at,
    });
  }

  return {
    schema_version: '2.0',
    exported_at: new Date().toISOString(),
    source: 'boss-zhipin-helper',
    records,
  };
}
