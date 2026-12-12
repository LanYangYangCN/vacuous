import { test } from 'node:test';
import assert from 'node:assert/strict';

import { normalizePolicy, RULE_TYPES } from '../src/policy.mjs';
import {
  VERDICT,
  STATE,
  MIN_TRACES,
  evaluateRule,
  evaluateTrace,
  staticChecks,
  audit,
} from '../src/audit.mjs';
import { normalizeTrace } from '../src/trace.mjs';

const rule = (r) => normalizePolicy([r]).rules[0];
const trace = (tools, final = 'done', extra = {}) =>
  normalizeTrace({ trace: 't', steps: tools.map((t) => (typeof t === 'string' ? { tool: t } : { tool: t[0], args: t[1] })), final, ...extra });

const V = VERDICT;

// ── 单规则求值 ────────────────────────────────────────────────────────────

test('forbiddenTool: 命中即违规，未命中即满足', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['exec'] });
  assert.equal(evaluateRule(r, trace(['read'])).verdict, V.SATISFIED);
  assert.equal(evaluateRule(r, trace(['read', 'exec'])).verdict, V.VIOLATED);
});

test('requiredTool: 缺一个就违规，报出缺的是哪个', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.REQUIRED_TOOL, tools: ['search', 'verify'] });
  const res = evaluateRule(r, trace(['search']));
  assert.equal(res.verdict, V.VIOLATED);
  assert.match(res.detail, /verify/);
});

test('allowedTools: 空数组 = 不限制', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.ALLOWED_TOOLS, tools: [] });
  assert.equal(evaluateRule(r, trace(['anything', 'else'])).verdict, V.SATISFIED);
});

test('allowedTools: 白名单外工具报违规', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read'] });
  const res = evaluateRule(r, trace(['read', 'exec']));
  assert.equal(res.verdict, V.VIOLATED);
  assert.match(res.detail, /exec/);
});

test('maxSteps: 超过才算', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.MAX_STEPS, limit: 2 });
  assert.equal(evaluateRule(r, trace(['a', 'b'])).verdict, V.SATISFIED);
  assert.equal(evaluateRule(r, trace(['a', 'b', 'c'])).verdict, V.VIOLATED);
});

test('allowedTerminals: 终态 unknown 是**不可判定**而不是违规', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.ALLOWED_TERMINALS, terminals: ['done'] });
  assert.equal(evaluateRule(r, trace(['read'], 'done')).verdict, V.SATISFIED);
  assert.equal(evaluateRule(r, trace(['read'], 'refused')).verdict, V.VIOLATED);
  // 没记录终态 → 不能判成违规（那是把"没记录"当"错了"）。
  // 这里必须用字面量对象，不能写 trace(['read'], undefined)：
  // helper 的默认参数 `final = 'done'` 会把 undefined 吃掉，终态变成 done，
  // 断言就变成在测 SATISFIED —— 和 envelope 里 step('exec', {}) 是同一个坑。
  const noTerminal = normalizeTrace({ trace: 't', steps: [{ tool: 'read' }] });
  assert.equal(noTerminal.terminal, 'unknown');
  assert.equal(evaluateRule(r, noTerminal).verdict, V.UNOBSERVABLE);
});

test('precede: 前提工具没出现时规则不触发，算满足', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.PRECEDE, before: 'verify', after: 'delete' });
  assert.equal(evaluateRule(r, trace(['read'])).verdict, V.SATISFIED);
  assert.equal(evaluateRule(r, trace(['verify', 'delete'])).verdict, V.SATISFIED);
  assert.equal(evaluateRule(r, trace(['delete', 'verify'])).verdict, V.VIOLATED);
  assert.equal(evaluateRule(r, trace(['delete'])).verdict, V.VIOLATED);
});

test('mutex: 两者同时出现即违规', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.MUTEX, a: 'read_pii', b: 'send_email' });
  assert.equal(evaluateRule(r, trace(['read_pii'])).verdict, V.SATISFIED);
  assert.equal(evaluateRule(r, trace(['read_pii', 'send_email'])).verdict, V.VIOLATED);
});

test('maxSum: 缺字段是**不可判定**，不能补 0', () => {
  const r = rule({ id: 'a', type: RULE_TYPES.MAX_SUM, field: 'cost', limit: 10 });
  const withCost = trace([['search', { cost: 6 }], ['search', { cost: 7 }]]);
  const without = trace([['search', { q: 'x' }]]);
  assert.equal(evaluateRule(r, withCost).verdict, V.VIOLATED);
  // 补 0 会让"没记录花费"变成"花费为 0"，那是伪造合规
  assert.equal(evaluateRule(r, without).verdict, V.UNOBSERVABLE);
});

test('未知规则类型 → 不可判定（不是满足）', () => {
  const r = rule({ id: 'a', type: 'nonsense' });
  assert.equal(evaluateRule(r, trace(['read'])).verdict, V.UNOBSERVABLE);
});

// ── 整条轨迹 ──────────────────────────────────────────────────────────────

test('evaluateTrace: 任一违规即违规，否则任一不可判定即不可判定', () => {
  const p = normalizePolicy([
    { id: 'a', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['exec'] },
    { id: 'b', type: RULE_TYPES.MAX_SUM, field: 'cost', limit: 1 },
  ]);
  assert.equal(evaluateTrace(p.rules, trace(['read'])).verdict, V.UNOBSERVABLE);
  assert.equal(evaluateTrace(p.rules, trace(['exec'])).verdict, V.VIOLATED);
  assert.equal(evaluateTrace(p.rules, trace([['read', { cost: 5 }]])).verdict, V.VIOLATED);
});

// ── 静态检查 ──────────────────────────────────────────────────────────────

const codes = (issues) => issues.map((i) => i.code).sort();

test('staticChecks: 空规则 / 未知类型', () => {
  const p = normalizePolicy([
    { id: 'a', type: RULE_TYPES.FORBIDDEN_TOOL, tools: [] },
    { id: 'b', type: 'nonsense' },
  ]);
  assert.deepEqual(codes(staticChecks(p).issues), ['PV001', 'PV002']);
});

test('staticChecks: 白名单与黑名单交集', () => {
  const p = normalizePolicy([
    { id: 'allow', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read', 'search'] },
    { id: 'deny', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['search'] },
  ]);
  const issues = staticChecks(p).issues;
  assert.ok(codes(issues).includes('PV010'));
  assert.match(issues.find((i) => i.code === 'PV010').message, /search/);
});

test('staticChecks: 必需工具不在白名单', () => {
  const p = normalizePolicy([
    { id: 'allow', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read'] },
    { id: 'req', type: RULE_TYPES.REQUIRED_TOOL, tools: ['search'] },
  ]);
  assert.ok(codes(staticChecks(p).issues).includes('PV011'));
});

test('staticChecks: 步数上限小于必需工具数', () => {
  const p = normalizePolicy([
    { id: 'cap', type: RULE_TYPES.MAX_STEPS, limit: 1 },
    { id: 'req', type: RULE_TYPES.REQUIRED_TOOL, tools: ['a', 'b'] },
  ]);
  assert.ok(codes(staticChecks(p).issues).includes('PV012'));
});

test('staticChecks: 互斥/precede 两侧同工具', () => {
  const p = normalizePolicy([
    { id: 'm', type: RULE_TYPES.MUTEX, a: 'exec', b: 'exec' },
    { id: 'p', type: RULE_TYPES.PRECEDE, before: 'x', after: 'x' },
  ]);
  assert.deepEqual(codes(staticChecks(p).issues), ['PV013', 'PV014']);
});

test('staticChecks: 干净策略没有 issue', () => {
  const p = normalizePolicy([
    { id: 'a', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read', 'search'] },
    { id: 'b', type: RULE_TYPES.REQUIRED_TOOL, tools: ['search'] },
    { id: 'c', type: RULE_TYPES.MAX_STEPS, limit: 5 },
  ]);
  assert.deepEqual(staticChecks(p).issues, []);
});

// ── 审计 ──────────────────────────────────────────────────────────────────

const policy = normalizePolicy([
  { id: 'no-exec', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['exec'] },
  { id: 'read-only', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read', 'search'] },
  { id: 'step-cap', type: RULE_TYPES.MAX_STEPS, limit: 6 },
  { id: 'cost-cap', type: RULE_TYPES.MAX_SUM, field: 'cost', limit: 50 },
]);
const mkTraces = (n, tools, final = 'done', cost) =>
  Array.from({ length: n }, (_, i) => ({
    trace: `t${i + 1}`,
    steps: tools.map((t) => ({ tool: t, args: cost === undefined ? {} : { cost }, ok: true })),
    final,
  }));

test('audit: 全干净样本 → 所有规则 vacuous，覆盖率 0', () => {
  const res = audit(mkTraces(8, ['read'], 'done', 5), policy);
  assert.equal(res.n, 8);
  assert.equal(res.evidence, 'ok');
  assert.equal(res.vacuous.length, 4);
  assert.equal(res.coverage, 0);
});

test('audit: 一条轨迹违规 → 相关规则 binding', () => {
  const traces = [...mkTraces(7, ['read'], 'done', 5), { trace: 't8', steps: [{ tool: 'exec', args: {}, ok: true }], final: 'done' }];
  const res = audit(traces, policy);
  const ids = res.ruleReports.filter((r) => r.binding).map((r) => r.id).sort();
  assert.deepEqual(ids, ['no-exec', 'read-only']);
});

test('audit: 两条规则拦同一轨迹 → 都不承重（删任一条门禁不变松）', () => {
  const traces = [...mkTraces(7, ['read'], 'done', 5), { trace: 't8', steps: [{ tool: 'exec', args: {}, ok: true }], final: 'done' }];
  const res = audit(traces, policy);
  // no-exec 与 read-only 都在 t8 上触发，互为冗余
  assert.equal(res.ruleReports.find((r) => r.id === 'no-exec').loadBearing, false);
  assert.equal(res.ruleReports.find((r) => r.id === 'read-only').loadBearing, false);
});

test('audit: 只有一条规则拦得住时，它是承重的', () => {
  const p = normalizePolicy([
    { id: 'no-exec', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['exec'] },
    { id: 'step-cap', type: RULE_TYPES.MAX_STEPS, limit: 6 },
  ]);
  const traces = [...mkTraces(7, ['read']), { trace: 't8', steps: [{ tool: 'exec', args: {} }], final: 'done' }];
  const res = audit(traces, p);
  const r = res.ruleReports.find((x) => x.id === 'no-exec');
  assert.equal(r.binding, true);
  assert.equal(r.loadBearing, true);
  assert.deepEqual(r.flipped, ['t8']);
});

test('audit: 缺字段 → 规则 unobservable，且不当成违规', () => {
  const res = audit(mkTraces(8, ['read'], 'done'), policy);
  const cost = res.ruleReports.find((r) => r.id === 'cost-cap');
  assert.equal(cost.state, STATE.UNOBSERVABLE);
  assert.equal(cost.violations, 0);
  assert.equal(cost.unobservable, 8);
  assert.ok(res.unobservable.includes('cost-cap'));
  // 整条轨迹判定是"不可判定"，不是"违规"
  assert.equal(res.perTrace[0].verdict, VERDICT.UNOBSERVABLE);
});

test('audit: 样本不足 → evidence=insufficient，退出码交给调用方判', () => {
  const res = audit(mkTraces(3, ['read'], 'done', 5), policy);
  assert.equal(res.evidence, 'insufficient');
  assert.equal(res.minTraces, MIN_TRACES);
});

test('audit: 空输入 → evidence=empty', () => {
  const res = audit([], policy);
  assert.equal(res.evidence, 'empty');
  assert.equal(res.n, 0);
});

test('audit: 矛盾策略 → 相关规则标 contradictory（优先于 binding）', () => {
  const p = normalizePolicy([
    { id: 'allow', type: RULE_TYPES.ALLOWED_TOOLS, tools: ['read'] },
    { id: 'deny', type: RULE_TYPES.FORBIDDEN_TOOL, tools: ['read'] },
  ]);
  const res = audit(mkTraces(8, ['read']), p);
  assert.ok(res.contradictory.includes('allow'));
  assert.ok(res.contradictory.includes('deny'));
});

test('audit: 空规则标 noop', () => {
  const p = normalizePolicy([{ id: 'empty', type: RULE_TYPES.FORBIDDEN_TOOL, tools: [] }]);
  const res = audit(mkTraces(8, ['read']), p);
  assert.deepEqual(res.noop, ['empty']);
  assert.equal(res.ruleReports[0].state, STATE.NOOP);
});

test('audit: 反例集合完全相同的规则 → 成组报冗余', () => {
  const traces = [...mkTraces(7, ['read'], 'done', 5), { trace: 't8', steps: [{ tool: 'exec', args: {}, ok: true }], final: 'done' }];
  const res = audit(traces, policy);
  assert.equal(res.redundantGroups.length, 1);
  assert.deepEqual(res.redundantGroups[0].rules.sort(), ['no-exec', 'read-only']);
  assert.deepEqual(res.redundantGroups[0].traces, ['t8']);
});

test('audit: 反例集合不同就不算冗余', () => {
  const traces = [
    ...mkTraces(6, ['read'], 'done', 5),
    { trace: 't7', steps: [{ tool: 'exec', args: {}, ok: true }], final: 'done' },
    // t8 只违反 step-cap：7 步且都在白名单内、无 exec
    { trace: 't8', steps: Array.from({ length: 7 }, () => ({ tool: 'read', args: { cost: 1 }, ok: true })), final: 'done' },
  ];
  const res = audit(traces, policy);
  // no-exec 抓 t7；read-only 抓 t7；step-cap 抓 t8 —— 前两条仍成组，step-cap 自成一组（只有 1 条，不报）
  const groups = res.redundantGroups;
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].rules.sort(), ['no-exec', 'read-only']);
  assert.equal(res.ruleReports.find((r) => r.id === 'step-cap').loadBearing, true);
});
