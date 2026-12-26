import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MSG, SOURCE, buildMessage, validateMessage, expectsResponse,
  buildResponse, buildErrorResponse,
} from '../src/shared/message-protocol.js';

test('buildMessage: 生成完整消息结构', () => {
  const msg = buildMessage(MSG.RECORD_APPLICATION, { jobId: 'x' }, SOURCE.POPUP);
  assert.equal(msg.type, MSG.RECORD_APPLICATION);
  assert.deepEqual(msg.payload, { jobId: 'x' });
  assert.equal(msg.source, SOURCE.POPUP);
  assert.match(msg.requestId, /^\d+-[a-z0-9]+$/);
  assert.equal(typeof msg.timestamp, 'number');
});

test('buildMessage: 默认 source 为 content', () => {
  const msg = buildMessage(MSG.GET_STATS);
  assert.equal(msg.source, SOURCE.CONTENT);
});

test('validateMessage: 合法消息通过', () => {
  assert.equal(validateMessage(buildMessage(MSG.GET_STATS)), true);
});

test('validateMessage: 拒绝各种非法消息', () => {
  assert.equal(validateMessage(null), false);
  assert.equal(validateMessage({}), false);
  assert.equal(validateMessage({ type: 1, timestamp: 2 }), false);       // type 非字符串
  assert.equal(validateMessage({ type: 'X' }), false);                    // 缺 timestamp
  assert.equal(validateMessage({ type: 'X', timestamp: 'now' }), false);  // timestamp 非数字
});

test('expectsResponse: 查询类消息返回 true, 通知类返回 false', () => {
  assert.equal(expectsResponse(MSG.GET_STATS), true);
  assert.equal(expectsResponse(MSG.CHECK_APPLIED), true);
  assert.equal(expectsResponse(MSG.RECORD_APPLICATION), false);
  assert.equal(expectsResponse(MSG.RECORD_SELECTOR_FAILURE), false);
});

test('buildResponse: 保留 requestId, 类型追加 _RESPONSE', () => {
  const msg = buildMessage(MSG.GET_STATS, {});
  const resp = buildResponse(msg, { applied: 3 });
  assert.equal(resp.type, `${MSG.GET_STATS}_RESPONSE`);
  assert.equal(resp.requestId, msg.requestId);
  assert.deepEqual(resp.payload, { applied: 3 });
  assert.equal(resp.timestamp >= msg.timestamp, true);
});

test('buildErrorResponse: 错误信息写进 payload.error', () => {
  const msg = buildMessage(MSG.GET_STATS, {});
  const resp = buildErrorResponse(msg, new Error('boom'));
  assert.equal(resp.type, `${MSG.GET_STATS}_ERROR`);
  assert.equal(resp.payload.error, 'boom');
});