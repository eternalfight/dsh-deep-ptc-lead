# GUARD-SPEC — delegationGuard / 防假完成守卫语义（task-4 设计件）

挂载：`tools/pre-execute`（waterfall PreToolDecision：allow|deny|cancel|ask），与 lib/rules.mjs reachabilityGuard 同形状：
`delegationGuard(config, ledgerOf, teamsOf = () => undefined, langOf = () => undefined) => (exec) => denialReason | undefined`
- `config`: leadMode('off'|'advise'|'strict'，默认 advise)、maxDirectWrites(默认5)、maxDirectFiles(默认3)、maxOverridesPerTurn(默认3)
- `ledgerOf(exec.agent)` → { directWork: {count, lastTool, overrides, turn}, board, roster }（ledger 投影 API，见 LEAD-CONTRACT）
- `teamsOf(exec.agent)` → agentTeams 服务或 undefined（write_scopes 冲突检查在活体时用 listTasks 实时查；undefined 时退回台账 board）

## 1. 工具分类（按工具名字符串集合，大小写敏感，与 preset 行名对齐）
COORDINATION（永远放行，且**重置 directWork 计数**）：
list_agents, subagent, subagent_fork, send_message, wait_agent, interrupt_agent,
team_task_create, team_task_get, team_task_list, team_task_update,
create_goal, get_goal, update_goal（complete 另见 §4）, pause/resume 视 update_goal 的 action,
todo_write, plan/plan-mode 命令, ask_user_question, schedule_*,
subagent, subagent_fork, workflow（委派本身）,
只读/观察类：ops_read_files, ops_inspect_local_file, ops_glob, ops_grep, ops_stat(若载), ops_result(page/release), list_mcp_resources, read_mcp_resource, web_search, web_fetch, research, cache_search, advanced_search, multi_search, platform_search, video_search, weather, acp_status, search_context, cordis_inspect_*。

PRODUCTION（计数对象）：
write, edit, ops_write_file, ops_edit_file, ops_replace, ops_copy, ops_move, ops_remove,
ops_bash / bash / pwsh / zsh —— 除白名单短读命令（git status/log/diff --stat、ls、cat 单个已知小文件难判定，从简：**shell 一律 PRODUCTION**，但纯 `git status|log|diff|show --stat`、`npm test|run check|run lint` 前缀命令记为 VERIFICATION：PRODUCTION 计数 +1 但**也**算盯梢动作，不重置、不拒绝；实现为 isVerificationCommand(argv) 保守前缀表）。

TRANSPORT（既非 PRODUCTION 也非 COORDINATION）：
run_code —— PTC 模式下它是**传输层**，不是一件活。会话里每个真实工具调用都是 run_code 程序里 dispatch 出来的子调用，宿主记在 `tool/ptc-dispatch-start`（带独立 subCallId）；`tool/call` 只承载 run_code 本身。宿主自己就把它当保留传输（`tools.restrict()` 拒绝把 run_code 作为可限制名，注释写明它是 "reserved PTC mode presentation transport"）。
判它作 PRODUCTION 的后果（真实会话实测）：连击数每步 +1 而与干了什么无关（486 连击 / 越权 0），所有协调子调用都看不见 → 连击永不清零；而拒绝落在 run_code 上 = 拒绝掉整个会话的工具面（实测连拒 7 次 `你已连续 480 次…`，模型只能原样重试）。
正确做法：只 fold `tool/ptc-dispatch-start` 的子调用名，run_code 一律跳过（分类为 neutral，守卫 §2/§3 都早退）。

未分类工具（present、skill、render_ui、plugin_* 等）：中立——不计数、不重置、不拦。

## 2. 判定表（仅 leadMode=strict 会 deny；advise 只记账）
| 条件 | off | advise | strict |
|---|---|---|---|
| COORDINATION | allow(重置计数) | allow(重置) | allow(重置) |
| PRODUCTION 且 directWork.count < maxDirectWrites | allow, count+1 | allow, count+1 | allow, count+1 |
| PRODUCTION 且 count ≥ maxDirectWrites | allow | allow；ledger 头 ⚠「已连击 N 次单干，先分发」 | **deny**：固定话术（见 §3），count 不变 |
| 被 deny 后同调用重试（同 turn、同工具、同 target） | — | — | allow 一次，overrides+1、count 重置 0（逃生通道；override 打点入台账） |
| overrides ≥ maxOverridesPerTurn（同 turn） | — | 提示升级 | allow 但 ledger 头 ⚠ 用户可见升级行（雷达转卡片） |

轮次边界（谁负责清 overrides）：`turn/start` 的折叠负责，guard 不负责。`ToolExecutionInput`（`@deepseek-ai/dsh-tools`）**没有 `turn` 字段**，真实宿主传进来的 `exec.turn` 恒为 `undefined`；因此 guard 只在 `exec.turn` 是真实数字时才比较并清零，否则完全交给折叠。此前 guard 用 `exec.turn ?? state.turn` 推一个 turn 出来与 `directWork.turn` 比较，而 `directWork.turn` 由折叠写入、又会被我们自己的整状态回写覆盖（实测：turn=1 的会话写成 `directWork.turn=0`），于是每次调用都判定「换轮了」，overrides 在够到 maxOverridesPerTurn 之前就被清掉——越权预算形同不存在，且 `nudges.escalated` 永不置位。

固定话术（zh，双语随 langOf）：
「你是 Lead：已连续 {count} 次亲自生产操作且期间没有任何协调动作。先把这块拆成 team_task 指派给队友（subagent / subagent_fork / team_task_create 也算分发），或说明为何必须亲自做后原样重试一次（系统将记录为 override）。参考花名册：{roster 摘要}。」

## 3. write_scopes 冲突（strict/advise 都拦；advise→仅 ⚠）
exec 目标路径 P（fs/write-intent 有 actor 版本备选，先用 tools/pre-execute 里 args 的 path/file_path，取不到→跳过冲突检查仅计直写）：
实时/台账 board 中 status=in_progress、owner≠本 agent、writeScopes 任一前缀匹配 P → deny：
「{path} 在任务 {taskId}「{subject}」的作业范围内，owner={ownerName}。越界写入会互相覆盖：找 {ownerName} 协调（send_message），或让 lead 端改任务范围。」
owner 是自己的 in_progress 任务 → 直接放行（仍计直写）。
路径规范化：相对 → 会话根 join、反斜杠→正斜杠、大小写不敏感盘符比较（win32）。

## 4. 防假完成（update_goal 特判，先于 §2 分类）
`update_goal` 且 args.action==='complete'：
- board 快照（台账 board ∪ 活体 listTasks）存在 pending/in_progress → deny：「任务板未完成：{pending N}/{in_progress M}，最后验收证据缺失。先 team_task_get 逐项验收并 complete，再来收口 goal。」
- board 为空但本 goal 周期内无任何 team_task_get 调用记录（ledger 打点 `lastTaskGetAt`）→ deny：要求先逐项 team_task_get 验收（防“看板全绿但没验过”）。
- 通过 → allow。
`team_task_update` action==='complete'：allow，但**post 记点**：返回体附「下一个动作」提示由 §5 生成。

## 5. team_task_update complete 的 next-action 附言（advise/strict 均附）
由 ledger/雷达计算，取第一个非空：
1) ready 未认领任务 id → 「还有 ready:{ids}，指派或认领。」2) pending 且无阻塞 → 「{ids} 可拆解指派。」3) idle 队友 + 未分配 todo → 「{names} 空闲，拆任务给他/她。」4) objective 未完成且无活源 → 「跑差距检查：整合/验收/衍生活，或向用户交付。」

## 6. 装配与故障隔离
- guard 内部任何异常 → 记日志、放行该次（同 reachabilityGuard 的降级哲学），连续 5 异常自我停用并在 ledger 头标注。
- leadMode=off：delegationGuard 不挂载；防假完成 §4 仍挂载（goal 完整性与模式无关），可用独立键 falseCompletionGuard 关掉。


## 7. 测试判定表（test/lead-guard.test.mjs）
行=场景（连击前/后/被拒重试/overrides 满/scopes 冲突/advise 模式同名场景/off 模式/update_goal 三态/next-action 优先级 1-4 各一/路径大小写与盘符归一），列=期望（allow|deny|⚠标记|计数变化）。假 ledger+假 teamsOf 驱动，风格照 test/reachability.test.mjs。

### 8.6 神职来源：活体树 + 账本名册（1.16.1）

上限的「谁在队里」不能只问活体树。宿主在子代理 settle 之后就把那条记录从 `resident` Map 与 `agents.list()` 里删掉，所以闲置队友在活体树里查不到名字，而叫醒它会把子代理重新拉起来开一轮 —— 那是一个新的并发 worker。

`concurrencyGuard(config, membersOf, langOf, alertOf, knownNamesOf)` 的第 5 个参数就是账本记过的队友名（`lib/lead/mount.mjs` 从 `ledgerOf(agent).roster` 投影，来源是 `subagent` / `subagent_fork` 的参数、`send_message` 的目标、`team/member` 事件）：

| 情况 | 判定 |
| --- | --- |
| 叫醒的目标在活体树里且 `running`/`provisioning` | 催办，不占名额 |
| 叫醒的目标在活体树里但闲置 | 占名额 |
| 活体树里没有，但账本名册里有 | 占名额（1.16.1 修复） |
| 两边都没有 | 放行（写错名字不该被拦，发消息本身会失败） |

`workflow` 也算「会开人」的工具：`WorkflowStartRequest.parent` 是必填的，脚本内每次 `agent()` 都挂在这个父代理下，因此进入一次运行就是一次扇出 —— 手工验证在上限处返回拒绝文案。

实测依据：`session-a89f9392`（cap 2）在 1.16.0 及更早版本上共 53 次 `send_message` 唤醒、`并发干活中的队友已达` 0 次、子 turn 扫描线峰值 4。

### 8.7 状态来源：常驻 presence 记忆（1.16.2）

8.6 解决了「谁在队里」，但没解决「谁在跑」。上限真正数的是 `running`/`provisioning`，而这两个状态**只存在于活体树里**——树一空就没有任何来源能给出状态。账本名册记得名字，它给的状态永远是 `unknown`（`upsertRoster` 在没有状态时写 `unknown`，`subagent`/`subagent_fork` 分支有意传 `null`），`countBusy` 又不认 `unknown`，于是读数恒为 0。

这就是 1.16.1 之后上限仍然能被绕过的原因：宿主在子代理 settle 的瞬间 dispose，而 spawn 批量发出恰好就在「上一批刚 settle、下一批刚发出」的那个空窗里。

`lib/lead/presence.mjs` 是修法：按编辑树根归组的一张小表，由宿主生命周期事件驱动。

| 事件 | 记什么 | 为什么 |
| --- | --- | --- |
| `agent/created` | 该队友 `running` | 新队友已经占名额 |
| `agent/status` | 宿主报告的 status | 唯一的状态真相 |
| `agent/disposed` | **`inactive`，不删行** | 会话被卸载 ≠ 活干完了；删掉就等于「没人知道」 |

老化：`PRESENCE_STALE_MS = 6h`，超龄行丢弃，免得一张永不收缩的表把很久以前的队友永久算成占用。

`liveRoster` 的合并顺序（同名后写覆盖先写）：

1. presence（活得过 dispose）
2. **实时树（权威，覆盖 presence）**——被 `send_message` 叫醒的队友必须立刻计回忙碌，一条过期的 `inactive` 不能把它藏起来
3. 账本，只在 `provisioning`/`failed` 时并入；若 1+2 都为空（`rows.size === 0`）则整份采用（那时它是唯一证人）

实测依据：`session-6b6c824c` 的锚里 8 个队友一律 `unknown（静默 65m）`；同批会话并发告警正常发出（`b922be23` 105 次、`1058c651` 5 次、`a89f9392` 4 次），证明守卫已挂载、problem 只在它拿到的数字。另一个会话在 running ≥ cap 时 spawn 了 27 次、零拒绝。

## 8. 队友并发上限（concurrencyGuard，maxConcurrentTeammates，0=不限）

签名：`concurrencyGuard(config, membersOf = () => undefined, langOf = () => 'zh', alertOf = () => {}) => (exec) => denialReason | undefined`
- `membersOf(exec.agent)` → `[{name, status, id}]`（liveRoster）；返回非数组即"名册不可用"→ **一律放行**，绝不盲拦。
- 只统计 `status ∈ {running, provisioning}`：宿主 `AgentStatus` 只有 idle|running，provisioning 来自 TeamMemberPhase，但它已占名额。

### 8.1 计什么（2026-12-06 两次实测修正）
| 行为 | 是否占名额 | 理由 |
|---|---|---|
| `spawn_teammate` / `subagent` / `subagent_fork` | 占 | 开始一个新的并发队友 |
| `send_message` 给**闲置**队友 | **占** | 叫醒 = 开一个新的 turn，也是一个并发队友，而调用方根本没有 spawn |
| `send_message` 给**正在跑**的队友 | 不占 | 那是催办/纠偏，不开新并发 |
| `send_message` 给名册里没有的人 | 不占 | 不是本会话队友，发送本身会失败；不臆造名额 |

实测绕过（修前）：10:01:18 两个 spawn 被拒在 `2/2`；10:02:47 / 10:02:48 两次 `send_message` 叫醒闲置的 mapb4、audiox2，并发从 2 顶到 4；10:03:33 再 spawn 一个放行 → **5**。只挂 spawn 的口径永远数不到这一层。

### 8.2 在途占位（booked）
一步内连发多个 spawn 时，每次调用读到的名册都还没有新队友（实测 8 毫秒内 6 个 `subagent`，上限 3，**零拒绝**）。允许一个就 `pending + 1`，名册长上来即核销；45 秒未兑现自动作废（防止宿主拒了那次 spawn 后名额永久泄漏）。

### 8.3 逃生门（strict 才需）
拒绝后**原样重试**可放行一次，但必须同时满足：
- 与上次被拒调用逐字节相同（同 agent / 同 turn / 同工具 / 同参数）；
- **60 秒内**（`OVERRIDE_WINDOW_MS`）——放过一次隔两分钟的重发就是绕过，实测发生过；
- 同一 owner **5 分钟冷却**（`OVERRIDE_COOLDOWN_MS`）；
- 未用过（`used`），且放行本身占一个名额，不能叠。

### 8.4 文案
拒绝文案带 `{taken}/{max}`，并分别列出在跑名单与"另有 N 个刚派出"；叫醒场景单独一句（"叫醒 X 等于再开一个"）。advise 只往 alerts 里推一行 ⚠，永不拒绝。

### 8.5 接不上的地方（已知限制）
- `spawn_teammate` 属于 `dsh-tool-agent-team`，其 Config 为空、无模型/并发入口；真正生效的是 `subagent` / `subagent_fork`。
- 队友自己再开子代理（深度 > 1）不经过 lead 的守卫；`maxDepth` 由宿主工具配置约束。
