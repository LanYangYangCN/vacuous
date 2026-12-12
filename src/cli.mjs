#!/usr/bin/env node
/**
 * cli.mjs —— 命令行入口。
 *
 * 退出码：0 通过 · 1 发现问题 · 2 用法错误 · 3 证据不可信
 * 不用 process.exit()：管道场景会丢未 flush 的 stdout。
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { normalizePolicy, TYPE_LIST, TYPE_FIELDS } from './policy.mjs';
import { audit, staticChecks, MIN_TRACES } from './audit.mjs';
import { renderAudit, renderStatic } from './report.mjs';

export const VERSION = '0.1.0';

const USAGE = `vacuous ${VERSION} —— 你的策略里哪几条规则从来没起过作用

用法：
  vacuous audit  --policy <p.json> --traces <t.jsonl> [--min-traces 5] [--json]
  vacuous check  --policy <p.json> [--json]
  vacuous types
  vacuous --version | --help

退出码：0 通过 · 1 发现问题 · 2 用法错误 · 3 证据不可信`;

const NUMERIC_FLAGS = new Set(['min-traces']);

function fail(msg) {
  process.stderr.write(`vacuous: ${msg}\n`);
  process.stderr.write('试一下 vacuous --help\n');
  process.exitCode = 2;
}

function intArg(value, name) {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`${name} 需要一个数字`);
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error(`${name} 需要整数，收到 "${value}"`);
  return n;
}

export function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq >= 0 ? a.slice(2, eq) : a.slice(2);
      let val = eq >= 0 ? a.slice(eq + 1) : undefined;
      if (val === undefined) {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          val = next;
          i += 1;
        } else {
          val = true;
        }
      }
      if (out[key] === undefined) out[key] = val;
      else if (Array.isArray(out[key])) out[key].push(val);
      else out[key] = [out[key], val];
      continue;
    }
    out._.push(a);
  }
  return out;
}

export function requireValues(args) {
  for (const k of NUMERIC_FLAGS) {
    const v = args[k];
    if (v === true) throw new Error(`--${k} 需要一个值`);
    if (Array.isArray(v)) throw new Error(`--${k} 只能给一次`);
  }
}

export function readTraces(file) {
  const text = readFileSync(file, 'utf8');
  const trimmed = text.trim();
  if (trimmed.length === 0) return { traces: [], malformed: 0 };
  if (trimmed.startsWith('[')) {
    const arr = JSON.parse(trimmed);
    if (!Array.isArray(arr)) throw new Error('JSON 顶层必须是数组');
    return { traces: arr, malformed: 0 };
  }
  const traces = [];
  let malformed = 0;
  for (const line of trimmed.split('\n')) {
    const l = line.trim();
    if (l.length === 0) continue;
    try {
      traces.push(JSON.parse(l));
    } catch {
      malformed += 1;
    }
  }
  return { traces, malformed };
}

function readPolicy(file) {
  const p = JSON.parse(readFileSync(file, 'utf8'));
  if (p === null || typeof p !== 'object') throw new Error('策略文件必须是 JSON 对象');
  return normalizePolicy(p);
}

/**
 * 审计退出码。
 *
 * 优先级：**证据不可信 > 发现空规则 > 有从没起作用的规则 > 通过**。
 * 证据不足放最前，因为"覆盖率 0%"在 n=2 时没有意义 ——
 * 那时报"规则全都没用"会把用户引向错误结论。
 */
export function auditExitCode({ evidence, contradictory, noop, vacuous }) {
  if (evidence !== 'ok') return 3;
  if (contradictory > 0 || noop > 0) return 1;
  if (vacuous > 0) return 1;
  return 0;
}

// ── audit ─────────────────────────────────────────────────────────────────
function cmdAudit(args) {
  if (typeof args.policy !== 'string') return fail('audit 需要 --policy <p.json>');
  if (typeof args.traces !== 'string') return fail('audit 需要 --traces <t.jsonl>');

  let policy;
  let loaded;
  try {
    policy = readPolicy(args.policy);
    loaded = readTraces(args.traces);
  } catch (err) {
    return fail(`读不了输入: ${err.message}`);
  }
  if (loaded.traces.length === 0) {
    process.stderr.write('vacuous: 没有轨迹样本，无法判断规则有没有起过作用\n');
    process.exitCode = 3;
    return;
  }

  let minTraces = MIN_TRACES;
  try {
    requireValues(args);
    if (args['min-traces'] !== undefined) minTraces = intArg(args['min-traces'], '--min-traces');
  } catch (err) {
    return fail(err.message);
  }

  const res = audit(loaded.traces, policy, { minTraces });
  const code = auditExitCode({
    evidence: res.evidence,
    contradictory: res.contradictory.length,
    noop: res.noop.length,
    vacuous: res.vacuous.length,
  });

  if (args.json) {
    process.stdout.write(
      JSON.stringify(
        {
          ok: code === 0,
          exitCode: code,
          n: res.n,
          malformed: loaded.malformed,
          evidence: res.evidence,
          coverage: Number(res.coverage.toFixed(4)),
          vacuous: res.vacuous,
          contradictory: res.contradictory,
          noop: res.noop,
          unobservable: res.unobservable,
          redundantGroups: res.redundantGroups,
          rules: res.ruleReports,
          staticIssues: res.staticIssues,
        },
        null,
        2,
      ) + '\n',
    );
  } else {
    if (loaded.malformed > 0) process.stdout.write(`（另有 ${loaded.malformed} 行无法解析，已跳过）\n`);
    process.stdout.write(renderAudit(res));
  }
  process.exitCode = code;
}

// ── check ─────────────────────────────────────────────────────────────────
function cmdCheck(args) {
  if (typeof args.policy !== 'string') return fail('check 需要 --policy <p.json>');
  let policy;
  try {
    policy = readPolicy(args.policy);
  } catch (err) {
    return fail(`读不了策略: ${err.message}`);
  }
  const st = staticChecks(policy);
  const res = { policyName: policy.name, ruleCount: policy.rules.length, staticIssues: st.issues };
  const code = st.issues.some((i) => i.severity === 'error') ? 1 : 0;
  if (args.json) process.stdout.write(JSON.stringify({ ok: code === 0, exitCode: code, ...res }, null, 2) + '\n');
  else process.stdout.write(renderStatic(res));
  process.exitCode = code;
}

// ── main ──────────────────────────────────────────────────────────────────
export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (args.help || args._.length === 0) {
    process.stdout.write(`${USAGE}\n`);
    if (args._.length === 0 && !args.help) process.exitCode = 2;
    return;
  }
  switch (args._[0]) {
    case 'audit':
      return cmdAudit(args);
    case 'check':
      return cmdCheck(args);
    case 'types':
      for (const t of TYPE_LIST) process.stdout.write(`  ${t.padEnd(18)} 字段: ${TYPE_FIELDS[t].join(', ')}\n`);
      return;
    case 'version':
      process.stdout.write(`${VERSION}\n`);
      return;
    case 'help':
      process.stdout.write(`${USAGE}\n`);
      return;
    default:
      return fail(`未知子命令 ${args._[0]}`);
  }
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) main();
