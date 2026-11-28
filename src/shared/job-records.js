// ============================================================
// job-records.js — bh_jobs 去重、采集策略与收藏/沟通合并纯函数
// ============================================================

export function isValidJobId(jobId) {
  const s = String(jobId || '').trim();
  return Boolean(s && !s.startsWith('unknown_'));
}

export function normalizeJobPayload(raw = {}) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  return {
    jobId: String(safe.jobId || safe.positionId || '').trim(),
    positionName: String(safe.positionName || safe.jobTitle || safe.title || '').trim(),
    companyName: String(safe.companyName || safe.company || '').trim(),
    salary: String(safe.salary || '').trim(),
    city: String(safe.city || safe.location || '').trim(),
    location: String(safe.location || safe.city || '').trim(),
    description: String(safe.description || safe.jdText || '').trim(),
    platform: String(safe.platform || '').trim(),
    url: String(safe.url || '').trim(),
    pinned: Boolean(safe.pinned),
    savedAt: safe.savedAt || Date.now(),
    favoritedAt: safe.favoritedAt || null,
    applyTime: safe.applyTime || null,
    recordSource: safe.recordSource || '',
  };
}

export function findMatchingJobIndex(jobs, candidate) {
  if (!Array.isArray(jobs) || !candidate) return -1;
  const candId = isValidJobId(candidate.jobId) ? String(candidate.jobId).trim() : '';
  const candComp = String(candidate.companyName || candidate.company || '').trim();
  const candPos = String(candidate.positionName || candidate.jobTitle || candidate.title || '').trim();

  if (candId) {
    const byId = jobs.findIndex(j => isValidJobId(j?.jobId) && String(j.jobId).trim() === candId);
    if (byId !== -1) return byId;
  }
  if (candComp && candPos) {
    return jobs.findIndex(j =>
      String(j?.companyName || '').trim() === candComp &&
      String(j?.positionName || '').trim() === candPos
    );
  }
  return -1;
}

function _isProtectedJob(job) {
  return Boolean(
    job?.pinned ||
    job?.favoritedAt ||
    job?.recordSource === 'favorite' ||
    job?.recordSource === 'communicate'
  );
}

function _trimJobs(jobs, maxBrowseJobs = 30) {
  const protectedJobs = [];
  const browseJobs = [];
  for (const job of jobs) {
    if (_isProtectedJob(job)) {
      protectedJobs.push(job);
    } else {
      browseJobs.push(job);
    }
  }
  return [...protectedJobs, ...browseJobs.slice(0, Math.max(1, maxBrowseJobs))];
}

/**
 * 纯函数：根据采集策略（browse / favorite / communicate）更新 bh_jobs 数组
 * @param {Array} existingJobs
 * @param {Object} rawJob
 * @param {Object} [options]
 * @param {boolean} [options.allowCreate=true] 是否允许新增（默认关闭路过采集时传 false）
 * @param {number} [options.maxJobs=30]
 * @returns {{ jobs: Array, record: Object|null, changed: boolean }}
 */
export function upsertSavedJob(existingJobs = [], rawJob = {}, options = {}) {
  const { allowCreate = true, maxJobs = 30 } = options;
  const jobs = Array.isArray(existingJobs) ? existingJobs.map(j => ({ ...j })) : [];
  const incoming = normalizeJobPayload(rawJob);

  const idx = findMatchingJobIndex(jobs, incoming);
  if (idx !== -1) {
    const prev = jobs[idx];
    const updated = { ...prev };
    if (incoming.jobId && !isValidJobId(updated.jobId)) updated.jobId = incoming.jobId;
    if (incoming.positionName && !updated.positionName) updated.positionName = incoming.positionName;
    if (incoming.companyName && !updated.companyName) updated.companyName = incoming.companyName;
    if (incoming.description) updated.description = incoming.description;
    if (incoming.salary) updated.salary = incoming.salary;
    if (incoming.city) updated.city = incoming.city;
    if (incoming.location) updated.location = incoming.location;
    if (incoming.platform) updated.platform = incoming.platform;
    if (incoming.url) updated.url = incoming.url;

    if (incoming.recordSource === 'communicate') {
      updated.recordSource = 'communicate';
      updated.applyTime = incoming.applyTime || updated.applyTime || Date.now();
    } else if (incoming.recordSource === 'favorite') {
      if (updated.recordSource !== 'communicate') {
        updated.recordSource = 'favorite';
      }
      updated.favoritedAt = incoming.favoritedAt || updated.favoritedAt || Date.now();
    } else if (incoming.recordSource && !updated.recordSource) {
      updated.recordSource = incoming.recordSource;
    }

    updated.updatedAt = Date.now();
    jobs[idx] = updated;
    return { jobs: _trimJobs(jobs, maxJobs), record: updated, changed: true };
  }

  if (!allowCreate) {
    return { jobs, record: null, changed: false };
  }

  const created = {
    ...incoming,
    savedAt: incoming.savedAt || Date.now(),
    updatedAt: Date.now(),
  };
  if (created.recordSource === 'favorite' && !created.favoritedAt) {
    created.favoritedAt = Date.now();
  }
  if (created.recordSource === 'communicate' && !created.applyTime) {
    created.applyTime = Date.now();
  }

  jobs.unshift(created);
  return { jobs: _trimJobs(jobs, maxJobs), record: created, changed: true };
}

/**
 * 取消收藏：若原本是 communicate 则保留沟通记录仅清除 favoritedAt；若是纯 favorite 则移除
 */
export function removeFavoriteJob(existingJobs = [], rawJob = {}) {
  const jobs = Array.isArray(existingJobs) ? existingJobs.map(j => ({ ...j })) : [];
  const incoming = normalizeJobPayload(rawJob);
  const idx = findMatchingJobIndex(jobs, incoming);
  if (idx === -1) {
    return { jobs, changed: false };
  }
  const target = jobs[idx];
  if (target.recordSource === 'communicate') {
    delete target.favoritedAt;
    target.updatedAt = Date.now();
    return { jobs, changed: true };
  }
  jobs.splice(idx, 1);
  return { jobs, changed: true };
}
