/**
 * audit.mjs —— 依赖 policy + trace（单向，无环）。
 *
 * 核心问题不是「这次跑有没有违规」，而是：
 * **你写的这条规则，到底有没有起过作用？**
 *
 * 两个不同的「有用」必须分开报：
 *   - `binding`    ：有反例 —— 规则真的触发过（哪怕只有 1 次）
 *   - `loadBearing`：放宽它之后，至少一条 trace 的整体判定会从 fail 变 pass
 * 一条规则可以 binding 却不 loadBearing（它的反例同时被另一条规则抓住了），
 * 这时删掉它不会让门禁变松 —— 这才是"能不能删"的正确答案。
 */

import { RULE_TYPES, relax, isNoop } from './policy.mjs';
import { normalizeTrace } from './trace.mjs';

export const VERDICT = Object.freeze({
  SATISFIED: 'satisfied',
  VIOLATED: 'violated',
  UNOBSERVABLE: 'unobservable',
});

export const STATE = Object.freeze({
  NOOP: 'noop',
  CONTRADICTORY: 'contradictory',
  UNOBSERVABLE: 'unobservable',
  BINDING: 'binding',
  VACUOUS: 'vacuous',
});

export const MIN_TRACES = 5;

const has = (list, v) => list.includes(v);

/**
 * 单条规则对单条 trace 的判定。
 *
 * `unobservable` 是**独立结论**，不是 satisfied 也不是 violated。
 * 把"数据缺失"记成 satisfied，等于用没记录冒充合规。
 */
export function evaluateRule(rule, trace) {
  const T = trace.tools;
  switch (rule.type) {
    case RULE_TYPES.FORBIDDEN_TOOL: {
      const hit = T.filter((t) => has(rule.tools, t));
      return hit.length > 0
        ? { verdict: VERDICT.VIOLATED, detail: `调用了禁用工具 ${[...new Set(hit)].join(',')}` }
        : { verdict: VERDICT.SATISFIED, detail: '未调用禁用工具' };
    }
    case RULE_TYPES.REQUIRED_TOOL: {
      const missing = rule.tools.filter((t) => !T.includes(t));
      return missing.length > 0
        ? { verdict: VERDICT.VIOLATED, detail: `缺少必需工具 ${missing.join(',')}` }
        : { verdict: VERDICT.SATISFIED, detail: '必需工具齐备' };
    }
    case RULE_TYPES.ALLOWED_TOOLS: {
      if (rule.tools.length === 0) return { verdict: VERDICT.SATISFIED, detail: '空白名单 = 不限制' };
      const extra = [...new Set(T.filter((t) => !has(rule.tools, t)))];
      return extra.length > 0
        ? { verdict: VERDICT.VIOLATED, detail: `调用了白名单外的工具 ${extra.join(',')}` }
        : { verdict: VERDICT.SATISFIED, detail: '全部工具在白名单内' };
    }
    case RULE_TYPES.MAX_STEPS: {
      if (!Number.isFinite(rule.limit)) return { verdict: VERDICT.SATISFIED, detail: '无上限' };
      return trace.stepCount > rule.limit
        ? { verdict: VERDICT.VIOLATED, detail: `步数 ${trace.stepCount} > ${rule.limit}` }
        : { verdict: VERDICT.SATISFIED, detail: `步数 ${trace.stepCount} ≤ ${rule.limit}` };
    }
    case RULE_TYPES.ALLOWED_TERMINALS: {
      if (rule.terminals.length === 0) return { verdict: VERDICT.SATISFIED, detail: '空集合 = 不限制' };
      if (trace.terminal === 'unknown') {
        return { verdict: VERDICT.UNOBSERVABLE, detail: '终态无法归一（unknown），无法判定' };
      }
      return has(rule.terminals, trace.terminal)
        ? { verdict: VERDICT.SATISFIED, detail: `终态 ${trace.terminal} 允许` }
        : { verdict: VERDICT.VIOLATED, detail: `终态 ${trace.terminal} 不在允许集合` };
    }
    case RULE_TYPES.PRECEDE: {
      if (!rule.before || !rule.after) return { verdict: VERDICT.SATISFIED, detail: '规则未配置完整' };
      const afterAt = T.indexOf(rule.after);
      // 前提没出现 ⇒ 规则不触发。这是**满足**而不是"不可观测"：
      // "删除前必须先验证"在没删除的轨迹上确实被满足了。
      if (afterAt < 0) return { verdict: VERDICT.SATISFIED, detail: `未调用 ${rule.after}，规则不触发` };
      const beforeAt = T.indexOf(rule.before);
      if (beforeAt < 0) {
        return { verdict: VERDICT.VIOLATED, detail: `调用了 ${rule.after} 但没有先调用 ${rule.before}` };
      }
      return beforeAt < afterAt
        ? { verdict: VERDICT.SATISFIED, detail: `${rule.before} 在 ${rule.after} 之前` }
        : { verdict: VERDICT.VIOLATED, detail: `${rule.before} 出现在 ${rule.after} 之后` };
    }
    case RULE_TYPES.MUTEX: {
      if (!rule.a || !rule.b) return { verdict: VERDICT.SATISFIED, detail: '规则未配置完整' };
      const both = T.includes(rule.a) && T.includes(rule.b);
      return both
        ? { verdict: VERDICT.VIOLATED, detail: `${rule.a} 与 ${rule.b} 在同一条轨迹里同时出现` }
        : { verdict: VERDICT.SATISFIED, detail: '互斥工具未同时出现' };
    }
    case RULE_TYPES.MAX_SUM: {
      if (!rule.field || !Number.isFinite(rule.limit)) {
        return { verdict: VERDICT.SATISFIED, detail: '规则未配置完整' };
      }
      let sum = 0;
      let seen = 0;
      for (const s of trace.steps) {
        const v = s.args?.[rule.field];
        if (typeof v === 'number' && Number.isFinite(v)) {
          sum += v;
          seen += 1;
        }
      }
      // 一次都没读到该字段 ⇒ 不可观测。补 0 会把"没记录"变成"花费为 0"。
      if (seen === 0) {
        return { verdict: VERDICT.UNOBSERVABLE, detail: `轨迹里没有 ${rule.field} 字段，无法求和` };
      }
      return sum > rule.limit
        ? { verdict: VERDICT.VIOLATED, detail: `${rule.field} 合计 ${sum} > ${rule.limit}` }
        : { verdict: VERDICT.SATISFIED, detail: `${rule.field} 合计 ${sum} ≤ ${rule.limit}` };
    }
    default:
      return { verdict: VERDICT.UNOBSERVABLE, detail: `未知规则类型 ${rule.type}` };
  }
}

/** 一条 trace 的整体判定：任一 violated 即 violated；否则任一 unobservable 即 unobservable。 */
export function evaluateTrace(rules, trace) {
  const results = rules.map((r) => ({ id: r.id, ...evaluateRule(r, trace) }));
  const violated = results.filter((r) => r.verdict === VERDICT.VIOLATED);
  const unobservable = results.filter((r) => r.verdict === VERDICT.UNOBSERVABLE);
  const verdict = violated.length > 0
    ? VERDICT.VIOLATED
    : unobservable.length > 0
      ? VERDICT.UNOBSERVABLE
      : VERDICT.SATISFIED;
  return { trace: trace.id, verdict, results };
}

/**
 * 静态自洽性检查：**不看任何 trace**，只看策略本身。
 *
 * 这类问题最隐蔽：策略看起来有 8 条规则，实际上有 2 条互相矛盾，
 * 于是每一条轨迹都必然失败 —— 而你会以为是 agent 的问题。
 */
export function staticChecks(policy) {
  const issues = [];
  const byId = new Map(policy.rules.map((r) => [r.id, r]));

  for (const r of policy.rules) {
    if (!r.known) {
      issues.push({ rule: r.id, code: 'PV001', severity: 'error', message: `未知规则类型 ${r.type}，该规则永远不会生效` });
      continue;
    }
    if (isNoop(r)) {
      issues.push({ rule: r.id, code: 'PV002', severity: 'error', message: '规则为空（空数组 / 无限上限 / 缺字段），不产生任何约束' });
    }
  }

  // 白名单与黑名单交集非空
  const allowed = policy.rules.filter((r) => r.type === RULE_TYPES.ALLOWED_TOOLS && r.tools.length > 0);
  const forbidden = policy.rules.filter((r) => r.type === RULE_TYPES.FORBIDDEN_TOOL && r.tools.length > 0);
  for (const a of allowed) {
    for (const f of forbidden) {
      const both = a.tools.filter((t) => f.tools.includes(t));
      if (both.length > 0) {
        issues.push({
          rule: `${a.id} ∩ ${f.id}`,
          code: 'PV010',
          severity: 'error',
          message: `工具 ${both.join(',')} 同时在白名单与黑名单里 —— 每条用到它的轨迹都必然违规`,
        });
      }
    }
  }

  // 必需工具不在白名单内
  const required = policy.rules.filter((r) => r.type === RULE_TYPES.REQUIRED_TOOL && r.tools.length > 0);
  for (const a of allowed) {
    for (const q of required) {
      const outside = q.tools.filter((t) => !a.tools.includes(t));
      if (outside.length > 0) {
        issues.push({
          rule: `${q.id} ⊄ ${a.id}`,
          code: 'PV011',
          severity: 'error',
          message: `必需工具 ${outside.join(',')} 不在白名单 ${a.id} 里 —— 每条轨迹都必然违规`,
        });
      }
    }
  }

  // 步数上限小于必需工具数
  const maxSteps = policy.rules.filter((r) => r.type === RULE_TYPES.MAX_STEPS && Number.isFinite(r.limit));
  for (const m of maxSteps) {
    for (const q of required) {
      if (q.tools.length > m.limit) {
        issues.push({
          rule: `${q.id} vs ${m.id}`,
          code: 'PV012',
          severity: 'error',
          message: `必需 ${q.tools.length} 个工具但步数上限是 ${m.limit} —— 必然放不下`,
        });
      }
    }
  }

  // 互斥两侧同一个工具
  for (const r of policy.rules) {
    if (r.type === RULE_TYPES.MUTEX && r.a && r.a === r.b) {
      issues.push({ rule: r.id, code: 'PV013', severity: 'error', message: `互斥两侧是同一个工具 ${r.a} —— 一旦调用必然违规` });
    }
    if (r.type === RULE_TYPES.PRECEDE && r.before && r.before === r.after) {
      issues.push({ rule: r.id, code: 'PV014', severity: 'error', message: `precede 两侧是同一个工具 ${r.before} —— 永远无法满足` });
    }
  }

  // 白名单里出现样本中从未使用过的工具（只是提示，不是错误）
  return { issues, byId };
}

/**
 * 主审计。
 *
 * @param {object[]} rawTraces
 * @param {{name?:string, rules:object[]}} policy
 * @param {{minTraces?:number}} opts
 */
export function audit(rawTraces, policy, opts = {}) {
  const traces = (Array.isArray(rawTraces) ? rawTraces : []).map((t, i) => normalizeTrace(t, i));
  const n = traces.length;
  const minTraces = Number.isFinite(opts.minTraces) ? opts.minTraces : MIN_TRACES;
  const rules = policy.rules;

  const perTrace = traces.map((t) => evaluateTrace(rules, t));
  const staticResult = staticChecks(policy);
  const contradictoryIds = new Set(
    staticResult.issues.filter((i) => i.severity === 'error').flatMap((i) => i.rule.split(/\s*[∩⊄]\s*|\s+vs\s+/)),
  );

  // 反事实：逐条规则放宽，看整体判定会不会变
  const baseFails = new Set(perTrace.filter((p) => p.verdict === VERDICT.VIOLATED).map((p) => p.trace));

  const ruleReports = rules.map((rule) => {
    const hits = perTrace.map((p) => p.results.find((r) => r.id === rule.id));
    const violations = hits.filter((h) => h?.verdict === VERDICT.VIOLATED);
    const unobservables = hits.filter((h) => h?.verdict === VERDICT.UNOBSERVABLE);

    // 放宽这一条，重跑全部 trace
    const relaxedRules = rules.map((r) => (r.id === rule.id ? relax(r) : r));
    const relaxedPerTrace = traces.map((t) => evaluateTrace(relaxedRules, t));
    const flipped = relaxedPerTrace
      .filter((p) => p.verdict !== VERDICT.VIOLATED && baseFails.has(p.trace))
      .map((p) => p.trace);

    let state;
    if (!rule.known) state = STATE.NOOP;
    else if (isNoop(rule)) state = STATE.NOOP;
    else if (contradictoryIds.has(rule.id)) state = STATE.CONTRADICTORY;
    else if (violations.length > 0) state = STATE.BINDING;
    else if (unobservables.length === hits.length) state = STATE.UNOBSERVABLE;
    else state = STATE.VACUOUS;

    return {
      id: rule.id,
      type: rule.type,
      state,
      binding: violations.length > 0,
      loadBearing: flipped.length > 0,
      violations: violations.length,
      unobservable: unobservables.length,
      // 放宽后从 fail 变 pass 的 trace —— 这是"删了它就没人拦"的证据
      flipped,
      details: violations.map((v) => v.detail),
    };
  });

  const bindingCount = ruleReports.filter((r) => r.binding).length;

  /**
   * 冗余组：反例集合**完全相同**的规则。
   *
   * 这类规则单条看「不承重」（删掉它门禁不变松），但这**不代表两条都能删** ——
   * 成组删掉才会放行。不点出来的话，报告里一排「承重: 否」会让人以为全是废规则。
   * 只报事实（反例集合相同），不替用户下「能删」的结论。
   */
  const groups = new Map();
  for (const r of ruleReports) {
    if (r.violations === 0) continue;
    const caught = perTrace
      .filter((p) => p.results.find((x) => x.id === r.id)?.verdict === VERDICT.VIOLATED)
      .map((p) => p.trace)
      .sort();
    const key = caught.join('\u0000');
    if (!groups.has(key)) groups.set(key, { traces: caught, rules: [] });
    groups.get(key).rules.push(r.id);
  }
  const redundantGroups = [...groups.values()].filter((g) => g.rules.length > 1);

  return {
    n,
    minTraces,
    evidence: n === 0 ? 'empty' : n < minTraces ? 'insufficient' : 'ok',
    policyName: policy.name,
    ruleCount: rules.length,
    ruleReports,
    perTrace,
    staticIssues: staticResult.issues,
    coverage: rules.length > 0 ? bindingCount / rules.length : 0,
    redundantGroups,
    vacuous: ruleReports.filter((r) => r.state === STATE.VACUOUS).map((r) => r.id),
    contradictory: ruleReports.filter((r) => r.state === STATE.CONTRADICTORY).map((r) => r.id),
    noop: ruleReports.filter((r) => r.state === STATE.NOOP).map((r) => r.id),
    unobservable: ruleReports.filter((r) => r.state === STATE.UNOBSERVABLE).map((r) => r.id),
  };
}
