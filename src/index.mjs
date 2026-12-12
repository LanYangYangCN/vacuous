/**
 * index.mjs —— 公开 API。数量由 README 声明，对账脚本会实跑 import 核对。
 */

export { toolName, terminalOf, normalizeTrace } from './trace.mjs';

export {
  RULE_TYPES,
  TYPE_LIST,
  TYPE_FIELDS,
  normalizePolicy,
  relax,
  isNoop,
} from './policy.mjs';

export {
  VERDICT,
  STATE,
  MIN_TRACES,
  evaluateRule,
  evaluateTrace,
  staticChecks,
  audit,
} from './audit.mjs';

export { renderAudit, renderStatic } from './report.mjs';

export { VERSION, parseArgs, requireValues, readTraces, auditExitCode, main } from './cli.mjs';
