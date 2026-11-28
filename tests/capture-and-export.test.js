import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_FEATURE_FLAGS } from '../src/shared/constants.js';
import { MSG, expectsResponse } from '../src/shared/message-protocol.js';
import { upsertSavedJob, removeFavoriteJob } from '../src/shared/job-records.js';
import { buildAlignedExport } from '../src/shared/export-schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = path.resolve(__dirname, '..');
const SUITE_RULES_PATH = path.join(EXT_ROOT, 'datasets/public/suite_rules.json');

test('默认开关与协议：路过自动采集默认关闭、HUD 默认开启、新增消息需响应', () => {
  assert.equal(DEFAULT_FEATURE_FLAGS.autoCaptureBrowse, false);
  assert.equal(DEFAULT_FEATURE_FLAGS.jobScoreHud, true);
  assert.equal(expectsResponse(MSG.AI_CHAT_COMPLETION), true);
  assert.equal(expectsResponse(MSG.RECORD_FAVORITE), true);
});

test('采集策略：默认不保存路过浏览岗位，仅保存收藏或真实沟通岗位', () => {
  const browseJob = {
    jobId: 'job_browse_1',
    positionName: 'AI应用工程师',
    companyName: '路过测试公司',
    salary: '12-18K',
    description: '负责大模型应用开发...',
    recordSource: 'browse',
  };

  // 默认 autoCaptureBrowse=false -> allowCreate=false，路过不写盘
  const res1 = upsertSavedJob([], browseJob, { allowCreate: false });
  assert.equal(res1.changed, false);
  assert.equal(res1.jobs.length, 0);

  // 显式收藏 -> 落盘并标记 recordSource='favorite'
  const resFav = upsertSavedJob([], { ...browseJob, recordSource: 'favorite' }, { allowCreate: true });
  assert.equal(resFav.changed, true);
  assert.equal(resFav.jobs.length, 1);
  assert.equal(resFav.jobs[0].recordSource, 'favorite');
  assert.ok(resFav.jobs[0].favoritedAt);

  // 再次路过已收藏岗位 -> 允许更新 JD，且保留 favorite 来源
  const resBrowseUpdate = upsertSavedJob(
    resFav.jobs,
    { ...browseJob, description: '更新后的完整JD内容', recordSource: 'browse' },
    { allowCreate: false }
  );
  assert.equal(resBrowseUpdate.changed, true);
  assert.equal(resBrowseUpdate.jobs[0].description, '更新后的完整JD内容');
  assert.equal(resBrowseUpdate.jobs[0].recordSource, 'favorite');

  // 真实点击立即沟通 -> 升级为 communicate，且不丢收藏时间
  const resComm = upsertSavedJob(
    resBrowseUpdate.jobs,
    { ...browseJob, recordSource: 'communicate', applyTime: 1700000000000 },
    { allowCreate: true }
  );
  assert.equal(resComm.jobs[0].recordSource, 'communicate');
  assert.equal(resComm.jobs[0].applyTime, 1700000000000);

  // 取消收藏：若已沟通过则保留记录仅清 favoritedAt；纯收藏则删除
  const afterUnfavComm = removeFavoriteJob(resComm.jobs, browseJob);
  assert.equal(afterUnfavComm.jobs.length, 1);
  assert.equal(afterUnfavComm.jobs[0].favoritedAt, undefined);

  const pureFav = upsertSavedJob([], { jobId: 'fav_only', positionName: 'Agent开发', companyName: '纯收藏公司', recordSource: 'favorite' }, { allowCreate: true });
  const afterUnfavPure = removeFavoriteJob(pureFav.jobs, { jobId: 'fav_only' });
  assert.equal(afterUnfavPure.jobs.length, 0);
});

test('导出口径：仅导出真实沟通与明确收藏岗位，剔除路过噪音并对齐 applications_v2 字段', () => {
  const rules = JSON.parse(fs.readFileSync(SUITE_RULES_PATH, 'utf8'));
  const now = 1730000000000;

  const applications = [
    {
      id: 'job_100_1730000000000',
      jobId: 'job_100',
      jobTitle: 'AI应用工程师',
      companyName: '深圳示例科技有限公司',
      salary: '14-20K',
      city: '深圳·南山区',
      platform: 'boss',
      jdText: '负责大模型应用与RAG知识库搭建，周末双休',
      applyTime: now,
      status: 'replied',
      lastUpdated: now + 5000,
      url: 'https://www.zhipin.com/job_detail/job_100.html',
      conversationId: 'conv_100',
    },
  ];

  const savedJobs = [
    // 与 application 重复的沟通记录（合并 JD 等，不产生重复行）
    {
      jobId: 'job_100',
      positionName: 'AI应用工程师',
      companyName: '深圳示例科技有限公司',
      salary: '14-20K',
      location: '深圳·南山区',
      description: '负责大模型应用与RAG知识库搭建，周末双休',
      recordSource: 'communicate',
      savedAt: now,
    },
    // 纯路过浏览记录（必须剔除！）
    {
      jobId: 'job_browse_noise',
      positionName: '路过随便看看岗位',
      companyName: '噪音公司',
      salary: '10-15K',
      description: '不应出现在导出 records 中',
      recordSource: 'browse',
      savedAt: now,
    },
    // 无标记历史残留浏览记录（必须剔除！）
    {
      jobId: 'job_legacy_browse',
      positionName: '旧版自动采集路过岗位',
      companyName: '旧噪音公司',
      salary: '10-12K',
      pinned: false,
      savedAt: now,
    },
    // 明确收藏岗位（必须保留）
    {
      jobId: 'job_200',
      positionName: 'AI Agent工程师',
      companyName: '杭州远程示例科技',
      salary: '15-22K',
      location: '杭州·西湖区',
      description: '支持远程办公，Dify工作流开发',
      recordSource: 'favorite',
      favoritedAt: now + 1000,
      url: 'https://www.zhipin.com/job_detail/job_200.html',
    },
    // 置顶旧收藏（兼容保留）
    {
      jobId: 'job_300',
      positionName: '销售经理',
      companyName: '某红线测试公司',
      salary: '8-12K',
      location: '深圳',
      description: '负责客户开发',
      pinned: true,
      savedAt: now + 2000,
    },
  ];

  const exported = buildAlignedExport({
    applications,
    savedJobs,
    conversations: [{ id: 'conv_100', lastClassification: 'ask_interview' }],
    messages: [{ conversationId: 'conv_100', role: 'hr', content: '欢迎来面试' }],
    rules,
  });

  assert.equal(exported.schema_version, '2.0');
  assert.equal(exported.source, 'boss-zhipin-helper');
  assert.ok(exported.exported_at);
  assert.equal(exported.records.length, 3, '应仅保留 1 条沟通 + 2 条收藏，剔除全部路过噪音');

  const ids = exported.records.map(r => r.job_id);
  assert.ok(!ids.includes('job_browse_noise'));
  assert.ok(!ids.includes('job_legacy_browse'));

  const r100 = exported.records.find(r => r.job_id === 'job_100');
  assert.equal(r100.record_type, 'communicate');
  assert.equal(r100.decision, 'APPLY');
  assert.equal(r100.city, '深圳');
  assert.equal(r100.tier, 'A');
  assert.equal(r100.replied, true);
  assert.ok(r100.applied_at);

  const r200 = exported.records.find(r => r.job_id === 'job_200');
  assert.equal(r200.record_type, 'favorite');
  assert.equal(r200.status, 'favorited');
  assert.equal(r200.decision, 'FAVORITE');
  assert.equal(r200.tier, 'B');
  assert.equal(r200.applied_at, null);

  const r300 = exported.records.find(r => r.job_id === 'job_300');
  assert.equal(r300.tier, 'REDLINE');
  assert.equal(r300.decision, 'SKIP');

  // 检查 applications_v2 必需字段完整性
  const requiredKeys = [
    'application_id', 'job_id', 'platform', 'city', 'company', 'company_norm',
    'title', 'salary', 'jd_text', 'url', 'decision', 'status', 'record_type',
    'read', 'replied', 'interview', 'offer', 'tier', 'applied_at', 'created_at', 'updated_at',
  ];
  for (const rec of exported.records) {
    for (const k of requiredKeys) {
      assert.ok(Object.prototype.hasOwnProperty.call(rec, k), `导出记录缺少字段 ${k}`);
    }
  }
});
