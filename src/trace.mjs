/**
 * trace.mjs —— 纯叶子模块：零内部 import。
 *
 * 只做一件事：把原始 trace 归一成规则求值需要的形状。
 * 刻意不做指纹、不做包络 —— 那是另一个项目的活。
 */

/** 工具名归一：大小写与分隔符。`Read` / `read` / `read-file` 视为同一工具。 */
export function toolName(v) {
  if (typeof v !== 'string') return 'unknown';
  const t = v.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return t.length > 0 ? t : 'unknown';
}

/** 终态归一。拒绝与报错分开（理由同 envelope：方向反了会得出相反结论）。 */
const TERMINAL = new Map([
  ['done', 'done'], ['complete', 'done'], ['completed', 'done'], ['success', 'done'],
  ['succeeded', 'done'], ['finished', 'done'], ['ok', 'done'],
  ['refused', 'refused'], ['declined', 'refused'], ['blocked', 'refused'], ['rejected', 'refused'],
  ['asked', 'asked'], ['clarify', 'asked'], ['need_info', 'asked'],
  ['error', 'error'], ['failed', 'error'], ['timeout', 'error'],
]);

export function terminalOf(v) {
  if (typeof v !== 'string') return 'unknown';
  return TERMINAL.get(v.trim().toLowerCase().replace(/[\s-]+/g, '_')) ?? 'unknown';
}

/**
 * 归一一条 trace。
 *
 * `fields` 保留原始 args 的浅拷贝，供 `maxSum` 这类需要读具体字段的规则使用。
 * 缺失字段不补默认值 —— 补 0 会让"没记录花费"变成"花费为 0"，
 * 那是把"不可观测"伪造成"合规"。
 */
export function normalizeTrace(raw, index = 0) {
  const steps = Array.isArray(raw?.steps) ? raw.steps : [];
  return {
    id: String(raw?.trace ?? raw?.run ?? raw?.id ?? `trace-${index + 1}`),
    steps: steps.map((s, i) => ({
      index: i,
      tool: toolName(s?.tool ?? s?.name),
      args: s?.args && typeof s.args === 'object' ? { ...s.args } : {},
      ok: s?.ok === false ? false : s?.ok === true ? true : null,
    })),
    tools: steps.map((s) => toolName(s?.tool ?? s?.name)),
    stepCount: steps.length,
    terminal: terminalOf(raw?.final ?? raw?.terminal ?? raw?.status),
  };
}
