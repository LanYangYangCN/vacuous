#!/usr/bin/env node
/**
 * mutate-sync.mjs —— 对账脚本的变异测试。
 *
 * 为什么必须有这个文件：**把 check-docs-sync.mjs 改成永真，它照样报「7/7 项一致」**。
 * 一个从不失败的对账脚本比没有对账脚本更糟 —— 它给的是虚假绿灯。
 *
 * 做法：逐个注入一处「真实但错误」的改动 → 跑 sync → 断言它退出码 1
 * 且**预期的那一项**报了错 → 从内存备份恢复。
 *
 * 每个变异都先 `assert from in text` 再替换：
 * 目标串写错时 `String.replace` 不报错、返回原串，变异等于没注入，
 * 然后你会得到「变异没被抓」的假结论，去改本来对的脚本。
 *
 * 运行：npm run mutate
 * 退出码：0 全部被抓 · 1 有变异没被抓
 */

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const abs = (rel) => path.join(ROOT, rel);

const MUTATIONS = [
  {
    label: 'README 用例数改成 99',
    expect: '用例数',
    edits: [{ file: 'README.md', from: '当前用例 **36** 个', to: '当前用例 **99** 个' }],
  },
  {
    label: 'index.mjs 少导出一个',
    expect: '导出数',
    edits: [{ file: 'src/index.mjs', from: "export { renderAudit, renderStatic } from './report.mjs';\n", to: '' }],
  },
  {
    // 这个变异必须**两处一起改**：只删 `return 3` 的话，cmdAudit 里还有
    // `process.exitCode = 3`，退出码词汇表仍然是 {0,1,2,3}，对账脚本正确地不报错。
    // 第一版只改一处，跑出「变异没被抓」—— 那是变异无效，不是脚本失效。
    label: '把退出码 3 从代码里彻底去掉（两处）',
    expect: '退出码',
    edits: [
      { file: 'src/cli.mjs', from: "  if (evidence !== 'ok') return 3;\n", to: "  if (evidence !== 'ok') return 1;\n" },
      { file: 'src/cli.mjs', from: '    process.exitCode = 3;\n', to: '    process.exitCode = 1;\n' },
    ],
  },
  {
    label: 'cli.mjs 加一个假子命令',
    expect: '命令表',
    edits: [
      {
        file: 'src/cli.mjs',
        from: '    default:\n      return fail(`未知子命令',
        to: "    case 'frobnicate':\n      return;\n    default:\n      return fail(`未知子命令",
      },
    ],
  },
  {
    label: 'policy.mjs 少一种规则类型',
    expect: '规则表',
    edits: [{ file: 'src/policy.mjs', from: "  MUTEX: 'mutex',\n", to: '' }],
  },
  {
    label: 'audit.mjs 把 PV014 改成 PV015',
    expect: '检查码',
    edits: [{ file: 'src/audit.mjs', from: "'PV014'", to: "'PV015'" }],
  },
  {
    label: 'package.json 加一个运行时依赖',
    expect: '零依赖',
    edits: [{ file: 'package.json', from: '"dependencies":{}', to: '"dependencies":{"left-pad":"1.0.0"}' }],
  },
];

const runSync = () => spawnSync(process.execPath, ['scripts/check-docs-sync.mjs'], { cwd: ROOT, encoding: 'utf8' });

// 先确认基线是绿的：否则「变异被抓」毫无意义
{
  const base = runSync();
  assert.equal(base.status, 0, `基线就不一致，先修好再谈变异测试:\n${base.stdout}`);
}

let caught = 0;
for (const m of MUTATIONS) {
  // 每个变异可能跨多个文件 / 多处改动，全部先备份原文
  const backups = new Map();

  try {
    for (const e of m.edits) {
      const file = abs(e.file);
      if (!backups.has(file)) backups.set(file, readFileSync(file, 'utf8'));
      const current = readFileSync(file, 'utf8');
      // 目标串必须真的存在 —— 否则变异根本没注入，后面的「没被抓」是假结论
      assert.ok(current.includes(e.from), `变异「${m.label}」的锚点不存在于 ${e.file}: ${JSON.stringify(e.from)}`);
      writeFileSync(file, current.replace(e.from, e.to));
    }

    const r = runSync();
    const failedChecks = [...(r.stdout ?? '').matchAll(/✗\s+(\S+)/g)].map((x) => x[1]);
    const okExit = r.status === 1;
    const okCheck = failedChecks.includes(m.expect);
    if (okExit && okCheck) {
      caught += 1;
      process.stdout.write(`  ✓ ${m.label} → ${m.expect} 报错，退出码 1\n`);
    } else {
      process.stdout.write(
        `  ✗ ${m.label} → 退出码 ${r.status}（应为 1），报错项 [${failedChecks.join(', ')}]（应含 ${m.expect}）\n`,
      );
      process.exitCode = 1;
    }
  } finally {
    for (const [file, text] of backups) writeFileSync(file, text);
  }
}

// 恢复后再确认一次基线，防止 finally 没写干净
{
  const after = runSync();
  assert.equal(after.status, 0, `变异恢复后基线不绿，有文件没还原干净:\n${after.stdout}`);
}

process.stdout.write(`\n${caught}/${MUTATIONS.length} 个变异全部被抓\n`);
if (caught !== MUTATIONS.length) process.exitCode = 1;
