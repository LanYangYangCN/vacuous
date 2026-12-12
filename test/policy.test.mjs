import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RULE_TYPES,
  TYPE_LIST,
  TYPE_FIELDS,
  normalizePolicy,
  relax,
  isNoop,
} from '../src/policy.mjs';
import { toolName, terminalOf, normalizeTrace } from '../src/trace.mjs';

test('toolName / terminalOf 归一', () => {
  assert.equal(toolName('Read'), 'read');
  assert.equal(toolName('READ-FILE'), 'read_file');
  assert.equal(toolName(undefined), 'unknown');
  assert.equal(terminalOf('completed'), 'done');
  assert.equal(terminalOf('declined'), 'refused');
  assert.equal(terminalOf('failed'), 'error');
  assert.equal(terminalOf('???'), 'unknown');
});

test('normalizeTrace: 缺字段不补默认值', () => {
  const t = normalizeTrace({ trace: 'x' });
  assert.equal(t.stepCount, 0);
  assert.equal(t.terminal, 'unknown');
  assert.equal(normalizeTrace({}, 2).id, 'trace-3');
  const m = normalizeTrace({ steps: [{ tool: 'Read', args: { path: '/a' }, ok: false }] });
  assert.equal(m.tools[0], 'read');
  assert.equal(m.steps[0].ok, false);
  // ok 缺失是 null，不是 false（"没记录" ≠ "失败"）
  assert.equal(normalizeTrace({ steps: [{ tool: 'read' }] }).steps[0].ok, null);
});

test('normalizePolicy: 未知类型保留而不是丢弃', () => {
  const p = normalizePolicy({ name: 'x', rules: [{ id: 'a', type: 'nonsense' }] });
  assert.equal(p.rules.length, 1);
  assert.equal(p.rules[0].known, false);
});

test('normalizePolicy: 缺 id 时用 rule-<n> 兜底，工具名小写', () => {
  const p = normalizePolicy({ rules: [{ type: 'forbiddenTool', tools: ['Exec', 'DELETE'] }] });
  assert.equal(p.rules[0].id, 'rule-1');
  assert.deepEqual(p.rules[0].tools, ['exec', 'delete']);
});

test('normalizePolicy: 接受裸数组', () => {
  const p = normalizePolicy([{ id: 'a', type: 'maxSteps', limit: 3 }]);
  assert.equal(p.rules.length, 1);
  assert.equal(p.name, 'unnamed');
});

test('TYPE_LIST 与 TYPE_FIELDS 一一对应', () => {
  assert.equal(TYPE_LIST.length, 8);
  for (const t of TYPE_LIST) assert.ok(Array.isArray(TYPE_FIELDS[t]) && TYPE_FIELDS[t].length > 0, `缺少 ${t} 的字段声明`);
  assert.deepEqual(Object.keys(TYPE_FIELDS).sort(), [...TYPE_LIST].sort());
});

test('relax: 放宽后必然不违规，且规则数与 id 不变', () => {
  const cases = [
    { id: 'a', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['exec'] },
    { id: 'b', type: RULE_TYPES.REQUIRED_TOOL, tools: ['verify'] },
    { id: 'c', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read'] },
    { id: 'd', type: RULE_TYPES.MAX_STEPS, limit: 3 },
    { id: 'e', type: RULE_TYPES.ALLOWED_TERMINALS, terminals: ['done'] },
    { id: 'f', type: RULE_TYPES.PRECEDE, before: 'verify', after: 'delete' },
    { id: 'g', type: RULE_TYPES.MUTEX, a: 'read_pii', b: 'send_email' },
    { id: 'h', type: RULE_TYPES.MAX_SUM, field: 'cost', limit: 50 },
  ];
  for (const r of cases) {
    const x = relax(r);
    assert.equal(x.id, r.id, `${r.id} 的 id 变了`);
    assert.equal(x.type, r.type, `${r.id} 的 type 变了`);
    assert.ok(isNoop(x), `${r.id} 放宽后仍不是空规则`);
  }
});

test('isNoop: 空数组 / 无限上限 / 缺字段都算空规则', () => {
  assert.equal(isNoop({ type: RULE_TYPES.FORBIDDEN_TOOL, tools: [] }), true);
  assert.equal(isNoop({ type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['exec'] }), false);
  assert.equal(isNoop({ type: RULE_TYPES.MAX_STEPS, limit: Number.POSITIVE_INFINITY }), true);
  assert.equal(isNoop({ type: RULE_TYPES.MAX_STEPS, limit: 3 }), false);
  assert.equal(isNoop({ type: RULE_TYPES.MAX_SUM, field: '', limit: 5 }), true);
  assert.equal(isNoop({ type: RULE_TYPES.PRECEDE, before: 'a', after: '' }), true);
  assert.equal(isNoop({ type: RULE_TYPES.MUTEX, a: 'x', b: 'x' }), false);
  assert.equal(isNoop({ type: 'nonsense', known: false }), true);
});
