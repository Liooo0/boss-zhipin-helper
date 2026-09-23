import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AVAILABLE_VARIABLES, renderTemplate, extractVariables,
  validateTemplate, previewTemplate, hasVariable,
} from '../src/shared/template-engine.js';

test('renderTemplate: 替换存在的变量', () => {
  const out = renderTemplate('你好{{userName}}，我是{{companyName}}的', {
    userName: 'lio', companyName: 'Acme',
  });
  assert.equal(out, '你好lio，我是Acme的');
});

test('renderTemplate: 未知变量默认替换为空', () => {
  const out = renderTemplate('a{{notExist}}b', {});
  assert.equal(out, 'ab');
});

test('renderTemplate: keepUnknown 保留占位符', () => {
  const out = renderTemplate('a{{notExist}}b', {}, true);
  assert.equal(out, 'a{{notExist}}b');
});

test('renderTemplate: 空模板返回空串', () => {
  assert.equal(renderTemplate('', {}), '');
});

test('extractVariables: 去重并提取全部变量名', () => {
  assert.deepEqual(
    extractVariables('{{positionName}} {{positionName}} {{salary}}'),
    ['positionName', 'salary'],
  );
  assert.deepEqual(extractVariables(''), []);
});

test('validateTemplate: 空模板报错', () => {
  const r = validateTemplate('');
  assert.equal(r.valid, false);
  assert.ok(r.errors.some(e => e.includes('不能为空')));
});

test('validateTemplate: 未闭合括号报错', () => {
  const r = validateTemplate('你好{{userName');
  assert.equal(r.valid, false);
  assert.ok(r.errors.some(e => e.includes('不匹配')));
});

test('validateTemplate: 未收录变量给警告不报错', () => {
  const r = validateTemplate('{{customVar}} 你好');
  assert.equal(r.valid, true);
  assert.ok(r.warnings.some(w => w.includes('customVar')));
});

test('validateTemplate: 超长模板给警告', () => {
  const r = validateTemplate('x'.repeat(501));
  assert.ok(r.warnings.some(w => w.includes('较长')));
});

test('previewTemplate: 用占位预览替换', () => {
  assert.equal(previewTemplate('职位{{positionName}}'), '职位[positionName]');
});

test('hasVariable: 精确匹配变量', () => {
  assert.equal(hasVariable('{{salary}}ok', 'salary'), true);
  assert.equal(hasVariable('{{salary}}ok', 'salar'), false);
});

test('AVAILABLE_VARIABLES: 预设变量齐全', () => {
  for (const k of ['positionName', 'companyName', 'userSkills', 'expectedSalary']) {
    assert.ok(k in AVAILABLE_VARIABLES);
  }
});