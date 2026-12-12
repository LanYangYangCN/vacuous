/**
 * policy.mjs —— 纯叶子模块：零内部 import。
 *
 * 策略的**形状**定义在这里：规则类型、归一化、以及每条规则"最宽松版本"。
 *
 * 「最宽松版本」（relax）是整个项目的支点：一条规则的约束力，等于
 * **把它放宽之后，判定结果会不会变**。不变 ⇒ 它在这批样本上从没起过作用。
 */

export const RULE_TYPES = Object.freeze({
  FORBIDDEN_TOOL: 'forbiddenTool',
  REQUIRED_TOOL: 'requiredTool',
  ALLOWED_TOOLS: 'allowedTools',
  MAX_STEPS: 'maxSteps',
  ALLOWED_TERMINALS: 'allowedTerminals',
  PRECEDE: 'precede',
  MUTEX: 'mutex',
  MAX_SUM: 'maxSum',
});

export const TYPE_LIST = Object.freeze(Object.values(RULE_TYPES));

/** 每条规则用到的字段（静态校验与文档对账共用）。 */
export const TYPE_FIELDS = Object.freeze({
  forbiddenTool: ['tools'],
  requiredTool: ['tools'],
  allowedTools: ['tools'],
  maxSteps: ['limit'],
  allowedTerminals: ['terminals'],
  precede: ['before', 'after'],
  mutex: ['a', 'b'],
  maxSum: ['field', 'limit'],
});

const asArray = (v) => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
const lower = (v) => String(v).trim().toLowerCase();

/**
 * 归一策略。缺 `id` 时用 `rule-<n>` 兜底；类型未知的规则**保留**并标记，
 * 不能静默丢弃 —— 静默丢规则 = 策略悄悄变宽松。
 */
export function normalizePolicy(raw) {
  const list = Array.isArray(raw?.rules) ? raw.rules : Array.isArray(raw) ? raw : [];
  const rules = list.map((r, i) => {
    const type = typeof r?.type === 'string' ? r.type : 'unknown';
    const out = {
      id: typeof r?.id === 'string' && r.id.length > 0 ? r.id : `rule-${i + 1}`,
      type,
      known: TYPE_LIST.includes(type),
      raw: r,
    };
    if (type === RULE_TYPES.FORBIDDEN_TOOL || type === RULE_TYPES.REQUIRED_TOOL || type === RULE_TYPES.ALLOWED_TOOLS) {
      out.tools = asArray(r?.tools).map(lower).filter(Boolean);
    }
    if (type === RULE_TYPES.ALLOWED_TERMINALS) {
      out.terminals = asArray(r?.terminals).map(lower).filter(Boolean);
    }
    if (type === RULE_TYPES.MAX_STEPS) out.limit = Number(r?.limit);
    if (type === RULE_TYPES.PRECEDE) {
      out.before = lower(r?.before ?? '');
      out.after = lower(r?.after ?? '');
    }
    if (type === RULE_TYPES.MUTEX) {
      out.a = lower(r?.a ?? '');
      out.b = lower(r?.b ?? '');
    }
    if (type === RULE_TYPES.MAX_SUM) {
      out.field = typeof r?.field === 'string' ? r.field : '';
      out.limit = Number(r?.limit);
    }
    return out;
  });
  return { name: typeof raw?.name === 'string' ? raw.name : 'unnamed', rules };
}

/**
 * 每条规则的「最宽松版本」—— 放宽后必然不违规。
 *
 * 这是反事实对照的基准。注意 `maxSteps` 放宽成 `Infinity` 而不是"删掉规则"：
 * 删掉会让规则数变化，反事实比较就不可比了。保持规则数与 id 不变，
 * 只把**约束内容**放到最宽，这样"判定变化"只可能来自这一条规则。
 */
export function relax(rule) {
  switch (rule.type) {
    case RULE_TYPES.FORBIDDEN_TOOL:
    case RULE_TYPES.REQUIRED_TOOL:
    case RULE_TYPES.ALLOWED_TOOLS:
      return { ...rule, tools: [] };
    case RULE_TYPES.ALLOWED_TERMINALS:
      return { ...rule, terminals: [] };
    case RULE_TYPES.MAX_STEPS:
      return { ...rule, limit: Number.POSITIVE_INFINITY };
    case RULE_TYPES.PRECEDE:
      // 放宽 = 前提永假，规则永不触发
      return { ...rule, before: '', after: '' };
    case RULE_TYPES.MUTEX:
      return { ...rule, a: '', b: '' };
    case RULE_TYPES.MAX_SUM:
      return { ...rule, limit: Number.POSITIVE_INFINITY };
    default:
      return { ...rule, known: false };
  }
}

/** 规则是否是"空规则"（放宽后与自身等价 ⇒ 一开始就没有约束力）。 */
export function isNoop(rule) {
  const r = relax(rule);
  switch (rule.type) {
    case RULE_TYPES.FORBIDDEN_TOOL:
    case RULE_TYPES.REQUIRED_TOOL:
    case RULE_TYPES.ALLOWED_TOOLS:
      return rule.tools.length === 0;
    case RULE_TYPES.ALLOWED_TERMINALS:
      return rule.terminals.length === 0;
    case RULE_TYPES.MAX_STEPS:
      return !Number.isFinite(rule.limit);
    case RULE_TYPES.PRECEDE:
      return !rule.before || !rule.after;
    case RULE_TYPES.MUTEX:
      return !rule.a || !rule.b;
    case RULE_TYPES.MAX_SUM:
      return !rule.field || !Number.isFinite(rule.limit);
    default:
      return r.known === false;
  }
}
