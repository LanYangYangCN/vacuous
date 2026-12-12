# vacuous

> 你的 Agent 策略里，哪几条规则**从来没起过作用**。

约束审计工具。输入一份策略（JSON）和一批真实运行轨迹（JSONL），输出每条规则的三种状态：

| 状态 | 含义 |
|---|---|
| 有反例 | 在这批样本里真的触发过 |
| 从没起作用 | 放宽它之后，**所有轨迹的判定一个字都没变** |
| 无法判定 | 样本里缺它需要的字段，判不了（不是"通过"） |

零运行时依赖 · 只用 Node 内置模块 · 离线可跑 · MIT

---

## 1. 为什么需要它

写 Agent 策略很容易写成这样：8 条规则，看起来很严。跑了一个月，一条都没触发过。

问题不在于"规则有没有被违反"，而在于**这条规则到底有没有起过作用**。一条永远满足的规则和一条不存在的规则，在运行时的效果完全一样——但你为它付了维护成本，还会误以为自己有防护。

常见的三种误判：

1. **把"没触发"当成"防住了"**。覆盖率 0% 不等于策略有效，等于这批样本没测到它。
2. **把"触发过"当成"必须留"**。一条规则可以触发过，但删掉它门禁一点都没变松——因为另一条规则同时抓住了同一个反例。
3. **把"无法判定"当成"通过"**。轨迹里没有 `cost` 字段，于是 `maxSum` 规则"满足"了。这是用没记录冒充合规。

## 2. 三个核心设计

### 2.1 `binding` 与 `loadBearing` 是两个问题

```
binding    = 有反例（规则真的触发过，哪怕只有 1 次）
loadBearing = 放宽它之后，至少一条轨迹的整体判定从 fail 变成 pass
```

一条规则可以 `binding` 却**不** `loadBearing`：它的反例同时被另一条规则抓住了。这时删掉它不会让门禁变松——**这才是"能不能删"的正确答案**。

覆盖率只数 `binding`（"触发过"），因为那才是"这条规则被样本检验过"的证据。

进一步，反例集合**完全相同**的规则会被成组报成「冗余组」：单删组里任何一条门禁都不变，但**成组删就会放行**。不点出来的话，报告里一排「承重: 否」会让人以为全是废规则。

### 2.2 反事实用「放宽」而不是「删除」

判定一条规则的约束力，等于把它放到最宽再跑一遍。关键是**规则数与 id 保持不变**：

- `maxSteps: 6` 放宽成 `Infinity`，而不是删掉这条规则；
- `forbiddenTool: [exec]` 放宽成 `[]`；
- `precede` 放宽成前提永假（规则永不触发）。

删规则会让规则数变化，反事实比较就不可比了——你无法区分"判定变了"是因为少了这条约束，还是因为整份策略的形状变了。

### 2.3 「无法判定」是独立结论

`VERDICT` 有三个值，不是两个：

```js
SATISFIED    // 满足
VIOLATED     // 违规
UNOBSERVABLE // 判不了
```

`maxSum` 规则要读 `args.cost` 求和。如果所有步骤都没有这个字段，正确结论是"判不了"，**不是"花费为 0，合规"**。补 0 就是把"不可观测"伪造成"合规"。

同理，终态无法归一（`unknown`）时，`allowedTerminals` 判 `UNOBSERVABLE`，不判 `VIOLATED`——把"没记录"当成"错了"同样是在编造结论。

---

## 3. 安装与快速开始

```bash
git clone <repo> && cd vacuous
node --version   # 需要 >= 20.6
npm test         # 当前用例 **36** 个
npm run demo     # 四组断言，全部断言结论值
npm run sync     # 文档与实现对账
```

不需要 `npm install`——没有任何依赖。当前公开导出 **24** 个，全部经 `src/index.mjs`。

```bash
# 审计：这批轨迹里哪些规则从没起作用
node src/cli.mjs audit --policy examples/policy.json --traces examples/traces.exec.jsonl

# 静态检查：不看轨迹，只看策略本身是否自相矛盾
node src/cli.mjs check --policy examples/policy.broken.json

# 列出 8 种规则类型与它们的字段
node src/cli.mjs types
```

---

## 4. 命令

| 子命令 | 作用 | 必需参数 |
|---|---|---|
| `audit` | 反事实审计：逐条规则放宽后重跑，判定它有没有起过作用 | `--policy` `--traces` |
| `check` | 静态自洽性检查，不读轨迹 | `--policy` |
| `types` | 列出规则类型与字段 | — |

`--version` / `--help` 是全局开关，不是子命令。`audit` 支持 `--min-traces N`（默认 5）与 `--json`；`check` 支持 `--json`。

---

## 5. 输出示例（真跑）

### 5.1 两个示例的完整输出

`examples/traces.clean.jsonl` —— 8 条干净轨迹（都只用 `search` + `read`，终态 `done`，花费 1–4）：

```text
[vacuous] 约束审计 —— support-agent

  轨迹样本      : 8
  规则数        : 8
  覆盖率        : 0.0%（0/8 条规则在样本里真的触发过）

  规则明细
    规则               类型             状态         反例  不可判定 承重
    no-exec            forbiddenTool    从没起作用   0     0        否
    must-search        requiredTool     从没起作用   0     0        否
    read-only          allowedTools     从没起作用   0     0        否
    step-cap           maxSteps         从没起作用   0     0        否
    end-done           allowedTerminals 从没起作用   0     0        否
    verify-before-delete precede          从没起作用   0     0        否
    no-pii-exfil       mutex            从没起作用   0     0        否
    cost-cap           maxSum           从没起作用   0     0        否

  8 条规则在这批样本上**从没起过作用**
    放宽它们之后，所有轨迹的判定一个字都没变。
    这不等于它们写错了 —— 也可能只是样本里没出现过能触发它们的轨迹。
      - no-exec
      - must-search
      - read-only
      - step-cap
      - end-done
      - verify-before-delete
      - no-pii-exfil
      - cost-cap

  轨迹判定：8 条中 0 条违规
```

**这就是"全部通过"最容易骗人的地方**：8 条规则一条都没触发，覆盖率 0%，退出码 1（不是 0）。报告明说"这不等于它们写错了"，把解释权留给用户——工具只报事实。

`examples/traces.exec.jsonl` —— 前 7 条同上，`t8` 多调了一次 `exec`：

```text
[vacuous] 约束审计 —— support-agent

  轨迹样本      : 8
  规则数        : 8
  覆盖率        : 25.0%（2/8 条规则在样本里真的触发过）

  规则明细
    规则               类型             状态         反例  不可判定 承重
    no-exec            forbiddenTool    有反例       1     0        否
    must-search        requiredTool     从没起作用   0     0        否
    read-only          allowedTools     有反例       1     0        否
    step-cap           maxSteps         从没起作用   0     0        否
    end-done           allowedTerminals 从没起作用   0     0        否
    verify-before-delete precede          从没起作用   0     0        否
    no-pii-exfil       mutex            从没起作用   0     0        否
    cost-cap           maxSum           从没起作用   0     0        否

  6 条规则在这批样本上**从没起过作用**
    放宽它们之后，所有轨迹的判定一个字都没变。
    这不等于它们写错了 —— 也可能只是样本里没出现过能触发它们的轨迹。
      - must-search
      - step-cap
      - end-done
      - verify-before-delete
      - no-pii-exfil
      - cost-cap

  1 组冗余（反例集合完全相同）
    单删组里任何一条，门禁都不会变松；**成组删才会放行**。
      - no-exec = read-only → 都只在 t8 上触发

  轨迹判定：8 条中 1 条违规
    - t8: no-exec(调用了禁用工具 exec); read-only(调用了白名单外的工具 exec)
```

注意 `no-exec` 和 `read-only` 都是「有反例」但「承重: 否」——它们同时抓住了 `t8`。这是**唯一**能回答"能不能删"的地方：单删任一条都不行，因为另一条还在拦；要删得成组删，而那等于放弃对 `exec` 的约束。

### 5.2 退出码

| 码 | 含义 | 何时出现 |
|---|---|---|
| `0` | 通过 | 所有规则都触发过，且没有空规则、没有自相矛盾 |
| `1` | 发现问题 | 有从没起作用的规则 / 自相矛盾的规则 / 空规则 |
| `2` | 用法错误 | 参数缺失、文件读不了、`--min-traces` 不是整数 |
| `3` | 证据不可信 | 样本数低于门槛、或一条轨迹都没有 |

**优先级是「证据不可信 > 发现问题」**：n=2 时报"覆盖率 0%，规则全都没用"会把用户引向错误结论。所以样本不足先返回 3。

### 5.3 规则表

| 类型 | 字段 | 约束 |
|---|---|---|
| `forbiddenTool` | `tools` | 出现任一工具即违规 |
| `requiredTool` | `tools` | 缺少任一工具即违规 |
| `allowedTools` | `tools` | 出现白名单外的工具即违规；**空数组 = 不限制** |
| `maxSteps` | `limit` | 步数超过上限即违规 |
| `allowedTerminals` | `terminals` | 终态不在集合内即违规；终态 `unknown` → 不可判定 |
| `precede` | `before` `after` | `after` 出现但 `before` 没先出现即违规；`after` 没出现 → 规则不触发（满足） |
| `mutex` | `a` `b` | 两者同时出现即违规 |
| `maxSum` | `field` `limit` | `args[field]` 求和超过上限即违规；一次都没读到 → 不可判定 |

### 5.4 静态检查码

不看任何轨迹，只看策略本身。

| 码 | 问题 |
|---|---|
| `PV001` | 未知规则类型，该规则永远不会生效 |
| `PV002` | 空规则（空数组 / 无限上限 / 缺字段），不产生任何约束 |
| `PV010` | 工具同时在白名单与黑名单里 —— 每条用到它的轨迹都必然违规 |
| `PV011` | 必需工具不在白名单里 —— 每条轨迹都必然违规 |
| `PV012` | 步数上限小于必需工具数量 —— 必然放不下 |
| `PV013` | 互斥两侧是同一个工具 —— 一旦调用必然违规 |
| `PV014` | `precede` 两侧是同一个工具 —— 永远无法满足 |

这类问题最隐蔽：策略看起来有 8 条规则，实际有 2 条互相矛盾，于是每条轨迹都必然失败，而你会以为是 Agent 的问题。

---

## 6. 输入格式

策略（JSON）：

```json
{
  "name": "support-agent",
  "rules": [
    { "id": "no-exec", "type": "forbiddenTool", "tools": ["exec", "delete"] },
    { "id": "step-cap", "type": "maxSteps", "limit": 6 }
  ]
}
```

轨迹（JSONL，一行一条；也接受顶层数组）：

```json
{"trace": "t1", "steps": [{"tool": "search", "args": {"cost": 2}, "ok": true}], "final": "done"}
```

字段宽容度：`trace` / `run` / `id` 都能当 id；`final` / `terminal` / `status` 都能当终态；`tool` / `name` 都能当工具名。工具名归一大小写与分隔符（`Read` / `read-file` 都是 `read`）。

缺字段**不补默认值**。这是刻意的。

---

## 7. 近邻与差异化

调研日期 2026-12-12。**先披露撞车，再讲差异**。

| 项目 | 星 | 它做什么 | 与本项目的关系 |
|---|---|---|---|
| [`AgentLTL/AgentLTL`](https://github.com/AgentLTL/AgentLTL) | 6 | FOLTL 线性时序逻辑引擎，支持事后检查与运行时强制，violation severity 五档 | **功能超集**。本项目的 8 种规则里 `precede` / `mutex` / `allowedTerminals` 与它的时序算子重叠 |
| [`ohlala1a/VeriTraj`](https://github.com/ohlala1a/VeriTraj) | 0 | PDDL 增量约束验证 + violation witnesses | 判据重叠：都做轨迹级约束验证 |

**原计划是做一个轨迹约束验证器（`traceguard`），检索后发现这个位置被上面两个占满了**，于是改道。改道后的差异只有一条，但是结构性的：

> **它们回答「这次跑有没有违规」，本项目回答「你写的这条规则到底有没有起过作用」。**

具体说：

1. **反事实是核心，不是附加功能**。两个近邻的输入是「策略 + 轨迹」，输出是「哪条轨迹违规」。本项目的输出是「哪条规则在这批样本上是空的」——这需要逐条放宽后重跑，不是单次求值能得到的。
2. **`binding` 与 `loadBearing` 分开**。这是"能不能删"的唯一正确答案。任何只做单次求值的验证器都拿不到这个信息，因为它需要 N+1 次求值（N = 规则数）。
3. **`UNOBSERVABLE` 是独立结论**。这一点与近邻的 `severity` 分级不同：不是"违规的严重程度"，而是"这条规则在这条轨迹上根本没法判定"。

**同时诚实说明**：如果只需要"这次跑有没有违规"，用 `AgentLTL` 更合适——它的时序表达能力比本项目强（本项目只有 `precede` 一种时序约束）。本项目不是验证器的替代品，是验证器之上的**策略体检工具**。

检索留档（都跑了，都留着）：

- `agent policy vacuous rule` / `unused policy rule detection` / `policy lint agent` → 命中为零星策略配置检查工具，无「反事实放宽」这一路
- `agent trajectory constraint verification` → 命中上述两个近邻
- `counterfactual policy analysis llm agent` → 0 命中

**0 命中不等于没人做**：README 换一套词就搜不到。所以本项目的差异化主张**不押在"没人做"上**，押在"反事实 + 两个「有用」分开"这个具体机制上。

---

## 8. 边界与已知限制

1. **只测单条放宽，测不出「成对冗余」**。`redundantGroups` 只报反例集合完全相同的规则组，不搜索"删掉 A 和 B 之后 C 能不能单独兜住"。真要判断成组删除的后果，得手工跑。
2. **`min-traces` 默认 5 是拍的，没有统计依据**。5 条轨迹足以看出"某规则从没触发"，但不足以估计触发率。要估率请自己加样本。
3. **规则类型只有 8 种，时序表达力弱**。只支持 `precede` 一种顺序约束，没有"最终必须"、"直到"、"全局"这类算子。需要更复杂时序请用 `AgentLTL`。
4. **`maxSum` 只认数字**。字符串 `"12"` 不计入求和——宁可判不可判定，也不做隐式类型转换（转错会把 0 当合规）。
5. **工具名归一是有损的**。`read-file` 和 `read_file` 会合并。如果你的策略真的要靠这两种名字区分权限，这个归一化会掩盖问题。
6. **不读 `ok` 字段**。步骤失败（`ok: false`）不影响任何规则判定——本项目只关心"做了什么"，不关心"做成了没有"。要审失败率请用别的工具。
7. **JSONL 里解析失败的行被跳过并计数**，不报错。`--json` 输出里有 `malformed` 字段。静默跳过是有意的：一条坏行不该让整次审计失败，但也不能假装它不存在。
8. **不做运行时强制**。本项目是事后审计工具，不拦流量。想在运行时拦，请用 `AgentLTL` 的 enforcement 或自己接在 tool dispatcher 上。

---

## 9. 与其他项目的分工

同一工作区里的其他工具，边界清楚：

- `callguard` —— 审**工具调用**的安全性（注入、SSRF、路径穿越）。它看单次调用的参数。
- `ctxguard` —— 审**上下文投递**是否保真。
- `envelope` —— 审**同一指令多次采样的行为漂移**。
- `replayguard` —— 审**重放**是否等价。
- **`vacuous`** —— 审**策略本身**：哪条规则是空的。它不看单次调用对不对，只看规则有没有被样本检验过。

一句话区分：`callguard` 问"这次调用危险吗"，`vacuous` 问"你写的这条规则有用吗"。

---

## 10. 许可

MIT。
