# ARCHITECTURE

模块划分、判定顺序、以及踩过的坑。这份文档写给**下一个要改这个项目的人**（很可能是三个月后的我）。

---

## 1. 模块图

```
trace.mjs    (纯叶子，零内部 import)  ─┐
policy.mjs   (纯叶子，零内部 import)  ─┤
                                      ├─→ audit.mjs ─┐
                                      │              ├─→ report.mjs ─→ cli.mjs ─→ index.mjs
                                      └──────────────┘
```

依赖方向严格单向，没有环。

| 模块 | 依赖 | 职责 |
|---|---|---|
| `trace.mjs` | 无 | 归一一条轨迹：工具名、终态、步数、args |
| `policy.mjs` | 无 | 规则类型的形状、归一化、**每条规则的最宽松版本** |
| `audit.mjs` | trace + policy | 单规则求值、整条轨迹求值、静态检查、反事实审计 |
| `report.mjs` | audit（只读枚举） | 纯渲染。不做判定、不读文件、不碰退出码 |
| `cli.mjs` | 全部 | 参数解析、文件 IO、退出码 |
| `index.mjs` | 全部 | 公开 API 门面 |

**为什么 `trace` 和 `policy` 必须是纯叶子**：它们是判定逻辑的地基，一旦互相 import 就会形成环，而环在 ESM 里表现为"某个导出是 undefined"——报错位置离根因很远。宁可字面量重复几个常量。

`report.mjs` 依赖 `audit.mjs` 只为了拿 `STATE` / `VERDICT` 两个枚举做中文映射。它不调用任何判定函数，保证"渲染错了不会改变结论"。

---

## 2. 判定顺序（顺序错了结论就反了）

### 2.1 单条轨迹

```
任一规则 VIOLATED      → VIOLATED
否则任一规则 UNOBSERVABLE → UNOBSERVABLE
否则                    → SATISFIED
```

违规优先于不可判定。理由：一条轨迹如果明确违规，那它"违规"这个结论是确定的，不该被另一条规则的"判不了"稀释成"判不了"。

### 2.2 规则状态

```
!known                  → NOOP          （未知类型，永远不会生效）
isNoop(rule)            → NOOP          （空数组 / 无限上限 / 缺字段）
contradictoryIds.has(id) → CONTRADICTORY （静态检查已证明它必然违规）
violations > 0          → BINDING
全部 unobservable        → UNOBSERVABLE
否则                     → VACUOUS
```

`CONTRADICTORY` 优先于 `BINDING`：一条规则如果**必然**违规（比如必需工具不在白名单里），那它的"有反例"是策略自相矛盾的产物，不是它真的防住了什么。这时候报"有反例"会让人以为策略有效。

### 2.3 退出码

```
evidence !== 'ok'                → 3
contradictory > 0 || noop > 0    → 1
vacuous > 0                      → 1
否则                              → 0
```

**证据不足排在第一位**。n=2 时报"覆盖率 0%，8 条规则全都没用"会把用户引向完全错误的结论——他应该做的是加样本，不是删规则。

---

## 3. 反事实：为什么是「放宽」不是「删除」

一条规则的约束力，定义为**把它放到最宽之后，判定会不会变**。

实现上必须保持**规则数与 id 不变**：

| 类型 | 放宽成 |
|---|---|
| `forbiddenTool` / `requiredTool` / `allowedTools` | `tools: []` |
| `allowedTerminals` | `terminals: []` |
| `maxSteps` / `maxSum` | `limit: Infinity` |
| `precede` | `before: ''`, `after: ''`（前提永假） |
| `mutex` | `a: ''`, `b: ''` |

如果改成"删掉这条规则"，规则数会从 8 变 7。此时判定发生变化，你无法区分是因为少了这条约束，还是因为整份策略的形状变了——反事实比较失去了对照意义。

`Infinity` 而不是删掉，同理：`maxSteps` 的"最宽版本"仍然是 `maxSteps`，只是上限无穷。

### 3.1 复杂度

每条规则跑一遍全部轨迹：O(R × N × R)。R 是规则数（通常 < 20），N 是样本数。8 条规则 × 1000 条轨迹 = 8000 次求值，完全够用。没有做增量优化——优化会让"放宽后重跑"这件事变得不透明，而透明比快重要。

---

## 4. 三个「必须分开」

### 4.1 `binding` 与 `loadBearing`

```
binding     = violations > 0
loadBearing = 放宽它之后，至少一条原本 VIOLATED 的轨迹变成非 VIOLATED
```

`binding` 且 `!loadBearing` 的情形：另一条规则同时抓住了同一个反例。

这个区分是整个项目的价值所在。只报 `binding` 的工具会告诉你"8 条规则都触发过，很健康"；实际上其中 6 条删掉也没影响。

### 4.2 冗余组

反例集合**完全相同**的多条规则成组报出：

```
no-exec = read-only → 都只在 t8 上触发
```

为什么需要它：上面那个情形下，报告里会出现一排「承重: 否」。用户的第一反应是"那都能删吧"——**错**。单删任一条门禁不变松，但成组删就放行了。

工具只报事实（反例集合相同），不替用户下"能删"的结论。因为"反例集合相同"不等于"逻辑等价"——两条规则在**未来**的样本上可能分开（比如未来出现一个只用 `exec` 不用 `read` 的轨迹，`read-only` 就不抓它了）。这一点必须靠人判断。

### 4.3 `UNOBSERVABLE` 与 `SATISFIED`

三值判定，不是两值 + 一个警告。

`maxSum` 要读 `args.cost`。一次都没读到 → `UNOBSERVABLE`。

**补 0 会把"没记录花费"变成"花费为 0，合规"。** 这不是精度问题，是伪造证据。同理 `allowedTerminals` 遇到终态 `unknown` 判 `UNOBSERVABLE`，不判 `VIOLATED`——把"没记录"当成"错了"是往另一个方向伪造。

---

## 5. 空集合的语义

| 情形 | 语义 | 理由 |
|---|---|---|
| `allowedTools: []` | **不限制** | 写成"全禁"会让所有正常流量判越界，工具第二天就被关掉 |
| `forbiddenTool: []` | 永远满足，且是空规则 | 它本来就没有约束力，`isNoop` 报 PV002 |
| `allowedTerminals: []` | 不限制 | 同上 |

**空规则（NOOP）是"策略缺陷"，不是"规则失效"**。两者都退出码 1，但报的位置不同：NOOP 走静态检查，VACUOUS 走反事实。

---

## 6. 踩过的坑（都是真 bug，不是假设）

### 6.1 测试 helper 的默认值吃掉被测行为（**同一个坑踩了第二次**）

```js
const trace = (tools, final = 'done') => normalizeTrace({ trace: 't', steps: ..., final });
```

测「没记录终态应该判 UNOBSERVABLE」时写 `trace(['read'], undefined)` —— `undefined` 触发默认参数，`final` 变成 `'done'`，于是断言在测 `SATISFIED`，必然失败。

同一个坑在 `envelope` 里踩过一次（`step('exec', {})` 测"缺 ok 应为 unknown"，`ok` 被补成 `true`）。

**规则：测「缺字段」必须用字面量对象构造输入，不能走 helper。**

### 6.2 `types` 子命令写了个会抛错的 stub

初版 `awaitImportTypes()` 里 `throw new Error('types 需要先 loadTypes()')`。这条路径没有任何测试覆盖，跑起来才发现。

**教训：CLI 的每个子命令至少要真跑一次。** 对账脚本能查"子命令在文档里有"，查不出"子命令能跑"。

### 6.3 demo 的数据写错了，代码是对的

`read-only` 白名单只写 `['read']`，但轨迹里用了 `search`。静态检查正确地报 `PV011 must-search ⊄ allow-only-read`，把两条规则都标成 `contradictory`，于是 `loadBearing` 断言失败。

第一反应是"`loadBearing` 算错了"。**先查现实**：现实是策略真的自相矛盾（要求 `search` 但白名单不允许 `search`），代码判对了。

这条纪律在 `envelope` 里连踩三次（测试预期写错，代码是对的）。**断言失败先查现实，再改代码。**

### 6.4 无效的变异被误判成「对账脚本失效」

第一版变异是「删掉 `auditExitCode` 里的 `return 3`」，结果对账脚本**正确地**没有报错。

原因：`cmdAudit` 里还有 `process.exitCode = 3`（无轨迹分支），退出码词汇表仍然是 `{0,1,2,3}`。这个变异只改变了某条路径的行为，没改变词汇表——而词汇表才是这项检查测的东西。

修法不是改脚本，是把变异改成**两处一起改**，真正把 3 从代码里去掉。

**报错要分三类：代码错 / 文档错 / 检查口径错。** 这次是第四类：**测试用例错**。它最容易让人去改本来对的代码。

### 6.5 冗余组的分隔符

`redundantGroups` 用 `'\u0000'` 拼接反例集合做 key。用逗号的话，trace id 里含逗号时会歧义（`['a,b']` 与 `['a','b']` 撞在一起）。

源码里写的是 `'\u0000'` 这个**转义序列**（6 个可见字符），不是裸 NUL 字节——裸控制字节会让文件被 grep 判成二进制，搜索静默失效。

---

## 7. 测试策略

| 文件 | 用例 | 覆盖 |
|---|---|---|
| `test/policy.test.mjs` | 11 | 归一化、8 种类型的 relax、isNoop |
| `test/audit.test.mjs` | 25 | 8 种规则求值、静态检查 7 个码、反事实、冗余组、evidence |

原则：

1. **断言到枚举值，不断言"非空"**。写 `assert.ok(res.vacuous)` 代码全错也绿。
2. **每个静态检查码至少一个正例**。7 个码 7 条断言，少一个就有一个码从来没被触发过——这本身就是本项目要防的问题。
3. **测「不可判定」时用字面量输入**（见 6.1）。

---

## 8. 退出码约定（全项目统一）

| 码 | 含义 |
|---|---|
| 0 | 通过 |
| 1 | 发现问题（数据层面的问题） |
| 2 | 用法错误（参数、文件读不了） |
| 3 | 证据不可信（样本不足、空输入） |

**数据问题与代码问题必须分开**：3 表示"这次审计的结论不可信"，不是"策略有问题"。CI 里通常 1 和 3 都要处理，但处理方式不同——1 去改策略，3 去加样本。

不用 `process.exit()`：管道场景（`vacuous audit ... | head`）会丢未 flush 的 stdout。用 `process.exitCode`。
