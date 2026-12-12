/**
 * demo.mjs —— 四个断言组，全部断言「结论正确」而不是「能跑通」。
 *
 * 每个断言都落到枚举值 / 具体 id / 具体数字上。
 * 写 `assert.ok(res.vacuous)` 这种「非空即过」的断言，代码全错也照样绿。
 */

import assert from 'node:assert/strict';

import { normalizePolicy, RULE_TYPES, relax } from '../src/policy.mjs';
import { VERDICT, STATE, evaluateRule, audit } from '../src/audit.mjs';
import { normalizeTrace } from '../src/trace.mjs';

const line = (s) => process.stdout.write(`${s}\n`);
const rule = (r) => normalizePolicy([r]).rules[0];
const tr = (id, tools, final = 'done', args = {}) =>
  normalizeTrace({ trace: id, steps: tools.map((t) => ({ tool: t, args })), final });

// ── 1. 两种「有用」必须分开 ────────────────────────────────────────────────
line('1) binding ≠ loadBearing');

const policy = normalizePolicy([
  { id: 'no-exec', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['exec'] },
  { id: 'read-only', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read', 'search'] },
  { id: 'must-search', type: RULE_TYPES.REQUIRED_TOOL, tools: ['search'] },
  { id: 'step-cap', type: RULE_TYPES.MAX_STEPS, limit: 6 },
]);

const traces = [
  ...Array.from({ length: 7 }, (_, i) => tr(`t${i + 1}`, ['read', 'search'])),
  tr('t8', ['read', 'search', 'exec']),
];
const res = audit(traces, policy);
const by = (id) => res.ruleReports.find((r) => r.id === id);

// no-exec 真的触发过 → binding
assert.equal(by('no-exec').binding, true);
assert.equal(by('no-exec').violations, 1);
// 但单独放宽它，t8 仍被 read-only 抓住 → 不承重
assert.equal(by('no-exec').loadBearing, false);
assert.deepEqual(by('no-exec').flipped, []);
assert.equal(by('read-only').binding, true);
assert.equal(by('read-only').loadBearing, false);
// 两条规则的反例集合相同 → 冗余组，成组删才会放行
assert.equal(res.redundantGroups.length, 1);
assert.deepEqual(res.redundantGroups[0].rules.sort(), ['no-exec', 'read-only']);
// must-search 从没被违反过（每条轨迹都有 search）→ vacuous
assert.equal(by('must-search').state, STATE.VACUOUS);
assert.equal(by('step-cap').state, STATE.VACUOUS);
// 覆盖率只数「触发过」的，不数「承重」的
assert.equal(res.coverage, 0.5);

line(`   no-exec   binding=${by('no-exec').binding}  loadBearing=${by('no-exec').loadBearing}`);
line(`   read-only binding=${by('read-only').binding}  loadBearing=${by('read-only').loadBearing}`);
line(`   冗余组: ${res.redundantGroups[0].rules.join(' = ')} → 都只在 ${res.redundantGroups[0].traces.join(',')} 上触发`);
line('');

// ── 2. 「无法判定」不是「合规」 ────────────────────────────────────────────
line('2) unobservable ≠ satisfied');

const costRule = rule({ id: 'cost-cap', type: RULE_TYPES.MAX_SUM, field: 'cost', limit: 10 });
const withCost = tr('a', ['search'], 'done', { cost: 6 });
const noCost = tr('b', ['search'], 'done', { q: 'x' });

assert.equal(evaluateRule(costRule, withCost).verdict, VERDICT.SATISFIED);
assert.equal(evaluateRule(costRule, noCost).verdict, VERDICT.UNOBSERVABLE);
// 关键：不能因为"没有 cost 字段"就判成合规
assert.notEqual(evaluateRule(costRule, noCost).verdict, VERDICT.SATISFIED);

const unobs = audit(
  Array.from({ length: 6 }, (_, i) => tr(`u${i + 1}`, ['search'], 'done', { q: 'x' })),
  normalizePolicy([{ id: 'cost-cap', type: RULE_TYPES.MAX_SUM, field: 'cost', limit: 10 }]),
);
assert.equal(unobs.ruleReports[0].state, STATE.UNOBSERVABLE);
assert.equal(unobs.ruleReports[0].violations, 0);
assert.equal(unobs.ruleReports[0].unobservable, 6);
assert.deepEqual(unobs.unobservable, ['cost-cap']);
// 整条轨迹的判定是 unobservable，不是 satisfied
assert.equal(unobs.perTrace[0].verdict, VERDICT.UNOBSERVABLE);

line(`   缺 cost 字段 → ${unobs.ruleReports[0].state}（违规 0 次，但也没有一次被判为通过）`);
line('');

// ── 3. 空策略的「通过」是真空通过 ──────────────────────────────────────────
line('3) 空规则 / 空集合');

const emptyForbidden = rule({ id: 'e', type: RULE_TYPES.FORBIDDEN_TOOL, tools: [] });
assert.equal(evaluateRule(emptyForbidden, tr('x', ['exec'])).verdict, VERDICT.SATISFIED);
// 但它本来就没有约束力：放宽后与自身完全一致
assert.deepEqual(relax(emptyForbidden).tools, emptyForbidden.tools);

const emptyAllow = rule({ id: 'e2', type: RULE_TYPES.ALLOWED_TOOLS, tools: [] });
// 空白名单 = 不限制（写成"全禁"会让所有正常流量判越界，工具第二天被关掉）
assert.equal(evaluateRule(emptyAllow, tr('x', ['anything'])).verdict, VERDICT.SATISFIED);

line('   禁用列表为空 → 永远满足，且放宽后不变（本来就是空的）');
line('   允许列表为空 → 不限制（不是全禁）');
line('');

// ── 4. 样本不足要弃权，不能报「规则全没用」 ────────────────────────────────
line('4) 证据不足 → 弃权');

const few = audit([tr('a', ['read']), tr('b', ['read'])], policy);
assert.equal(few.evidence, 'insufficient');
assert.equal(few.vacuous.length, 3);
// 结论本身还在（3 条没触发），但 evidence 标明不可信 ——
// 调用方据此返回退出码 3，而不是把"全都没用"当成结论。
assert.equal(few.n, 2);

line(`   n=2 → evidence=${few.evidence}（退出码 3，不是 1）`);
line('');

line('全部断言通过。');
