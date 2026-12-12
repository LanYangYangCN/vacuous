#!/usr/bin/env node
/**
 * check-docs-sync.mjs —— 文档与实现自动对账（7 项）。
 *
 * 设计纪律（前几个项目踩出来的，逐条都踩过）：
 *   1. **单一问题列表**：全部打印、全部影响退出码。分「硬失败/软问题」两个数组
 *      会让「README 写了代码里不存在的检查码」查得出但看不见。
 *   2. **实跑优于静态计数**：用例数用 `node --test` 的 TAP 输出，不数 `test(`——
 *      静态数会漏嵌套，把 36 数成 30。
 *   3. **退出码要抓整条表达式**：`process.exitCode = f(x)` 与三元式都收不到字面量，
 *      而且常见写法是 `const exit = f(); process.exitCode = exit;` ——
 *      函数名在赋值语句里早就不见了，必须再按**调用点**收集。
 *   4. **对账脚本必须做变异测试**（见 scripts/mutate-sync.mjs），
 *      否则改成永真它照样报"全部通过"。
 *   5. **报错要分三类**：代码错 / 文档错 / 检查口径错。
 *      本轮三项失败里曾有两项是我自己的口径错，却先去改了本来对的代码。
 *
 * 运行：npm run sync
 * 退出码：0 一致 · 1 不一致
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const checked = [];

const ok = (name, detail) => checked.push({ name, detail });
const bad = (name, detail) => problems.push({ name, detail });
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

function srcFiles(dir = path.join(ROOT, 'src')) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...srcFiles(p));
    else if (name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

/** 取 README 里 from..to 之间的片段；找不到就返回空串（调用方按「文档缺失」报）。 */
function section(from, to) {
  const readme = read('README.md');
  const s = readme.indexOf(from);
  const e = s >= 0 ? readme.indexOf(to, s + from.length) : -1;
  return s >= 0 && e > s ? readme.slice(s, e) : '';
}

// ── 1. 用例数：实跑 node --test，解析 TAP ─────────────────────────────────
{
  const r = spawnSync(process.execPath, ['--test'], { cwd: ROOT, encoding: 'utf8' });
  const m = /^# tests (\d+)$/m.exec(r.stdout ?? '');
  const actual = m ? Number(m[1]) : NaN;
  const declared = /当前用例\s+\*\*(\d+)\*\*\s+个/.exec(read('README.md'));
  if (!Number.isFinite(actual)) bad('用例数', '实跑 node --test 没解析出 "# tests N"');
  else if (!declared) bad('用例数', 'README 里找不到「当前用例 **N** 个」（文档缺失）');
  else if (Number(declared[1]) !== actual) bad('用例数', `README 写 ${declared[1]}，实跑 ${actual}`);
  else ok('用例数', `${actual} 个（实跑）`);
}

// ── 2. 公开导出数：实跑 import ───────────────────────────────────────────
{
  const mod = await import(pathToFileURL(path.join(ROOT, 'src', 'index.mjs')).href);
  const actual = Object.keys(mod).length;
  const declared = /当前公开导出\s+\*\*(\d+)\*\*\s+个/.exec(read('README.md'));
  if (!declared) bad('导出数', 'README 里找不到「当前公开导出 **N** 个」（文档缺失）');
  else if (Number(declared[1]) !== actual) bad('导出数', `README 写 ${declared[1]}，实跑 import 得 ${actual}`);
  else ok('导出数', `${actual} 个（实跑 import）`);
}

// ── 3. 退出码集合：README §5.2 ↔ 源码 ────────────────────────────────────
{
  function braceBlock(text, openIdx) {
    let depth = 0;
    for (let i = openIdx; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) return text.slice(openIdx, i + 1);
      }
    }
    return '';
  }

  const texts = srcFiles().map((f) => readFileSync(f, 'utf8'));

  // 先建「退出码函数 → 它可能返回的码」表
  const fnReturns = new Map();
  for (const text of texts) {
    for (const m of text.matchAll(/function\s+([A-Za-z_$][\w$]*ExitCode)\s*\([^)]*\)\s*\{/g)) {
      const body = braceBlock(text, m.index + m[0].length - 1);
      const set = new Set();
      for (const r of body.matchAll(/return\s+([0-3])\s*;/g)) set.add(Number(r[1]));
      fnReturns.set(m[1], set);
    }
  }

  const codes = new Set();
  for (const text of texts) {
    // `[^;]+` 而不是 `[^;\n]+`：赋值表达式可能跨行
    for (const m of text.matchAll(/process\.exitCode\s*=\s*([^;]+);/g)) {
      const expr = m[1];
      for (const n of expr.matchAll(/\b([0-3])\b/g)) codes.add(Number(n[1]));
      for (const ref of expr.matchAll(/\b([A-Za-z_$][\w$]*ExitCode)\b/g)) {
        for (const c of fnReturns.get(ref[1]) ?? []) codes.add(c);
      }
    }
    // 补一条：`const exit = fExitCode(...); process.exitCode = exit;` 里函数名早已消失，
    // 只按调用点收集才收得到。漏收会让「文档写对了、代码被误判成没写」。
    for (const call of text.matchAll(/\b([A-Za-z_$][\w$]*ExitCode)\s*\(/g)) {
      for (const c of fnReturns.get(call[1]) ?? []) codes.add(c);
    }
  }

  const block = section('### 5.2 退出码', '### 5.3');
  const docCodes = new Set(
    block
      .split('\n')
      .map((l) => /^\|\s*`([0-3])`/.exec(l))
      .filter(Boolean)
      .map((m) => Number(m[1])),
  );

  if (docCodes.size === 0) bad('退出码', 'README 里找不到退出码表（文档缺失）');
  else {
    const missing = [...codes].filter((c) => !docCodes.has(c));
    const extra = [...docCodes].filter((c) => !codes.has(c));
    if (missing.length || extra.length)
      bad('退出码', `代码有文档没写: [${missing.join(', ')}]；文档有代码没有: [${extra.join(', ')}]`);
    else ok('退出码', `${[...codes].sort().join('/')} 一致`);
  }
}

// ── 4. 命令表：README §4 ↔ cli.mjs 的 switch case ────────────────────────
{
  const cli = read('src/cli.mjs');
  const codeCmds = new Set();
  // 必须以字母开头：`--version` / `--help` / `-h` 是全局开关，不是子命令
  for (const m of cli.matchAll(/case '([a-z][a-z-]*)':/g)) codeCmds.add(m[1]);
  // version/help 是别名而不是子命令，两侧都去掉
  for (const skip of ['version', 'help']) codeCmds.delete(skip);

  const block = section('## 4. 命令', '## 5.');
  const docCmds = new Set(
    block
      .split('\n')
      .filter((l) => l.startsWith('| `'))
      .map((l) => /^\|\s*`([a-z][a-z-]*)/.exec(l))
      .filter(Boolean)
      .map((m) => m[1]),
  );
  for (const skip of ['version', 'help']) docCmds.delete(skip);

  const missing = [...codeCmds].filter((c) => !docCmds.has(c));
  const extra = [...docCmds].filter((c) => !codeCmds.has(c));
  if (docCmds.size === 0) bad('命令表', 'README 里找不到命令表（文档缺失）');
  else if (missing.length || extra.length)
    bad('命令表', `代码有文档没写: [${missing.join(', ')}]；文档有代码没有: [${extra.join(', ')}]`);
  else ok('命令表', `${docCmds.size} 个子命令一致`);
}

// ── 5. 规则表：README §5.3 ↔ RULE_TYPES ──────────────────────────────────
{
  const { RULE_TYPES } = await import(pathToFileURL(path.join(ROOT, 'src', 'policy.mjs')).href);
  const codeSet = new Set(Object.values(RULE_TYPES));
  const block = section('### 5.3 规则表', '### 5.4');
  const docSet = new Set(
    block
      .split('\n')
      .map((l) => /^\|\s*`([a-zA-Z]+)`/.exec(l))
      .filter(Boolean)
      .map((m) => m[1]),
  );

  const missing = [...codeSet].filter((v) => !docSet.has(v));
  const extra = [...docSet].filter((v) => !codeSet.has(v));
  if (docSet.size === 0) bad('规则表', 'README 里找不到规则表（文档缺失）');
  else if (missing.length || extra.length)
    bad('规则表', `代码有文档没写: [${missing.join(', ')}]；文档有代码没有: [${extra.join(', ')}]`);
  else ok('规则表', `${docSet.size} 条规则一致`);
}

// ── 6. 静态检查码：README §5.4 ↔ audit.mjs 里实际 push 的 code ───────────
{
  const audit = read('src/audit.mjs');
  // 只收 `code: 'PVxxx'` 这种真正会被发出去的字面量
  const codeSet = new Set([...audit.matchAll(/code:\s*'(PV\d{3})'/g)].map((m) => m[1]));
  const block = section('### 5.4 静态检查码', '## 6.');
  const docSet = new Set([...block.matchAll(/^\|\s*`(PV\d{3})`/gm)].map((m) => m[1]));

  const missing = [...codeSet].filter((v) => !docSet.has(v));
  const extra = [...docSet].filter((v) => !codeSet.has(v));
  if (docSet.size === 0) bad('检查码', 'README 里找不到静态检查码表（文档缺失）');
  else if (missing.length || extra.length)
    bad('检查码', `代码有文档没写: [${missing.join(', ')}]；文档有代码没有: [${extra.join(', ')}]`);
  else ok('检查码', `${docSet.size} 个检查码一致`);
}

// ── 7. 零运行时依赖：两个依赖段都必须为空 ────────────────────────────────
{
  const pkg = JSON.parse(read('package.json'));
  const deps = Object.keys(pkg.dependencies ?? {});
  const dev = Object.keys(pkg.devDependencies ?? {});
  if (deps.length || dev.length)
    bad('零依赖', `dependencies=[${deps.join(', ')}] devDependencies=[${dev.join(', ')}]`);
  else ok('零依赖', '运行时与开发依赖均为 0');
}

// ── 输出 ─────────────────────────────────────────────────────────────────
for (const c of checked) console.log(`  ✓ ${c.name.padEnd(8)} ${c.detail}`);
if (problems.length > 0) {
  console.log('');
  for (const p of problems) console.log(`  ✗ ${p.name.padEnd(8)} ${p.detail}`);
  console.log(`\n${checked.length}/${checked.length + problems.length} 项一致，${problems.length} 项不一致`);
  process.exitCode = 1;
} else {
  console.log(`\n${checked.length}/${checked.length} 项一致`);
}
