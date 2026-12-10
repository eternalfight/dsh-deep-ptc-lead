# Changelog

## 1.16.3 — 2026-12-10

### 新增：回答被输出上限截断时自动接着写 / Auto-continue an answer cut by the output limit

- 之前回答撞到 `max-tokens` 就停在半句话，界面上只显示一行提示「已达到输出 token 上限」，要人自己发「继续」。实测一个会话 turn 1 到 turn 5 **每一轮都以 `reason.kind = "max-tokens"` 收尾**，全靠手敲「继续」推进。
- 新增 `lib/lead/continuation.mjs`：监听 `session/event`，只认 `turn/end` + `reason.kind === 'max-tokens'`，然后用宿主自己的续写原语 `agent.followup(message)` 把一条消息投进下一轮并唤醒——和用户手打「继续」走的是同一条通道（`inject` 不唤醒，不能用）。
- 续写消息带 `source.kind = 'deep-ptc-continue'`，正文说明「从中断处接着写，不要重复已经写过的内容，不要重新开头」，并报出这是第几次自动续写。中英文随 `ptcRuntime.language`。
- 只对本插件的 `deep-ptc` 会话生效，别的模式的会话一律不动。
- 上限 `maxAutoContinues` 默认 **8**，`0` 关闭：模型要是真的写不完，不能无限烧 token。一次失败（agent 已 dispose、source 被拒）会**回滚计数**，不会白白吃掉一次续写机会；事件总线内全部 try/catch，绝不影响会话。
- 设置页「Lead 模式」里多一个「截断自动续写」开/关，附一行说明；关掉等于回到每次自己发「继续」。

### 修复：可选层不 await，导致「挂上了」和「没挂上」分不清 / Optional layers were mounted fire-and-forget

- `lib/lead/mount.mjs` 里可选层（watchdog / radar / compaction / night / continuation）的安装是 `mod[install](ctx, ledger, config)`，**没有 await**。`night.mjs` 的 `install` 是 async 且自己注册一个投影，于是第二个投影注册落在任意微任务上：一次 apply 之后立刻断言「注册了几个投影」，结果取决于时序，`leadMode: off` 下「没有 pre-step 监听器」这条断言更是只因为夜班还没注册完才碰巧成立。
- 更严重的是：async installer 内部抛出的异常**逃出了这个 try/catch**，只留下一个未处理的 rejection。
- 现在改为 `await mod[install](...)`，每层按顺序装完再装下一层；测试也改成按层数（`off` 下应剩 1 个 `agent/pre-step` —— 夜班预算检查是独立开关，和假完成守卫一样不归 `leadMode` 管），而不是断言「一个都没有」。

### 测试 / Tests

- 新增 `test/lead-continuation.test.mjs` **10 项**：纯规则四类 false、一次截断恰好一条 followup（断言 role / source.kind / 冻结 / 第 N/M 次）、正常结束不动、非 deep-ptc 会话不动、cap 到点就停、失败不消耗预算、`0` 关闭、中英文案无混排、marker 稳定、先 dispose 再装不重复发。
- `test/lead-mount-apply.test.mjs` 改为按 key 断言投影、按层断言监听器。
- `node --test` **647 项全过**；`node scripts/check.mjs` exit 0；`node scripts/check.mjs --upstream test/fixtures/ptc-0.2.2-rc.1.patch.yml` exit 0；`node scripts/build-client.mjs --check` 通过。

### Added: auto-continue when the reply is cut by the output limit

- A reply that hit `max-tokens` used to stop mid-sentence with only a hint line, and you had to type "continue". One real session ended **turn 1 through turn 5 all with `reason.kind = "max-tokens"`** and only advanced because someone kept typing.
- New `lib/lead/continuation.mjs`: listens to `session/event`, fires only on `turn/end` with `reason.kind === 'max-tokens'`, and resumes with the host's own primitive `agent.followup(message)` — the same channel a typed "continue" takes (`inject` does not wake the agent, so it cannot be used).
- The message carries `source.kind = 'deep-ptc-continue'` and says to continue exactly where it stopped without repeating, restarting or restating, and reports which automatic attempt this is. Language follows `ptcRuntime.language`.
- Scoped to this plugin's `deep-ptc` sessions; other modes are untouched.
- `maxAutoContinues` defaults to **8**, `0` disables it: a model that genuinely cannot finish must not burn tokens forever. A failed delivery (agent disposed, source rejected) **rolls the count back** instead of spending an attempt, and the whole handler is try/catch so it can never break the event bus.
- The settings page gains an on/off "Auto-continue a cut answer" with a one-line explanation; off means you type "continue" yourself.

### Fixed: optional layers were mounted without await

- `lib/lead/mount.mjs` installed the optional layers (watchdog / radar / compaction / night / continuation) fire-and-forget. `night.mjs`'s `install` is async and registers a projection of its own, so the second registration landed on an arbitrary microtask: asserting "how many projections were registered" right after an apply depended on timing, and the `leadMode: off` assertion "no pre-step listener" only passed because the night layer had not finished registering.
- Worse, an exception thrown inside an async installer **escaped that try/catch** and left an unhandled rejection.
- Now `await mod[install](...)`, one layer at a time; the test counts per layer instead (under `off` exactly one `agent/pre-step` remains — the night budget check is its own switch, like the false-completion guard, and is not governed by `leadMode`).

### Tests

- New `test/lead-continuation.test.mjs` (**10 cases**), `test/lead-mount-apply.test.mjs` now asserts projections by key and listeners per layer.
- `node --test` **647 pass**; `node scripts/check.mjs` exit 0; `node scripts/check.mjs --upstream test/fixtures/ptc-0.2.2-rc.1.patch.yml` exit 0; `node scripts/build-client.mjs --check` passes.

## 1.16.2 — 2026-12-10

### 修复：并发上限仍然能绕过 —— 名册里每个人都是「不知道」 / The cap was still bypassable: every teammate read as "unknown"

- 上限靠数「此刻在跑的人」。宿主在子代理 settle 之后立刻把它的记录从活体树里删掉，所以**两轮之间树是空的**，而大量 spawn 恰好就是在那个空窗里发出来的。树一空，名册就只剩账本里那份备份，而账本只记得名字、不记得状态——每一行都是 `unknown`。`countBusy` 只认 `running`/`provisioning`，于是读数恒为 0，`业务数 + 待办数 < 上限` 永远成立，上限从未真正生效过。
- 实证：一个真实 lead 会话里 27 次 spawn 全部发生在「正在跑的队友已经够多」的时候，零拒绝；账本锚里 8 个队友一律显示 `unknown`。同批会话里并发**告警**倒是正常发出（`b922be23` 105 次、`1058c651` 5 次），所以不是守卫没挂，而是守卫拿到的数字永远是 0。
- 修法：新增 `lib/lead/presence.mjs`，把「宿主最后一次说过的状态」记住——监听 `agent/created`、`agent/status`、`agent/disposed`，按编辑树根归组。这一步是决定性的：`disposed` 只说明会话被卸载，不等于活干完了，所以记成 `inactive` 而不是删掉。于是「没在干活」和「没人知道」第一次被区分开，上限终于有东西可数。
- 名册优先级：实时树 > 常驻记忆 > 账本。实时树仍然是权威（被 `send_message` 叫醒的队友必须立刻计回忙碌，一条过期的 `inactive` 不能把它藏起来）；账本只在 `provisioning`/`failed` 时并入，免得一条 `unknown` 凭空造出一个忙碌队友。当实时树和记忆都没有任何信息时（宿主 API 整个不可用），账本仍然是唯一证人，整份采用。
- 测试：新增 `test/lead-presence.test.mjs` 7 项（dispose 后仍可见且不占名额、空树下 4 个跑着的队友仍被数成 4、先跑后停只算 1、根不会算成自己的队友、实时树刷新使过期 inactive 不生效、`unknown` 行不得凭空造忙碌、无可观测时账本兜底）。`node --test` **637 项全过**；`node scripts/check.mjs` exit 0。

### Fixed: the cap was still bypassable because every teammate read as "unknown"

- The cap counted who is running right now. The host drops a child from its live tree the moment it settles, so between turns the tree is empty — and that empty window is exactly when spawn bursts happen. With the tree empty the roster fell back to the ledger's memory of names, which carries no status: every row read `unknown`. `countBusy` only counted `running`/`provisioning`, so the reading was always 0, the check `in flight + pending < cap` always passed, and the cap never took effect.
- Evidence: in one real lead session, 27 spawns were issued while enough teammates were already running, with zero denials; the ledger anchor showed all eight teammates as `unknown`. Concurrency *alerts* did fire in sibling sessions (`b922be23` 105 times, `1058c651` 5 times), which rules out "the guard was not mounted" and points at the number it was given.
- Fix: new `lib/lead/presence.mjs` remembers the host's last statement about each teammate (`agent/created`, `agent/status`, `agent/disposed`, grouped by tree root). The `disposed` case is the decisive one: a disposed session is not a finished job, so it is recorded as `inactive` rather than removed. "Not working" and "nobody knows" are now different things, and the cap finally has something to count.
- Roster precedence: live tree > remembered presence > ledger. The live tree stays authoritative (a teammate woken by `send_message` must count as busy again immediately, and a stale `inactive` must not hide it); the ledger only merges rows that are `provisioning`/`failed`, so an `unknown` row cannot invent a busy teammate. When neither the tree nor presence has anything (the host APIs are gone entirely), the ledger is still the only witness and is taken whole.
- Tests: new `test/lead-presence.test.mjs` (7 cases: visible-but-idle after dispose, four running children still counted under an empty tree, ran-then-stopped counts once, the root is never its own teammate, the live tree overrides a stale inactive, `unknown` rows cannot fabricate busy, ledger fallback when nothing is observable). `node --test` **637 pass**; `node scripts/check.mjs` exit 0.

## 1.16.1 — 2026-12-08

### 修复：叫醒一只闲置的队友原来是免费的 / Waking an idle teammate used to be free

- 上限只数「此刻在跑 turn」的队友，而宿主的活体树在子代理 settle 之后就把这条记录删掉了：叫醒一个闲置队友找不回名字，守卫判成「这不是我们队的人」直接放行。实测一个会话这样叫醒 53 次、零拒绝，cap 设 2 却让 4 个队友同时跑。
- 修法：账本 roster 里记过的名字也算「我们队的人」。叫醒一个没在跑的、名字见过的队友，同样占一个名额；从没见过的名字照旧放行（写错名字不该被拦，发消息本身会失败）。催办一个正在跑的队友仍然不占名额。
- `workflow` 也算 「会开人」的工具：一个脚本可以对同一个父代理反复调用 `agent()`，所以在上限处进入一个 workflow 运行同样被拒（之前它根本不在被检查的名单里）。
- 教训：活体树只回答「谁在跑」，不回答「谁在队里」。上限要按后者算，否则漏掉的人就是绕过口。

### Fixed: waking an idle teammate used to be free

- The cap only counted teammates running a turn, and the host drops a child from its live tree as soon as it settles, so a wake aimed at an idle teammate could not be resolved and the guard read it as "not one of ours". One real session woke teammates 53 times with zero denials and ran four children at once under a cap of two.
- The ledger's roster now counts as team membership: waking a teammate it has seen, that is not currently running, takes a slot like a spawn. A name nobody ever saw is still allowed through (a typo should not be blocked; the send itself fails). Steering a teammate that is already running stays free.
- `workflow` counts as a tool that starts people too: one script can call `agent()` repeatedly under the same parent, so entering a run is now denied at the cap (it was simply not on the checked list before).
- Lesson: the live tree answers "who is running", not "who is on the team". A cap counted on the former leaves everyone else as a way around it.
## 1.16.0 — 2026-12-06

**队友模型换成宿主同款两级下拉框**：先选模型，再选思考强度。

- **为什么改**：1.15.0 给的是两个自由文本框，要自己敲 provider 和 model id——敲错一个字母，派出去的队友就在一个不存在的路由上起来，报错还落在子代理里，不容易看见。
- **数据从哪来**：面板直接向宿主要同一份模型目录（`remote.session.modelCatalog()`，与输入框上方的模型选择器同源），所以列出的就是这台机器上真能用的模型，按提供方分组。这个调用是懒加载的：打开「深度 PTC」设置页才发一次，成功后整个页面生命周期复用；失败或宿主没有这个 RPC 时退回原来的两个文本框，功能不丢。
- **两级选择**：模型和思考强度各一个下拉框。思考强度按所选模型自己的 `reasoning.efforts` 列，没声明的不显示（禁用并说明「该模型没有思考强度」），换模型时旧强度只在新模型也列同一级时才保留。
- **一次落盘**：选模型和选强度会有两个草稿，但保存时**一起写三条**（provider / model / reasoningEffort）。只写半条路由会让下一个 spawn 落在一个没有模型的 provider 上。因此模型未保存时只有一个保存按钮，它把强度一并带上。
- **旧配置不会丢**：保存过但当前目录没列出的路由，单独放进「已保存（当前目录未列出）」分组，仍可查看与修改。
- **测试**：新增 3 项设置页断言（目录存在时两个下拉框、选项按提供方分组、无强度的模型禁用强度框；先选模型再选强度后一次保存三条；旧路由出现在保留分组且被选中），`node --test` **626 项全过**；`node scripts/check.mjs` exit 0。

- **What changed**: the teammate route is now the same two-step the composer uses — pick a model, then a reasoning effort.
- **Where the list comes from**: the panel asks the host for the same model catalog the composer shows (`remote.session.modelCatalog()`), so it lists the routes that can actually run on this machine, grouped by provider. The call is lazy (one request when the Deep PTC settings page mounts, reused for the life of the page); without it the two text boxes stay, so nothing is lost on a host that does not serve that RPC.
- **Two steps**: one dropdown for the model and one for the reasoning effort. The effort list is that model's own `reasoning.efforts`, and a model that declares none disables the control with an explanation; switching models keeps the old effort only when the new model lists the same level.
- **One write**: choosing a model and an effort produces two drafts but saves all three values (provider / model / reasoningEffort) in a single mutation, because a half-written route would make the next spawn run on a provider with no model. While the model itself is unsaved there is exactly one save button, and it carries the effort with it.
- **Nothing is lost**: a route saved earlier that the current catalog no longer lists gets its own "Saved (not in the current catalog)" group and stays selectable.
- **Tests**: 3 new settings-page cases (two dropdowns when a catalog exists, options grouped by provider, a model without efforts disabling the effort control; picking a model and an effort saves all three at once; an older route appears in the reserved group and is what the control shows), `node --test` **626 pass**, `node scripts/check.mjs` exit 0.
## 1.15.1 — 2026-12-06

**并发上限把"叫醒"也算进去了**，并且逃生门不能再靠机械重试拿到。

- **为什么改**：上限只挂在 `spawn_teammate` / `subagent` / `subagent_fork` 上，可队友闲着时一句 `send_message` 就会让它重开一个 turn——那不是 spawn，守卫看不见。真实会话实测：10:01:18 两个 spawn 把并发顶到 `2/2`，10:02:47 / 10:02:48 两次叫醒闲置队友后变成 4，10:03:33 再 spawn 一个放行，**总共 5 个在跑**。
- **改法一（计什么）**：`send_message` 发给**闲置**队友也占一个名额（到上限即拒绝，文案点名"叫醒 X 等于再开一个"）；发给正在跑的队友是催办，不占；发给名册里没有的人不是本会话队友，也不占。
- **改法二（逃生门）**：原样重试必须**60 秒内**、且同一 owner **5 分钟一次**才算数，放行本身仍占名额。修前实测：10:01:18 被拒的那次 spawn，10:03:33 用逐字节相同的调用重发即放行——机械重试就能超编。
- **改法三（文案）**：拒绝文案继续带 `{taken}/{max}`、在跑名单、"另有 N 个刚派出"，叫醒场景单独一句。
- **测试**：新增 5 项（叫醒闲置占名额、催办不占、发给范围外的人不占、超窗重试不算逃生门、逃生门冷却），并把并发测试段重排去重；`node --test` **623 项全过**；`node scripts/check.mjs` exit 0（1.15.1 / officialTopLevelRows 23 / personaWords 1924）。
- **文档**：`docs/GUARD-SPEC.md` 新增 §8（计什么 / 在途占位 / 逃生门窗口与冷却 / 文案 / 已知限制）。

- **What changed**: waking an idle teammate now takes a concurrency slot, and the override can no longer be won by retrying mechanically.
- **Why**: the cap only watched `spawn_teammate` / `subagent` / `subagent_fork`, but a `send_message` to an idle teammate opens a new turn — no spawn call anywhere for the guard to see. Measured: two spawns reached `2/2` at 10:01:18, two wakes took it to 4 at 10:02:47/10:02:48, and one more spawn was allowed at 10:03:33 for **five running teammates**.
- **Counting**: a `send_message` to an **idle** teammate takes a slot (denied at the cap, and the denial names what the wake would add); steering a running teammate does not; a name outside the roster is not a teammate of this session and does not either.
- **Escape hatch**: the byte-identical retry must arrive **within 60 seconds**, once per **five minutes** per owner, and it still holds a slot. Before this, a spawn denied at 10:01:18 passed when re-issued unchanged at 10:03:33.
- **Tests**: five new cases plus a de-duplicated §8 block; `node --test` **623 pass**; `node scripts/check.mjs` exit 0.

## 1.15.0 — 2026-12-06

**队友可以跑在另一个模型上**，Lead 自己的模型不受影响。

- **为什么要加**：以前 `subagent` 派出去的子代理只能跟着 Lead 的模型走。想用小模型跑杂活、用大模型守关键判断时，只能整个会话一起换。
- **改法**：新增三项设置 `teammateProvider` / `teammateModel` / `teammateReasoningEffort`（默认空 = 跟随 Lead）。派生预设时把完整路由合并进官方 `tool-subagent` 行的 `agentOptions`；宿主 `requestedAgentOptions` 在调用方没有指名路由时直接返回这份配置默认值，**不查会话白名单**，所以不需要用户另外去维护 `allowedModels`。
- **为什么不碰 fork**：`subagent_fork` 继承父会话上下文（`inheritsParentContext: true`），换模型会让父会话那段 KV 缓存失效，收益远小于代价；只对 spawn 生效。
- **为什么不接 `spawn_teammate`**：Team 模式的 `spawn_teammate` 走 `dsh-tool-agent-team`，那条工具的 `Config` 是空对象、不接受模型参数，插件层没有注入点。
- **半条路由不算路由**：只有 provider 或只有 model 时按「跟随 Lead」处理，避免派生出一个解析不了的 route。
- **一处易错点**：`tool-subagent` 与 `tool-subagent-fork` 共用同一个包名 `@deepseek-ai/dsh-tool-subagent`，按名字查会误命中 fork 行；改成只按行 id 匹配，并校验包名，找不到时报 `no subagent row` 而不凭空造行。
- **测试**：新增 `test/teammate-model.test.mjs` 6 项（空路由、半条路由、路由落到 spawn 且 fork 保持 undefined、重复派生以后者覆盖、无路由时原样发布、safe 模式仍生效、缺行时报错）与 `test/panel-ui.test.mjs` 2 项（行级 `teammateModel` 路径写入、清空写空串回到跟随）；`node --test` **619 项全过**；`node scripts/check.mjs` exit 0（1.15.0 / officialTopLevelRows 23 / personaWords 1924）。
- **实测派生**：无路由时 `tool-subagent.config.agentOptions` 保持 `undefined`；配置后为 `{"provider":"basalt","model":"Qwen3-Max","reasoningEffort":"high"}`，同一行的 `provider: "spawn"` / `toolName: "subagent"` 原样保留，fork 行未被写入。

- **What it adds**: teammates can run on a different model while the Lead keeps the session model.
- **Why**: a dispatched subagent used to inherit the Lead's route, so using a small model for errands and a large one for judgement meant switching the whole conversation.
- **How**: three new settings — `teammateProvider` / `teammateModel` / `teammateReasoningEffort` (empty follows the Lead). Deriving the preset merges the complete route into the official `tool-subagent` row's `agentOptions`; the host's `requestedAgentOptions` returns that configured default whenever the caller names no route, **without checking the session allowlist**, so no `allowedModels` bookkeeping is needed.
- **Why the fork row is untouched**: `subagent_fork` inherits the parent context (`inheritsParentContext: true`); switching its model discards that KV cache for a benefit that does not pay for itself. Only spawn is routed.
- **Why not `spawn_teammate`**: Team mode's `spawn_teammate` lives in `dsh-tool-agent-team`, whose `Config` is an empty object and takes no model arguments — there is no injection point at the plugin layer.
- **Half a route is not a route**: a provider without a model (or the reverse) counts as "follow the Lead", so derivation never publishes a route that cannot resolve.
- **One sharp edge**: `tool-subagent` and `tool-subagent-fork` share the package name `@deepseek-ai/dsh-tool-subagent`, so a name lookup claims the fork row; it matches by row id only, checks the package name, and reports `no subagent row` instead of fabricating one.
- **Tests**: `test/teammate-model.test.mjs` (6) and two more in `test/panel-ui.test.mjs` (row-level path, clearing back to follow); `node --test` **619 passing**; `node scripts/check.mjs` exit 0.
- **Measured derivation**: with no route `tool-subagent.config.agentOptions` stays `undefined`; configured it becomes `{"provider":"basalt","model":"Qwen3-Max","reasoningEffort":"high"}`, while the row's `provider: "spawn"` and `toolName: "subagent"` survive and the fork row is never written.

## 1.14.1 — 2026-12-05

修**崩溃的最后一环**：1.14.0 只让账本不再增长，已经写进老会话日志的那 987 MB 还在，打开那个会话仍要把它们全解压、全解析进内存。

- **现象**：换上 1.14.0 之后又崩了一次（2026-12-05 06:37:58Z，pid 16348，连续跑了 13.7 小时）。崩溃报告 `harness-fatal-37032-1796374711817900100-3.json` 里 `old_space` 用掉 3353.8 MB（占上限 4192 MB 的 93%），`used 3593.4 MB`，RSS 4.4 GB。同期该会话账本只写了 **1007 条 / 10.3 MB**——增长已经停了，撑爆的是**加载**。
- **代价在哪**：把那个会话整块读进来、逐帧解压、把 34928 个事件全部解析，RSS 从 76 MB 涨到 **2158 MB**；折叠之后末态只有 11894 字节。会话事件流在宿主里是**无上限的内存数组**（`dsh-session` 里 `this.eventsSnapshot ??= Object.freeze([...this.log])`，全包搜不到任何长度上限），所以日志多大，打开就吃多大。
- **新工具 `scripts/slim-ledger.mjs`**：逐帧解压日志，把**除最后一条之外的每条账本记录**替换成最小骨架 `{"v":1}`（保留原 `type`/`seq`/`time`/`ignorable`，两条账本族名都认），最后一条真实账本原样留下当终态快照，然后重新压缩写回。改前先备份到 `.ledger-backup/<时间戳>/<会话>/`，改写后读回校验：行数与账本条数必须一致、未被改写的行必须逐字节（sha256）相同，任一不符就保留原文件。
- **为什么不是删行**：宿主的 `Relationships` 用 `seq` 直接索引事件数组（`earlier(value, seq)` 里 `if (coordinate >= seq) throw`），`sourceEventSeqs`、`surfaceOp.startSeq/endSeq`、`tool/result` 的 id 后缀都引用 `seq`。删行就要全线重编号，一处漏改就损坏会话；换骨架则**一条不删、一个号不动**，风险面只剩一个：骨架必须是最小合法状态——`parseLeadState({v:1})` 接受，`foldLead` 收到它返回同一引用（天然空操作），已用安装版实测。
- **实测（真机，已备份）**：`session-1058c651` **231.3 MB → 12.4 MB**（22323 / 22324 条换骨架，最后一条留在 seq 37890，37900 条记录数量不变）；`session-31342c24` **104.7 MB → 728.4 kB**；`session-fddc6768` **35.8 MB → 1.3 MB**。三个会话改写前后分别折叠：行数、账本条数、`seqBad` 全一致，**末态 JSON 逐字节相同**（turn 178 / count 0 / jobRule 2 / jobs 21 / board 13 / roster 16）。
- **用法**：`node scripts/slim-ledger.mjs <session.v4.jsonl.zstd 或会话目录>`，先跑 `--dry-run` 看能省多少（`--check` 只校验不改），`--backup-root` 换备份位置，`--force` 越过 `session.lock`（不建议）。
- **测试**：新增 `test/slim-ledger.test.mjs` 14 项（骨架保留 type/seq/time、旧名也认、行数不变、无账本行跳过、最后一条原样保留、`verifyRows` 抓 seq 漂移、编解码逐字节往返、真落盘+备份字节一致、dry-run 不写盘、锁文件拒改），`node --test` **611 项全过**。

- **What it fixes**: the last piece of the crash. 1.14.0 stopped the ledger from growing, but the 987 MB already written into old session logs was still there, and opening such a session still inflates and parses all of it into memory.
- **Symptom**: one more crash after 1.14.0 (2026-12-05 06:37:58Z, pid 16348, 13.7 hours of uptime). The report `harness-fatal-37032-1796374711817900100-3.json` shows `old_space` at 3353.8 MB — 93% of the 4192 MB limit — with `used 3593.4 MB` and 4.4 GB RSS. Over the same window that session's ledger wrote only **1007 records / 10.3 MB**: growth had stopped; **loading** is what killed it.
- **The cost**: reading that session whole, inflating every frame, and parsing all 34928 events takes RSS from 76 MB to **2158 MB**, and the folded state is 11894 bytes. The host keeps the event stream in an **uncapped in-memory array** (`this.eventsSnapshot ??= Object.freeze([...this.log])`, and nothing in the package bounds its length), so a log costs its own size to open.
- **New `scripts/slim-ledger.mjs`**: inflate the log frame by frame, replace **every ledger record except the last** with the minimal skeleton `{"v":1}` (keeping `type`/`seq`/`time`/`ignorable`, accepting both ledger names), keep the last real record as the final snapshot, recompress and write back. It backs the original up under `.ledger-backup/<timestamp>/<session>/` first, then reads the result back and refuses to keep it unless the record count and ledger count match and every untouched row is byte-identical (sha256).
- **Why not delete rows**: the host's `Relationships` indexes the event array by `seq` (`if (coordinate >= seq) throw`), and `sourceEventSeqs`, `surfaceOp.startSeq/endSeq` and `tool/result` id suffixes all reference it. Deleting rows means renumbering everything and one missed spot corrupts the session; the skeleton keeps every row and every number. The only thing it relies on — that the skeleton is a legal minimal state — is verified against the installed build: `parseLeadState({v:1})` accepts it and `foldLead` returns the same reference.
- **Measured on this machine, backups kept**: `session-1058c651` **231.3 MB → 12.4 MB** (22323 of 22324 records replaced, last one kept at seq 37890, 37900 records unchanged), `session-31342c24` **104.7 MB → 728.4 kB**, `session-fddc6768` **35.8 MB → 1.3 MB**. Folding each session before and after gives the same record count, the same ledger count, no `seq` drift, and a **byte-identical final state** (turn 178 / count 0 / jobRule 2 / jobs 21 / board 13 / roster 16).
- **Usage**: `node scripts/slim-ledger.mjs <session.v4.jsonl.zstd or session directory>`; `--dry-run` reports the saving, `--check` only verifies, `--backup-root` moves the backup, `--force` overrides `session.lock` (not recommended).
- **Tests**: 14 new cases in `test/slim-ledger.test.mjs` (skeleton keeps type/seq/time, old name accepted, no row dropped, sessions without ledger rows are skipped, the last record survives, `verifyRows` catches seq drift, encode/decode round-trips byte for byte, the real rewrite keeps a byte-identical backup, dry-run writes nothing, a lock file refuses the rewrite); **all 611 tests pass**.

## 1.14.0 — 2026-12-04

修**崩溃**：DSH 的堆被这个插件的账本撑爆，14 次 OOM 全在这里。

- **现象**：`%AppData%\dsh-tauri\logs\desktop\harness-fatal-*.json` 下 14 份崩溃报告，最后一份写着 `Allocation failed - JavaScript heap out of memory`，4192 MB 上限用掉 4003 MB，RSS 5.1 GB，libuv 里 2301 个 `fs_event` 句柄。
- **根因：账本占了会话日志的 86–100%**。解帧实测：`session-1058c651` 的日志 225.2 MB（解压 1027 MB / 33495 行），其中 `plugin:dsh-deep-ptc-lead/lead` **16913 条、882.8 MB、占 86%**；`session-31342c24` 的日志 104.7 MB（解压 502.7 MB），账本记录 **10996 条、500.4 MB、占 100%**，其余所有事件加起来只有 1.2 MB。单条记录中位 38976–54999 字节，最大 157889 字节。
- **三层放大**。其一，**回声**：`foldLead` 收到自己写下的同一条记录时返回的仍是新对象，挂载层于是认作变化、把同样的内容再写一遍——真实日志里有 11 条 seq 相连、载荷哈希完全相同的记录，间隔正好 15 秒（看门狗 tick 一次就再来一轮）。其二，**每次都写全量**：`setAlerts` 与 `mutate` 不做任何差异判断，旧注释还写着 "We cannot cheaply diff here"。其三，**状态本身无界**：最大一条里 `jobs` 占 115938 字节（701 行、700 条 running）、`nudges.stalls` 占 35342 字节（691 个键）。提醒标记只在「这条命令又出输出了」时删除，而队友的后台命令在领队这边永远等不到恢复，所以永远不删。
- **修法**：`foldLead` 的 LEAD_EVENT 分支先 `parseLeadState`，再与当前状态做 `sameState` 比较，一致就返回**原引用**（宿主据此判定无变化，不再落盘）；`setAlerts` 与 `mutate` 同样先比后写；`nudges` 加 **cap 32**（`MAX_NUDGES`，按 `warnedAt` / `settledAt` 保留最新，丢一个标记最多多提醒一次）。
- **实测**：只喂真实事件重放，`session-31342c24` 从 **500 MB 降到 0.32 MB**（296 个事件、80 次真变化），`session-1058c651` 从 **883 MB 降到 27.30 MB**（16582 个事件、3521 次变化），末态 8288 字节。`node --test` 597 项全过。

- **What it fixes**: crashes. This plugin's ledger was what filled the DSH heap — all 14 OOM reports come from here.
- **Symptom**: 14 reports under `%AppData%\dsh-tauri\logs\desktop\harness-fatal-*.json`, the last reading `Allocation failed - JavaScript heap out of memory` at 4003 MB used of a 4192 MB limit, RSS 5.1 GB, 2301 `fs_event` handles in libuv.
- **The ledger was 86–100% of the session logs.** Unframing them: `session-1058c651` is 225.2 MB on disk (1027 MB / 33495 lines inflated) and `plugin:dsh-deep-ptc-lead/lead` **is 16913 records, 882.8 MB, 86% of it**; `session-31342c24` is 104.7 MB on disk (502.7 MB inflated) where the ledger is **10996 records, 500.4 MB — 100%**, with every other event type together adding up to 1.2 MB. A record is 38976–54999 bytes at the median and 157889 at the worst.
- **Three multipliers.** First, **echo**: when `foldLead` met a record it had written itself it still returned a fresh object, so the mount layer saw a change and wrote the same bytes back — the real log carries 11 consecutive records with identical payload hashes, spaced exactly 15 seconds apart, which is the watchdog tick. Second, **every write was a full snapshot**: `setAlerts` and `mutate` did not compare before writing; the old comment even said "We cannot cheaply diff here". Third, **the state itself was unbounded**: in the largest record `jobs` took 115938 bytes (701 rows, 700 running) and `nudges.stalls` took 35342 bytes across 691 keys. A marker is dropped only when a job's output resumes, and a teammate's job never resumes on this side, so it never dropped.
- **Fix**: the LEAD_EVENT branch parses the incoming state and compares it with the current one, returning the **same reference** when nothing changed (the host treats that as no change and writes nothing); `setAlerts` and `mutate` compare before writing; `nudges` is capped at **32** (`MAX_NUDGES`, newest kept by `warnedAt` / `settledAt` — dropping a marker costs at most one extra nudge).
- **Measured**: replaying only the real events, `session-31342c24` drops from **500 MB to 0.32 MB** (296 events, 80 real changes) and `session-1058c651` from **883 MB to 27.30 MB** (16582 events, 3521 changes), leaving an 8288-byte state. All 597 tests pass.

## 1.13.0 — 2026-12-04

修一批**僵尸 job**：账本里躺着几十上百条「在跑」的后台命令，其实早就结束了，而且是队友的、领队根本碰不到。

- **现象**：领队的 `【LEAD LEDGER】` 里「在跑」永远是几条几十小时前的命令；看门狗不停告警「已 1900+ 分钟无输出增长」。实测投影缓存里 555 个领队会话共 **1578 条 job 行，1572 条是 running**，最坏一个会话 699 行。
- **原因有三层**。其一，`job/registered` 在实时流里是 `{job: view}`，在会话日志里是扁平的 `{jobId, owner, kind, label, startedAt}`，而折叠只读 `data.job` —— 于是**重启重放一条行都建不起来**（实测 88 个 job 事件喂进去，剩余行数 0），旧行永远停在 running。其二，settle 分支的谓词 `state.jobs.find(job => job.id === String(job.id ?? …))` 把自己的参数当成外层变量，**谓词恒为真**：每次结算都改到数组第一行，真正结束的那条保持 running。其三，`ctx.jobs.events.subscribe({ owners: 'scope' })` 会把队友会话的 job 一起收进来，于是**队友的后台命令被记进领队的账本**——而领队在自己的会话里既读不到也杀不掉它们（宿主 `assertAccess` 抛 `JOB_FOREIGN_SESSION`）。
- **修法**：`jobFacts()` 同时认两种形状；settle 按 `jobId` 定位具名行（并优先用 `job.status`，`finishedAt` 刷新 `lastActedAt`）；账本记 `leadSessionId`，`owner` 不等于自己的 registered 直接丢弃；`jobs` 加 **cap 24**，淘汰时先扔已结束的行；`dedupeKey` 的 settle 键改成 `${jobId}:${status}`，同一 job 的多次结算都能折叠。
- **旧行退役**：新增规则号 `JOB_RULE = 2`。旧规则写下的行没有 owner，running 的那些无法分辨是不是队友的、也永远无法结算，**整批退役**（已结束的行保留，它们还能解释一次失败）。实测把这份退役规则套到真实缓存上：1578 行 → 6 行，1572 条 running → **0**。
- **实测**：`node --test` 595 项全过（新增 6 条：日志扁平形状能建行、结算改到具名行、队友 job 不入账、旧规则 running 行退役、jobs cap 24 先淘汰结束行、实时形状回归）。

- **What it fixes**: a pile of zombie jobs — dozens to hundreds of "running" background commands in the ledger that had long since finished, belonged to a teammate, and could never be touched from the Lead's session.
- **Three layers**. The live stream reports `{job: view}` while the session log — the only source a restart has — writes the same facts flat as `{jobId, owner, kind, label, startedAt}`, and the fold read only `data.job`, so a replay rebuilt no rows at all (88 job events in, 0 rows out) and the old rows stayed running forever. The settle branch's predicate shadowed its own parameter, so `job.id === job.id` was always true and every settlement marked the first row. And `subscribe({ owners: 'scope' })` delivers teammates' jobs too, so their background commands were filed here — where the Lead can neither read nor kill them (`JOB_FOREIGN_SESSION`).
- **Fix**: `jobFacts()` accepts both shapes; settlements target the named row and prefer `job.status`; the ledger records `leadSessionId` and drops a registration whose owner is not this session; `jobs` is capped at 24, evicting finished rows first; the settle dedupe key is `${jobId}:${status}` so a job settled twice still folds.
- **Retirement**: `JOB_RULE = 2`. Rows written before it carry no owner, so a running one cannot be told apart from a teammate's and can never settle — those retire (settled rows stay, they still explain a failure). Measured on the real cache: 1578 rows → 6, running 1572 → 0.
- **Measured**: all 595 tests pass, including six new ones for the log shape, the named settlement, the teammate filter, the retirement, the cap, and the live shape.

## 1.12.2 — 2026-12-02

修一个会让领队**卡在一条永远做不到的指令上**的问题：它自己的待办清单被当成了团队任务板。

- **现象**：真实会话里领队反复说「本会话没有 team 认领工具，看板的『待认领』提醒无法正式消掉」，只好在待办里书面认领，然后继续被锚每步提醒。
- **原因有两层**。其一，账本把 `todo_write` 的清单行（`todo:N`）和真实团队任务行放在同一个 `board` 数组里，锚于是把没有认领人的清单项渲染成「`todo:1待认领`」，`nextActionFor` 也把它当「ready 未认领任务」。其二，宿主只在**开了 Agent Teams 的会话**才注册 `team_task_*` 工具（`dsh-tool-agent-team` 用 `when: ({agent}) => agentTeams.isEnabled(agent)` 门控），而 persona 不管开没开都在教「拆成 team_task_create 派发」——于是没开的会话被指向一个根本不存在的工具。
- **修法一（账本层）**：新增 `lib/lead/board.mjs` 做纯函数分流——`realTasks()` 只留团队任务行，`todoRows()` 只留清单行，`readyTasks()` 永不返回清单行，`todoProgress()` 给完成度。锚不再把清单行渲染成「待认领」，改为单独一行「待办：1/3 已完成（个人清单，不是任务板，不能认领）」；`nextActionFor` 与假完成守卫都只看真实任务行，纯清单的会话按 solo goal 处理，不再拒绝 `update_goal complete`。
- **修法二（提示层）**：`leadPersonaText(lang, { team })` 新增第二参数。Team 关闭时，「**委派循环**」整段换成「本会话没有 Team 模式：分发走 subagent / subagent_fork 子代理树，盯梢用 list_agents / send_message / wait_agent / job 事件，**待办清单不是任务板，不存在认领**」，派生树第 3 支同步改成「起一个 subagent 派出去」。挂载时用 `agentTeams.isEnabled(agent)` 实测决定走哪一版，服务缺失或抛错一律按「没有 Team」处理。
- **雷达**：signal (c)「有 N 项待办却没有任务板，拆成 team_task_create」也加了同一个门——没开 Team 的会话不再收到这条无法执行的提示。
- **实测**：`node --test` 589 项全过（新增 9 条：清单行不进看板、纯清单会话无看板行、待办行文案、`readyTasks` 排除清单行、纯清单会话不拦 `update_goal complete`、`nextActionFor` 忽略清单行、雷达 signal (c) 的两个方向、无 Team persona 不再出现任何 `team_task_*` 字样）。

- **What it fixes**: the Lead could get stuck on an instruction it had no way to carry out, because its own `todo_write` checklist was being read as the team task board.
- **Two layers**. The ledger kept `todo:N` rows in the same `board` array as real team tasks, so the anchor rendered an unowned checklist row as "todo:1 待认领" and `nextActionFor` offered it as a ready unclaimed task. On top of that, the host registers `team_task_*` only for sessions with Agent Teams enabled, while the persona told every session to "split it into a team_task_create" — advice pointing at a tool that does not exist.
- **Fix one**: a new `lib/lead/board.mjs` splits the two kinds. The anchor prints a separate "待办：1/3 已完成（个人清单，不是任务板，不能认领）" line, `nextActionFor` and the false-completion guard only ever consider real task rows, and a checklist-only session is treated as a solo goal instead of being refused.
- **Fix two**: `leadPersonaText(lang, { team })` takes the live answer from `agentTeams.isEnabled(agent)`. With the team off, the delegation loop and the "derived work" branch are replaced by subagent-tree wording and the checklist is stated plainly to be the Lead's own list, not a board.
- **Measured**: all 590 tests pass, including thirteen new ones covering the split, the anchor line, the completion guard, `nextActionFor`, the radar signal in both directions, the no-team persona naming no team tool, and `teamOn` reading a missing or throwing service as "no team".

## 1.12.1 — 2026-12-02

修一个真机上一直没触发过的上限：**并发队友数**。

- **现象**：把上限设成 3，真实会话里同一步接连开出 6 个 `subagent`，守卫一次也没拦。
- **原因**：守卫只看「已经在跑」的队友（`AgentStatus` 只有 `idle|running`），而刚派出的队友要过一会儿才注册进 `agents.list()`。同一步里的多次 spawn 几乎同时到达，每次读到的名册都是同一个「还没有新人」的快照，于是每次算出来都是 0，上限永远差一个人。实测证据：某会话 6 个 spawn 落在同一秒的 8 毫秒内，而该会话的并发拒绝数为 0。
- **修法**：守卫给自己记「在途名额」。放行一次 spawn 就占一个名额，等名册真的长起来（或 45 秒后判定这次 spawn 没成就）再还回去；判断能否再放行时用「在跑的 + 在途的」。这样同一步的爆发会在上限处停住。
- **越权不算逃生门**：原样重试一次仍然放行，但那一次也占名额，所以不能靠反复重试把并发越堆越高。
- **拒绝文案**：会分开说「在跑的」和「另有 N 个刚派出」，超编时写「3/3 上限，另超编 1」，不再出现 `2/1` 这种看着像 bug 的分数。
- **实测**：`node --test` 577 项全过（新增 4 条：同一步爆发停在上限、名册长起来即还名额、废弃名额会过期、越权重试也占名额）。

- **What it fixes**: the teammate concurrency cap had never fired on a real machine. A session issued six `subagent` calls inside one step, 8 ms apart, under a cap of three, and the guard stayed silent.
- **Why**: the cap only counted teammates that were already running. `AgentStatus` is `idle|running`, and a teammate that was just spawned has not registered in `agents.list()` yet, so every call in the burst read the same roster — the one from before any new teammate existed — and computed zero.
- **The fix**: the guard now books its own slots. Allowing a spawn reserves one, and the booking is returned when the roster grows to account for it (or expires after 45 seconds if that spawn never materialised). The decision uses running teammates plus booked ones.
- **An override is not a bypass**: the documented identical retry still passes once, but it also takes a slot, so retrying cannot stack teammates past the cap.
- **Measured**: all 577 tests pass, including four new ones — a burst stops at the cap, bookings are released when the roster catches up, abandoned bookings expire, and an override occupies a slot.

## 1.12.0 — 2026-12-01

新增**夜班模式**：领队在对话里说一声就能开工，之后不再找人确认，跑到预算用完自己收工并交一份收工报告。它补的是深度睡眠模式缺的那一环——深度睡眠要人回答一批问题、再点一次「开始」，所以没人能把它留在夜里。

- **只能由对话点火**。宿主给会话的每一轮都带一个事实：用户这一轮说过话没有（`user/message` 且 `source.kind === 'user'`）。`deep_night action=start` 在用户没说话的这一轮一律拒绝，因此目标轮（`source.kind === 'goal'`）永远无法自己续命。
- **没有排程、没有卡片**。开工不靠 `schedule`、不靠确认卡；连续跑靠宿主自己的目标轮驱动（`goals.create` 武装后每轮 turn 结束自动再起一轮），停靠四条硬预算。
- **四条硬预算，卡在每个 pre-step 上**，不依赖模型自觉：墙钟（默认 8 小时）、轮数（默认 60，上限 200）、连续 3 轮没有生产操作、同一个报错重复 3 次。任一条命中就暂停目标、写收工报告、投递到会话，并告诉模型先把报告讲给用户、等下一班。
- **无人值守守则**在夜班期间进系统提示：不要提问、不要等确认、不要调 `ask_user_question` 或 `deep_sleep`；每个细节自己定并用 `deep_night action=note` 记下理由；每轮必须留可验证产出；新轮先接清单上第一件没做完的事。
- **清单是有验收标准的清单**。start 必须带 `objective` 和非空 `checklist`，否则拒绝开工；做完一项用 `deep_night action=check done=cN` 打勾，收工报告按打勾算完成度。
- **收工报告**列出：跑了多久多少轮、因为什么收工、清单完成几项、没做完的是哪些、夜里替你定了哪些主意、还没解决的报错。
- **设置**：`lead.night` 子配置——`enabled`（默认开）、`maxHours`（1–24，默认 8）、`maxRounds`（1–200，默认 60）、`idleRounds`（1–10，默认 3）、`repeatErrors`（1–10，默认 3）。控件在插件设置页的 Lead 区。
- **锚点带夜班状态**：夜班跑着时 `【LEAD LEDGER】` 多一行「夜班：进行中，剩 N 分钟、第 X/Y 轮，清单 D/T」。压缩发生在夜班中途时，模型仍知道自己在夜班上、不许提问——此前它只会看到一份没有夜班的账本，于是又开始问用户要确认。
- **修复：侧边面板里回来了 Lead 区**。移植到上游 2.6.5 时侧边面板的分区清单漏掉了 Lead 两节，于是 `LeadSettingsSection` 成了没人引用的死代码——Lead 模式、最多并发队友、夜班预算这些控件只剩设置页还有，`LeadTeamSection`（看板/后台作业/直写连击）也整个不再出现。现在两节都回到面板里、紧跟在执行环境之后：正在跑的 lead 会话看的是面板，设置页留给还没有面板的新会话，两处共用一个 form 对象。
- **修复：越权预算真的是预算了**。`turn/start` 折叠负责清 `overrides`，可 guard 里还留了一句「轮次变了就清空」，用的是 `exec.turn ?? state.turn`。而 `ToolExecutionInput` 根本没有 `turn` 字段，真实宿主传进来恒为 `undefined`，于是这句比较退化成拿折叠写下的 `directWork.turn` 去比当前轮次——偏偏我们自己的整状态回写会把它覆盖成 0（实测一个 turn=1 的会话里是 `directWork.turn=0`），所以每次调用都被判成「换轮了」，`overrides` 永远到不了 `maxOverridesPerTurn`，`nudges.escalated` 也从不置位。现在 guard 只在 `exec.turn` 是真实数字时才比较清零，轮次边界完全交给折叠；测试里那个伪造的 `exec.turn` 也去掉了，另加两条用例钉住「没有 exec.turn 时预算照样累积」「真给了 exec.turn 仍然清零」。
- **实测**：`node --test` 572 项全过（含夜班 9 条契约、6 条安装层、2 条锚点夜间行、2 条越权预算）；`npm run check` 六项指标不变。
- **仓库首页改为中文**：`README.md` 现在就是中文版（GitHub 只渲染这个名字），英文版移到 `README.en.md`；两个语言文件互相链接，`locale/zh.json` 的 `meta.detail` 仍指向 `README.md`，`locale/en.json` 指向 `README.en.md`。

- **Night shift**: the lead starts one from the conversation, stops asking for anyone, and wraps itself up when a budget runs out, leaving a closing report. It fills the gap deep sleep mode leaves — deep sleep needs a human to answer a question batch and click start, so nobody can leave it running overnight.
- **Only the conversation can start it.** Every turn carries one fact: whether the user spoke in it (`user/message` with `source.kind === 'user'`). `deep_night action=start` is refused in any turn where they did not, so a goal round (`source.kind === 'goal'`) can never extend its own shift.
- **No schedule, no cards.** Starting uses neither `schedule` nor a confirmation card; continuity comes from the host's own goal-round driver (`goals.create` armed, so each finished turn starts another), and stopping comes from four hard budgets.
- **Four hard budgets checked on every pre-step**, never on the model's own judgement: wall clock (default 8 hours), goal rounds (default 60, max 200), three consecutive rounds with no production call, and the same error repeated three times. Hitting one pauses the goal, writes the closing report, delivers it to the conversation, and tells the model to report it and wait for the next shift.
- **An unattended contract** joins the system prompt while a shift runs: do not ask, do not wait for confirmation, do not call `ask_user_question` or `deep_sleep`; decide each open detail and record the reasoning with `deep_night action=note`; leave verifiable output every round; start each round with the first unfinished checklist item.
- **A checklist means a checklist with checkable items.** start requires an `objective` and a non-empty `checklist`; an item is ticked with `deep_night action=check done=cN`, and the closing report counts ticks, not intentions.
- **The closing report** names how long and how many rounds it ran, why it stopped, how many items landed, which did not, what was decided on the user's behalf, and which errors remain.
- **Settings**: a `lead.night` block — `enabled` (default on), `maxHours` (1–24, default 8), `maxRounds` (1–200, default 60), `idleRounds` (1–10, default 3), `repeatErrors` (1–10, default 3). The controls sit in the Lead area of the plugin's settings page.
- **The anchor carries the shift**: while one runs, the `【LEAD LEDGER】` block gains a line - 夜班：进行中，剩 N 分钟、第 X/Y 轮，清单 D/T. A compaction mid-shift therefore cannot leave a model reading a ledger with no shift in it and going back to asking the user for confirmation.
- **Measured**: `node --test` passes 572 tests, including nine night-shift contract tests, six apply-level ones, two for the anchor line and two for the override budget; the six `npm run check` metrics are unchanged.
- **Fix: the lead controls are back in the side panel.** Rebuilding the panel's section list during the port to upstream 2.6.5 dropped both lead entries, which left `LeadSettingsSection` as dead code — the mode switch, the teammate cap and the night budgets were only reachable from the settings page — and stopped `LeadTeamSection` (board, background jobs, direct streak) from rendering at all. Both sections are back, right after the environment section: a running lead conversation reads the panel, the settings page serves one that has no panel yet, and both share the same form object.
- **The repository front page is now Chinese**: `README.md` is the Chinese edition (the only name GitHub renders) and the English one moved to `README.en.md`; the two link to each other, `locale/zh.json` points `meta.detail` at `README.md` and `locale/en.json` at `README.en.md`.

## 1.11.0 — 2026-12-01

本版是本插件自己的 1.x 线起点，基于上游 `dsh-deep-ptc-mode` 2.6.5 改名发布为 `dsh-deep-ptc-lead`；agent 预设 id 仍是 `deep-ptc`，设置行 id 仍是 `deep-ptc-settings`。在此之上新增 **Lead 模式**：给 Team Lead 用的身份层，让领队在上下文压缩之后仍然记得自己是领队，而不是开始自己把活干完。

- **最关键的修正：独自计数改为统计真实工作，而不是 PTC 传输层**。PTC 模式下每次真实调用都以 `run_code` 子派发（`tool/ptc-dispatch-start`）到达。以前按传输层计数，无论领队做了什么，每步都会加一，协调因此不可见；一旦触发拒绝，还会挡住领队整个工具面。现在连续数从 `tool/ptc-dispatch-start` 事件折出，`run_code` 本身记为中性，`send_message`、`list_agents`、`spawn_teammate`、`todo_write`、任务板这些协调调用把连续数清零。
- **身份锚点每个 pre-step 重新注入**：持久投影 `deepPtcLeadState` 把目标、子代理名册、任务板、后台 job 和连续数折成会话状态，并被注入为 `【LEAD LEDGER】` 用户块——五项职责（拆解→分发→盯梢→验收→整合）、含沉默时长的名册、任务板计数、当前连续数。回合中途也会注入，所以压缩不会把它抹掉；刚发生压缩的那一步另有一条一次性系统消息。
- **人设改写只对领队会话生效**：官方预设的 `## Delegate deliberately` 段改写为 `## You are the Team Lead`，含委派循环、「先协调再产出」、四分支决策树（缺口 → 整合 / 核实 / 派生新任务 / 交付）和红线「「自己做更快」不是理由」。同插件内其他会话不受影响。
- **独自检测两级**：`advise` 只在账本上加一行警告；`strict` 直接拒绝这次调用并提示去委派，原样重发同一次调用一次视为显式覆盖；超过每回合上限后账本写明预算用尽。
- **并发上限**：`maxConcurrentTeammates`（默认 2，0 关闭）——已有这么多子代理在 running / provisioning 时拒绝 `spawn_teammate`；已经在干活的子代理不受影响，原样重试一次视为覆盖。
- **任务板作用域守卫**：写入路径落在他人 `write_scopes` 内会被拒绝。**假完成守卫**：任务板仍有 pending / in-progress 条目，或没记录过 `task_get` 验证时，拒绝 `update_goal(complete)`；无名册、无任务板的独自会话豁免。
- **看门狗与空闲唤醒**：输出超过 `stallMinutes` 没有增长的 job，以及没人处理的失败或被杀 job，成为账本头部的警告行并送到下一步 pre-step。目标仍开着而所有唤醒来源都空时触发空闲点名；开着 `idleWake`（默认开）时还会向领队自己的会话投递一次性宿主排程，因此领队不产生 step 时也能收到催促，且仅由该投递引起的一轮不重置空闲计时。
- **设置**：插件配置新增 `lead:` 块——`leadMode`（`off`/`advise`/`strict`，默认 `advise`）、`maxDirectWrites`（默认 5）、`maxDirectFiles`（默认 3）、`maxOverridesPerTurn`（默认 3）、`maxConcurrentTeammates`（默认 2）、`idleNudgeMinutes`（默认 2）、`stallMinutes`（默认 5）、`falseCompletionGuard`（默认开）、`idleWake`（默认开）。控件同时出现在插件设置页和领队会话的插件面板上。
- **实测核对**：把一份真实会话日志的 4526 行重放进折叠，得到 393 次派发（178 次生产、34 次协调）、最终连续数 49；旧规则对同一份日志报的是 486。

- This release starts this fork's own 1.x line. It is based on upstream `dsh-deep-ptc-mode` 2.6.5 and ships as `dsh-deep-ptc-lead`; the agent preset id stays `deep-ptc` and the settings row id stays `deep-ptc-settings`. On top of it comes **Lead mode**, an identity layer for a Team Lead agent so a lead still knows it is a lead after a compaction instead of starting to do everything itself.
- **The headline correctness fix: solo counting follows real work, not the PTC transport.** In PTC mode every real call arrives as a `run_code` sub-dispatch (`tool/ptc-dispatch-start`). Counting the transport raised the streak by one per step whatever the lead did, made coordination invisible, and a denial would have blocked the lead's whole tool surface. The streak is now folded from `tool/ptc-dispatch-start` events, the `run_code` call itself counts as neutral, and coordination calls — `send_message`, `list_agents`, `spawn_teammate`, `todo_write`, the task board — reset it to zero.
- **An identity anchor re-injected at every pre-step**: the durable projection `deepPtcLeadState` folds the objective, the teammate roster, the task board, background jobs and the streak into session state, which is injected as a `【LEAD LEDGER】` user block: the five duties (拆解→分发→盯梢→验收→整合), the roster with each teammate's silence duration, the task-board counts and the current streak. It is injected mid-turn as well, so a compaction cannot remove it, and the step where a compaction just happened also gets a one-shot system message.
- **The persona rewrite applies to lead sessions only**: the official preset's `## Delegate deliberately` section becomes `## You are the Team Lead`, with a delegate loop, "coordinate before you produce", a four-branch decision tree (gap → integrate / verify / derive new work / deliver) and the red line 「自己做更快」不是理由. Other conversations in the same plugin are untouched.
- **Solo detection in two levels**: `advise` writes a warning line to the ledger only; `strict` denies the call and tells the lead to delegate, and re-issuing the exact same call once is accepted as an explicit override; past the per-turn cap the ledger says the budget is exhausted.
- **Concurrency cap**: `maxConcurrentTeammates` (default 2, 0 disables) refuses `spawn_teammate` while that many teammates are already running or provisioning. Teammates already on the job are unaffected, and one exact retry is accepted as an override.
- **Task-board scope guard**: a write whose paths fall inside another owner's `write_scopes` is refused. **False-completion guard**: `update_goal(complete)` is refused while the board still holds pending or in-progress tasks, or when no `task_get` verification was recorded; a solo session with no roster and no board is exempt.
- **Watchdog and idle wake**: jobs whose output has not grown for `stallMinutes`, and failed or killed jobs nobody handled, become warning lines in the ledger header that reach the next pre-step. An idle roll-call fires when the objective is still open and every wake source is empty; with `idleWake` (default on) it also files a one-shot host-schedule delivery to the lead's own session, so the nag lands even when the lead generates no steps, and a turn caused by that delivery alone does not reset the idle clock.
- **Settings**: the plugin config gains a `lead:` block — `leadMode` (`off`/`advise`/`strict`, default `advise`), `maxDirectWrites` (default 5), `maxDirectFiles` (default 3), `maxOverridesPerTurn` (default 3), `maxConcurrentTeammates` (default 2), `idleNudgeMinutes` (default 2), `stallMinutes` (default 5), `falseCompletionGuard` (default on), `idleWake` (default on). The controls appear both on the plugin's settings page and on the plugin's panel for a lead conversation.
- **Measured**: replaying a real session log (4,526 lines) through the fold gives 393 dispatches - 178 production, 34 coordination - and a final streak of 49, where the old transport-based rule reported 486 on the same log.

## 2.6.5 — 2026-12-01

- **项目卡片按 DSH 工作区隔离**：PROJECT-CARDS.md 以前像 AGENTS.md 一样从会话目录逐级向上找，子目录里的独立工作区会继承并使用父工作区的卡片——每轮把父工作区全部卡片注入提示词，在子工作区写入时也落到父文件（#63）。现在先按工作区注册表的会话归属确定工作区根，找不到归属时取最近的包含该目录的工作区；路径固定为工作区根下的 PROJECT-CARDS.md，不再向上搜索。没有工作区服务的旧宿主仍保留原来的向上查找。行为变化：嵌套工作区不再读取父目录的卡片，需要共享时请把文件放到工作区根。
- **回归测试**：新增 9 项（归属匹配、嵌套最长匹配、子目录归属、无服务回退、嵌套读隔离与写隔离）；446 项测试（445 通过、1 跳过）与 npm run check 通过。
- **虚拟 DSH 实测**：注册父工作区 A 与它的子目录工作区 B；B 会话读到自己的路径且看不到父卡片，写入只生成 B 的文件、父文件哈希不变；A 会话仍读到自己的卡片。

- **Project cards follow the DSH workspace**: PROJECT-CARDS.md used to be found like AGENTS.md by walking up from the conversation's folder, so a workspace nested in a parent folder inherited the parent's cards — every request injected all of them, and a write in the child landed in the parent file (#63). The file is now resolved from the workspace root that owns the session (registry membership first, then the closest enclosing workspace), and it never looks above that root. Hosts without a workspace registry keep the old search. Behaviour change: a nested workspace no longer reads its parent's cards; share them by placing the file at the workspace root.
- **Tests**: 9 regressions added (ownership, nested closest match, subfolder membership, no-registry fallback, nested read and write isolation); 446 tests (445 passed, 1 skipped) and npm run check passed.
- **Virtual DSH**: with a parent workspace A and a workspace B in its subfolder registered, the B conversation resolved its own path and saw none of the parent's cards; writing there created only B's file and left the parent's hash unchanged; A still read its own cards.

## 2.6.4 — 2026-11-30

- **裁剪一条提示音不再覆盖其他提示音**：提示音库的裁剪写回索引时，把其余每一条都替换成了被裁剪那条的旧记录，其他提示音随之从列表里消失（文件仍在磁盘上）。现在只改被裁剪的那一条。设置页目前没有调用裁剪接口，此前没有用户受影响。
- **设置里重新打开深度睡眠模式无需重启**：这个开关是即时生效的设置，宿主改动它时不会重新运行插件；以前若 DSH 启动时它是关的，之后再打开，侧边栏开关和 deep_sleep 工具会出现，但命令没有注册，一直提示「尚未就绪」直到重启。现在深度睡眠这一层总是装好，每次使用时读取设置：关闭时不能开启新的深度睡眠，已开启的对话仍可关闭。对话内的开关行为不变。
- **虚拟 DSH 的凭据清理更安全**：`removeTree` 现在先判断路径本身——单个文件直接删除（以前会因「不是目录」报错，`.credentials.yaml` 要等整个虚拟目录清理时才删掉），链接只删除链接本身，不进入它指向的真实目录。虚拟 DSH 硬停止时删除凭据也改用它，不再使用会跟随 Windows 联接点的递归删除。
- **测试**：新增 3 项（多条提示音的裁剪与重命名、设置开关即时生效、单文件与顶层链接的删除）；437 项测试与 npm run check 通过。

- **Trimming one alert sound no longer overwrites the others**: writing the trim back replaced every other row of the sound index with the trimmed sound's old row, so the other sounds vanished from the list (their files stayed on disk). Only the trimmed row changes now. The settings page does not call the trim route yet, so no user was affected.
- **Turning deep sleep mode back on in the settings needs no restart**: the setting is volatile, and the host does not re-run the plugin when it changes. If DSH started with it off, turning it on later showed the side-panel switch and the deep_sleep tool without their command, which kept answering "not ready yet" until a restart. The layer is now always installed and reads the setting on every use: while it is off no new run can start, and a conversation already on can still be turned off. The in-conversation switch behaves as before.
- **Safer credential cleanup in the virtual DSH**: `removeTree` now looks at the path itself first. A single file is deleted (it used to fail as "not a directory", so `.credentials.yaml` stayed until the whole virtual home was swept), and a link loses only the link, never the real directory behind it. A hard stop of the virtual DSH now deletes the credentials with it instead of a recursive delete that follows Windows junctions.
- **Tests**: 3 regressions added (trim and rename with several sounds, the setting read at once, deleting a single file and a top-level link); 437 tests and npm run check passed.

## 2.6.3 — 2026-11-30

- **设置页按用途分成三个模块**：顶部新增吸顶的分段栏「基础设置」「skill 管理」「卡片功能管理」，点击即时切换，也可以用方向键、Home、End 移动。基础设置放执行环境、深度睡眠开关、通知与提示音、外观和诊断；卡片功能管理放会话卡片、项目卡片、任务卡与移动端卡片；skill 管理放 skill 清单与逐项「模型可见」开关。未保存的环境改动与 skill 搜索词在切换模块时保留。
- **提问卡发出前不再显示「本次任务」**：深度睡眠模式会先整理任务卡、再一次性发问，这段时间输入框上方的任务栏一直隐藏，等提问批次真正发出后才出现，避免看起来任务已经开始。
- **确认卡「需要调整」的备注会原文传给模型**：单选卡的「其他」输入此前被整理成自定义答案后整段丢弃；现在备注原文随返回文本一起送达，没有备注时行为不变。
- **回归测试**：新增 3 项（设置页三段切换、提问批次前隐藏任务栏、备注原文转发）；434 项测试（433 通过、1 跳过）与 npm run check 通过。

- **Settings are split into three modules**: a sticky segmented bar at the top of the page switches between Basic, Skills and Cards. Basic holds the execution environment, the deep sleep switch, notifications and sounds, appearance and diagnostics; Cards holds the conversation, project, task and mobile card switches; Skills holds the skill list with its per-skill visibility switch. Arrow keys (and Home/End) move between modules, and an unsaved environment draft or skill filter survives a switch.
- **No task bar before the question batch**: deep sleep files the task card before it posts every open question in one batch; the "This task" row above the composer now stays hidden during that gap and appears once the batch exists.
- **The note under "needs changes" reaches the model**: the free-text "other" answer on the confirmation card used to be stored as a custom answer and then dropped; the note is now forwarded verbatim with the returned text, and an empty note behaves as before.
- **Tests**: 3 regressions added (module switching, the dock held before the batch, note forwarding); 434 tests (433 passed, 1 skipped) and npm run check passed.

## 2.6.2 — 2026-11-28

- **侧边栏的深度睡眠说明行只保留状态短语**：不再拼接「目标：…」「第 N 轮」「已答 x/y 张卡」。运行目标与轮次在对话里的卡片上本来就有，侧边栏因此保持简洁；随之删除三处失效的文案键。开关、阶段与运行控制不变。
- **测试**：431 项测试（430 通过、1 跳过）与 npm run check 通过；面板测试改为断言说明行只有阶段文本、目标不再出现。

- **The deep sleep row in the side panel keeps one short phrase**: it no longer appends the objective, the round or the answered-card count. Both already live in the conversation's cards, so the panel stays compact; the three now-unused locale keys are removed. The switch, the phase and the run controls are unchanged.
- **Tests**: 431 tests (430 passed, 1 skipped) and npm run check passed; the panel test now asserts the row holds only the phase and that the objective no longer appears.

## 2.6.1 — 2026-11-27

- **skill 目录不再每个 step 重复注入**：`agent/pre-step` 只带本步从 inbox 领取的新消息、不含会话历史，旧实现却从 `decision.messages` 里找上一版目录，第一步之后永远找不到，于是每一步都追加一份完整目录（#57：23 步的会话重复约 3.4 万 token）。现在从会话事件里取最后一条仍在会话表面上的目录做 baseline：首次发全量，内容不变不再发，可见性或 skill 清单变化时只发一条 update；无法读取会话日志的宿主退回进程内记忆。
- **测试假宿主改为真实语义**：每步只给本步领取的消息，决策消息写入会话表面。新增 5 项回归：6 个 step 只有 1 条目录、断点续接复用日志里的目录、无会话日志时内存兜底、空目录不发布、权限切换只发一条 update。
- **Live update 兼容**：历史扫描放在新模块 `lib/skill-catalog-history.mjs`，旧模块的导出名保持不变。
- **测试**：431 项测试（430 通过、1 跳过）与 npm run check 通过。

- **The skill catalog is no longer injected on every step**: `agent/pre-step` carries only the messages claimed for the current step and no session history, so the old lookup for a previous catalog in `decision.messages` never matched and every step appended a full copy (#57: a 23-step session repeated about 34k tokens). The baseline now comes from the session's own events: the newest catalog still on the session surface. The first step publishes the full catalog, an unchanged catalog publishes nothing, and a visibility or skill-list change publishes one update. Hosts without a readable log fall back to process memory.
- **The test host now behaves like the real one**: each step receives only its own claimed messages and every decided message lands on the session surface. Five regressions were added: one catalog across six steps, a resumed session reusing the catalog in its log, the process-memory fallback, no catalog while no skill exists, and a single update after a toggle.
- **Live-update compatibility**: the history scan lives in the new `lib/skill-catalog-history.mjs`, and existing modules keep their export names.
- **Tests**: 431 tests (430 passed, 1 skipped) and npm run check passed.

## 2.6.0 — 2026-11-27

- **长需求精简后仍能读回最后一条约束**：任务卡仍只保留前 6000 字符的摘要；`task_brief source` 新增 `offset` 分页读取原文，返回总长度、剩余字符和下一段偏移，精简后的 stub 会指出剩余内容的位置。6017 字符回归用例验证最后一行可读回。
- **Skill 部分快照不再覆盖完整缓存**：只有宿主快照 `complete` 不为 false 时才更新持久缓存；关闭会话后，设置页仍显示上一次完整清单。
- **设置页与执行器统一 Skill 调用权限**：实时清单复用 `invocation.modelInvocable` 判断，缺省视为仅用户可调用，设置页正确显示「仅用户可调用」。
- **Live update 兼容**：取全文的纯函数拆到新模块 `lib/brief-text.mjs`，旧模块的导出名保持不变。
- **测试**：427 项测试（426 通过、1 跳过）与 npm run check 通过。

- **The last constraint survives a condensed long message**: the brief still keeps the first 6,000 characters; `task_brief source` pages the original with `offset` and returns the total, the remaining characters and the next offset, while the condensed stub names where the rest is. A 6,017-character regression reads the last line back.
- **A partial skill discovery no longer replaces the complete cache**: the persistent list updates only when the host snapshot is not `complete: false`, so closing the conversation no longer makes installed skills disappear from settings.
- **Settings and the executor share one skill invocation policy**: the live list reads `invocation.modelInvocable`, treats a missing policy as user-only, and shows the "user only" label correctly.
- **Live-update compatibility**: the full-text helper moved to the new `lib/brief-text.mjs` module; existing modules keep their export names.
- **Tests**: 427 tests (426 passed, 1 skipped) and npm run check passed.

## 2.5.9 — 2026-11-26

- **深度睡眠模式自带虚拟 DSH 额度**：每次运行开始即预置 20 次，前 20 次不再弹使用审批；模型预判超过 20 次时，在初始 deep_sleep 提问批次里用 virtual_uses 申请，按估算值的 3 倍作为总次数（至少 20、最多 200），用户可在额度卡里改。运行结束清零，下一次任务重新预置 20。
- **Deep sleep starts with a virtual DSH quota**: each run is seeded with 20 uses and the first 20 no longer raise the approval card; when the model expects more, it passes virtual_uses in the initial deep_sleep batch and asks for 3x its estimate as the total (at least 20, at most 200), which the user can edit in the quota card. The run clears it on completion and the next task seeds 20 again.

## 2.5.8 — 2026-11-26

- **设置页不再横向滚动**：设置内容限制在容器宽度内，窄窗口自动收缩；skill 列表和介绍按容器作用域拆分，skill 介绍不再被强制成一行，而是在宽度内完整换行、用高度承载，不再出现左右滚动（#50 后续评论）。
- **Settings no longer scroll sideways**: the settings content is bounded by its container and shrinks in narrow windows; the skill list and descriptions are scoped per container, so a description wraps fully and takes height instead of forcing a single wide line and a horizontal scrollbar (follow-up on #50).

## 2.5.7 — 2026-11-26

- **虚拟 DSH 清理不再删除真实插件**：删除临时 home 前先断开里面所有 NTFS junction / symlink，再删空壳；真实插件目录保留，停止虚拟 DSH 不再清空本地插件源码（#55）。
- **会话投影缓存恢复**：任务卡的 waiting 字段和深睡眠状态不再写 undefined；任务卡投影版本 7→8、深睡眠投影版本 1→2，宿主读取时丢弃旧缓存并从日志重建，历史冻结的会话不再变空白或每次从 seq 0 全量回放（#51/#53）。
- **用户原文不再炸提示词**：任务卡、项目卡、子代理直聊、深睡眠目标四个 context，以及两处 section，统一关闭提示词插值；用户写的双花括号文本按原文使用，不再让整轮提示词组装抛错（#52）。
- **桌面端不再同时出现原生提问卡**：镜像提问的监听器改为按注册前后 hook 数量定位，不再比较函数身份；Cordis 把监听器包成 Proxy 时仍能抢到宿主前面，找不到时输出警告（#54）。
- **移除长会话优化**：删除「长会话优化」设置、data-dpt-lazy 属性和 content-visibility 规则；长会话性能交回宿主处理（#50）。
- **测试**：420 项测试（419 通过、1 跳过）与 npm run check 通过。

- **Junction-safe virtual DSH cleanup**: before deleting a temporary home, unlink every NTFS junction or symlink inside it and remove only the empty shell, so stopping a virtual DSH no longer deletes the real local plugin (issue #55).
- **Session projection cache recovered**: the task brief's waiting field and the deep-sleep state no longer write undefined; the brief projection version goes 7→8 and deep sleep 1→2, so the host drops old cache rows and rebuilds from the log instead of hiding the session as blank or replaying it from seq 0 every time (#51/#53).
- **User text no longer breaks prompt assembly**: the task brief, project cards, direct subagent messages and deep-sleep objective contexts, plus two sections, now opt out of prompt interpolation; literal double-brace text is used as written (#52).
- **No duplicate native question card on desktop**: the mirrored-question listener now finds its hook by the before/after hook count instead of callback identity, so it still runs before the host when Cordis wraps listeners in a Proxy, and warns when it cannot (#54).
- **Long-session optimisation removed**: the setting, data-dpt-lazy attribute and content-visibility rule are gone; long-session performance is left to the host (#50).
- **Tests**: 420 tests (419 passed, 1 skipped) and npm run check passed.

## 2.5.6 — 2026-11-26

- **Skill 管理**：设置 → 深度 PTC 新增「Skill 管理」，列出插件内置与 DSH 已装的全部 skill，每个可单独设置「模型可见」。隐藏的 skill 不进入模型目录，skill 工具按名加载会被拒绝；聊天里自己写 /skill-name 仍可显式加载。名单按 profile 保存在 $DSH_HOME/storages/deep-ptc-skills/。实现上深度 PTC 的预设行替换了官方 @deepseek-ai/dsh-tool-skill 的目录与加载器（官方行停用保留），其他模式不受影响，已加载正文不因隐藏而消失。
- **Skill management**: Settings → Deep PTC gains Skills, listing every skill from this plugin and from DSH with a per-skill model-visibility switch. A hidden skill leaves the model catalog and the skill tool refuses it by name, while a typed /skill-name still loads it explicitly. The list lives per profile under $DSH_HOME/storages/deep-ptc-skills/. Deep PTC's preset row replaces the official @deepseek-ai/dsh-tool-skill catalog and loader (the official row is disabled, not removed); other modes are unaffected, and instructions already in context are not removed by hiding.

## 2.5.5 — 2026-11-26

- **互动卡片不再有上限**：提问卡（ask_user）每张可带任意多个问题，深度睡眠的提问批次可带任意多张卡、确认卡可带任意多行摘要（此前为每张 5 题、每批 8 张、摘要 8 行）。
- **特点卡片上限大幅提高**：每张卡片最多 1000 条（原 60），单条最多 2000 字符（原 500），模型收到的快照预算 48k 字符（原 16k）；已完成任务保留 1000 条、模型读最近 100 条（原 60 / 8）。
- **任务卡上限提高、归档后不占位**：任务卡一次最多 200 条（原 40），单条最多 600 字符（原 300）；完成并归档后条目清空，归档记录进入特点卡片的「已完成任务」，不再占用任务卡的位置。
- **验收边做边清、新任务补验收**：任务卡指南改为每完成一项就核对并把对应验收条目标为完成，不再攒到整轮结束；任务卡状态行显示「Acceptance: x/y verified」和仍未验收的条目。模型提交新目标却没有验收条目时会收到缺验收的提醒；你中途提出的新任务会把目标与验收标准一起增量写进同一张卡，而不是只有第一轮设置验收。深度睡眠运行中收到新消息时也先补验收再继续。
- **Acceptance runs with the work, and new tasks bring their checks**: the guidance now verifies each acceptance item and marks it done as soon as its work finishes instead of waiting for the end of the round, and the brief state shows `Acceptance: x/y verified` with the items still open. A new goal filed without any acceptance item gets a missing-check reminder; a task added mid-way carries its acceptance criteria into the same brief, instead of the first round owning every check. Deep sleep does the same for a message that arrives during a run.
- **No cap on interactive cards**: a question card takes any number of questions and a deep-sleep batch any number of cards (previously 5 and 8).
- **Much higher project-card limits**: 1000 items per card (was 60), 2000 characters per item (was 500), a 48k-character model snapshot (was 16k), 1000 archived tasks kept with the newest 100 shown to the model (was 60 / 8).
- **A higher task-brief limit, and archiving frees the card**: 200 items (was 40) of up to 600 characters (was 300); completing a task empties the brief and files the record under Completed tasks, which no longer occupies a task-brief slot.

## 2.5.4 — 2026-11-25

- **侧边栏「深度睡眠模式」改为开关**：和「深度创造模式」用同一个开关组件与标题行布局，不再占一行文字按钮「打开/关闭」；阶段、已答卡片数、目标与轮次移到开关下方的说明行，说明文字写明它面向长程任务、不想中途逐项把关的场景。
- **A switch for Deep sleep mode in the side panel**: it now uses the same switch and label row as Deep creative mode instead of a text button, with the phase, answered cards, objective and round moved to the note under the switch and a description that names its purpose: long-running work without gating every detail.

## 2.5.3 — 2026-11-25

- **深度睡眠模式**：侧边栏新增「深度睡眠」开关，同一个对话里可以反复开关。打开后模型把还缺的问题一次性问完（多张小卡，最多 8 张、每张 5 问；全部答完后合并成一条消息送回模型），再发一张确认卡列出目标、路线、约束、验收与交付物；只有你选「满意，开始」才真正进入无人值守运行。运行由宿主的 goal 续跑驱动：一轮结束自动开下一轮，直到模型确认目标完成并结束运行；期间没问到的细节由模型自己拿主意，并用任务卡记录下来。运行中你发消息会暂停续跑，模型就新信息再次提问并确认后才继续；关掉开关即暂停，再打开继续。深度睡眠期间任务卡不再逐条要求确认（由确认卡统一授权）。旧的宿主没有 goal 服务时会明确说明无法跨回合续跑。
- 设置页新增「深度睡眠模式」开关；关闭后侧边栏开关和 deep_sleep 工具都不再出现。

- **Deep sleep mode**: a switch in the side panel, on or off any number of times in one conversation. Turning it on makes the model ask every open question in one batch of small cards (at most 8 cards, 5 questions each; the answers arrive together as one message), then post a confirmation card listing the goal, route, constraints, acceptance and deliverable. Only your "满意/开始" starts the unattended run. The host's goal rounds drive it: finishing a turn starts the next round until the model marks the goal complete through deep_sleep. Details it never asked about are its own decision, recorded in the task brief. A message from you pauses the run so the model can ask about the new information and confirm again; turning the switch off pauses it and turning it back on resumes. While the mode is on the task brief is filed without item-by-item confirmation (the confirmation card covers it). An older host without the goal service says so instead of looping.
- The settings page gains a Deep sleep mode switch; when it is off, the side-panel switch and the deep_sleep tool do not exist.

## 2.5.2 — 2026-11-24

- 提示音可调：设置里新增音量滑杆（拖动即以新音量试听）、自定义音频上传（进度条、波形选段、试听后保存）、多个提示音保存与切换；两类提示音各自选音源，内置提示音仍是默认。音频存放于 $DSH_HOME/storages/deep-ptc-sounds/，清浏览器缓存不丢；Windows 桌面弹窗由宿主播放并受音量控制。
- Sounds you can adjust: a volume slider that previews at the new level while it moves, upload of your own audio with a progress bar, a waveform clip picker and a preview before saving, several saved sounds to switch between, one source per notice, and the built-in sounds as the default. Audio lives in $DSH_HOME/storages/deep-ptc-sounds/, so clearing the browser cache never loses it; the Windows desktop notice plays it from the host with the chosen volume.
- 卡片按钮不再保持可点（#48）：任何按钮按一次后卡片立即结算并显示结果，按钮不再可交互；按钮上的 "keep" 字段仍被接受但忽略，需要再次执行时由模型重新发卡。
- Card buttons no longer stay pressable (#48): one press settles the card and shows the outcome; the "keep" field is still accepted but ignored, and the model posts a new card when the action is needed again.

## 2.5.1 — 2026-11-23

- 修复在线更新失败：打开过深度 PTC 会话时，从 2.4.4 更新到 2.5.0 会因旧模块仍在内存里而加载失败并回滚。新增的接口改放新文件，发布前会与以往版本逐一核对。更新后请重启 DSH 让新功能完整生效。
- Fixes the live update: with a Deep PTC conversation opened, updating 2.4.4 to 2.5.0 failed to load against modules still in memory and was rolled back. New interfaces now live in new files, and releases are checked against earlier versions. Restart DSH after updating for the new features to take full effect.

## 2.5.0 — 2026-11-23

- **提示音和右下角弹窗**：有卡片等你处理、任务结束时各响一声，自己停止的不响。Windows 桌面版在屏幕右下角弹出小窗，一次一道题，多张卡片用 ‹ 2/5 › 切换，可以直接回答，也可以回到 DSH。设置里可分别关闭；弹窗可选总是、DSH 在后台时或不弹出。审批和宿主提问只提醒，仍在 DSH 里处理。网页版只有声音。
- **DSH Go 能用卡片了（#43）**：等你处理的卡片同时作为 DSH Go 的原生提问出现，哪边先回答都算；指标、图表、任务卡和答案作为原生工具卡显示。
- **可以直接和子代理对话（#44）**：子代理恢复输入框，它问你的卡片由你在它的对话里回答；主代理下发的卡片仍是填好的。你对子代理说的话由它整理成内部卡片交给主代理，聊天里不显示；没来得及整理时原话先送到。
- **底栏不再抖动（#45）**：125% 等缩放下，输入区高度按设备像素对齐，正文行距改为整像素。
- **虚拟 DSH 真正可用**：模型申请若干次使用，你在卡片上调整次数。从打开到关闭算一次，其间重启和更换测试包不另计；你在侧栏打开的不占次数，也只能由你关闭；同时只存在一个。批准、启动和测试不再受 run_code 的时限打断，结果自动送达。启动后自动在右侧栏打开。测试包可以直接给插件目录。新增 `answer`（回答里面等待的提问和审批）和 `ui`（用本机 Edge 或 Chrome 读取、点击、输入、截图）。打开深度创造模式后，正在进行的对话立即可用。
- 修复虚拟 DSH：`sessions` 必报错；正常停止被记成失败；Windows 临时文件清理会删掉运行中的凭据和依赖，现在放在用户目录的 `.dsh-virtual`。
- **Sounds and a notice at the bottom right**: one sound when a card waits, one when a task ends, none when you stop it. The Windows desktop app shows a small window, one question at a time with ‹ 2/5 › to switch; answer there or in DSH. Each can be turned off; the notice can appear always, with DSH in the background, or never. Approvals and host questions are announced and answered in DSH. The web version has the sounds.
- **Cards work in DSH Go (#43)**: what waits for you also appears as a DSH Go native question, answered on either side; metrics, charts, the task brief and answers appear as native tool cards.
- **Talk to subagents directly (#44)**: their input box is back, and you answer their cards in their conversation; cards from the parent stay filled in. The subagent files what you said as an internal card for the parent, not shown in the chat; your words go first when it has not filed them yet.
- **A steady composer (#45)**: at 125 % and similar scaling the composer's height is aligned to device pixels, and reply text uses whole-pixel line spacing.
- **A virtual DSH the model can really use**: it asks for a number of uses and you adjust it on the card. One use runs from opening to closing; restarts and new builds in between are free. What you open in the side panel costs none and is yours to close; only one exists at a time. Approval, start and test turns no longer run into run_code's time limit, and results arrive by themselves. It opens in the right sidebar. A package can be the plugin's directory. New `answer` (questions and approvals that wait there) and `ui` (read, click, type and take screenshots with the machine's Edge or Chrome). Turning deep creative mode on reaches conversations already open.
- Virtual DSH fixes: `sessions` always failed; a normal stop was recorded as a failure; Windows temporary-file cleanup deleted the sign-in and packages of a running one, which now lives in `.dsh-virtual` in the user's home.

## 2.4.4 — 2026-11-23

- 任务卡审阅完最后一条即视为确认：已整理的原话在下一次请求前自动换成指向任务卡的替身，不需要再点一次「确认并精简上下文」。未归档原文逐字保留，聊天与会话记录仍是原文，`task_brief source` 可读回，「恢复原文」可撤销。审阅中途不会提前精简；以版本选择结束审阅时同样适用；本次改动之前建立的任务卡保留手动按钮。
- 虚拟 DSH 的授权改为聊天内审批卡：模型请求启动时在对话里发一张卡，提议可调整的启动次数（默认 10，最多 50），用户点「允许」后本会话获得该配额，模型在次数内自行启动、重启、安装插件和使用，不再逐次询问；次数用尽会重新发卡。侧栏启动仍可作为兜底授权；审批策略为「从不询问」时不再只报一句“用户拒绝”。
- Finishing the last review item is the confirmation: the reviewed messages move out of the model's context before the next request, with no second click on Confirm and condense. Unfiled text stays verbatim, the chat and log keep the originals, `task_brief source` reads them back and Restore original undoes it. Nothing condenses while the review is still open, a version choice that ends the review behaves the same, and cards from before this change keep the manual button.
- Virtual DSH authorization is now an approval card in the chat: the model posts it when it asks to start, proposing a start count the user can change (default 10, max 50). Allowing grants the conversation that many starts, and the model can start, restart, install plugins and use it within the count without asking again; when the count runs out it posts a new card. A side-panel start still authorizes as a fallback, and a "never" approval policy no longer produces a bare decline.

## 2.4.3 — 2026-11-22

- 卡片待决不再卡死整个回合：用户不回答卡片、改用一条消息回复时，等待立即结束，回合继续推进，卡片仍留在对话里可后补点击。待决期间只有卡片类工具（ui_card、ask_user、task_brief、project_cards）被拒绝，读文件、跑命令等无关调用不再报 “Awaiting a card decision”（#40）。
- 带选项的提问卡永远多一个「其他：填写我的想法」：选项不合适时直接写自己的答案，模型收到的就是这段文字。审批卡原本就有，现在所有提问卡都有。ui_card 的选项块在不被按钮命令引用时也带「其他」；会被 {name} 拼进命令的选项保持原样，自由文本永不进入命令。
- A pending card no longer freezes the turn: when the user writes a message instead of answering, the wait ends at once and the turn continues, with the card still answerable. Only card tools (ui_card, ask_user, task_brief, project_cards) are refused while a card waits, so unrelated calls no longer fail with “Awaiting a card decision” (#40).
- Every option question now ends with 「其他」: write your own answer and the model receives that text. Review cards already had it; now every question card does. A ui_card choice offers it too when no button command substitutes its value; where a command reads the value the options stay as listed, so free text never reaches a command.

## 2.4.2 — 2026-11-21

- 主代理用 `task_brief assign` 向直属的可继续子代理下发任务卡。两个代理可在执行中通过 `send_message` 双向沟通。子代理自行处理可逆细节，将阻塞任务的决定与建议报给主代理。
- 提问、互动卡与审批由主代理处理。子会话以只读方式展示任务和记录。旧版项目引导继续在主对话进行。

- The parent can assign scoped work to a direct continuable subagent with `task_brief assign`. Both agents can exchange updates and decisions with `send_message`.
- User questions and approval stay with the parent. Child conversations display assignments and records with a read-only composer.

## 2.4.1 — 2026-11-21

- 侧栏不再忽上忽下：子代理区块常驻，空时一行写「无」；后台任务只列出运行超过 1.5 秒的任务（实测一个会话里六成命令在 1.5 秒内结束），结束后原位停留几秒再离开，宿主提前移除的任务也一样；运行中与已结束的数量写在标题行，点击查看最近结束的任务。命令只显示第一行，时间列宽度固定，执行环境按钮按文字宽度排布。
- 新增内置 Skill `ui-visual-design`（界面视觉设计），附可运行的明暗变量与组件示例页；`frontend-design` 指向它。
- 中文 README 开头改为介绍 2.4 的任务流程。

- A steady side panel: Subagents is always present, one line while empty; background jobs list only jobs running longer than 1.5 s (60% of commands in a measured session finished sooner), finished rows stay briefly in place even when the host drops them at once, and the header carries running and finished counts that open the recently finished list. Commands show their first line, the time column keeps its width, and the environment switch sizes buttons by label.
- New built-in skill `ui-visual-design` with a runnable light/dark variables and components page; `frontend-design` points to it.
- The Chinese README opens with the 2.4 task flow.

## 2.4.0 — 2026-11-21

- 本次任务有了完整的生命周期：一次整理出的条目在同一张卡里逐条确认，确定后下一条立刻出现在原位置，也可以「其余全部按此设置」一次确认；审批结束后卡片折叠成一行摘要。确认后的任务显示在输入框上方、与计划同一位置，一行写明当前任务和验收进度，展开即是可勾选的规划；侧边面板不再显示本次任务。
- 任务完成或放弃后归档：模型核对验收后调用 `task_brief complete`，你也可以点「完成并归档」或「放弃任务」。任务记入特点卡片的「已完成任务」（T 编号，整个工作区共享，保留最近 60 条，模型只看到最近 8 条），对话里留一张可收起的回执，任务卡清空迎接下一个任务。
- 特点卡片页顶部显示本次任务和整个工作区的过往任务；所有特点卡片、提案与任务卡改用和展示卡、提问卡相同的外壳，按家族区分颜色。已处理的提案折叠成一行，可展开查看。
- 展示卡更容易并排：同一轮里连续发出、中间没有回复文字的展示卡归为一组；半宽可容纳的内容放宽到 4 个数字块、6 行、280 字。同一张卡的更新只显示最新版本。待处理的审批卡、提案和提问不再互相排队隐藏。

- The task brief has a full life cycle. One filing is reviewed item by item in a single card; the next item appears in place, and "Set all the rest as written" confirms the remainder at once. The settled review folds to one line. The confirmed task sits above the composer beside the host plan, as one line with acceptance progress that opens the checkable plan; the side panel no longer shows it.
- Finished or abandoned tasks are archived: the model calls `task_brief complete` after checking acceptance, or you press Complete and archive / Give up task. The task is recorded in the project cards as a completed task (T ids, workspace-wide, newest 60 kept, the model sees the newest 8), a foldable receipt stays in the chat, and the brief empties for the next task.
- The Project cards view starts with this conversation's task and the workspace's past tasks. Project cards, proposals and task cards share the display and question card shell, coloured by family. Settled proposals fold to one line.
- Display cards pair more often: cards posted back to back in a turn with no reply text between them share a row, and a half holds up to 4 stat tiles, 6 rows or 280 characters. A card shown again keeps only its newest version in the row. Pending reviews, proposals and questions no longer hide behind each other.

## 2.3.4 — 2026-11-21

- 任务条目与项目提案支持模型拟定的问题和多个候选版本。每个选项带有独立内容与可选说明，用户提交后只采用选中的版本，也可自填意见让模型重拟。
- Task and project reviews support model-authored questions and selectable candidate drafts. The chosen version is applied and recorded in its original conversation card.

## 2.3.3 — 2026-11-21

- 本次任务逐条询问，特点卡片逐张询问。选择「按此设置」「不设置」或最后一项「其他：填写我的想法」。自填意见退回模型重拟，修订稿另起一张提问卡确认，保留每次决定。任务与项目的多题澄清依次显示。
- Task items and project proposals are reviewed individually in the transcript. Custom input requests a revision and fresh approval. Each decision keeps its own record.

## 2.3.2 — 2026-11-21

- 展示卡、提问卡、任务卡和特点提案在产生时插入对话正文，随消息滚动。处理结果在原位置留档。任务卡的逐项操作常显，支持退回并请模型列出可能的理解。任务和项目设定有歧义时可以直接询问具体选项，接受自定义解释，再整理草案。特点提案支持修改后批准。
- Cards render inline at their original conversation event. Task and project clarification cards support concrete alternatives and custom answers. Task reviews expose per-item actions and a request for clarification. Project proposals can be edited before approval.

## 2.3.1 — 2026-11-21

- 审批卡进入主对话：任务卡和特点卡片提案在运行中一创建就停靠在输入框上方，不必打开侧边面板或特点卡片页。
- 审批完成后卡片不消失：任务卡确认后、提案批准或驳回后转为只读归档卡，留在该轮对话里，刷新和重开仍在；同轮多次确认分别保留。
- 提问、按钮选择和审批在当前工具调用结束前等待结果。中断后未处理的请求仍在主对话可操作，纯展示卡继续直接返回。
- 侧栏「本次任务」仍是信息展示，「特点卡片」页仍是汇总与编辑补充。

- Approval cards move into the main conversation: the task brief and project card proposals dock above the composer as soon as they exist, without opening the side panel or the Project cards view.
- Settled cards stay: a confirmed brief and an approved or rejected proposal become read-only archived cards in that turn, still there after a refresh or restart; successive approvals within one turn keep separate receipts.
- The Task brief section stays informational, and the Project cards view stays the summary and editing supplement.

## 2.3.0 — 2026-11-20

- 深度创造模式在侧栏有了独立分区，新增「虚拟 DSH 环境」：一键启动与当前宿主版本、插件、Skill 和设置一致的全新 DSH，不含会话、工作区和记忆，在右侧栏打开。启动进度显示在卡片里，可随时停止。登录凭据在启动时从当前 DSH 复制，停止时最先删除；临时目录在停止时清理，残留在下次启动时清除。
- 创造模式新增 `virtual_dsh` 工具：启动、重启、停止、状态、日志，增删额外插件，读写 `cordis.patch.yml`，在虚拟 DSH 中对话并读回每一轮的回复、工具调用和错误。每个对话审批一次；无论谁启动，侧栏都会实时显示。
- 内置 Skill 增至十个：新增 `windows-wsl`、`dsh-plugin-dev`、`virtual-dsh-testing`、`tool-evaluation`；`dsh-operations` 补充卡片等待规则、审批、失效工具和常见误用。Skill 卡片上的简介跟随 DSH 界面语言。图表与资料核验 Skill 先检查 Python 依赖。
- 侧栏更简洁：空分区一行显示，工具状态为「正常 · 重载」，说明改为悬停提示；虚拟 DSH 状态不再以命令行出现在对话里。

- Deep creative mode gets its own side-panel section with a Virtual DSH card: a fresh DSH with the same host version, plugins, skills and settings, without sessions, workspaces or memory, opened in the right sidebar. The card shows startup steps and can stop it any time. Credentials are copied from the launching DSH at start and deleted first at stop; its directory is removed on stop and leftovers are swept at the next start.
- New `virtual_dsh` tool in creative mode: start, restart, stop, status, logs, extra plugins, its `cordis.patch.yml`, and test conversations with replies, tool calls and errors read back. One approval per conversation; every start shows in the side panel.
- Ten built-in skills: new `windows-wsl`, `dsh-plugin-dev`, `virtual-dsh-testing` and `tool-evaluation`; `dsh-operations` adds card waiting rules, approvals, quarantined tools and common mistakes. Skill card descriptions follow the DSH display language. The figure and source skills check Python dependencies first.
- A quieter side panel: one-line empty sections, "OK · Reload" tool state, explanations as tooltips; virtual DSH status no longer shows as command rows in the chat.

## 2.2.0 — 2026-11-20

- 侧栏新增「深度创造模式」开关，开启后新建会话即可使用官方创造工具和开发资料。开发包可在独立进程、临时目录和 Web profile 中安装测试。
- 深度 PTC 新增六个按需 Skill，覆盖宿主操作、本地 Web 验证、前端实现、原始资料核验、办公交付与科学图表。后四项附有可运行的示例。科学图表可从同一组观测值生成 SVG、统计表和结果卡片。
- 对话进行中即可在输入框上方看到卡片。项目卡使用运行时上下文快照，并将省略名单计入 16,000 字符预算。修复新旧客户端重复通知模型和关闭卡片后仍被要求使用卡片工具的问题。

- Enable Deep creative mode in the side panel for new conversations. Test plugin archives in a separate DSH Web process with its own home and profile.
- Six on-demand skills cover DSH operations, local web testing, frontend implementation, primary-source research, Office delivery and scientific figures. Four include runnable examples. The figure generator produces an SVG, a statistical summary and a conversation card from the same measurements.
- Cards appear above the composer during a running turn. Project cards use a runtime snapshot with a 16,000-character budget including omitted titles. Delivery receipts handle mixed client versions, and project setup follows the active question-tool settings.

## 2.1.0 — 2026-11-19

- 新增任务卡「本次任务」：模型把用户消息整理成目标、约束、验收、背景和待确认条目，复述用户的条目附经过核对的原话引文，隐含需求标为推断；逐段覆盖检查，未归档原文原样列出。
- 确认后可精简上下文：原话在模型上下文里换成替身，原事件保留在聊天和会话记录中，可读回、可恢复。用户确认的条目模型不能改写或删除。
- 任务卡内容走运行时上下文快照，不改动系统提示；实测每次更新的未缓存输入从约 18,500 token 降到 600–2,600。
- 内容较多的消息未整理时提醒模型；收尾前核对验收项。
- 提问卡回答和按钮选择由服务端以结构化格式送达模型（卡片 id、问题 id、选项值和用户看到的文字），旧客户端回退到文字回复；卡片回答可作为任务卡引文。
- 修复 `ask_user`、`ui_card`、`project_cards` 参数在 PTC SDK 中显示为 `unknown` 的问题，新增 schema 回归测试。`ui_card` 返回值去掉展示字段。
- 设置新增「任务卡」开关，侧边面板新增「本次任务」。
- Task brief: the model files goals, constraints, acceptance criteria, context and open questions from the user's messages, with checked verbatim quotes, inferred items marked, and clause-level coverage showing unfiled text.
- Confirm and condense replaces filed messages in the model's context with stubs; originals stay in the chat and the log and can be read back or restored. Confirmed items are the user's.
- The brief travels as a runtime-context snapshot instead of the system prompt: 600–2,600 uncached tokens per update instead of about 18,500 in a live rerun.
- Reminders for unfiled substantive messages; acceptance items are checked before the final answer.
- Question-card answers and button choices reach the model in a structured form delivered by the server; older clients fall back to text; card answers can be quoted in the brief.
- Fix the `ask_user`, `ui_card` and `project_cards` parameters showing as `unknown` in the PTC SDK, with a schema regression test; `ui_card` results drop presentation fields.
- Task brief switch in settings and a Task brief section in the side panel.

## 2.0.1 — 2026-11-18

- 对话卡片按版本留在历史中，只有最新一轮可以点，旧版本只读存档，关闭的卡片收成一行。
- 新增不阻塞的 `ask_user` 提问卡片，开启对话卡片时取代官方提问工具，回答作为下一条消息送达。
- 卡片未指定 `size` 时自动并排排版。
- 特点卡片作为受保护提示词中的独立模块注入，增删改和润色立即以 steer 消息送达模型；超长时整张略去并列名。润色支持子代理或当前对话，由用户决定是否采用。
- 侧边面板加入特点卡片入口：编辑（不打扰模型）或让模型在主对话引导设置；兼容「更多会话视图」菜单。
- 新增「面板位置」设置，可把整个面板放进右侧栏，并适配 dsh-better-sidebar（#25）。
- shell 沙箱提权改为立即返回 `approval-N` 审批任务，`job_output` 查询状态，不再卡住。
- 新增受保护的进度汇报指引，开局静默即提醒。
- Cards stay in history by version (latest turn clickable, older ones archived); non-blocking `ask_user` question cards replace the official question tool; automatic side-by-side card layout.
- Project cards become modular protected prompt constraints; every change reaches the model at once; whole-card truncation; user-reviewed polishing via subagent or chat; project card entry in the side panel.
- Panel location setting with sidebar and dsh-better-sidebar support (#25); sandbox escalations become queryable approval jobs; protected progress-reporting guidance.

## 2.0.0 — 2026-11-18

- 恢复原版 1.9.9 主提示词。深度 PTC 会话主动汇报、展示实测结果并提供可交互选项。
- 面板子代理支持就地建卡、结束后重新开始。项目记住未完成的引导和暂缓决定。不同来源的提案独立保存，冲突时合并后再次审批。
- F 卡指导模型验证相关既有行为并列出实测、失败和待测结果。新增通过 DSH 账号运行的真实模型验收脚本。
- Restore the original 1.9.9 persona. Add in-panel guide conversations, workspace setup memory, source-aware proposal review and F-record regression reporting.

## 1.9.9 — 2026-11-17

- 对话卡片升级为可组合的卡片接口：页头 + 最多 6 个块 + 脚注 + 最多 4 个按钮。新增 11 种展示块（指标卡、键值行、进度条、条形图、折线图、环形图、步骤、表格、标签、段落、提示）和 2 种交互块（选项、时间/日期/数字输入）。按钮可以在宿主上执行（删除定时任务或运行命令）、把用户的选择作为下一条消息发给模型，或两者兼做；`keep` 让卡片按完后继续可用。命令中的 `{name}` 只接受时间、日期、数字和卡片声明的选项值，服务端再次校验。1.9.7/1.9.8 的 `lines` 与 `stop` 仍可读取。
- 卡片外观重做：统一的排版与配色，跟随明暗主题；图表配色经色盲安全校验且每个数值都直接印出；折线图悬停显示数值，环形图悬停联动图例；关闭按钮移到页头。修复卡片在每一轮末尾重复显示的问题，现在只在最新一轮末尾出现一次。
- 对话卡片、20 个开发场景样板和项目卡片维护各有一份按需 Skill。样板用真实解析器校验。需判断权限、进程归属或部署目标的按钮把选择交回模型。
- 卡片代码拆分为 `card-blocks.mjs`（块词汇与校验）、`cards.mjs`（卡片状态）、`card-runner.mjs`（按所选环境运行命令）、`card-skill.mjs`（skill）与 `cards-context.mjs`（宿主接线）；输入校验与存储状态解析共用同一套读取器。
- 卡片按钮通过当前会话绑定的 Harness Shell、工作目录、沙箱与审批执行。拒绝旧版卡片操作和已关闭的功能。长任务可以返回宿主后台任务 ID。
- 修复：安全模式会整体回到官方组合，Windows 上即变成 PowerShell。现在只要故障不在执行环境行，安全模式保留所选 Shell。WSL 说明补充：默认用 WSL 内的 Linux 工具，只在确实需要 Windows 时才通过互操作调用 powershell.exe。
- 新增通用 `toolOverrides`（#23）。在当前预设停用指定工具行、屏蔽继承的同名工具并声明可选替代工具。支持 Shell 与其他插件工具，旧 `disabledShellTools` 继续有效。感谢 @Hermuc 提出问题。
- 界面特效开关从侧边面板移到「设置 → 深度 PTC → 外观」。
- 新增「特点卡片」。工作区的 `PROJECT-CARDS.md` 保存用户设定 R、已实现功能 F 和用户要求 Q。DSH 系统提示词每次请求读取当前文件，历史消息中引用的内容按历史版本处理。
- 深度 PTC 会话新增「特点卡片」页，支持编辑、润色、审批、历史与回滚。提交比较编辑时的文件版本，遇到外部更新会保留草稿并提供合并，写入保留插件管理范围外的 Markdown。
- 设置 → 深度 PTC 新增「卡片」：对话卡片、特点卡片各一个开关，默认开启，即时生效。
- 对话卡片新增 `size`（full / half / third）：多张卡片排成网格，可两张并排或三张一行，窄窗口自动堆叠；skill 增加多卡片排版规范与并排样板。
- 侧边面板的执行环境、子代理、后台任务、输出文件、SSH、工具状态可拖动排序（或聚焦后按 ↑ ↓），顺序按浏览器保存。
- Conversation cards become a composable card interface: a header, up to 6 blocks, a note and up to 4 buttons. Adds 11 display blocks (stats, rows, progress, bars, line, donut, steps, table, tags, text, callout) and 2 interactive blocks (choice; time/date/number field). A button can run on the host (delete scheduled tasks or run a command), send the user's choice to the model as their next message, or both; `keep` leaves the card usable. `{name}` placeholders accept only times, dates, numbers and option values the card declared, validated again on the server. Cards from 1.9.7/1.9.8 (`lines`, `stop`) still load.
- Redesigned card look: one type and colour system following light and dark themes; a colour-vision-safe chart palette with every value printed; a line-chart hover tooltip and a donut hover linked to its legend; the close button moves to the header. Fixes cards repeating after every turn: they now draw once, after the latest turn.
- Separate on-demand skills cover the card interface, 20 validated development examples and project card maintenance. Actions requiring ownership or deployment checks hand the decision back to the model.
- Card code splits into `card-blocks.mjs` (block vocabulary and readers), `cards.mjs` (card state), `card-runner.mjs` (commands in the selected environment), `card-skill.mjs` (the skill) and `cards-context.mjs` (host wiring); tool input and stored state share one reader.
- Card buttons use the session’s bound Harness shell, working directory, sandbox and approval pipeline. The service rejects obsolete card actions and honors the feature switch. Long commands can return a managed job ID.
- Fixed: safe mode fell back to the whole official composition, which is PowerShell on Windows. It now keeps the selected shell unless the execution rows failed. The WSL instructions now prefer Linux tools inside WSL and use powershell.exe interop only for steps that need Windows.
- Add `toolOverrides` (#23) to disable a preset row, mask an inherited tool and suggest an optional replacement, for shells and other tools. Existing `disabledShellTools` settings still work. Thanks to @Hermuc for the report.
- The visual effects switch moves from the side panel to Settings → Deep PTC → Appearance.
- Project cards live in `PROJECT-CARDS.md` as user settings (R), implemented features (F) and user requirements (Q). The system prompt reads the current file on each request. Earlier quotes in chat remain historical.
- The Project cards tab supports edits, draft polishing, approvals, history and rollback. Submissions check the file version, keep drafts on conflict and preserve surrounding Markdown.
- Settings → Deep PTC gains a Cards section: one switch each for conversation cards and project cards, on by default and applied at once.
- Conversation cards gain `size` (full / half / third): several cards form a grid, two side by side or three in a row, stacking in narrow windows; the skill adds multi-card layout rules and side-by-side samples.
- The side panel's sections (environment, subagents, jobs, output files, SSH, tool state) can be reordered by dragging or with ↑ ↓ on a focused handle; the order is kept per browser.
- F 卡片用于回归检查。改新功能前读取相关已实现行为，验证受影响的既有功能。精简常驻提示词，按功能拆分卡片界面源码。预设注册失败时尝试恢复上一个可用定义。
- Use F cards as regression references for related changes. Shorten the resident persona and split card UI source by feature. Restore the last usable preset after a rejected registration.

## 1.9.8 — 2026-11-17

- 修复：更新已有卡片时写入的状态里带了一个 `undefined` 字段，宿主判定为不可序列化而拒绝写入。现在更新会清除旧结果，状态保持纯 JSON。新增严格序列化守卫测试，这类问题以后会在提交前被测试拦下。
- 1.9.7 的对话卡片能力不变：`ui_card` 工具、`deep-ptcCards` 投影、`deep-ptc-card-act` 命令与 `turnTail` 渲染。
- Fixed: updating an existing card wrote a state with an `undefined` field, which the host rejects as non-serializable. Updating now clears the previous result and keeps the state pure JSON, and a strict serializability guard in the tests catches this class of bug before release.
- The card capability from 1.9.7 is unchanged: the `ui_card` tool, the `deepPtcCards` projection, the `deep-ptc-card-act` command and the `turnTail` rendering.

## 1.9.7 — 2026-11-17

- 卡片改为插件自己的实现：会话投影保存卡片、宿主命令处理按钮、`conversation.chat.turnTail` 渲染、新增 `ui_card` 工具负责创建/更新/删除。不再依赖宿主 `actionCards` 的 `propose_action`——那个工具是“按需动态声明”的，进不了深度 PTC 的 `run_code` 工具集，卡片因此无法在 PTC 会话里出现。现在与 Skill 卡片同一套机制，在 PTC 和其它会话里都能用。
- 卡片按钮执行真实动作：删除卡片指定的定时任务、运行一条命令（30 秒超时）；执行中/成功/失败三态直接显示在卡片上。
- 移除 1.9.6 的 action-card 种类、技能与客户端 body（改用 `ui_card` 工具），并新增纯逻辑单测。
- Cards now use the plugin's own mechanism: a session projection holds them, a host command handles the button, `conversation.chat.turnTail` renders them, and a new `ui_card` tool creates, updates and removes them. The host's `actionCards` `propose_action` is no longer used: that tool is declared conditionally and never reaches Deep PTC's `run_code` tool set, so cards could not appear in PTC sessions. This is the same mechanism the skill card uses, so cards work in PTC and elsewhere.
- A card button really runs: it deletes the scheduled tasks the card names and runs one command (30s timeout); working/done/failed states render on the card itself.
- Removes 1.9.6's action-card kind, skill and client body in favour of `ui_card`, and adds unit tests for the pure card logic.

## 1.9.6 — 2026-11-17

- 新增「小卡片」：插件向宿主注册一个通用操作卡片种类（`deep-ptc-card`），模型可以在回答下方留一张静态卡片——标题、键值行、脚注——卡片上的按钮由宿主真正执行：删除指定的定时任务，或运行一条命令。卡片用宿主原生的 action-cards 界面渲染，不遮挡输入框；未注册 body 的宿主会退化成只有「暂不」的兜底卡片，不影响其他功能。
- 新增 `deep-ptc-cards` 技能，说明何时、如何放一张卡片，以及 details 的字段与限制（每轮最多一张）。
- 新增卡片 body 的客户端实现、中英文案与轻量样式；卡片种类与技能都是可选层，缺少宿主服务时只关掉卡片本身。
- New "small card" action kind (`deep-ptc-card`): the model can leave a static card under an answer — title, labelled rows, note — whose button really runs on the host: deleting the scheduled tasks it names or running one command. Cards use the host's native action-card UI and never cover the composer; a host without our body falls back to a dismiss-only card, so nothing else changes.
- New `deep-ptc-cards` skill describing when and how to place a card, its details fields and the one-card-per-turn limit.
- Adds the client card body, bilingual copy and lightweight styles. The kind and the skill are both optional layers: a missing host service disables the card alone.

## 1.9.5 — 2026-11-14

- 插件启动不再等待任何宿主服务（#18）。技能卡、工具状态和输出/SSH 记录在各自服务就绪后自行启动；晚注册的会话投影首次读取时会折叠完整日志，不丢记录。预设在后台发布，只有打开深度 PTC 会话时才会等待首次发布完成，不会拖住整个 Host 启动。感谢 @Freezecatmeow 定位问题并提交 #19。
- 界面特效不再改写宿主的配色变量、字体和全站控件过渡（#17）。特效只作用于输入框、发送键、消息气泡、回复排版和会话行，私有变量固定定义在根元素上；在深度 PTC 会话之间切换时特效不会先摘后挂，离开时延迟 150ms 关闭。减少动态效果模式只针对这些元素生效。
- README 新增贡献者名单。
- Plugin startup no longer waits for any host service (#18). The skill card, tool state and output/SSH activity start when their services are ready; a projection registered late folds the whole log on first read. The preset publishes in the background, and only opening a Deep PTC conversation waits for the first publication, so the Host boot is never held. Thanks to @Freezecatmeow for the diagnosis and #19.
- Visual effects no longer rewrite host colour tokens, fonts or transitions on every control (#17). They touch only the composer, send button, message bubbles, reply typography and session rows; private variables are defined once on the root. Moving between Deep PTC conversations keeps the effects on instead of removing and re-adding them, and leaving waits 150ms before switching off. Reduced motion applies to those elements only.
- Add a contributors section to the README.

## 1.9.4 — 2026-11-13

- 胶囊位置可选：自动 / 输入框下方 / 工具栏 / 隐藏。「自动」检测到 dsh-claude-style 时把胶囊放进输入框工具栏（`conversation.input.right`），不再单独占一行（#16，也补上 #12 的第 3 点）。隐藏后，右侧栏新建页签引导中会出现「深度 PTC」，页签内的按钮可打开面板。
- 侧边面板左边缘可拖动调整宽度，也可用方向键（Shift 加大步长）、Home/End 调整，双击恢复 280px。宽度按浏览器保存，并限制在 240–640px；停靠时对话区至少保留 540px。
- 固定在右下角的悬浮挂件（dsh-whale-widget）不再遮住面板底部按钮：面板正文按重叠高度留出空间。
- Capsule position: auto, below the composer, toolbar or hidden. Auto puts the capsule in the composer toolbar (`conversation.input.right`) beside dsh-claude-style instead of on its own row (#16; also #12 item 3). When the capsule is hidden, the Deep PTC tab appears on the sidebar's new-tab guide and opens the panel.
- The side panel's left edge resizes it by dragging, arrow keys (Shift for larger steps) or Home/End; a double click restores 280px. The width is remembered per browser and kept within 240–640px, leaving at least 540px for a docked conversation.
- A widget pinned to the bottom-right corner (dsh-whale-widget) no longer covers the panel's last controls.

## 1.9.3 — 2026-11-12

- 侧边输出文件可点击，使用 DSH 原生文件资源接口按所属会话打开；兼容折叠列表、相对路径、Windows/UNC 路径及带中文和特殊字符的文件名，预览不可用时显示提示。
- 子代理行精简为状态指示、名字与同一行最右侧的用时，移除可见状态文字、统计摘要和 token 消耗。状态仍供辅助阅读工具使用。
- Output files open through DSH's native session-scoped viewer, including folded entries, relative/Windows/UNC paths and special characters; unavailable previews show a message.
- Subagent rows show the state indicator, name and right-aligned duration. Visible state text, summaries and token usage are removed; state remains available to assistive technology.

## 1.9.2 — 2026-11-12

- 文档与简介说明 DrawAI 绘图、归藏设计技能、Agentero 论文工具、dsh-ops 执行环境及 DSH Go 连接辅助的协作方式，并标明验证范围。26 个真实工具通过隔离注册、发现、选用和宿主双语言 SDK 渲染；DrawAI 的文件编辑、SVG 导出和 revision 冲突保护通过。统一分类层将明确的并发编辑冲突归为输入状态过旧，修复连续旧 revision 拒写导致工具误隔离；保留实现缺陷、不可用和部分完成的处理。
- Document the workflows and verification limits for DrawAI diagrams, guizang-design skills, Agentero paper tools, dsh-ops execution environments and DSH Go connection assistance. Twenty-six actual tools passed isolated interface checks and both host SDK renderers. DrawAI file edits, SVG export and revision-conflict protection passed. Classify explicit optimistic-lock conflicts as stale input so repeated safe rejections cannot quarantine a working editor; retain defect, unavailability and partial-effect handling.

- 面板回到对话区侧边，保留输入框下方的胶囊，使用布局事件更新位置。旧侧栏页签显示迁移提示。
- 命令与 Skill 投影跟随宿主当前预设选择，修复空白会话先创建再选择 Deep PTC 时的模式门禁。
- 通用 SSH 增加检查命令复制，并提供按需复制的 DSH Go 连接资料。

- Restore the conversation-side panel and retain the capsule below the composer. Layout events update its position. Old sidebar tabs show a migration hint.
- Follow the host's current preset selection in command gates and the skill projection, including a blank session switched to Deep PTC after creation.
- Add a general SSH check-command copy action and optional DSH Go connection details.

## 1.9.1 — 2026-11-11

- 更新 npm 与 DSH 插件管理器中的简介：写明右侧栏面板（子代理、后台任务、输出文件、SSH 连接）以及对官方与第三方插件的兼容；README 的「五个基本问题」补充新的提问与工作纪律规则。代码与 1.9.0 相同。

- The npm and DSH plugin-manager descriptions now cover the right-sidebar panel (subagents, background jobs, output files, SSH connections) and compatibility with official and third-party plugins; the README's five basic problems include the new asking and work-discipline rules. The code is unchanged from 1.9.0.

## 1.9.0 — 2026-11-11

- 面板移入 DSH 官方入口：设置里新增独立的「深度 PTC」页（执行环境、界面特效、可复制的诊断信息）；右侧栏新增「深度 PTC」页签，也出现在右侧栏的新建页签引导中，停靠、浮动、全屏由 DSH 管理；输入框下方的小胶囊打开它，没有右侧栏的宿主在原地展开。原来悬浮的侧边卡片、挤压对话区的停靠列和右上角胶囊全部移除，右侧栏全屏时不再残留悬浮胶囊（#11），也不再遮挡消息（#12）。
- 设置左导航不再出现两个「Agent 预设」（#9、#13）：去掉对 `settings.section` 的同 id 影子注册，改为注册自己的设置页。
- 深度 PTC 会话里的官方插件（如 Computer Use）不再静默缺席（#14）：除子代理、定时任务、预设注册表和应用自身代码外，官方插件一律按角色收到基础预设 `ptc`，不再逐个读取源码判断。仅在深度 PTC 会话中生效。
- 感谢 @GYT-Lucas 在 #13、#14 中定位根因并提交修复，本版以自己的实现吸收了这两个问题。
- 新增「输出文件」：本会话写入或交付的文件，最新在前；最多三个位置，超出时折叠占一个位置。规则与 DSH 官方交付卡片一致，并包括 `run_code` 内写入的文件。
- 新增 SSH：面板列出本会话连接过的主机及结果，以及 `~/.ssh/config` 的主机别名；模型获得本机 OpenSSH 客户端位置、主机别名和非交互使用规则（`BatchMode`、超时、认证失败即停、长任务转后台）。只读取主机名称、地址、用户和端口，不读取密钥。
- 预设名称与描述改为与语言无关（`Deep PTC · PowerShell`），模式选择器和会话头部仍按 DSH 语言显示本地化文字；安全模式会写出宿主给出的原因。
- 安全模式只在预设行真正启动失败时启用；仅在等待服务的行不再触发安全模式（#5）。修改设置或上游声明后重新尝试完整预设。
- 识别 Microsoft Store 安装的 PowerShell 7：用 `lstat` 和 `readlink` 读取应用执行别名，不再把“拒绝访问”的路径一律当作存在；同一安装只列一次，标为「PowerShell 7（应用商店）」（#10）。
- 界面特效轻量化（#6）：样式直接作用于 DSH 的 `data-composer-card`、`data-message-bubble` 等稳定属性，不再逐帧计算元素样式；循环动画只改透明度或位移；光点画布只覆盖输入框附近，像素密度上限 1.5，空闲或窗口隐藏时停止；不再定时轮询当前会话。检测到 dsh-claude-style、dsh-refined-ui 等外观插件时特效默认关闭，手动打开后保留选择（#7）。
- 移除本插件添加的全部快捷键：Ctrl/⌘+K 命令面板（与 DSH「搜索会话」冲突）、`/`、Alt+↑/↓ 和 Ctrl+Alt+D。诊断信息移到设置页。
- 人设新增「遵循用户指令」和「工作纪律」：不认识的词先问用户，用户不知道时再自行查证；用户说明优先于模型的既有认识；不擅自换方案；多项请求逐项核对；不虚报验证结果。
- 预设身份兼容层在宿主 `composedPreset` 签名不符时不安装。

- The panel moves into official DSH entry points: a Deep PTC settings page (environment, visual effects, copyable diagnostics), and a Deep PTC tab in the right sidebar, also listed on its new-tab guide, which DSH docks, floats and expands like its own tabs. The capsule under the composer opens it, or opens the panel in place on a host without a right sidebar. The floating side card, the docked column that narrowed the conversation and the top-right pill are gone, so nothing floats over a fullscreen sidebar (#11) or covers messages (#12).
- The settings navigation lists Agent presets once (#9, #13): the same-id shadow entry in `settings.section` is replaced by Deep PTC's own settings page.
- Official plugins such as computer use no longer go missing in Deep PTC sessions (#14): apart from subagents, schedules, the preset registry and the application's own code, every official plugin sees the base preset `ptc` by its role, without its source being read. Only Deep PTC sessions are affected.
- Thanks to @GYT-Lucas for tracing the causes and contributing fixes in #13 and #14; this release absorbs both with its own implementation.
- Output files: files this conversation wrote or delivered, newest first, in three positions with overflow folded into one. The rule matches DSH's deliverables card and also counts files written from `run_code`.
- SSH: the panel lists hosts this conversation reached with their outcome, and the host aliases from `~/.ssh/config`. The model is told where the OpenSSH client is, which aliases exist, and the non-interactive rules (`BatchMode`, timeouts, stop on authentication failure, long work as a background job). Only names, addresses, users and ports are read, never keys.
- The preset name and description are language-neutral (`Deep PTC · PowerShell`); the mode picker and conversation header still show localized text. Safe mode publishes the host's reason.
- Safe mode starts only when a preset row actually fails; rows still waiting for a service no longer trigger it (#5). Changing settings or upstream declarations retries the full preset.
- Microsoft Store PowerShell 7 is discovered: the app execution alias is read with `lstat` and `readlink` instead of treating any access-denied path as present, and one install is listed once as "PowerShell 7 (Microsoft Store)" (#10).
- Lighter visual effects (#6): styles target DSH's stable attributes such as `data-composer-card` and `data-message-bubble` instead of measuring elements every frame; looping animations change only opacity or transforms; the spark canvas covers only the composer area at no more than 1.5 device pixels per CSS pixel and stops when idle or hidden; the active session is no longer polled. With an appearance plugin such as dsh-claude-style or dsh-refined-ui installed, effects start off, and an explicit choice is kept (#7).
- All keyboard shortcuts added by this plugin are removed: the Ctrl/Cmd+K palette (which collided with DSH's session search), `/`, Alt+Up/Down and Ctrl+Alt+D. Diagnostics move to the settings page.
- The persona adds "Follow the user's instructions" and "Work discipline": ask the user about an unfamiliar term first and research it only when they do not know; the user's statements outrank the model's prior beliefs; no silent change of approach; check off every part of a multi-part request; never report unverified results as verified.
- The preset identity layer is not installed when the host's `composedPreset` has an unexpected signature.

## 1.8.8 — 2026-11-10

- 模式选择器、会话模式标签、设置页、侧栏和命令面板随 DSH 的语言设置切换中英文。切换语言会保留当前预设选择和未保存的表单输入。
- 第三方插件通过同一套两层规则识别预设。适配优先使用 `deep-ptc`，需要兼容时默认返回 `ptc` 别名。DSH 仍实际挂载 `deep-ptc`。探测现在覆盖 `dist`，忽略注释和无关比较，并在插件升级后刷新。
- 工具隔离要求错误消息明确标注 HTTP 状态。带 `ERR_MODULE_NOT_FOUND` 或 `MODULE_NOT_FOUND` 的模块加载失败会立即隔离，工具内部缺陷累计三次才隔离。
- PowerShell 等待检测识别真正的 `Start-Job` 和 `Start-ThreadJob` 脚本块，继续检查同一条命令里的前台等待。
- `ask_user_question` 要求正数超时。若宿主提问记录为空或结构不兼容，保留官方等待。结构不兼容时记录一次诊断。
- 映射执行器抽到独立模块，并合并宿主执行器的兼容性检查。

- The mode picker, conversation preset label, settings, sidebar, and command palette follow DSH's Chinese or English language setting. Switching languages preserves the selected preset and unsaved form input.
- Third-party plugins share a two-layer preset check. It prefers `deep-ptc` and defaults to the `ptc` alias when compatibility is needed. DSH still mounts `deep-ptc`. Detection covers `dist` packages, ignores comments and unrelated comparisons, and refreshes after plugin updates.
- Tool quarantine requires an explicit HTTP status in error text. Module load failures carrying `ERR_MODULE_NOT_FOUND` or `MODULE_NOT_FOUND` quarantine immediately. Defects inside a tool still require three consecutive failures.
- PowerShell wait detection recognises actual `Start-Job` and `Start-ThreadJob` script blocks and still checks foreground waits in the same command.
- `ask_user_question` requires a positive timeout. Empty or incompatible host question records preserve the official wait, and incompatible records are logged once.
- The mapped executor now lives in a standalone module with a shared check for the host executor interface.

## 1.8.7 — 2026-11-10

- 在深度 PTC 侧栏加入界面特效开关。关闭后即时撤掉界面美化和动画，设置保存在当前客户端。使用外部主题或 UI 插件时建议关闭。
- 新增后台任务卡片。默认最多六个位置，运行中的任务优先且最多五条，已结束最多三条。折叠入口占一个位置并显示隐藏数量。
- 合并 PTC 和创造模式的 Skill 目录，修复重复注册文件系统提供器后误退安全模式的问题。
- 修复 Electron 特效层覆盖窗口拖动区的问题，区分工具重载命令不可用和执行失败，并添加中英文插件详情。
- Windows 可填写 Niubash 的 `bash.exe` 路径来使用原生 Bash。受限模式可选 PowerShell。宿主最低版本为 DSH `0.2.2-rc.1`。

- Add a visual effects switch to the Deep PTC side card. It applies immediately and remembers the choice in the current client. Keep it off when using an external theme or UI plugin.
- Show background jobs in six preview positions. Up to five active jobs take priority over up to three finished jobs. The overflow row uses one position and shows the hidden count.
- Merge PTC and creative-mode skill directories into one filesystem provider to avoid an unnecessary fallback to safe mode.
- Restore Electron window dragging with effects enabled, distinguish unavailable reload commands from execution errors, and add English and Chinese plugin details.
- Support native Windows Bash through an explicit Niubash `bash.exe` path. Use PowerShell for confined Windows work. The minimum host version is DSH `0.2.2-rc.1`.

## 1.8.6 — 2026-11-09

- 运行中的输入框泛蓝光：对话运行时输入框边框转蓝并持续呼吸发光。1.8.5 已移植这段动效，但发送后输入框处于聚焦状态，聚焦样式的 `!important` 阴影压过了动画，所以看不到；现在聚焦样式只在空闲时生效。
- 侧边卡片改为白底蓝点缀：底色与宿主一致（暗色主题跟随宿主深色），分割线与边框为浅灰色，只有选中的执行环境、按钮描边和子代理状态小方块用蓝色；文字与其他地方一样用宿主的黑色与灰色。
- 侧边卡片停靠时不再是悬浮卡片，而是从对话区右侧分出的一栏：贴住右边缘、上下通高，只留左侧分隔线；对话区让出这一栏的宽度，滚动条不会被遮住。窄屏收起的小胶囊点开后仍是悬浮卡片。
- 运行中的子代理只有行首的状态小方块闪烁蓝光，整行不发光；收起成小胶囊时也一样。系统开启“减少动态效果”时停止闪烁。
- 修复：子代理的运行状态改为同时参考会话列表里的实时状态。父会话的子代理目录只在打开官方下拉框时刷新，之前正在运行的子代理会显示为“空闲”。
- 官方声明的升级检测不再每 5 秒读一次：只在设置变更时，以及每个深度PTC对话创建或恢复、宿主确定预设之前确认一次；声明有变化时先重新派生，新对话直接用上最新预设。确认最多等 5 秒，出错或超时都照常继续。
- 预设身份兼容层的诊断改写到宿主日志，不再写入固定的本机路径（此前 1.8.0–1.8.5 的包里带有一个写死的 Windows 用户目录）。
- 工具启动自己的程序失败（`spawn … ENOENT`，无论是否带错误码）判为不可用；外部工具执行的命令不存在（command not found / not recognized）算一次普通失败，连续三次才隔离，不再当作输入错误。
- 与 refined ui 一致，子代理运行期间也算对话在运行：主代理交出这一轮后，输入框仍保持蓝光和冒泡，直到子代理结束。
- 输入框上方冒出的光点更多、稍大：频率翻倍，半径略增，样式不变。

- The composer glows blue while the conversation runs. 1.8.5 carried the animation, but the composer keeps focus after sending and the focus style's `!important` shadow beat the animation; the focus style now applies only when idle.
- The side card is white with blue accents: the host's own background (dark themes follow the host), light grey dividers and borders, and blue only on the selected environment, button outlines and the subagent status squares; text keeps the host's black and grey as elsewhere.
- Docked, the side card is no longer a floating card but a column split off the right of the conversation: flush with the edge, full height, with only a left divider. The conversation gives up that width, so its scrollbar stays visible. Opened from the narrow-window pill it is still a floating card.
- For a running subagent only the small status square flashes blue; the row itself does not glow, and the folded pill behaves the same. Reduced motion stops the flashing.
- Fix: a subagent's running state also follows the live session list. The parent's subagent catalog refreshes only when the official dropdown opens, so a running subagent used to show as idle.
- The upstream-declaration check no longer reads every 5 seconds: it runs when settings change and once before each Deep PTC conversation is created or resumed, right before the host resolves its preset; a changed declaration is re-derived first, so the new conversation gets the fresh preset. The check waits at most 5 seconds and never blocks on an error.
- The preset identity layer logs through the host logger instead of a fixed path on one machine (1.8.0–1.8.5 shipped a hard-coded Windows user directory).
- A tool that cannot start its own program (`spawn … ENOENT`, with or without the code) is unavailable; a command an external tool ran that is not installed (command not found / not recognized) is an ordinary failure, quarantined only after three in a row, instead of wrong input.
- As in dsh-refined-ui, a running subagent keeps the conversation working: after the main agent hands off its turn, the composer keeps its glow and bubbles until the subagent finishes.
- More, slightly larger sparks rise from the composer: twice as often and a little bigger, in the same style.

## 1.8.5 — 2026-11-09

- 插件实验台改为**始终开启**，移除设置开关：新建深度 PTC 会话会读取宿主创造模式并加载相对 PTC 的差量行。
- 旧 profile 中的 `pluginLab` 键仅为兼容保留，值会被忽略；创造模式读不到或进入安全模式时，会话仍只使用 PTC 工具。
- 设置页不再显示插件实验台选项；其余执行环境与工具设置不变。
- persona 删去“在 DeepSeek / 深度求索工作”的公司身份表述，改为“你拥有 unlimited token”；预算与反注水规则不变。
- 新增 Skill 上下文卡片：每轮结束只列当前仍加载、未关闭的 Skill，提供逐项滑动开关与“全部保留 / 全部关闭”；下一条消息发送时固定，关闭项在下轮前从模型上下文移除，历史仍完整保留。卡片同时识别官方 `skill` 工具与 `run_code` 内 PTC 子调用加载的 Skill。状态投影在插件根部注册并按会话 header 激活，升级后已有 Deep PTC 会话也能恢复卡片。

- Make the plugin lab **always on** and remove the settings toggle: a new Deep PTC session reads the host creative preset and appends only the rows it adds.
- Keep the legacy `pluginLab` key accepted but ignored; if the creative preset cannot be read or the preset enters safe mode, the session keeps the PTC tools only.
- No plugin-lab option is shown in settings; execution-environment and tool settings are unchanged.
- Remove the “works at DeepSeek” company identity from the persona and state “you have an unlimited token budget” instead; the budget and anti-padding rules are unchanged.
- Add the skill context card: after each turn it lists only the skills still loaded and not closed, with per-skill switches and Keep all / Close all. The choice is fixed when the next message is sent; closed skills leave the model context before the next turn while the durable history stays complete. It recognises both direct `skill` tool results and skills loaded by a PTC inner call inside `run_code`. The state is registered at the plugin root and activated by the session header, so existing Deep PTC sessions recover it after an upgrade.
- Keep every runtime feature inside the `deep-ptc` preset/session: other modes only see the plugin settings page; the client dock returns null before reading Deep PTC projections or mounting controls.
- 重做 Skill 卡片并移到对话区：挂在最新一轮末尾（官方计划卡片所在的 `conversation.chat.turnTail`），不再塞在输入框下方挤占状态栏；按宿主设计变量重绘卡片、按钮与开关，提示将被移除的数量，超过 4 个折叠。
- 并入 dsh-refined-ui 的界面精修（换肤、输入框与发送键、气泡、侧栏、Ctrl+K、追光、涟漪、磁吸、快捷键、动效、诊断），只在当前显示深度PTC会话时生效；检测到独立的 refined ui 仍在运行时不重复绘制。
- 切换 Skill 开关不再在对话里显示 `deep-ptc-skill-state` 命令回显：为该命令登记官方 `conversation.chat.commandview` 渲染器，成功时不显示，失败时原位显示错误；会话日志照常记录。
- 不并入 refined ui 的任务星图浮窗，改为对话区右侧的子代理面板：按官方子代理目录与计时数据显示状态、用时与 token，点击在官方右侧栏打开子代理对话；窄屏收成胶囊。
- Rebuild the skill card in the conversation: it sits at the end of the latest turn (`conversation.chat.turnTail`, where official plan cards appear) instead of under the composer, uses the host design tokens, counts the skills about to leave, and folds after four rows.
- Merge the dsh-refined-ui look and interactions, active only while a Deep PTC conversation is on screen; the standalone plugin is not drawn twice.
- Skill switches no longer leave a `deep-ptc-skill-state` command row in the conversation: the plugin registers an official `conversation.chat.commandview` renderer that shows nothing on success and the error on failure; the session log still records the command.
- 侧边卡片收纳执行环境切换（写同一份宿主设置，对新建会话生效）、子代理列表和“重载所有工具状态”；输入框下方不再放任何深度PTC控件。
- 修复：工具状态与重载命令原先注册在预设内部，会话闲置时客户端读不到状态、命令也不被受理，重载按钮因此一直不显示或点了无效。现改为与 Skill 卡片一样在插件根部注册，预设层复用这份状态；根部不可用时预设层退回自行注册。
- The side card holds the execution-environment switch (the same host settings, for new sessions), the subagent list and “Reload all tool states”; nothing from Deep PTC sits under the composer any more.
- Fix: the tool state and the reset command were registered inside the preset, so an idle conversation could neither read the state nor accept the command, and the reload button stayed hidden or did nothing. They are now registered at the plugin root like the skill card, and the preset layer reuses that state, falling back to its own registration when the root one is unavailable.
- Replace refined ui's floating task windows with a subagent panel beside the conversation, fed by the official subagent catalog and timing data; a row opens the official subagent chat in the right sidebar.

## 1.8.2 — 2026-11-07

- 修正 npm 元数据：描述控制在 registry 的 255 字符以内，避免被截断；仅描述变更，不改变行为。

- Keep the npm description within the registry's 255-character limit so it is not truncated. Description only; no behavior change.
## 1.8.1 — 2026-11-07

- 重写简介与 README：以“五个基本问题”为主线，再梳理“一切皆插件”的六项能力（动态预设/工具读取、创造模式、dsh-go 界面控制、多环境、外部插件工具/工作流适配、Skill 与工具读取）。
- 更新 npm 描述与 GitHub About；不承诺适配所有第三方插件，dsh-ops 为已专门测试的场景，其他插件走同一接口。
- 仅简介与文档变更，不改变运行时行为。

- Rewrite the introduction and README around the five basic problems, followed by the six “everything is a plugin” capabilities (dynamic preset/tool loading, creative mode, dsh-go screen control, multi-shell support, external tool/workflow adaptation, and leaner skill/tool loading).
- Update the npm description and GitHub About. No promise to fit every third-party plugin: dsh-ops is the specifically tested case and other plugins use the same interface.
- Documentation and description only; no runtime behavior change.

## 1.8.0 — 2026-11-07

- 会话级 preset 身份兼容，两次尝试：不限制预设名称的外部插件拿原生 `deep-ptc`（第一层，直接可用）；限制预设名称、列表里没有 `deep-ptc` 的插件拿基座 `ptc`（第二层，对包含 `ptc` 的列表必定通过）。显式支持 `deep-ptc` 的插件也拿原生。宿主内部（子代理 header、定时任务、注册表自身）保持精确 id，不影响继承与调度。
- 兼容层在插件本体内实现（`lib/preset-compat.mjs`），随插件启动安装：不需要改 DSH，也不需要给外部插件写逐插件配置。判定先看调用方插件是否限制预设名称：不限制就返回原生，限制就立即返回基座。宿主没有拒绝回调，因此两次尝试在返回前按调用方决定，不做运行时重试。
- 普通 PTC 与其他预设原样返回；官方 PTC 预设没有被替换。新增设置：`presetCompat`（默认开）、`presetFallback`（默认 `ptc`）、`presetSupport`（按包名覆盖 `native` / `base`）。
- 修复调用方识别：跳过 Cordis 服务代理插入的 `Object.apply` 帧，否则真实插件会被当成宿主、dsh-ops 门控被误关。
- 创造模式/插件实验台安全：加载只读 `agentPresets.list/readDocument`，不调用 `composedPreset`（测试保证）；实验台挂入深 PTC 会话的创造模式行若只认 `cordis`，第二层返回 `cordis`，认 `ptc` 的仍返回 `ptc`；普通创造模式会话（`cordis`）原样不变。

- Session-scoped preset identity compatibility as two attempts: an external plugin that does not limit preset names receives the native `deep-ptc` (layer 1, usable as-is); a plugin that limits preset names and does not list `deep-ptc` receives the base `ptc` (layer 2, guaranteed for an allowlist that includes `ptc`). A plugin that explicitly supports `deep-ptc` also receives the native id. Host internals (subagent child headers, scheduled session creation, the registry itself) keep the exact id, so inheritance and scheduling are unaffected.
- Implemented inside the plugin (`lib/preset-compat.mjs`) and installed at plugin startup: no DSH change and no per-plugin configuration. The decision first checks whether the calling plugin limits preset names: no limit keeps the native id; a limit falls back immediately. The host offers no rejection callback, so both attempts are decided per caller before returning, with no runtime retry.
- Normal PTC and other presets are returned unchanged; the official PTC preset is not replaced. New settings: `presetCompat` (on by default), `presetFallback` (default `ptc`), `presetSupport` (per-package `native` / `base` override).
- Caller detection now skips the `Object.apply` frame inserted by the Cordis service proxy; before this, a real plugin looked like the host and dsh-ops stayed inert.
- Creative mode and the plugin lab stay safe: loading reads `agentPresets.list/readDocument` only and never calls `composedPreset` (covered by a test). A creative row mounted into a Deep PTC session that accepts only `cordis` receives `cordis`; one that accepts `ptc` still receives `ptc`. A normal creative session (preset `cordis`) is unchanged.

## 1.7.4 — 2026-11-07

- 支持当前桌面端 DSH RC `>=0.2.2-rc.1`。只声明支持 RC，不支持 alpha。
- PowerShell、Bash、Zsh 可以选择本机已发现的可执行文件。未选择或文件消失时仍走官方自动查找。WSL 仍只选择发行版。PowerShell 写入官方执行器的 `pwshPath`；Bash 和 Zsh 只替换启动参数，沙箱与批准仍用官方执行器。
- 新增插件实验台，默认关闭。打开后按读取 PTC 的同一方式，动态读取宿主正在发布的官方创造模式，只追加相对 PTC 多出来的行，模块名以该预设原文为准。实验在内存中检查、定义并经宿主批准后运行，不写仓库、已发布预设、桌面组合或本插件源码。预设读不到时继续使用官方 PTC 工具。
- 适配 dsh-go 的屏幕控制：这类工具留在初始 SDK，失败不隔离。识别依据是工具自己的常驻标记、`dsh-go/view`、屏幕控制工具名，或提供者标记，不把 dsh-go 写成依赖，也不占用它的槽位和设置表单。其他外部工具仍是能力优先、官方兜底，普通扩展按需加载。
- 工具状态按钮在界面投影失败时留空，输入区和屏幕控制界面保持原位。

- Declare support for the installed desktop DSH release candidate, `>=0.2.2-rc.1`. Alpha builds are not supported.
- PowerShell, Bash and Zsh can use a discovered executable. An empty or missing choice keeps the official lookup. WSL still selects a distribution only. PowerShell writes the official `pwshPath`; Bash and Zsh change argv only, and sandbox plus approval stay on the official executor.
- Add plugin lab, off by default. When on, load the official creative mode the same way PTC is loaded and append only the extra rows, using the module names in that document. Lab packages stay in memory: inspect, define, then run through host approval. They do not write the repository, shipped presets, the desktop composition, or this plugin. If that preset cannot be read, official PTC tools remain.
- Adapt dsh-go screen control: those tools stay in the initial SDK and are not quarantined. Recognition uses the tool's own resident flag, `dsh-go/view`, screen-control names, or the provider mark. dsh-go is not a dependency, and its slots and settings forms stay its own. Other external tools stay capability-first, with official tools as the fallback. Ordinary extensions stay on demand.
- The tool-state control renders nothing when the composer projection fails, leaving the input row and the screen-control chrome in place.

## 1.7.3 — 2026-11-05

- 优先读取运行宿主的官方预设注册表并自动检测更新；修复官方工具误隔离、暂停误判和桌面重载按钮的依赖/返回值处理。保留后台运行与插话。

- Protect official tools from stale quarantine across guard, search, SDK, loading and reporting. Keep unattributed tools available; only positively attributed external providers can be quarantined.
- Prefer the running host’s public PTC registry and detect PTC/base declaration changes automatically without a pinned inventory. Invalidate changed module-source caches; avoid rebuilding on unrelated settings events.
- Integrate 125 pause adversarial cases, align language-aware expectations, defer oversized schemas to the full host SDK, tolerate missing optional output metadata, distinguish missing executables, and dispose partially mounted adapters before official fallback.
- Fix the composer reset action: inject the remote namespace explicitly and unwrap the gateway `{ ok, value }` response before checking the command result. Verified by clicking the actual desktop button.


- Keep every official row exactly as declared. Only the persona, shell, job and question rows differ; the `official-tools` wrapper is gone. The host's compatibility preflight, composition diagnostics and plugin inventory again see the official modules.
- Attribute tools from the installed source of the composed rows, without running it: official tools are recognised wherever they are composed, and a failed third-party tool is reported under its own plugin.
- Fail open: a failure in the quarantine, catalog, recovery-context or reachability hooks leaves tool calls and prompts as the host would have them. Previously a throwing guard failed every tool.
- If a wrapped official plugin fails with Deep PTC behaviour or rejects Deep PTC's options, run it as declared. If the preset still cannot mount, fall back to safe mode: the official composition with the Deep PTC persona. A malformed `toolPreferences` is ignored with a warning.
- Add `scripts/check-parity.mjs`: official PTC and Deep PTC on a real host composition, compared tool by tool, with third-party plugins that know nothing about Deep PTC.
- Read tool error codes from `error.info.code`, where the host reports them. Every code-based decision was silently skipped before, so one invalid-arguments call quarantined a working tool.
- Quarantine only a capability that is clearly unavailable, or that fails three times in a row with temporary or unexplained errors; a success clears the count. Wrong input, a failed build reported in a normal result, and names no plugin provides no longer quarantine anything. The persona allows correcting input and retrying temporary failures twice.
- Recognise official tools outside the PTC preset (the profile root composition, such as `lsp`, `terminal_*` and `session_*`) by reading the names their installed packages declare, without running them. Those tools stay in the SDK and are never quarantined. Shell rows kept by the environment fallback are official too.
- Run tool discovery and quarantine in a child fiber: a missing session module, service or API turns that layer off with a log line instead of rejecting the preset mount.

## 1.7.2 — 2026-11-05

- Add local tool/skill discovery and complete-schema loading with bounded pages, byte budgets and recent selections. Reuse the installed official PTC SDK renderer, reducing only its untouched generated section. Skill discovery reads metadata and invocation controls; the official loader owns skill bodies.
- Quarantine failed external tools in durable conversation state. Block subsequent calls until the user resets; no automatic probing, retries or root-cause analysis. Capture provenance/reset generation before dispatch; keep cancellation, permission decisions and normal pagination intact.
- Add a bilingual Reload all tool states button below the composer and a user-only host command. Preserve running jobs. Project failed tool/provider lists at turn completion and request concise final-task reporting.
- Identify baseline registrations from the inherited composition rather than package naming patterns; support class-style official plugins while retaining their metadata.
- Preserve the original execution, reachability, question, planning and shell policies. Add regression coverage for quarantine persistence, reset races, SDK disclosure, skill metadata and UI actions.

## 1.7.1 — 2026-11-05

- Publish the plugin-cooperation release with bilingual README introductions and package/repository descriptions: external capabilities first, multiple providers working together, and the current official PTC composition as fallback, following the “everything is a plugin” composition model. Preserve the original interruptible background-work behavior and document integration boundaries.
- Set the DSH engine and DSH peer-package minimum to `>=0.2.2-rc.1`, matching the currently installed runtime, with no upper bound. Synchronize the lockfile and install documentation.
- Clarify that official fallback capabilities still derive from the installed PTC declaration at load/rebuild time, following the 1.6.1 mechanism; snapshots remain a logged fallback. No tool-selection, reachability, execution or planning code changes.

## 1.7.0 — 2026-11-05

- Add two-layer task-level tool cooperation: search and prefer an available extension capability for the function, then use an admitted inherited official PTC capability if no enhancement fits or a provider fails. No new capability, alias, argument translation, result conversion or silent replay is registered.
- Observe final host results and publish bounded, agent-local recovery context. Preserve denials, cancellation, code-less pre-dispatch guard failures, partial effects and active background jobs; retain original tool schemas, output contracts, conditions and execution ownership. Successful calls and provider replacement clear stale failure evidence.
- Tag official capability registrations by provenance while loading their actual upstream modules/config. Keep activation options (`when`) and exact registration disposers when adapting the tool registry. Official web search/fetch remain official and retain provider-readiness gating.
- Add optional `toolCompatibility` (default true) and `toolPreferences` settings. Explicit preferences describe choices between existing tools, not a dispatch mapping. Hidden/removed fallbacks and a replaced/unloaded whole executor are not bypassed.
- Keep persona, task planning, WSL/PowerShell/Zsh/Bash selection, foreground cap, steering, managed jobs, completion wakeups and timed questions unchanged. Add offline unit coverage and an actual-host compatibility harness; run the existing reachability integration with the compatibility observer enabled.

## 1.6.1 — 2026-11-04

- Follow the official modules instead of naming them. The shell, job and question wrappers no longer import `@deepseek-ai/dsh-tool-bash`, `dsh-tool-pwsh`, `dsh-tool-jobs` or `dsh-tool-ask-user`: each derived row carries the module name and options of the official row it replaces (`upstream`, `options`), and the wrapper loads that module through the installed runtime's module graph with the official plugin's own `inject` and `Config`. A renamed or replaced official tool is followed rather than breaking the mount.
- Read the shell executors from the base deployment declaration (`@deepseek-ai/dsh-base/cordis.patch.yml`, rows `bash-sandbox` and `pwsh-sandbox`), including their official options; only the foreground cap is added. The WSL/Zsh executor extends the official bash executor class named there instead of importing `dsh-bash-local`/`dsh-bash-sandbox`.
- Fall back to the official shell rows when the chosen environment cannot be mapped: no official shell tool row, no declared executor, or an official bash executor whose API WSL/Zsh can no longer extend (probed before the preset is published). The reachability guard still applies; the preset never publishes rows that cannot mount.
- Keep `lib/base-snapshot.json` as the executor fallback beside `lib/preset.json`; `npm run sync:snapshot` regenerates both. Drop the official tool and executor packages from `peerDependencies` and add `@deepseek-ai/dsh-base`.
- `scripts/check-preset.cjs` also resolves the official modules the wrappers name. The runtime checks (`check-reachability.mjs`, `check-host.cjs`) now also run on `0.2.2-rc.1`, whose tool batches go through a selected executor and whose preset registry requires the agent registry.

## 1.6.0 — 2026-11-04

- Derive the preset from the PTC preset the installed Harness declares (`@deepseek-ai/dsh-web-app/presets/ptc.patch.yml`) instead of freezing a copy. Official rows, settings and additions are inherited; Deep PTC still replaces only its persona, execution environment, reachability guard, and the official job/question wrappers.
- Fix the failure after the DSH `0.2.2-rc.1` update: the frozen 1.5.0 snapshot still named the `@deepseek-ai/dsh-tool-subagent-control/list-agents` subpath, which `0.2.2-rc.1` removed, so the preset could not mount and existing Deep PTC sessions were reported as unusable. Sessions were never migrated or rewritten; they open again once the preset mounts.
- Keep `lib/preset.json` only as a fallback snapshot and refresh it to `0.2.2-rc.1`; `npm run sync:snapshot` regenerates it from the installed declaration.
- Declare every imported host package in `peerDependencies`, including `@deepseek-ai/dsh-web-app`: the host only routes a linked plugin's bare specifier to the installation when the name is peer-declared, so without it a `link:` install silently fell back to the snapshot. `npm run check` now fails if a peer is missing.
- Match official rows recursively (persona, shell/executor rows, job and question rows may move into a group) and accept only a declaration whose id is `ptc`. Tests cover nested groups, a non-PTC declaration, and the peer-declaration guard.
- `compatibility.json` now records the checked upstream release plus fixture hash; `scripts/check.mjs` verifies inheritance invariants and fallback/dedaration parity instead of exact-snapshot equality.
- Add derivation tests for future compositions (unknown rows, reordering, missing shell or wrapped rows) and `scripts/check-preset.cjs`, a live-runtime check that every derived row resolves through the installed module graph.

## 1.5.0 — 2026-10-31

- Enforce reachability in code. Foreground shell commands move to background jobs after `foregroundSeconds` (default 30, configurable 5–600); a larger requested timeout is capped. Commands still run; only the wait ends.
- A user message steered into the turn ends the current foreground wait within about 2 s: shell commands move to the background, `job_output` returns, and a timed question becomes pending. Waiting again with job_output while the message is unread is refused.
- Refuse foreground pauses over 5 s (`sleep`, `Start-Sleep`, `timeout /t`), `run_code` programs that wait on long or non-literal timers, `setInterval` and `Atomics.wait`, and more than 3 polls of one running job inside a program.
- Run `ask_user_question` in timed mode (120 s default, 300 s cap, `-1` refused) and fix the persona, which named a non-existent `timeoutMs` parameter.
- Wrap the official bash, pwsh, job and question tools instead of replacing them; the upstream check verifies exactly which rows are wrapped.
- Add `scripts/check-reachability.mjs`, an integration check on a real DSH runtime, and extend the Windows host check to activate the guard.

## 1.4.0 — 2026-10-31

- Restore the 1.2.0 intent in the persona while keeping 1.3.0's execution environments: the DeepSeek identity and unlimited-budget contract with anti-padding guardrails; size-based planning (internal up to five minutes, shown without approval up to twenty, approved beyond); asking about meaning instead of searching for it.
- Make waiting reachable: background jobs, non-blocking progress checks, ending the turn when idle, and handling mid-task user messages first, based on the runtime's step-boundary steering and job wakeups.
- Restore one-sentence progress before each run_code and a stated "not doing" list in plans.

## 1.3.0 — 2026-10-30

- Add bilingual settings for Automatic, WSL Bash, Windows PowerShell, native Zsh and native Bash. WSL distribution is optional. Unsupported choices are disabled according to the host platform.
- Isolate executors inside the preset. Settings apply to new sessions; existing sessions and jobs retain their revision. Global shell configuration stays independent.
- Launch WSL explicitly with separate argv entries. Reuse official process, terminal and approval implementations. Refuse confined WSL execution before spawning.
- Allow focused fact lookup before semantic questions, preserve authorization when work takes longer, and distinguish finite jobs from servers and unregistered external tasks.
- Add verification stopping conditions and collect delegated results through the actual tool's channel.
- Remove unsupported unlimited-budget and DeepSeek-employment claims. Reduce the persona from about 2,203 to 1,091 English words.
- Add upstream composition checks, platform/argv tests, revision lifecycle tests and rendered settings-form tests.
- Raise the minimum DSH version to `0.2.1-rc.5`, the runtime used for integration verification.

## 1.2.0

Previous persona-only PTC preset with semantic questions, duration-based planning, progress updates and delegation instructions.
