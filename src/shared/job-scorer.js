// ============================================================
// job-scorer.js — 岗位红线过滤 + 帕累托 A/B/C/D 分级 + 核实话术生成
// 纯 ES Module，无硬 DOM/Node 依赖，可在 Content Script、SW 与 node --test 中运行
// ============================================================

export const MAIN_TRACK_KEYWORDS = Object.freeze([
  'ai应用',
  '大模型应用',
  'llm应用',
  'agent',
  'ai agent',
  '智能体',
  'rag',
  '知识库',
  'ai实施',
  'ai交付',
  'ai解决方案',
  '智能化解决方案',
  '工作流',
  '流程自动化',
  'ai自动化',
  'ai评测',
  'ai产品',
  'ai训练师',
  'dify',
  'coze',
  'mcp',
  'rpa',
  'python+ai',
  '业务自动化',
]);

export const SUPPORT_TRACK_KEYWORDS = Object.freeze([
  '数字化',
  '技术支持',
  '实施顾问',
  '系统实施',
  'ai运营',
  'it支持',
  '运维',
  '测试',
]);

export const DOUBLE_REST_SIGNALS = Object.freeze([
  '双休',
  '周末双休',
  '做五休二',
  '上五休二',
]);

export const STABLE_OR_LOW_STRESS_SIGNALS = Object.freeze([
  '编制',
  '国企',
  '央企',
  '事业单位',
  '正式工',
  '正式员工',
  '事业编',
  '公务员',
  '带编制',
  '五险一金齐全',
  '六险二金',
  '稳定',
  '轻松',
  '不加班',
  '无需加班',
  '加班少',
  '很少加班',
  '基本不加班',
  '准点下班',
  '准时下班',
  '朝九晚五',
  '朝九晚六',
]);

export const REMOTE_SIGNALS = Object.freeze([
  '远程办公',
  '可远程',
  '居家办公',
  '远程',
  'remote',
]);

const WORKDAY_CHECK_WORDS = new Set([
  '单休',
  '大小周',
  '单双休',
  '996',
  '007',
  '上六休一',
  '做六休一',
  '轮班',
  '倒班',
  '三班倒',
  '两班倒',
  '夜班',
  '通宵',
  '月休4天',
  '月休四天',
  '每周休1天',
  '每周休息一天',
]);

/**
 * 解码 BOSS 直聘 PUA 字体加密数字（0xE031–0xE03A -> 0–9，0xE600–0xE609 -> 0–9）
 * @param {string} rawText
 * @returns {string}
 */
export function decodeSalaryText(rawText) {
  if (rawText === null || rawText === undefined) return '';
  const str = String(rawText);
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xe031 && code <= 0xe03a) {
      out += String.fromCharCode(48 + (code - 0xe031));
    } else if (code >= 0xe600 && code <= 0xe609) {
      out += String.fromCharCode(48 + (code - 0xe600));
    } else if (code >= 0xff10 && code <= 0xff19) {
      out += String.fromCharCode(48 + (code - 0xff10));
    } else {
      out += str[i];
    }
  }
  return out.trim();
}

function _convertSalaryValue(num, unit) {
  if (!Number.isFinite(num) || num <= 0) return 0;
  const u = (unit || '').toLowerCase();
  if (u === '万/年' || u === 'w/年') {
    return (num * 10) / 12;
  }
  if (u === '万' || u === '万/月' || u === 'w' || u === 'w/月') {
    return num * 10;
  }
  if (u === '元/天' || u === '元/日' || u === '/天' || u === '/日') {
    return (num * 22) / 1000;
  }
  if (u === '元/月' || u === '元') {
    return num / 1000;
  }
  if (u === 'k' || u === 'k/月') {
    return num;
  }
  // 无显式单位时的兜底推断
  return num >= 1000 ? num / 1000 : num;
}

function _round2(n) {
  return Math.round(n * 100) / 100;
}

function _parseSalaryRangeK(rawText) {
  const decoded = decodeSalaryText(rawText);
  if (!decoded || decoded.includes('面议')) {
    return { low: 0, high: 0 };
  }

  // 去除逗号、空格、·14薪 等后缀，统一区间分隔符
  const cleaned = decoded
    .replace(/,/g, '')
    .replace(/[·\-•\s]*\d+\s*薪/gi, '')
    .replace(/\s+/g, '')
    .replace(/[~～—–至]/g, '-');

  const unitPattern = '(万\\/年|w\\/年|万\\/月|w\\/月|万|w|k\\/月|k|元\\/天|元\\/日|元\\/月|\\/天|\\/日|元)';
  const rangeRe = new RegExp(
    `(\\d+(?:\\.\\d+)?)${unitPattern}?(?:-(\\d+(?:\\.\\d+)?)${unitPattern}?)?`,
    'i'
  );
  const match = cleaned.match(rangeRe);
  if (!match) {
    return { low: 0, high: 0 };
  }

  const num1 = parseFloat(match[1]);
  const unit1 = match[2] || '';
  const num2 = match[3] !== undefined ? parseFloat(match[3]) : null;
  const unit2 = match[4] || '';

  const effectiveUnit1 = unit1 || unit2;
  const effectiveUnit2 = unit2 || unit1;

  const lowK = _round2(_convertSalaryValue(num1, effectiveUnit1));
  const highK = num2 !== null ? _round2(_convertSalaryValue(num2, effectiveUnit2)) : lowK;

  if (highK > 0 && lowK > highK) {
    return { low: highK, high: lowK };
  }
  return { low: lowK, high: highK };
}

/**
 * 解析薪资下限（单位：K/月），面议或不可解析返回 0
 * @param {string} rawText
 * @returns {number}
 */
export function parseSalaryLow(rawText) {
  return _parseSalaryRangeK(rawText).low;
}

/**
 * 解析薪资上限（单位：K/月），面议或不可解析返回 0
 * @param {string} rawText
 * @returns {number}
 */
export function parseSalaryHigh(rawText) {
  return _parseSalaryRangeK(rawText).high;
}

/**
 * 归一化城市名（提取 · / 空格 / 市 / 区 之前的主城市）
 * @param {string} rawCity
 * @returns {string}
 */
export function normalizeCity(rawCity) {
  if (!rawCity || typeof rawCity !== 'string') return '';
  const cleaned = rawCity
    .trim()
    .replace(/^(?:工作地点|地点|城市)[:：\s]*/i, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[·\s/\-、,，市区县]+/).filter(Boolean);
  return parts[0] || '';
}

function _matchKeywords(haystackLower, list) {
  if (!haystackLower || !Array.isArray(list) || list.length === 0) return [];
  const hits = [];
  for (const kw of list) {
    if (typeof kw !== 'string') continue;
    const trimmed = kw.trim();
    if (!trimmed) continue;
    if (haystackLower.includes(trimmed.toLowerCase())) {
      hits.push(trimmed);
    }
  }
  return hits;
}

function _hasAnySignal(haystackLower, signals) {
  if (!haystackLower) return null;
  for (const s of signals) {
    if (haystackLower.includes(s.toLowerCase())) {
      return s;
    }
  }
  return null;
}

/**
 * 对单个岗位进行红线判定与帕累托 A/B/C/D 分级
 * @param {Object} job
 * @param {Object|null} rules
 * @returns {Object}
 */
export function scoreJob(job = {}, rules = null) {
  const safeJob = job && typeof job === 'object' ? job : {};
  const title = String(safeJob.title || safeJob.positionName || '').trim();
  const company = String(safeJob.company || safeJob.companyName || '').trim();
  const salaryRaw = String(safeJob.salary || '').trim();
  const cityRaw = String(safeJob.city || safeJob.location || '').trim();
  const description = String(safeJob.description || safeJob.jdText || '').trim();
  const tagsText = Array.isArray(safeJob.tags)
    ? safeJob.tags.map(t => String(t || '').trim()).filter(Boolean).join(' ')
    : String(safeJob.tags || '').trim();

  const city = normalizeCity(cityRaw);
  const { low: salaryLowK, high: salaryHighK } = _parseSalaryRangeK(salaryRaw);

  const titleLower = title.toLowerCase();
  const companyLower = company.toLowerCase();
  const descLower = description.toLowerCase();
  const fullTextLower = `${title} ${description} ${tagsText}`.toLowerCase();

  // 赛道与信号识别（列表卡片无 JD 时也能工作）
  const matchedMainTrack = _hasAnySignal(fullTextLower, MAIN_TRACK_KEYWORDS);
  const matchedSupportTrack = _hasAnySignal(fullTextLower, SUPPORT_TRACK_KEYWORDS);
  const isMainTrack = Boolean(matchedMainTrack);
  const isSupportTrack = Boolean(matchedSupportTrack);
  const isSupportOrMain = isMainTrack || isSupportTrack;
  const isRemote = Boolean(_hasAnySignal(fullTextLower, REMOTE_SIGNALS));
  const hasDoubleRest = Boolean(_hasAnySignal(fullTextLower, DOUBLE_REST_SIGNALS));
  const stableSignal = _hasAnySignal(fullTextLower, STABLE_OR_LOW_STRESS_SIGNALS);
  const hasStableSignal = Boolean(stableSignal);

  // 未提供有效规则时静默降级为 D 档观察（不抛错、不误杀）
  if (!rules || typeof rules !== 'object') {
    const scheduleStatus = hasDoubleRest ? 'CONFIRMED_DOUBLE_REST' : 'UNKNOWN';
    return {
      tier: 'D',
      isRedline: false,
      dimCard: false,
      redlines: [],
      primaryRedline: null,
      badge: '⚪ D档·观察',
      scheduleStatus,
      salaryLowK,
      salaryHighK,
      city,
      isMainTrack,
      isSupportTrack,
      isRemote,
      hasStableSignal,
      reason: '规则未加载，默认观察',
    };
  }

  // === 红线判定 ===
  const redlineHits = [];
  const pushHits = (hits) => {
    for (const h of hits) {
      if (!redlineHits.includes(h)) {
        redlineHits.push(h);
      }
    }
  };

  // 公司维红线
  pushHits(_matchKeywords(companyLower, rules.company_blacklist));
  pushHits(_matchKeywords(companyLower, rules.outsourcing_companies));
  pushHits(_matchKeywords(companyLower, rules.company_redlines));

  // 全文红线（标题 + 描述 + 标签）
  const workdayHits = _matchKeywords(fullTextLower, rules.workday_redlines);
  pushHits(workdayHits);
  pushHits(_matchKeywords(fullTextLower, rules.culture_redlines));
  pushHits(_matchKeywords(fullTextLower, rules.part_time_words));
  pushHits(_matchKeywords(fullTextLower, rules.multi_role_outsourcing_phrases));

  // 标题红线
  pushHits(_matchKeywords(titleLower, rules.cohort_reject_words));
  pushHits(_matchKeywords(titleLower, rules.blocked_roles));
  pushHits(_matchKeywords(titleLower, rules.exclude_keywords));

  // 描述正文红线
  const bodyHits = _matchKeywords(descLower, rules.body_exclude_keywords);
  pushHits(bodyHits);

  // 薪资红线
  const salaryBands = rules.salary_bands || {};
  const hardFloorK = Number.isFinite(Number(salaryBands.hard_floor_k))
    ? Number(salaryBands.hard_floor_k)
    : 5.0;
  const ceilingK = Number.isFinite(Number(salaryBands.ceiling_k))
    ? Number(salaryBands.ceiling_k)
    : 60.0;

  if (salaryLowK > 0 && salaryLowK < hardFloorK) {
    pushHits([`薪资低于${hardFloorK}K`]);
  }
  if (salaryHighK > ceilingK) {
    pushHits([`薪资高于${ceilingK}K`]);
  }

  const hasWorkdayRedline = workdayHits.length > 0 || bodyHits.some(w => WORKDAY_CHECK_WORDS.has(w));
  const scheduleStatus = hasWorkdayRedline
    ? 'REDLINE'
    : hasDoubleRest
      ? 'CONFIRMED_DOUBLE_REST'
      : 'UNKNOWN';

  if (redlineHits.length > 0) {
    const primaryRedline = redlineHits[0];
    return {
      tier: 'REDLINE',
      isRedline: true,
      dimCard: true,
      redlines: redlineHits,
      primaryRedline,
      badge: `⛔ 红线·${primaryRedline}`,
      scheduleStatus,
      salaryLowK,
      salaryHighK,
      city,
      isMainTrack,
      isSupportTrack,
      isRemote,
      hasStableSignal,
      reason: `命中红线: ${redlineHits.join('、')}`,
    };
  }

  // === 帕累托 A / B / C / D 分级 ===
  const pareto = rules.pareto_profiles || {};
  const homeAreaCities = pareto.home_area_cities || [];
  const homeLocalCities = pareto.home_local_cities || [];
  const tier1OnsiteCities = pareto.tier1_onsite_cities || [];
  const newTier1OnsiteCities = pareto.new_tier1_onsite_cities || [];

  const aMinK = Number(pareto.a_min_k ?? 8.0);
  const bRemoteMinK = Number(pareto.b_remote_min_k ?? 12.0);
  const bTier1OnsiteMinK = Number(pareto.b_tier1_onsite_min_k ?? 15.0);
  const bNewTier1OnsiteMinK = Number(pareto.b_new_tier1_onsite_min_k ?? 12.0);
  const cMinK = Number(pareto.c_min_k ?? 6.0);
  const cMaxK = Number(pareto.c_max_k ?? 8.0);

  // A 档（均衡主攻）
  if (
    city &&
    homeAreaCities.includes(city) &&
    isMainTrack &&
    (salaryLowK >= aMinK || salaryLowK === 0)
  ) {
    const salaryNote = salaryLowK === 0 ? '面议' : `${salaryLowK}K+`;
    return {
      tier: 'A',
      isRedline: false,
      dimCard: false,
      redlines: [],
      primaryRedline: null,
      badge: '🟢 A档·均衡主攻',
      scheduleStatus,
      salaryLowK,
      salaryHighK,
      city,
      isMainTrack,
      isSupportTrack,
      isRemote,
      hasStableSignal,
      reason: `${city} · 主赛道(${matchedMainTrack}) · ${salaryNote}`,
    };
  }

  // B 档（高薪补距离）
  const matchesBRemote = isRemote && salaryLowK >= bRemoteMinK;
  const matchesBTier1 = city && tier1OnsiteCities.includes(city) && salaryLowK >= bTier1OnsiteMinK;
  const matchesBNewTier1 = city && newTier1OnsiteCities.includes(city) && salaryLowK >= bNewTier1OnsiteMinK;

  if (isMainTrack && salaryLowK > 0 && (matchesBRemote || matchesBTier1 || matchesBNewTier1)) {
    const locNote = matchesBRemote ? '远程' : city;
    return {
      tier: 'B',
      isRedline: false,
      dimCard: false,
      redlines: [],
      primaryRedline: null,
      badge: '🔵 B档·高薪补距离',
      scheduleStatus,
      salaryLowK,
      salaryHighK,
      city,
      isMainTrack,
      isSupportTrack,
      isRemote,
      hasStableSignal,
      reason: `${locNote} · 主赛道(${matchedMainTrack}) · ${salaryLowK}K+`,
    };
  }

  // C 档（低薪换事少）
  if (
    city &&
    homeLocalCities.includes(city) &&
    isSupportOrMain &&
    scheduleStatus === 'CONFIRMED_DOUBLE_REST' &&
    hasStableSignal &&
    salaryLowK >= cMinK &&
    salaryLowK <= cMaxK
  ) {
    return {
      tier: 'C',
      isRedline: false,
      dimCard: false,
      redlines: [],
      primaryRedline: null,
      badge: '🟡 C档·低薪换事少',
      scheduleStatus,
      salaryLowK,
      salaryHighK,
      city,
      isMainTrack,
      isSupportTrack,
      isRemote,
      hasStableSignal,
      reason: `${city} · 已确认双休+稳定信号(${stableSignal}) · ${salaryLowK}K`,
    };
  }

  // D 档（观察）
  return {
    tier: 'D',
    isRedline: false,
    dimCard: false,
    redlines: [],
    primaryRedline: null,
    badge: '⚪ D档·观察',
    scheduleStatus,
    salaryLowK,
    salaryHighK,
    city,
    isMainTrack,
    isSupportTrack,
    isRemote,
    hasStableSignal,
    reason: isMainTrack
      ? `${city || '未知城市'} · 主赛道(${matchedMainTrack})，暂未达A/B档条件`
      : '未命中A/B/C核心条件',
  };
}

/**
 * 确定性生成「核实双休/加班费/工作节奏」礼貌中文话术（无需外部 API Key）
 * @param {Object} job
 * @param {Object} scoreResult
 * @param {'professional'|'human'} replyMode
 * @returns {string}
 */
export function buildVerifyScheduleScript(job = {}, scoreResult = {}, replyMode = 'professional') {
  const safeJob = job && typeof job === 'object' ? job : {};
  const safeScore = scoreResult && typeof scoreResult === 'object' ? scoreResult : {};
  const title = String(safeJob.positionName || safeJob.title || '').trim();
  const salaryRaw = String(safeJob.salary || '').trim();
  const isHuman = replyMode === 'human';
  const status = safeScore.scheduleStatus === 'REDLINE' || safeScore.isRedline || safeScore.tier === 'REDLINE'
    ? 'REDLINE'
    : safeScore.scheduleStatus === 'CONFIRMED_DOUBLE_REST'
      ? 'CONFIRMED_DOUBLE_REST'
      : 'UNKNOWN';

  const isNegotiableSalary =
    salaryRaw.includes('面议') ||
    (safeScore.salaryLowK === 0 && parseSalaryLow(salaryRaw) === 0);

  const rolePrefix = title ? `「${title}」这个岗位` : '贵司这个岗位';
  let body = '';

  if (status === 'CONFIRMED_DOUBLE_REST') {
    body = isHuman
      ? `哈喽~ 我对${rolePrefix}挺感兴趣的，看到描述里有写双休！想顺便跟您确认一下，团队平时是固定周末双休（没有大小周）吗？一般下班节奏和加班频率大概怎样，如果偶尔加班的话是走调休还是算加班费呀？`
      : `您好，我对${rolePrefix}非常感兴趣，注意到职位说明中提到了双休。为方便更准确评估后续合作，想提前向您核实一下：团队实际执行的是固定双休还是存在大小周安排？平时加班频率如何，如遇临时加班是否有调休或加班费制度？`;
  } else if (status === 'REDLINE') {
    const hitHint = safeScore.primaryRedline ? `（注意到信息中涉及「${safeScore.primaryRedline}」）` : '';
    body = isHuman
      ? `哈喽~ 我对${rolePrefix}的业务方向还挺关注的${hitHint}，不过我个人比较看重作息平衡，想先跟您坦诚确认一下：目前团队实际是双休还是大小周/单休呀？日常下班时间和加班频率大概是什么节奏，加班的话会有调休或加班费吗？`
      : `您好，我对${rolePrefix}的业务内容有一定兴趣${hitHint}。出于对长期稳定投入工作的考虑，想先向您核实一下该岗位的实际作息安排：目前是周末双休还是大小周/其他排班？平时加班频率怎样，公司对加班费或调休是如何规定的？`;
  } else {
    body = isHuman
      ? `哈喽~ 我对${rolePrefix}很感兴趣！想提前跟您了解一下团队平时的工作节奏：咱们目前是固定双休还是大小周呀？日常下班时间和加班情况大概怎样，如果偶尔需要加班的话是按调休还是加班费算呢？`
      : `您好，我对${rolePrefix}很感兴趣。想提前向您核实一下该岗位的作息与工作节奏：请问目前实行的是周末双休还是大小周？日常工作与加班频率大概如何，如产生加班是安排调休还是按规定计发加班费？`;
  }

  if (isNegotiableSalary) {
    body += isHuman
      ? ' 另外看到薪资这边写的是面议，也想先大概了解一下这个岗位的薪资范围和构成，方便咱们互相确认匹配度~ 谢谢！'
      : ' 另外看到该岗位薪资标注为面议，也希望能先了解一下大致的薪资范围与薪资结构，谢谢！';
  }

  return body;
}

export class JobScorer {
  /**
   * @param {Object|null} rules
   */
  constructor(rules = null) {
    this.rules = rules && typeof rules === 'object' ? rules : null;
    this.loaded = Boolean(this.rules);
  }

  /**
   * 安全加载规则：显式规则 -> 包内 suite_rules.json -> chrome.storage.local -> 静默降级
   * @param {Object|null} explicitRules
   * @returns {Promise<Object|null>}
   */
  async loadRules(explicitRules = null) {
    if (explicitRules && typeof explicitRules === 'object' && !Array.isArray(explicitRules)) {
      this.rules = explicitRules;
      this.loaded = true;
      return this.rules;
    }

    if (this.loaded && this.rules) {
      return this.rules;
    }

    // 1. 扩展包内静态资源
    try {
      if (typeof chrome !== 'undefined' && chrome?.runtime?.getURL && typeof fetch === 'function') {
        const url = chrome.runtime.getURL('datasets/public/suite_rules.json');
        const resp = await fetch(url);
        if (resp?.ok) {
          const data = await resp.json();
          if (data && typeof data === 'object' && !Array.isArray(data)) {
            this.rules = data;
            this.loaded = true;
            return this.rules;
          }
        }
      }
    } catch {
      // 静默降级
    }

    // 2. chrome.storage.local 兜底
    try {
      if (typeof chrome !== 'undefined' && chrome?.storage?.local?.get) {
        const stored = await chrome.storage.local.get('suite_rules');
        if (stored?.suite_rules && typeof stored.suite_rules === 'object') {
          this.rules = stored.suite_rules;
          this.loaded = true;
          return this.rules;
        }
      }
    } catch {
      // 静默降级
    }

    this.rules = null;
    this.loaded = false;
    return null;
  }

  /**
   * 对岗位评分
   * @param {Object} job
   * @returns {Object}
   */
  score(job) {
    return scoreJob(job, this.rules);
  }
}
