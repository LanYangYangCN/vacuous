/**
 * report.mjs —— 纯渲染。不做判定、不读文件、不碰退出码。
 */

import { STATE, VERDICT } from './audit.mjs';

const pct = (x) => `${(x * 100).toFixed(1)}%`;

function displayWidth(s) {
  let w = 0;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe6f) || (c >= 0xff00 && c <= 0xff60)
      ? 2
      : 1;
  }
  return w;
}
const pad = (s, n) => {
  const t = String(s);
  const w = displayWidth(t);
  return w >= n ? t : t + ' '.repeat(n - w);
};

const STATE_LABEL = {
  [STATE.BINDING]: '有反例',
  [STATE.VACUOUS]: '从没起作用',
  [STATE.UNOBSERVABLE]: '无法判定',
  [STATE.CONTRADICTORY]: '自相矛盾',
  [STATE.NOOP]: '空规则',
};

export function renderAudit(res) {
  const L = [];
  L.push(`[vacuous] 约束审计 —— ${res.policyName}`);
  L.push('');
  L.push(`  轨迹样本      : ${res.n}${res.evidence === 'insufficient' ? `（低于门槛 ${res.minTraces}，结论不可信）` : ''}`);
  L.push(`  规则数        : ${res.ruleCount}`);
  L.push(`  覆盖率        : ${pct(res.coverage)}（${res.ruleReports.filter((r) => r.binding).length}/${res.ruleCount} 条规则在样本里真的触发过）`);
  L.push('');
  L.push('  规则明细');
  L.push(`    ${pad('规则', 18)} ${pad('类型', 16)} ${pad('状态', 12)} ${pad('反例', 5)} ${pad('不可判定', 8)} 承重`);
  for (const r of res.ruleReports) {
    L.push(
      `    ${pad(r.id, 18)} ${pad(r.type, 16)} ${pad(STATE_LABEL[r.state] ?? r.state, 12)} ${pad(r.violations, 5)} ${pad(r.unobservable, 8)} ${r.loadBearing ? '是' : '否'}`,
    );
  }
  L.push('');

  if (res.contradictory.length > 0 || res.noop.length > 0) {
    L.push('  策略自身的问题（不看轨迹就能发现）');
    for (const i of res.staticIssues) L.push(`    ${i.code} ${i.rule}: ${i.message}`);
    L.push('');
  }

  if (res.vacuous.length > 0) {
    L.push(`  ${res.vacuous.length} 条规则在这批样本上**从没起过作用**`);
    L.push('    放宽它们之后，所有轨迹的判定一个字都没变。');
    L.push('    这不等于它们写错了 —— 也可能只是样本里没出现过能触发它们的轨迹。');
    for (const id of res.vacuous) L.push(`      - ${id}`);
    L.push('');
  }

  if (res.unobservable.length > 0) {
    L.push(`  ${res.unobservable.length} 条规则**无法判定**`);
    L.push('    轨迹里缺它们需要的字段。**"无法判定"不是"合规"** ——');
    L.push('    把缺失记成通过，等于用没记录冒充证据。');
    for (const id of res.unobservable) L.push(`      - ${id}`);
    L.push('');
  }

  const loadBearing = res.ruleReports.filter((r) => r.loadBearing);
  if (loadBearing.length > 0) {
    L.push(`  承重规则 ${loadBearing.length} 条（删掉它们，至少一条轨迹会从失败变成通过）`);
    for (const r of loadBearing) L.push(`      - ${r.id}：影响 ${r.flipped.join(', ')}`);
    L.push('');
  }

  if (res.redundantGroups.length > 0) {
    L.push(`  ${res.redundantGroups.length} 组冗余（反例集合完全相同）`);
    L.push('    单删组里任何一条，门禁都不会变松；**成组删才会放行**。');
    for (const g of res.redundantGroups) {
      L.push(`      - ${g.rules.join(' = ')} → 都只在 ${g.traces.join(', ')} 上触发`);
    }
    L.push('');
  }

  const failing = res.perTrace.filter((p) => p.verdict === VERDICT.VIOLATED);
  L.push(`  轨迹判定：${res.perTrace.length} 条中 ${failing.length} 条违规`);
  for (const p of failing.slice(0, 8)) {
    const why = p.results.filter((r) => r.verdict === VERDICT.VIOLATED).map((r) => `${r.id}(${r.detail})`);
    L.push(`    - ${p.trace}: ${why.join('; ')}`);
  }
  if (failing.length > 8) L.push(`    … 另有 ${failing.length - 8} 条`);

  return L.join('\n') + '\n';
}

export function renderStatic(res) {
  const L = [];
  L.push(`[vacuous] 静态检查 —— ${res.policyName}`);
  L.push('');
  L.push(`  规则数        : ${res.ruleCount}`);
  L.push('');
  if (res.staticIssues.length === 0) {
    L.push('  没有发现问题。');
  } else {
    for (const i of res.staticIssues) L.push(`  ${i.code} ${i.rule}: ${i.message}`);
  }
  return L.join('\n') + '\n';
}
