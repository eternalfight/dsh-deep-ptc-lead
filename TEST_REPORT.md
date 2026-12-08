# Deep PTC 测试报告 / Test report

## 1.16.1 · 2026-12-08

**做了什么**: 叫醒一只「在队里但没在跑 turn」的队友，现在也占一个并发名额（账本名册作为队籍来源）。

**Why**: 宿主在子代理 settle 后把它移出活体树，`concurrencyGuard` 原先把「名字解析不到」当成「不是队友」直接放行 —— 一个真实会话因此叫醒 53 次、零拒绝，cap 2 下跑出 4 个并发子代理。

- `node --test`: **630 / 630**（新增 4 项：闲置队友被叫醒占名额、同一步连发唤醒同样被卡、workflow 扇出在限额处被拒、从没见过的名字仍放行）
- `node scripts/check.mjs`: exit 0（version 1.16.1 / verifiedUpstream 0.2.2-rc.1 / officialTopLevelRows 23 / personaWords 1924 / environmentsChecked 10 / peerPackages 2）
- `node scripts/build-client.mjs --check`: 通过（未改客户端）

**未在本机验证**: `scripts/check-parity.mjs` 与 `scripts/check-lead.mjs` 需要 Linux/macOS 的 `PTC_RUNTIME_MODULES` 宿主。

**What**: Waking a teammate that is on the team but not running a turn now takes a concurrency slot (the ledger roster is the membership source).

**Why**: The host removes a child from the live tree once it settles, and the guard used to read "name did not resolve" as "not one of ours" and let it through - one real session woke teammates 53 times with zero denials and ran four children under a cap of two.

- `node --test`: **630 / 630** (4 new: an idle teammate woken takes a slot, a burst of wakes still stops at the cap, a workflow run is denied at the cap, a never-seen name is still allowed)
- `node scripts/check.mjs`: exit 0 (version 1.16.1 / verifiedUpstream 0.2.2-rc.1 / officialTopLevelRows 23 / personaWords 1924 / environmentsChecked 10 / peerPackages 2)
- `node scripts/build-client.mjs --check`: passes (client untouched)
## 1.16.0 · 2026-12-06

- Windows、Node 24：**626 项测试全部通过**（1.15.1 的 623 项 + 队友模型下拉框 3 项），`npm run check` 通过（version 1.16.0、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增 3 项设置页断言：①给 fixture 注入 `remote.session.modelCatalog()` 后，「队友模型」变成 `<select>`，选项按提供方分成 `optgroup`，第一项是「跟随 Lead」；选一个没有 `reasoning.efforts` 的模型时思考强度下拉被禁用。②先选模型再选强度，保存时一次写三条（`teammateProvider` / `teammateModel` / `teammateReasoningEffort`），且界面上只有一个保存按钮。③保存过但目录未列出的路由出现在「已保存（当前目录未列出）」分组，并且是控件当前显示的值。
- 目录不可用时（fixture 不注入 `routeCatalog`）原有的两个文本框用例仍然通过，说明降级路径没被破坏；`<form>` 数量断言仍是 1。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要 Linux / macOS 上的 `PTC_RUNTIME_MODULES`。

- Windows and Node 24: **all 626 tests pass** (623 from 1.15.1 plus 3 for the teammate-model dropdowns) and `npm run check` passes (version 1.16.0, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- The 3 new settings-page cases pin: with `remote.session.modelCatalog()` injected the teammate route is a `<select>`, its options are grouped by provider into `optgroup`s with "follow the Lead" first, and a model that declares no `reasoning.efforts` leaves the effort control disabled; picking a model and then an effort saves all three values in one mutation with exactly one save button on screen; and a route saved earlier but absent from the catalog appears under "Saved (not in the current catalog)" and is what the control shows.
- With no catalog available (fixture without `routeCatalog`) the two original text-box cases still pass, so the fallback path is intact, and the page still holds exactly one `<form>`.
- Not run here: `scripts/check-parity.mjs`, `scripts/check-reachability.mjs` and `scripts/check-lead.mjs` need Linux / macOS with `PTC_RUNTIME_MODULES`.
## 1.15.1 · 2026-12-06

- Windows、Node 24：**623 项测试全部通过**（1.15.0 的 619 项 + 并发口径 5 项 - 重复段 1 项净增），`npm run check` 通过（version 1.15.1、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增 5 项并发断言：叫醒闲置队友占名额且拒绝文案点名「叫醒 X」；催办正在跑的队友不占；发给名册外的人不占（含完全没写给谁）；**超过 60 秒的逐字节重试不再算逃生门**；逃生门用过之后 5 分钟内第二次超编被拒。
- 顺带修掉一处测试自伤：并发测试段曾被脚本重复插入（同一标题出现 5 次、其中 2 份仍是旧的"仅 booking 计数"写法），已按标题去重并重写整段；`node --test` 从 629 项回到 623 项、全绿。
- 真实会话取证（`session-1058c651`）：10:01:18 两个 spawn 达 `2/2` → 10:02:47/10:02:48 两次 `send_message` 叫醒闲置队友 → 并发 4 → 10:03:33 同参 spawn 放行 → **5**。修复后这三种路径分别被"名额""催办不算"与"60 秒窗口"覆盖。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要 Linux / macOS 上的 `PTC_RUNTIME_MODULES`。

- Windows and Node 24: **all 623 tests pass** (619 from 1.15.0 plus 5 concurrency cases, net of folding one duplicated block) and `npm run check` passes (version 1.15.1, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- The 5 new cases pin: waking an idle teammate takes a slot and the denial names the wake; steering a running teammate does not; a name outside the roster does not (including a call that names nobody); a byte-identical retry **after 60 seconds** is no longer an override; and a second over-cap attempt within five minutes of using the override is denied.
- Also repaired: the concurrency block had been inserted repeatedly by a patch script (one title five times, two of them the older booking-only variant); it is now de-duplicated and rewritten, and `node --test` goes from 629 back to 623, all green.
- Evidence from a real session (`session-1058c651`): two spawns reached `2/2` at 10:01:18, two `send_message` wakes at 10:02:47/10:02:48 took it to 4, and the same-argument spawn passed at 10:03:33 for **five**. The fix covers those three paths with slots, the steering exemption and the 60-second window.

## 1.15.0 · 2026-12-06

- Windows、Node 24：**619 项测试全部通过**（1.14.1 的 611 项 + 队友模型 6 项 + 设置页 2 项），`npm run check` 通过（version 1.15.0、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增 `test/teammate-model.test.mjs` 6 项：只有 provider 或只有 model 时按「跟随 Lead」处理（不发布半条路由）、完整路由落到官方 `tool-subagent` 行的 `agentOptions` 且 `subagent_fork` 与模板都不被改动、重复派生以后者覆盖前者而不是合并、无路由时该行保持官方声明原样、safe 模式下路由依然生效、缺子代理行时报 `no subagent row` 而不造行。
- 新增的 2 项设置页断言钉住**行级路径**：面板「队友模型」写的是 `['teammateProvider']` / `['teammateModel']`，不是 `['lead', …]`；清空输入会写空字符串（回到跟随 Lead），且这些输入框是 `div` 不构成第二个 `<form>`。
- 实测派生（本机）：无路由时 `tool-subagent.config.agentOptions` 为 `undefined`；配置 `basalt / Qwen3-Max / high` 后为 `{"provider":"basalt","model":"Qwen3-Max","reasoningEffort":"high"}`，同一行的 `provider: "spawn"`、`toolName: "subagent"`、`modelSelection: true` 原样保留，`tool-subagent-fork` 的 `agentOptions` 仍为 `undefined`。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要在 Linux / macOS 上带 `PTC_RUNTIME_MODULES` 运行。

- Windows and Node 24: **all 619 tests pass** (611 from 1.14.1 plus 6 for the teammate route and 2 settings-page assertions) and `npm run check` passes (version 1.15.0, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- The 6 new cases in `test/teammate-model.test.mjs` pin: a provider without a model (or the reverse) counts as following the Lead so no half route is published, a complete route lands in the official `tool-subagent` row's `agentOptions` while `subagent_fork` and the bundled template stay untouched, a second derivation replaces the earlier route instead of merging into it, no route leaves the row exactly as the Harness declared it, the route survives safe mode, and a preset without the subagent row reports `no subagent row` instead of fabricating one.
- The 2 new settings-page assertions pin the **row-level** path: the panel writes `['teammateProvider']` / `['teammateModel']`, not `['lead', …]`; clearing a box writes an empty string (back to following the Lead); and the inputs are `div`s, so the page still holds exactly one `<form>`.
- Measured derivation on this machine: with no route `tool-subagent.config.agentOptions` is `undefined`; configured as `basalt / Qwen3-Max / high` it becomes `{"provider":"basalt","model":"Qwen3-Max","reasoningEffort":"high"}`, the same row's `provider: "spawn"`, `toolName: "subagent"` and `modelSelection: true` survive, and `tool-subagent-fork`'s `agentOptions` remains `undefined`.
- Not run here: `scripts/check-parity.mjs`, `scripts/check-reachability.mjs` and `scripts/check-lead.mjs` need Linux / macOS with `PTC_RUNTIME_MODULES`.

## 1.14.1 · 2026-12-05

- Windows、Node 24：**611 项测试全部通过**（1.14.0 的 597 项 + 账本瘦身工具 14 项），`npm run check` 通过（version 1.14.1、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增 `test/slim-ledger.test.mjs` 14 项：骨架只换 `data` 并保留 `type`/`seq`/`time`/`ignorable`、旧账本名一并识别、改写后行数不变、无账本行的日志报 `skipped`、最后一条真实账本原样保留、`verifyRows` 能抓出 seq 漂移与非 header 首行、编解码逐字节往返、真实落盘后备份字节与原始一致、`--dry-run` 不写盘、存在 `session.lock` 时拒绝改写。
- 实机（已备份）：`session-1058c651` 231.3 MB → **12.4 MB**（22323/22324 条换骨架、37900 条记录不变）、`session-31342c24` 104.7 MB → **728.4 kB**、`session-fddc6768` 35.8 MB → **1.3 MB**；三者改写前后折叠：行数相同、账本条数相同、`seqBad` 0、末态 JSON 逐字节相同。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要在 Linux / macOS 上带 `PTC_RUNTIME_MODULES` 运行，Windows 上跑不了。

- Windows and Node 24: **all 611 tests pass** (597 from 1.14.0 plus 14 for the slim tool) and `npm run check` passes (version 1.14.1, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- The 14 new cases in `test/slim-ledger.test.mjs` cover: the skeleton changes only `data` while keeping `type`/`seq`/`time`/`ignorable`, the old ledger name is recognised, no row is dropped, a log without ledger rows reports `skipped`, the last real record survives, `verifyRows` catches seq drift and a non-header first row, encode/decode round-trips byte for byte, a real rewrite keeps a byte-identical backup, `--dry-run` writes nothing, and a `session.lock` refuses the rewrite.
- On this machine, with backups kept: `session-1058c651` 231.3 MB → **12.4 MB** (22323 of 22324 records replaced, 37900 records unchanged), `session-31342c24` 104.7 MB → **728.4 kB**, `session-fddc6768` 35.8 MB → **1.3 MB**; folding each before and after gives the same record count, the same ledger count, no seq drift and a byte-identical final state.
- Not run here: `scripts/check-parity.mjs`, `scripts/check-reachability.mjs` and `scripts/check-lead.mjs` need Linux / macOS with `PTC_RUNTIME_MODULES`.

## 1.14.0 · 2026-12-04

- Windows、Node 24：**597 项测试全部通过**（1.13.0 的 595 项 + 账本写入 2 项），`npm run check` 通过（version 1.14.0、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增的两条钉的就是崩溃那两处：读回自己写下的同一条记录必须折叠成**同一个引用**（返回新对象会让挂载层认为状态变了，把同样的字节再写一遍——真实会话里因此出现 11 条内容相同的记录、间隔正好一个看门狗 tick），以及一次不改变任何内容的 `mutate` / `setAlerts` 不得产生任何写入；另有一条：持久化状态被解析时 `nudges` 超过 32 个键要按最新保留 32 个。
- 实机核对：`%AppData%\dsh-tauri\logs\desktop\` 下 14 份 `harness-fatal-*.json` 全是 JavaScript 堆溢出（最后一份用掉 4003 MB / 4192 MB，RSS 5.1 GB，2301 个 `fs_event` 句柄）。解帧统计：`session-1058c651` 的 225.2 MB 日志里 `plugin:dsh-deep-ptc-lead/lead` 占 882.8 MB（16913 条，86%），`session-31342c24` 的 104.7 MB 日志里占 500.4 MB（10996 条，100%）；单条中位 38976–54999 字节，最大 157889 字节。
- 按修复后的折叠只喂真实事件重放：`session-1058c651` 883 MB → **27.30 MB**（16582 个事件、3521 次真变化），`session-31342c24` 500 MB → **0.32 MB**（296 个事件、80 次变化），末态 8288 字节。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要在 Linux / macOS 上带 `PTC_RUNTIME_MODULES` 运行，Windows 上跑不了。

- Windows and Node 24: **all 597 tests pass** (595 from 1.13.0 plus two for ledger writes) and `npm run check` passes (version 1.14.0, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- The two new cases pin the crash paths: a record the ledger wrote itself has to fold back into the **same reference** (returning a fresh object made the mount layer see a change and rewrite identical bytes, which is why a real session holds 11 identical records one watchdog tick apart), and a `mutate` or `setAlerts` that changes nothing may not write at all; plus, a persisted state carrying more than 32 nudge markers keeps the newest 32.
- Measured here: all 14 `harness-fatal-*.json` reports under `%AppData%\dsh-tauri\logs\desktop\` are JavaScript heap exhaustion (the last at 4003 MB of 4192 MB, RSS 5.1 GB, 2301 `fs_event` handles). Unframed: `plugin:dsh-deep-ptc-lead/lead` is 882.8 MB of `session-1058c651`'s 225.2 MB on disk (16913 records, 86%) and 500.4 MB of `session-31342c24`'s 104.7 MB (10996 records, 100%); a record is 38976–54999 bytes at the median, 157889 at the worst.
- Replaying only the real events through the fixed fold: `session-1058c651` 883 MB → **27.30 MB** (16582 events, 3521 real changes) and `session-31342c24` 500 MB → **0.32 MB** (296 events, 80 changes), an 8288-byte final state.
- Not run on this machine: `scripts/check-parity.mjs`, `scripts/check-reachability.mjs` and `scripts/check-lead.mjs` need Linux or macOS with `PTC_RUNTIME_MODULES`.

## 1.13.0 · 2026-12-04

- Windows、Node 24：**595 项测试全部通过**（1.12.2 的 590 项 + 僵尸 job 5 项），`npm run check` 通过（version 1.13.0、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增用例钉的是真机上量出来的三处缺口：会话日志的扁平 `job/registered` 形状（`jobId` 而非 `{job:{id}}`）必须能建行，否则重启后一条 job 行都重建不出来；结算必须改到 `jobId` 指向的那一行，而不是数组第一行（旧谓词遮蔽了变量，恒为真）；`owner` 不属于本会话的 registered 一律不入账（队友的 job 在领队会话里既读不到也杀不掉）。
- 另两条：旧 `JOB_RULE` 写下的 running 行整批退役（已结束的保留），以及 `jobs` 上限 24，超出时先淘汰已结束的行。
- 实机核对：把真实投影缓存（555 个领队会话）按新规则解析，1578 行 / 1572 条 running → **6 行 / 0 条 running**；把 `session-6b6c824c` 的 9008 行日志逐条重放，job 行数此前恒为 0，现为 1 行且状态正确。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要在 Linux / macOS 上带 `PTC_RUNTIME_MODULES` 运行，Windows 上跑不了。

- Windows and Node 24: **all 595 tests pass** (590 from 1.12.2 plus five for the zombie jobs) and `npm run check` passes (version 1.13.0, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- The new cases pin three gaps measured on the real machine: the flat `job/registered` shape in the session log (`jobId`, not `{job:{id}}`) has to build a row or a restart rebuilds none at all; a settlement has to land on the row the `jobId` names rather than the first entry (the old predicate shadowed the variable and was always true); and a registration whose `owner` is another session is never filed, because a teammate's job can be neither read nor killed from the Lead's session.
- Two more: rows written under the old `JOB_RULE` retire if still running (settled ones stay), and `jobs` is capped at 24 with finished rows evicted first.
- Measured against the real projection cache (555 lead sessions): 1578 rows and 1572 running became **6 rows and 0 running**; replaying the 9008-line log of `session-6b6c824c` used to yield 0 job rows and now yields 1, with the right status.
- Not run on this machine: `scripts/check-parity.mjs`, `scripts/check-reachability.mjs` and `scripts/check-lead.mjs` need Linux or macOS with `PTC_RUNTIME_MODULES`.

## 1.12.2 · 2026-12-02

- Windows、Node 24：**590 项测试全部通过**（1.12.1 的 577 项 + 清单与任务板分流 13 项），`npm run check` 通过（version 1.12.2、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增 `test/lead-board.test.mjs` 5 条：`isTodoRow` 只认 `todo:` 前缀、`realTasks`/`todoRows` 分流、`readyTasks` 排除清单行与已指派/被阻塞行、`todoProgress` 完成度、`nextActionFor` 永不指向清单行。
- 锚点新增 2 条：清单行不进「看板」、纯清单会话不再出现看板行而出现「待办：1/3 已完成（个人清单，不是任务板，不能认领）」。
- 守卫新增 2 条：纯清单会话不再被拦 `update_goal complete`、混合板上仍按真实行报未完成数。
- 雷达新增 2 条并让 fixture 能表达 Team 开关：signal (c) 在 Team 关闭时静默、开启时照旧提示。
- 人设新增 1 条：`team: false` 时中英两版都不出现任何 `team_task_*` 字样，「委派循环」与派生树第 3 支都换成子代理树措辞，标题与第 1、2 支保持不变。
- `teamOn` 新增 1 条：服务缺失、`isEnabled` 未定义、`isEnabled` 抛错三种情况一律读作「没有 Team」，绝不崩。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要在 Linux / macOS 上带 `PTC_RUNTIME_MODULES` 运行，Windows 上跑不了。

- Windows and Node 24: **all 590 tests pass** (577 from 1.12.1 plus 13 for the checklist/board split) and `npm run check` passes (version 1.12.2, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- A new `test/lead-board.test.mjs` holds five cases: the `todo:` prefix is matched exactly, `realTasks`/`todoRows` split the two kinds, `readyTasks` never offers a checklist row or an owned or blocked one, `todoProgress` counts completion, and `nextActionFor` never points at a checklist row.
- Two anchor cases: checklist rows never reach the board line, and a checklist-only session gets the "待办" line instead of a board.
- Two guard cases: a checklist-only session is no longer refused at `update_goal complete`, and a mixed board still reports its unfinished real rows.
- Two radar cases, with the fixture now able to express the team switch: signal (c) stays quiet with the team off and still fires with it on.
- One persona case: with `team: false` neither language names any `team_task_*`; the delegation loop and branch 3 use subagent-tree wording while the heading and branches 1-2 stay put.
- One `teamOn` case: a missing service, an undefined `isEnabled`, and a throwing `isEnabled` all read as "no team" instead of crashing.
- Not run on this machine: `scripts/check-parity.mjs`, `scripts/check-reachability.mjs` and `scripts/check-lead.mjs` need Linux or macOS with `PTC_RUNTIME_MODULES`.

## 1.12.1 · 2026-12-02

- Windows、Node 24：**577 项测试全部通过**（1.12.0 的 573 项 + 并发上限 4 项），`npm run check` 通过（version 1.12.1、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2），`node scripts/build-client.mjs --check` 通过。
- 新增用例钉的是真机上暴露的缺口：同一步里连续 6 次 `subagent`、名册始终看不到新人时，第三次之后必须被拒；名册长出对应队友后名额要还回来；始终没出现的名额 45 秒后过期，不能永久卡住；原样重试（越权）也算占一个名额，不能靠反复重试把并发堆上去。
- 未在本机执行的：`scripts/check-parity.mjs`、`scripts/check-reachability.mjs`、`scripts/check-lead.mjs` 需要在 Linux / macOS 上带 `PTC_RUNTIME_MODULES` 运行，Windows 上跑不了。

- Windows and Node 24: **all 577 tests pass** (573 from 1.12.0 plus 4 for the concurrency cap) and `npm run check` passes (version 1.12.1, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2); `node scripts/build-client.mjs --check` passes.
- The new cases pin what the real machine exposed: six `subagent` calls inside one step are denied from the third onward while the roster still cannot see them; bookings are returned once the roster catches up; a booking that never materialises expires after 45 seconds instead of blocking forever; and the documented identical retry (an override) also takes a slot, so retrying cannot stack teammates past the cap.
- Not run on this machine: `scripts/check-parity.mjs`, `scripts/check-reachability.mjs` and `scripts/check-lead.mjs` need Linux or macOS with `PTC_RUNTIME_MODULES`.

## 1.12.0 · 2026-12-01

- Windows、Node 24：572 项测试全部通过（1.11.0 的 550 项 + 夜班 20 项 + 越权预算 2 项），`npm run check` 通过（version 1.12.0、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2）。
- 夜班契约测试 9 项（`test/lead-night.test.mjs`）：空状态与解析往返、只有用户说话的这一轮才能开工（含目标轮不算）、墙钟 / 轮数 / 连续空轮 / 同错重试四条预算、有产出的轮把空轮计数清零而无产出的轮加一、同一个错累计且成功不计数、收工报告文案（时长与轮数、清单完成度、替用户定的主意、未解决的报错）、守则只在 running 时出现、夜班记录整体替换以便重放复现。
- 夜班接线测试 6 项（`test/lead-night-apply.test.mjs`）：`install()` 在假宿主上装配出投影（key `deepPtcNight`、stateVersion 1）、`deep_night` 工具与 pre-step 预算检查；用户没说话时 start 被拒；清单为空时 start 被拒；设置里关掉时 start 被拒；非领队会话调用被拒；超预算的夜班在下一次 pre-step 自动收工并把收工报告插到模型前面。
- 锚点夜间行测试 2 项（`test/lead-anchor.test.mjs`）：running 时锚点倒数第二段输出「夜班：进行中，剩 N 分钟、第 X/Y 轮，清单 D/T」并保持「直写连击」仍是最后一行；off / wrapped / 缺失 / 读取抛错时既不输出该行、也不影响身份锚本身——跨压缩后模型仍知道自己在夜班上、不许提问。
- 这一组测试暴露并修掉一个真实缺陷：`install()` 原先直接 import 宿主 `@deepseek-ai/dsh-session`，离开宿主就抛 `ERR_MODULE_NOT_FOUND`。现改为与本仓深度睡眠层同形——记录追加器作为第二参数注入（默认仍取宿主实现），测试因此可以在没有宿主模块树的机器上跑。
- 设置页：Lead 区新增夜班子块（开关 + 四个数字行），写入路径为 `lead.night.<key>`；`test/panel-ui.test.mjs` 新增 1 项断言嵌套路径确实以 `['lead','night','enabled']` 落到宿主表单，且数字行仍是 `div` 不构成第二个 `<form>`。
- 未真机验证：夜班在真实会话里的整夜连续跑。要验的话，开一个 `deep-ptc` 领队会话，在对话里给出清单并说「开跑夜班」，然后在设置页把 `maxRounds` 临时调到 3 观察三次收工。

- Windows and Node 24: all 572 tests passed (550 from 1.11.0 plus 20 for the night shift and 2 for the override budget) and `npm run check` passed (version 1.12.0, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2).
- Night-shift contract tests, 9 (`test/lead-night.test.mjs`): blank state and parse round-trip; only a turn where the user spoke can start a shift (a goal round cannot); each of the four budgets - wall clock, rounds, consecutive idle rounds, repeated error; a round with production resets the idle count while a silent one raises it; the same error accumulates and a success does not count; the closing report text (duration and rounds, checklist completion, decisions taken for the user, unresolved errors); the contract appears only while running; a night record replaces the folded state so a replay reproduces the shift.
- Night-shift apply tests, 6 (`test/lead-night-apply.test.mjs`): `install()` assembles the projection (key `deepPtcNight`, stateVersion 1), the `deep_night` tool and the pre-step budget check against a fake host; start is refused without the user's words, without a checklist, and when the setting is off; the tool is refused outside a lead session; an over-budget shift closes itself at the next pre-step and puts the closing report in front of the model.
- Anchor night-line tests, 2 (`test/lead-anchor.test.mjs`): while a shift runs the anchor prints 夜班：进行中，剩 N 分钟、第 X/Y 轮，清单 D/T as its second-to-last line and leaves 直写连击 last; with a finished, absent, or throwing reader it prints no such line and still carries the identity anchor, so a compaction mid-shift cannot leave a model that believes it may ask questions.
- That group found and fixed a real defect: `install()` imported the host's `@deepseek-ai/dsh-session` directly, so it threw `ERR_MODULE_NOT_FOUND` anywhere without a host module tree. It now takes the record appender as an injectable second argument, the same shape the deep sleep layer in this repo already uses, and the tests run without a host install.
- Settings page: the Lead area gains a night block (one switch and four number rows) writing to `lead.night.<key>`; `test/panel-ui.test.mjs` gained an assertion that the nested path really reaches the host form as `['lead','night','enabled']` and that the number rows stay `div` elements rather than a second `<form>`.
- Not verified on a real machine: an actual overnight shift across many turns. To check it, open a `deep-ptc` lead conversation, give it a checklist and say 开跑夜班 in the conversation, then temporarily set `maxRounds` to 3 in the settings to watch it close.

## 1.11.0 · 2026-12-01

- Windows、Node 24：550 项测试全部通过（447 项是 2.6.5 基线加 1 项设置页新增，103 项属 Lead 层），`npm run check` 通过（version 1.11.0、verifiedUpstream 0.2.2-rc.1、officialTopLevelRows 23、personaWords 1924、environmentsChecked 10、peerPackages 2）。
- Lead 层单测 9 个文件、103 项：台账折叠（生产/协调/验证三类调用、目标、任务板、花名册、job、去重）、身份锚文本、persona 段替换、两个守卫、并发上限、看门狗、radar、compaction、挂载 Config schema 与 apply 级接线。
- 计数规则修正的验证：`tool/ptc-dispatch-start` 计为生产调用、`run_code` 传输层计为中立、协调子调用把连续数清零、同一 `subCallId` 去重、旧规则写下的连续数在加载时退役。用一份记录下来的 4526 行真实会话日志重放该折叠，得到 393 次派发（178 次生产、34 次协调）、最终连续数 49；旧规则对同一份日志报 486。
- 实机核对（Windows，DSH 0.2.2-rc.1，`deep-ptc` 预设会话）：会话日志里出现 25 次 `【LEAD LEDGER】` 注入，persona 段为 `## You are the Team Lead`，投影行 `deepPtcLeadState` 落在会话投影缓存里（`turn=62`、`count=49`、`rule=2`）。
- 设置页：Lead 控件与新面板卡同用一个宿主表单，保存走原子版本化写入；数字行是 `div` 而非 `<form>`，避免在设置页里嵌套第二个表单。
- 未在本机真机验证：`node scripts/check-parity.mjs` 与 `node scripts/check-lead.mjs` 需要 Linux/macOS 上的 `PTC_RUNTIME_MODULES` 宿主模块树，Windows 本机未跑。
- 未安装到活动 profile；1.11.0 只发布到 GitHub（npm 未登录，本版没有发布到 npm）。

- Windows and Node 24: all 550 tests passed (447 from the 2.6.5 baseline plus one new settings-page test, and 103 for the lead layer) and `npm run check` passed (version 1.11.0, verifiedUpstream 0.2.2-rc.1, officialTopLevelRows 23, personaWords 1924, environmentsChecked 10, peerPackages 2).
- Lead layer: 103 tests across 9 files - ledger folding (production, coordination and verification calls, objective, task board, roster, jobs, dedupe), anchor text, persona section replacement, both guards, the concurrency cap, the watchdog, radar, compaction, and the mount Config schema plus apply-level wiring.
- Counting fix verification: `tool/ptc-dispatch-start` counts as production, the `run_code` transport counts as neutral, a coordination sub-call resets the streak, the same `subCallId` is deduped, and a streak written under the old rule retires on load. Replaying a recorded 4,526-line real session through the fold gives 393 dispatches (178 production, 34 coordination) and a final streak of 49, where the old rule reported 486 on the same log.
- Checked on a real session (Windows, DSH 0.2.2-rc.1, a `deep-ptc` conversation): 25 `【LEAD LEDGER】` injections in the session log, the persona section reading `## You are the Team Lead`, and the `deepPtcLeadState` projection in the session projection cache (`turn=62`, `count=49`, `rule=2`).
- Settings page: the lead controls write through the same host form as the panel card, with revisioned atomic writes; the number rows are `div` elements rather than `<form>` so the settings page never nests a second form.
- Not verified on this machine: `node scripts/check-parity.mjs` and `node scripts/check-lead.mjs` need a Linux/macOS `PTC_RUNTIME_MODULES` host module tree and were not run on Windows.
- Not installed into the active profile; 1.11.0 was published to GitHub only (npm was never logged in, so nothing was pushed there).

## 2.6.5 · 2026-12-01

- Windows、Node 24：446 项测试（445 通过、1 跳过）与 npm run check 通过。新增 9 项：工作区归属匹配、嵌套工作区取最长包含匹配、子目录会话归属、无工作区服务时回退、嵌套工作区读隔离、写隔离与面板路径。
- 虚拟 DSH（2.6.5 候选）实测：注册父工作区 A 与子目录工作区 B；B 会话的 project_cards read 返回自己的路径且看不到父卡片，写入只生成 B 的文件、父文件哈希不变；A 会话仍读到自己的卡片。
- 未安装到活动 profile；2.6.5 只发布到 GitHub 与 npm。

- Windows and Node 24: 446 tests (445 passed, 1 skipped) and npm run check passed. Nine regressions added: workspace ownership, the closest enclosing workspace for a nested one, subfolder membership, the fallback without a registry, nested read isolation, write isolation and the panel path.
- Virtual DSH (2.6.5 candidate): with a parent workspace A and a workspace B in its subfolder registered, a project_cards read in B returned its own path and none of the parent's cards; writing there created only B's file and left the parent's hash unchanged; A still read its own cards.
- Not installed into the active profile; 2.6.5 was published to GitHub and npm only.

## 2.6.4 · 2026-11-30

- Windows、Node 24：437 项测试全部通过，npm run check（含实时更新导出检查）通过。新增 3 项：三条提示音中裁剪一条、重命名一条后其余保持原样；设置关闭时拒绝开启深度睡眠、设置打开后无需重装即可开启、设置关闭时仍可关闭；`removeTree` 删除单个文件、只删除顶层链接而不碰其目标、路径不存在时不报错。三项新测试在修复前的代码上均失败。
- 未在 DSH 桌面版中实测；本版只改服务端模块，未改客户端。

- Windows and Node 24: all 437 tests and npm run check (including the live-update export check) passed. Three regressions added: trimming one of three sounds and renaming another leaves the rest unchanged; with the setting off deep sleep refuses to start, turns on without reinstalling once the setting is on, and can still be turned off; `removeTree` deletes a single file, removes only a top-level link without touching its target, and ignores a missing path. All three fail on the code before the fix.
- Not exercised in the DSH desktop app; this release changes server modules only, not the client.

## 2.6.3 · 2026-11-30

- Windows、Node 24：434 项测试（433 通过、1 跳过）与 npm run check 通过。新增 3 项：设置页三个模块的切换与可见性、深睡眠尚未发出提问批次时隐藏「本次任务」、确认卡「其他」备注原文转发。
- 虚拟 DSH（2.6.3 候选）实测：设置页顶部显示「基础设置 / Skill 管理 / 卡片功能管理」三个标签，默认选中基础设置；切换到 Skill 管理只显示 skill 清单与逐项可见性开关，切换到卡片功能管理只显示四个卡片开关；环境选择、深睡眠开关、通知与提示音、外观和诊断都留在基础设置。界面无渲染报错。
- 未安装到活动 profile；2.6.3 只发布到 GitHub 与 npm。

- Windows and Node 24: 434 tests (433 passed, 1 skipped) and npm run check passed. Three regressions added: switching the three settings modules and their visibility, the task dock held while the deep sleep batch does not exist, and verbatim forwarding of the confirmation card's free-text note.
- Virtual DSH (2.6.3 candidate): the settings page showed the three tabs Basic / Skills / Cards with Basic selected; Skills showed only the skill list and its visibility switches; Cards showed only the four card switches; the environment, deep sleep switch, sounds, appearance and diagnostics stayed under Basic. No render errors appeared.
- Not installed into the active profile; 2.6.3 was published to GitHub and npm only.

## 2.6.2 · 2026-11-28

- Windows、Node 24：431 项测试（430 通过、1 跳过）与 npm run check 通过。面板测试改为断言深睡眠说明行只含阶段文本（sleepPhase_running），并显式断言运行目标不再出现。
- 虚拟 DSH（2.6.2 候选）实测：打开深度睡眠模式后，侧边栏说明行显示阶段短语，不含目标、轮次或卡数；开关与深度创造模式区块正常。
- 未安装到活动 profile；2.6.2 只发布到 GitHub 与 npm。

- Windows and Node 24: 431 tests (430 passed, 1 skipped) and npm run check passed. The panel test now asserts the deep sleep row holds only the phase (sleepPhase_running) and that the run objective no longer appears.
- Virtual DSH (2.6.2 candidate): with deep sleep on, the side panel row showed the phase phrase only, with no objective, round or card count; the switch and the Deep creative mode section were unaffected.
- Not installed into the active profile; 2.6.2 was published to GitHub and npm only.

## 2.6.1 · 2026-11-27

- Windows、Node 24：431 项测试（430 通过、1 跳过）与 npm run check 通过。新增 5 项：6 个 step 只有 1 条目录、断点续接复用会话日志里的目录、无会话日志时进程内记忆兜底、空目录不发布、可见性切换只发一条 update；测试假宿主改为真实 pre-step 语义（每步只给本步领取的消息，决策消息写入会话表面）。
- 修复前实测：本机 3 个会话 step 数 = 目录条数（20/20、23/23、72/72），update 全为 false、每份 6330 字符，确认重复副本会随 deriveMessages() 全部进入请求。
- 虚拟 DSH（2.6.1 候选）实测：7 个 step 的会话只有 1 条 skill-catalog（修复前同条件应为 7 条），update=false、24 条、6330 字符；测试会话 session-5d30d268。
- 未安装到活动 profile；2.6.1 只发布到 GitHub 与 npm。

- Windows and Node 24: 431 tests (430 passed, 1 skipped) and npm run check passed. Five new tests: one catalog across six steps, a resumed session reusing the catalog in its log, the process-memory fallback, no catalog while no skill exists, and a single update after a toggle; the fake host now matches the real pre-step semantics (only the step's claimed messages, and every decided message lands on the session surface).
- Before the fix: on this machine three sessions had catalog counts equal to their step counts (20/20, 23/23, 72/72), all update=false, 6,330 characters each, confirming every copy entered the request through deriveMessages().
- Virtual DSH (2.6.1 candidate): a 7-step session held exactly one skill-catalog message (the same conditions produced 7 before the fix), update=false, 24 entries, 6,330 characters; session session-5d30d268.
- Not installed into the active profile; 2.6.1 was published to GitHub and npm only.

## 2.6.0 · 2026-11-27

- Windows、Node 24：427 项测试（426 通过、1 跳过）与 npm run check 通过。新增 4 项：长消息分页读回、部分快照不覆盖缓存、实时清单读取嵌套调用权限、缓存回退保留仅用户调用标记；并扩展现有设置页测试断言「仅用户可调用」标签。
- 本次未另启虚拟 DSH 手测；任务卡集成、设置页路由与 React 组件测试覆盖上述路径。
- 未安装到活动 profile；2.6.0 只发布到 GitHub 与 npm。

- Windows and Node 24: 427 tests (426 passed, 1 skipped) and npm run check passed. Four new tests: paging a long message back to its last line, a partial snapshot not replacing the cache, the live list reading the nested invocation policy, and the cache fallback preserving the user-only flag; the existing settings-page test now also asserts the "user only" label.
- No separate virtual-DSH manual run this time; the task-brief integration, settings route and React component tests cover these paths.
- Not installed into the active profile; 2.6.0 was published to GitHub and npm only.

## 2.5.9 · 2026-11-26

- Windows、Node 24：423 项测试（422 通过、1 跳过）与 npm run check 通过。新增 2 项：配额模块单测（20 起、90 批、结束清零、下一轮重置、文本解析与上限）与深度睡眠集成测试（开启即 20、virtual_uses=60 生成额度卡、答 90 生效、结束后新批次重新 20）。
- 虚拟 DSH（2.5.9 候选）实测：开启深度睡眠后，模型直接调用 virtual_dsh action=start 成功，uses_left 从 20 降到 19，全程没有审批卡；再以 virtual_uses=60 调 deep_sleep action=ask，初始提问批次第一张就是「虚拟 DSH 使用额度」卡（建议 60 次、可改），答 90 后简报显示 starts = «90»。启动时唯一警告仍是宿主自带的 dsh-webhook 缺包，与本插件无关。
- 未安装到活动 profile；2.5.9 只发布到 GitHub 与 npm。

- Windows and Node 24: 423 tests (422 passed, 1 skipped) and npm run check passed. Two new tests: the quota module (seed 20, grant 90, clear at completion, reseed next run, text parsing and cap) and the deep sleep integration (20 on start, virtual_uses=60 adds the quota card, an answer of 90 takes effect, and a new batch after completion reseeds 20).
- Virtual DSH (2.5.9 candidate): after enabling deep sleep, the model called virtual_dsh action=start successfully and uses_left went from 20 to 19 with no approval card; with virtual_uses=60, the initial deep_sleep action=ask batch led with the virtual DSH quota card (suggested 60, editable), and answering 90 made the briefing show starts = «90». The only startup warning was still the host's own missing dsh-webhook package, unrelated to this plugin.
- Not installed into the active profile; 2.5.9 was published to GitHub and npm only.

## 2.5.8 · 2026-11-26

- Windows、Node 24：421 项测试（420 通过、1 跳过）与 npm run check 通过。新增 1 项设置页布局回归：设置根容器 width:100% / min-width:0 / minmax(0,1fr)，skill 行允许收缩，介绍 white-space:normal + overflow-wrap:anywhere，右侧面板的 nowrap 仍只作用于侧栏。
- 虚拟 DSH（2.5.8 候选）实测：打开设置 → 深度 PTC，在 1280×860 的界面里截图；设置页无横向滚动条，skill 介绍完整换行（如 deep-ptc-dsh-plugin-dev 的介绍分成三行），开关与筛选框都在容器内。启动时唯一警告是宿主自带 dsh-webhook 缺包，与本插件无关。
- 未安装到活动 profile；2.5.8 只发布到 GitHub 与 npm。

- Windows and Node 24: 421 tests (420 passed, 1 skipped) and npm run check passed. One new settings-layout regression: the settings root uses width:100% / min-width:0 / minmax(0,1fr), skill rows may shrink, descriptions use white-space:normal + overflow-wrap:anywhere, and the side panel's nowrap stays scoped to the side panel.
- Virtual DSH (2.5.8 candidate): opened Settings → Deep PTC and screenshotted at 1280×860; there is no horizontal scrollbar, skill descriptions wrap fully (for example deep-ptc-dsh-plugin-dev takes three lines), and every switch and the filter stay inside the container. The only startup warning was the host's own missing dsh-webhook package, unrelated to this plugin.
- Not installed into the active profile; 2.5.8 was published to GitHub and npm only.

## 2.5.7 · 2026-11-26

- Windows、Node 24：420 项测试（419 通过、1 跳过）与 npm run check 通过。新增 5 项、替换 2 项为 1 项：虚拟 home 的 junction 清理、任务卡 waiting/完成分支无 undefined、deep-sleep 全生命周期无 undefined、四个 context 与两个 section 的 interpolate:false；#54 的假宿主改为 Cordis 式 Proxy 包装，原测试即可复现并验证监听顺序。
- 复现与修复：#55 在隔离 Electron 环境里先复现 rmSync 跟随 junction 删除真实文件，再验证断开 junction 后目标保留；#51/#53 直接导入宿主模块确认 snapshotJsonValue(blankSleep()) 无效；#54 Cordis 4.1.0 实测 callback 是 Proxy；#52 宿主插值路径与四处 context 已核对。
- 行为变化：#50 的「长会话优化」设置与 content-visibility 已移除；任务卡投影版本 7→8、深睡眠投影版本 1→2，旧冻结缓存读取时丢弃并重建。
- 未安装到活动 profile；2.5.7 只发布到 GitHub 与 npm。

- Windows and Node 24: 420 tests (419 passed, 1 skipped) and npm run check passed. Five new tests and one replacement for two: junction cleanup in a virtual home, no undefined in the task brief's waiting/completed branches, no undefined across the deep-sleep lifecycle, and interpolate:false on four contexts and two sections; the #54 fake host now wraps listeners in a Cordis-style Proxy, so the original test reproduces and verifies the listening order.
- Reproduction and fixes: #55 was reproduced in an isolated Electron tree where rmSync followed a junction and deleted the real file, then verified that unlinking the junction preserves it; #51/#53 imported the host module and confirmed snapshotJsonValue(blankSleep()) is invalid; #54 observed a Proxy callback under Cordis 4.1.0; #52 checked the host interpolation path and the four contexts.
- Behaviour change: the long-session optimisation setting and content-visibility are removed (#50); the task brief projection version goes 7→8 and deep sleep 1→2, so old frozen cache rows are dropped and rebuilt.
- Not installed into the active profile; 2.5.7 was published to GitHub and npm only.

## 2.5.6 · 2026-11-26

- Windows、Node 24：416 项测试（415 通过、1 跳过）与 npm run check 通过。新增 13 项：目录过滤与转义、隐藏项拒绝加载、目录替换与 /手势显式加载、store 校验与去重、设置页开关与保存、路由列表/保存/边界、工具 schema 形状、本地渲染器。
- 本轮验证修掉三个真实问题：工具输出 schema 改用 PTC 支持的 required 数组；webServer 晚于插件挂载时等待服务出现再注册路由；skill store 每次读文件，设置页改动立即对运行中的会话生效。
- 在虚拟 DSH（2.5.6 构建）实测：初始模型目录 24 个 skill；在设置页关闭 deep-ptc-dsh-operations 后，新会话目录变为 23、skill 工具加载报 hidden by the Deep PTC skill settings；恢复后回到 24 且加载成功。设置页逐项开关正常渲染。
- 未安装到活动 profile；2.5.6 只发布到 GitHub 与 npm。

- Windows and Node 24: 416 tests (415 passed, 1 skipped) and npm run check passed. Thirteen new tests: catalog filtering and escaping, refusing a hidden load, catalog replacement and explicit /gesture loading, store validation and de-duplication, the settings switch and save, the route list/save/edges, the tool schema shape, and the local renderer.
- Three real defects were fixed while verifying: the tool output schema now uses the required array form PTC supports; the route waits for webServer instead of registering during apply; and the skill store reads the file each time so a settings change applies to a running conversation.
- In a virtual DSH (2.5.6 build): the initial model catalog held 24 skills; turning off deep-ptc-dsh-operations in settings made a new session show 23 and the skill tool refuse the name with "hidden by the Deep PTC skill settings"; restoring it brought back 24 and the load succeeded. The per-skill switches rendered correctly.
- Not installed into the active profile; 2.5.6 was published to GitHub and npm only.

## 2.5.5 · 2026-11-26

- Windows、Node 24：403 项测试（402 通过、1 跳过）与 `npm run check` 通过。新增 8 项：互动卡一张 40 题、一次 40 张批量卡、确认卡 40 行摘要、特点卡 300 条记录、任务卡 200 条、10 张卡端到端、验收进度状态行、缺验收提醒与中途任务补验收。
- 旧断言按新语义调整：5 题、每批 8 张、每卡 60 条、任务只回显 8 条等旧上限不再成立；提示词快照预算改为按新常量断言。
- 未安装到活动 profile；2.5.5 只发布到 GitHub 与 npm。

- Windows and Node 24: 403 tests (402 passed, 1 skipped) and `npm run check` passed. Eight new tests: 40 questions on one card, a 40-card batch, 40 summary rows on the confirmation card, 300 items in a project card, 200 items in the task brief, a 10-card end-to-end batch, the acceptance progress line, and the missing-check reminder with a mid-task acceptance addition.
- Older assertions moved to the new semantics: the 5-question, 8-card, 60-item and 8-newest-task limits no longer hold, and the snapshot budget asserts against the new constant.
- Not installed into the active profile; 2.5.5 was published to GitHub and npm only.

## 2.5.4 · 2026-11-25

- Windows、Node 24：391 项测试（390 通过、1 跳过）与 npm run check 通过。面板测试改为断言「深度睡眠」与「深度创造模式」同款开关（role=switch、aria-checked、命令 on/off）；新增 0 项。
- 在虚拟 DSH（DSH 0.2.2-rc.5）里截图确认侧边栏两个开关并排的样式，用户确认后发布。

- Windows and Node 24: 391 tests (390 passed, 1 skipped) and npm run check passed. The panel test now asserts the Deep sleep switch uses the same switch as Deep creative mode (role=switch, aria-checked, on/off commands). No new tests.
- A virtual DSH (DSH 0.2.2-rc.5) screenshot confirmed the two switches side by side; published after the user's approval.

## 2.5.3 · 2026-11-25

- Windows、Node 24：391 项测试（390 通过、1 跳过）和 `npm run check` 通过。新增覆盖：深度睡眠状态机（开关、确认、调整、重开、续开）、批次卡片一次性投递、确认卡启动与拒绝、运行中新消息重开、开关关闭暂停/再开续跑、提示词分区；面板新增深度睡眠开关的渲染与命令调用。
- 检查脚本新增两条防回归断言：预设里每个 Deep PTC 行都必须在 `lib/` 有同名模块、并在 `package.json` 的 exports 白名单里（缺一即整预设退回安全模式）。
- 在虚拟 DSH（DSH 0.2.2-rc.5，DSH 桌面端同版本宿主）用真实模型实测：插件按 2.5.3 加载，预设不再退安全模式（deep_sleep、task_brief、project_cards、ask_user 四个工具都在）；侧边栏「深度睡眠」开关连续开关四次，状态都正确；打开后模型把 4 个问题拆成 2 张卡（第 1/2、2/2 张），全部作答后模型一次性收到合并回答；确认卡渲染目标/版式/排序/说明来源/验收/交付六行摘要，点「满意，开始」后宿主创建 goal（界面出现「进行中的目标」），模型自行写完 目录.md、逐条自检、把验收标为 1/1 并结束运行，过程中没有再问过用户；深度睡眠开启期间任务卡不再逐条要求确认。
- 未在真机验证：Windows 桌面弹窗；跨多轮的长时间续跑（本次任务在一轮内完成，续跑机制由宿主 goal-round-driver 提供并有单元测试覆盖）；运行中关掉再打开续跑（单元测试覆盖，界面只验证了开关本身）。

- Windows and Node 24: 391 tests (390 passed, 1 skipped) and `npm run check` passed. New coverage: the deep sleep state machine (switch, confirm, revise, reopen, resume), one-shot delivery of a multi-card batch, the confirmation card starting or refusing the run, a message during the run reopening the brief, the switch pausing and resuming the run, and the prompt sections; the panel test renders the new switch and calls its command.
- The checks gained two regressions: every Deep PTC preset row must have a matching module in `lib/` and an entry in the package's exports map (one missing either falls the whole preset back to safe mode).
- In a virtual DSH (DSH 0.2.2-rc.5, the same host version as the desktop app) with a real model: the plugin loaded as 2.5.3 and the preset no longer fell back to safe mode (deep_sleep, task_brief, project_cards and ask_user were all present); the side-panel switch went on and off four times with the right state each time; turning it on made the model split four questions into two cards (Card 1/2 and 2/2), and the answers reached it once, together, after the last card; the confirmation card rendered the six summary rows (goal, format, order, description source, acceptance, deliverable), and pressing "satisfied, start" created the host goal (the UI showed the running objective); the model then wrote 目录.md, checked it line by line, marked acceptance 1/1 and ended the run without asking anything; while the mode was on the task brief was filed without item-by-item confirmation.
- Not verified on a real device: the Windows desktop notice; a long run across many rounds (this task finished in one); pausing and resuming a live run from the switch (covered by unit tests).

## 2.5.2 · 2026-11-24

- Windows、Node 24：377 项测试（376 通过、1 跳过）和 npm run check 通过。新增音频存储与路由 3 项、设置页 1 项；真实 HTTP 走通上传、保存、Range 播放、改名、裁剪、删除；PowerShell 播放器冒烟通过（有效 wav 播放、坏路径记录失败）。
- 卡片按钮一次性：keep 卡片点击一次即结算、二次点击被拒绝，已由自动化测试覆盖。
- 未在真机验证：桌面弹窗的实际音量与片段听感、浏览器上传大文件的手感。

- Windows and Node 24: 377 tests (376 passed, 1 skipped) and npm run check passed. New coverage: 3 sound store/route tests and 1 settings page test; a real HTTP round trip of upload, save, range playback, rename, trim and delete; a PowerShell player smoke test (a valid wav plays, a missing file is reported).
- One-shot card buttons: a kept card settles after one press and a second press is refused; covered by automated tests.
- Not verified on a real device: the audible volume and clip of the desktop notice, and a large browser upload.

## 2.5.0 · 2026-11-23

- Windows、Node 24：372 项自动化测试和 `npm run check` 通过。
- 在 DSH 0.2.2-rc.5 的虚拟 DSH 中用真实模型实测：右下角弹窗作答；模拟的 DSH Go 客户端收到原生提问、作答和撤回；子代理直接对话、卡片回答和内部卡片送达主代理；模型申请 3 次虚拟 DSH、卡片改为 2 次后完成启动、重启、停止、再启动、再停止，以及对话和界面读取。
- DSH Go 视图通过其官方检查器，未在真机上验证。#45 以人为构造的半像素高度验证对齐，未做原始抖动的前后对比。

- Windows and Node 24: all 372 automated tests and `npm run check` passed.
- With a real model in a virtual DSH on 0.2.2-rc.5: answering in the notice; a stand-in DSH Go client receiving, answering and losing native questions; direct subagent talk, its cards and the internal card reaching the parent; a request for 3 virtual DSH uses changed to 2 on the card, then start, restart, stop, start, stop, plus chat and reading the interface.
- DSH Go views pass its own checker; no real phone was used. #45 was checked with a constructed half-pixel height, not by comparing the original flicker.

## 2.4.2 · 2026-11-21

- Windows、Node 24：332 项自动化测试通过，`npm run check` 通过。测试覆盖拦截子代理提问和审批、保留代理间消息、校验任务下发对象以及只读任务卡和输入区。
- 在独立 DSH 0.2.2-rc.5 实例核对主代理下发的任务和子代理回报均写入收件方记录，发送者身份正确。消息由测试夹具触发。

- Windows and Node 24: all 332 automated tests and `npm run check` passed. Coverage includes blocking child questions and approvals, preserving agent messages, validating assignment recipients, and rendering the read-only card and composer.
- In an isolated DSH 0.2.2-rc.5 instance, the parent assignment and child report appeared in their recipients' journals with the correct sender. A test fixture sent both messages.

## 2.4.1 · 2026-11-21

- Windows、Node 24：328 项自动化测试通过，`npm run check` 通过。后台任务测试改为覆盖：不足 1.5 秒的任务不显示、首次看到时已结束的任务不弹出、按开始时间排序、超过 4 条时的「另有」行、标题行计数与失败数、点击查看最近结束的任务，以及宿主在运行中移除的任务以「已结束」原位停留。
- DSH 桌面版 0.2.2-rc.5：让模型依次运行三条 echo 与 sleep 4/6/8。快速命令不再出现在列表里；运行较久的任务在 1.5 秒后出现，结束后变为「已完成」或「已结束」停留约 4 秒再离开；标题行始终是一行；点击「已结束」展开最近任务。执行环境四个按钮完整显示。

- Windows and Node 24: 328 automated tests and `npm run check` pass. The background job tests now cover hiding jobs under 1.5 s, not popping in jobs already finished when first seen, start order, the overflow line past 4 rows, header and failure counts, the recently finished list, and a job the host drops while running staying briefly as ended.
- DSH desktop 0.2.2-rc.5 with three echo commands and sleep 4/6/8: quick commands no longer appear; longer jobs appear after 1.5 s, turn completed or ended and stay about 4 s before leaving; the header stays one line; clicking the finished count opens the recent jobs. All four environment buttons show in full.

## 2.4.0 · 2026-11-21

- Windows、Node 24：328 项自动化测试通过，`npm run check` 通过。新增测试覆盖展示卡分组（回复文字、交互卡和新一轮会断开分组）、同一张卡内逐条审批、退回后原卡等待重拟、「其余全部按此设置」、完成与放弃归档、模型在验收未勾完时不能归档、归档后原话不再参与覆盖检查、T 编号记录的读写与只给模型最近 8 条，以及输入框上方的任务条。
- DSH 桌面版 0.2.2-rc.5（deepseek-flash）实测两个任务：6 条与 5 条条目在同一张卡里逐条出现，确认后 2 秒内显示下一条；「其余全部按此设置」后审批卡收成一行，任务出现在输入框上方并可展开勾选；模型连续发出的两张展示卡并排；模型调用 complete 与点击「完成并归档」都写入了 T 编号并留下可收起的回执；特点卡片页显示本次任务与过往任务。测试中发现并修复：模型在验收未勾完时归档、自拟问题时看不到条目原文、展开的任务条被输入框遮挡。测试写入的 T 记录已从工作区删除。

- Windows and Node 24: 328 automated tests and `npm run check` pass. New tests cover display card grouping (broken by reply text, interactive cards and new turns), item-by-item review in one card, waiting in place for a redraft, confirming the rest, completing and dropping tasks, refusing a model completion with open acceptance items, leaving archived messages out of coverage, the T record with only the newest 8 in the prompt, and the task bar above the composer.
- DSH desktop 0.2.2-rc.5 (deepseek-flash), two tasks: 6 and 5 items appeared one by one in a single card, the next within 2 seconds of each decision; after confirming the rest the review folded to one line and the task appeared above the composer, expandable and checkable; two display cards posted in a row paired up; both the model's complete and the Complete and archive button recorded a T entry and left a foldable receipt; the Project cards view showed the current and past tasks. Found and fixed during the run: completion with open acceptance items, a hidden item text under model-written questions, and the expanded task bar under the composer. The test T entries were removed from the workspace.

## 2.3.4 · 2026-11-21

- Windows、Node 24：322 项自动化测试通过。测试覆盖候选版本选择、过期审批、提案合并、退回重拟和逐张询问。
- 使用 DSH 0.2.2-rc.5 的 Web 界面与预设候选内容实测：分别选择第二个任务版本和第二个项目版本，核对任务条目与 PROJECT-CARDS.md 的实际内容，刷新后所选答案仍在原位。自填意见后的修订稿单独询问。

- Windows and Node 24: 322 automated tests passed, covering candidate selection, stale approvals, rebasing proposals, revisions and sequential review.
- Browser checks on DSH 0.2.2-rc.5 used fixture-authored drafts. Selecting the second task and project options wrote the corresponding content and kept the decisions visible after reload. Custom feedback led to a separate review of the revised draft.

## 2.3.0 · 2026-11-20

- Windows、Node 24，306 项自动化测试通过，`npm run check` 通过。新增测试覆盖环境复制（不含会话与记忆）、残留目录清理、启动参数、桌面版 CLI 查找、侧栏命令、`virtual_dsh` 工具与审批（每个对话一次）、状态推送和对话记录摘要。
- DSH 桌面版 0.2.2-rc.5：用户从侧栏启动虚拟 DSH，插件、Skill 与设置和真实环境一致；停止按钮确实结束进程，再次启动得到全新实例。模型操作虚拟 DSH 的功能由用户试用，未发现问题。
- 通过 Web API 在未登录的虚拟 DSH 中发起对话：会话创建、消息送达和事件读取正常，该轮以模型请求错误结束，符合预期。新侧栏布局在桌面版中截图核对。

- Windows, Node 24: 306 automated tests and `npm run check` pass. New tests cover environment mirroring without sessions or memory, sweeping leftovers, launcher arguments, desktop CLI lookup, the panel command, the `virtual_dsh` tool with one approval per conversation, status pushes and transcript summaries.
- DSH desktop 0.2.2-rc.5: the user started the virtual DSH from the side panel with the same plugins, skills and settings; Stop ended it and a new start was fresh. The user also tried the model-driven controls without finding problems.
- A test conversation through the Web API in a signed-out virtual DSH created the session, delivered the message and read the events; the turn ended with the expected model request error. The compact panel was checked in the desktop app.

## 2.2.0 · 2026-11-20

- Windows、Node 24，296 项自动化测试通过。客户端构建一致性和 10 种环境组合通过检查。
- 真实 DSH 0.2.2-rc.1 分别以普通深度 PTC 和深度创造模式加载。六篇新增 Skill 的正文和示例可读取，创造工具按开关挂载。
- 两个独立 Web 预览并行运行，一个测试插件使所在进程以退出码 37 终止后，另一实例仍返回 HTTP 200。Chrome 加载了打包插件的客户端。
- 科学图表生成器的 SVG、CSV 和结果卡片使用同一组数据；办公生成器的 Excel 与 Word 汇总值一致。前端示例在 Chrome 验证了延迟响应、错误恢复和窄屏布局。此次验证未测真实模型的汇报频率。

## 2.1.0 · 2026-11-19

Windows、Node 24 与 DSH 桌面版 0.2.2-rc.5（deepseek-flash），285 项自动化测试通过，`npm run check` 通过。

| 场景 | 观察 |
| --- | --- |
| 杂乱的出行请求（目标、约束、验收与客套话混在一条） | 模型在作答前主动整理出 9 条，覆盖 10/10 段；对「1500 是否两人合计」记为推断，并在回答里说明这个假设。 |
| 确认并精简后追问 | 会话日志中原话节点被 `replace` 为替身，原事件保留；后续回答仍遵守预算和饮食约束。 |
| 防偷懒提醒 | 模型首次调用出错、尚未整理时触发一次提醒。 |
| 提问卡回答 | 模型收到 `[Card answer: …]` 加 `city = philadelphia «费城»` 的结构化消息；聊天显示为一行。 |
| 工具参数 | 修复前 `ask_user` 等工具在 SDK 中为 `unknown`，一次提问卡花 2 分 31 秒试参数；修复后首次调用成功。 |
| 缓存 | 任务卡改走上下文快照前后，同一对话每次更新的未缓存输入：18,769 / 18,389 / 18,477 → 2,635 / 647 / 597；第 1 轮结束时上下文 69.4k → 32.7k。精简原话会让其后的前缀重算一次（本例 12,490）。 |

以上为单次实测个例，不代表模型稳定的成功率。

- Windows, Node 24, DSH desktop 0.2.2-rc.5 (deepseek-flash): 285 automated tests and `npm run check` pass.
- Live: the model filed a scattered request before answering (10/10 clauses covered), condensing replaced the message node while keeping the original event, card answers arrived in the structured form, the card tools' arguments are typed again, and moving the brief into the context snapshot cut uncached input per update from about 18,500 to 600–2,600 tokens. Single observed runs, not a success-rate evaluation.

## 2.0.0 · 2026-11-18

Windows、Node 24 与 DSH 0.2.2-rc.1，263 项自动化测试通过。隔离宿主验证了面板子代理提问、接收回答、提交提案及面板审批，也验证了 PowerShell、WSL、受限调用拒绝、第三方工具替换和预设降级。

通过 DSH 的 deepseek-account 路由使用 deepseek-flash（high）运行临时项目。以下为个例观察。汇报间隔按宿主提交助手消息的时间计量，包含工具等待，不代表流式界面首字延迟。

| 场景 | 观察 |
| --- | --- |
| 空设定项目 | 模型主动提问并生成带选项的仓库诊断卡；首问涉及当前任务方向，用户未回答，未产生获批设定。 |
| 排查空输入错误 | 一次运行有 6 条可见助手消息，最长记录间隔约 12.7 秒。实际验证空输入与普通输入并生成结果表。 |
| 三个版本的延迟 | 实际展示 48、35、29 ms，使用指标、条形图和表格，指出 v3 最快。 |
| 格式选择 | 早期运行使用宿主提问工具，在无人回答时等待约 120 秒。补充非阻塞卡片调用示例后，同一问题复测生成两按钮选择卡，约 24 秒交回控制。该次 4 次工具调用仅有最后一条可见文字，汇报提醒仍依赖模型执行。 |
| 修改已有功能 | 在修复空数组之前引用 F1，并在同一张结果卡汇总新行为和非空均值的回归验证。个别首条汇报使用英文。 |

复测入口为 `node scripts/check-parity.mjs live`，需设置 `PTC_RUNTIME_MODULES` 并有可用的 DSH 登录。可附加 setup、investigation、display、choice、regression 仅运行选定场景。每次生成新的临时工作区和结果 JSON。

## 1.9.9 · 2026-11-17

- Windows、Node 24.18.0：258 项自动化测试通过。验证过期卡片按钮、卡片设置关闭、项目文件外部修改、保留 Markdown 和未提交草稿、按需 Skill 样板及预设恢复。
- 实际 DSH 0.2.2-rc.1（隔离配置）：从卡片入口执行真实 PowerShell 和 WSL Bash 命令，验证宿主策略拒绝以及受限 WSL 拒绝。通过项目卡片命令创建设定、调用工具提出修改，再从宿主命令审批。核对工具作用域、预设声明更新、兼容降级与第三方工具按需加载。工具替换覆盖 Shell、非 Shell 工具、宿主继承与后加载的模拟提供者。
- 界面交互由客户端组件测试覆盖。上述宿主测试无需模型调用。此轮未验证 macOS 或 Linux 的原生桌面交互，也未评估提示词改写对模型任务成功率的影响。

- Windows, Node 24.18.0: 258 automated tests passed. Coverage includes stale buttons, the conversation-card switch, external file edits, Markdown and draft preservation, on-demand skill examples, and preset recovery.
- Installed DSH 0.2.2-rc.1 (isolated profiles): card commands ran in PowerShell and WSL Bash, honored host policy, and refused confined WSL execution. Host commands and the project tool covered settings creation, proposal and approval. Composition checks covered tool scope, upstream refresh, fallback and on-demand external tools. Tool overrides covered a shell, a non-shell tool, inherited registrations and a stand-in provider loaded later.
- Client behavior was verified with component tests; host checks required no model calls. Native macOS/Linux desktop interaction and model task success after the prompt rewrite were outside this run.

## 历史记录 / Earlier releases

> 1.9.5 启动与特效性能：210 项自动化测试及结构检查通过。新增覆盖：宿主服务永不就绪时 apply() 立即返回；预设仍在后台发布；深度 PTC 的 resolve 会等到首次发布完成，其他预设不等待；两个深度 PTC 会话之间切换时特效属性不被摘除；特效样式不包含宿主配色变量、字体、全站控件规则或通配元素规则。在本地 DSH 0.2.2-rc.1 测试 profile 中：启动正常，预设注册；开启特效时宿主变量（背景、文字、字体）与关闭时一致；4 个深度 PTC 会话之间切换，特效属性翻转 0 次。浏览器窗格处于隐藏状态，页面不渲染，因此未测量切换耗时。
> Version 1.9.5 startup and effects performance: 210 tests and structural checks pass. New coverage: apply() returns at once when host services never become ready; the preset still publishes in the background; a Deep PTC resolve waits for the first publication while other presets do not; switching between two Deep PTC conversations never removes the effects attribute; the effects stylesheet contains no host colour tokens, fonts, page-wide control rules or universal rules. In a local DSH 0.2.2-rc.1 test profile, boot succeeded and the preset registered; host background, label and font variables were identical with effects on and off; moving among four Deep PTC conversations flipped the effects attribute 0 times. The browser pane was hidden, so the page did not render and switch timing was not measured.

> 1.9.4 胶囊位置与面板宽度：205 项自动化测试及结构检查通过。新增覆盖：默认位置、dsh-claude-style 下胶囊移入工具栏且两处胶囊控制同一面板、隐藏后右侧栏引导出现并可打开面板、位置偏好持久化、左边缘拖动/方向键/双击调整宽度及上下限、右下角挂件留白。在本地 DSH 0.2.2-rc.1 测试 profile 中实测：拖动后面板由 280px 变为 482px，对话区边距同步，宽度被记住；用 claude-style 的页面标记模拟时，胶囊与模型选择器、发送按钮同处一行；窄屏浮动面板保留拖动边缘；客户端无本插件报错。未与 dsh-claude-style、dsh-whale-widget 实际同装运行；10 个界面插件为发布包静态核对，见 [协作说明](COMPATIBILITY.md)。
> Version 1.9.4 capsule position and panel width: 205 tests and structural checks pass, covering default placement, the toolbar capsule beside dsh-claude-style controlling the same panel, the sidebar guide entry when hidden, remembered placement, edge drag/keys/double-click resizing with bounds, and the corner-widget inset. In a local DSH 0.2.2-rc.1 test profile, dragging widened the panel from 280px to 482px with the conversation margin following and the width remembered; with dsh-claude-style's page marker simulated, the capsule shared the toolbar row with the model selector and send button; the floating panel kept its resize edge; no client errors from this plugin. dsh-claude-style and dsh-whale-widget were not installed alongside; the ten UI plugins were reviewed statically from their published packages.

> 1.9.3 界面调整：201 项自动化测试及结构检查通过。输出文件按钮覆盖普通/折叠列表、所属会话、相对/Windows/UNC 路径、中文及特殊字符、旧版预览接口和打开失败后的恢复。另使用真实 DSH Desktop 0.2.2-rc.2 文件地址解析器确认四类路径可由当前面板的打开函数正确还原。子代理行保留状态指示与辅助阅读标签，可见内容仅为名称和同一行右侧的用时。未做整窗目视验收。
> Version 1.9.3 UI changes: 201 tests and structural checks pass. Output-opening coverage includes folded entries, owning sessions, path encodings, the older viewer API and failure recovery. The actual DSH Desktop 0.2.2-rc.2 file-address parser correctly decodes four path cases generated by the current panel opener. Subagent rows retain indicators and accessible state labels, with only the name and right-aligned duration visible. No full-window visual review was performed.

> 2026-11-12 插件协作验证：已发布包的实际注册代码在隔离服务上下文中注册 DrawAI 0.4.6 的 19 个工具、归藏设计 0.1.4 的 2 个工具和 Agentero host 0.1.8 的 5 个工具。使用桌面宿主 0.2.2-rc.2 的实际参数校验器及 TypeScript / Python SDK 渲染器，26 个工具的发现和选用路径通过。7 条技能全文读取通过；DrawAI 临时文件的读→改→回读、SVG 导出及旧 revision 拒写通过。修复前连续三次旧 revision 拒写会误隔离改图工具；通用分类修复后文件保持不变、工具仍可用，最新 revision 写入通过。新增两项回归测试，全部 199 项通过。context 为源码接口核对。完整来源、版本和未验证项目见 [协作说明](COMPATIBILITY.md)。未做浏览器/模型/外部 CLI/视频端到端验证。
> Plugin workflow verification: 26 actual published tool definitions passed isolated registration, host 0.2.2-rc.2 schema validation, Deep PTC selection and both host SDK renderers. Seven skill contents, DrawAI read/edit/readback and SVG export passed. Three stale-revision rejections reproduced incorrect quarantine before the generic conflict-classification fix; afterwards safe rejection and a fresh-revision write passed. All 199 tests pass, including two new regressions. Context received source review. See the linked report for versions and limits; no browser, model, external CLI or video end-to-end test was performed.

> 2026-11-12 的本地修订通过 197 项自动化测试。新增覆盖独立侧边面板的收起、缩放和原生侧栏全屏避让，空白会话选择 Deep PTC 后的工具门禁与 Skill 投影，以及通用 SSH / DSH Go 资料复制。本机 DSH Desktop 0.2.2-rc.2 的实际选择方法允许空白会话切换，并拒绝首轮已开始后的切换。新布局尚未做整窗目视验证，也未连接真实 SSH 主机或手机。
> The local revision on 2026-11-12 passes 197 tests, including side-panel collapse, resizing and fullscreen avoidance, command gates and skill state after blank-session selection, and SSH / DSH Go information copying. The installed DSH Desktop 0.2.2-rc.2 selection method accepts blank-session changes and refuses them once a turn has started. The new layout has no full-window visual check, and no real SSH host or phone was connected.

> 1.9.0 在 Windows 和 Node 24 上通过 191 项自动化测试，新增输出文件与 SSH 记录、应用商店 PowerShell 识别、安全模式判定、右侧栏页签和设置页。另在隔离的测试 profile 中启动 DSH 0.2.2-rc.1 Web 界面实测：设置左导航只有一个「Agent 预设」并新增「深度 PTC」页；模式选择器显示本地化名称与当前环境；右侧栏引导页列出「深度 PTC」，页签内容完整；胶囊位于输入区停靠位，点击可展开已收起的右侧栏；右侧栏全屏时胶囊被遮住，不再悬浮；客户端无本插件报错。未在测试中发送消息，因此输出文件与 SSH 记录的实际写入只由自动化测试覆盖。下方保留 1.7.3 的桌面实测记录。
> Version 1.9.0 passes 191 automated tests on Windows and Node 24, adding output-file and SSH activity, Microsoft Store PowerShell discovery, safe-mode diagnosis, the right sidebar tab and the settings page. A DSH 0.2.2-rc.1 Web UI run in an isolated test profile confirmed one Agent presets entry plus the new Deep PTC page in settings, the localized preset label with its environment, the Deep PTC tab on the right sidebar guide with complete content, the capsule in the composer dock opening a collapsed sidebar, the capsule covered rather than floating over a fullscreen sidebar, and no client errors from this plugin. No message was sent, so recorded outputs and SSH activity are covered by automated tests only. The desktop audits below document 1.7.3.

日期 / Date: 2026-11-05。测试宿主：Windows 桌面 DSH 0.2.2-rc.1 + WSL Ubuntu、Node 24。此版本是测试样本，运行时不据此固定工具清单。

## 中文

本版修复官方工具被旧隔离记录误拦、工具来源缓存不更新、暂停检测误判、缺失可执行程序误分类、大 schema 无法加载、适配失败后残留部分注册，以及重载按钮依赖缺失和网关返回结构处理错误。官方预设优先从运行宿主公开注册表读取，接口不可用时查找实际安装声明；仅最终兜底使用快照并告警。声明变化自动更新新预设，不强切换旧会话。

| 检查 | 汇总结果 |
| --- | --- |
| 自动化回归 | 77 项全通过；暂停检测另含 125 条断言用例，0 不符 |
| 官方适配 | 隔离宿主实际提供的 28 个官方工具身份、参数和可见性对照通过；官方工具不隔离，来源不明工具保留可用 |
| 动态更新 | 运行中改变官方声明，新增能力自动进入新预设；旧作用域保持不变。公开注册表变更与来源缓存刷新测试通过 |
| 降级与协作 | 可选模块/服务缺失、外部插件故障、自身适配失败时，官方 PTC 保持可用；部分注册回滚、大 schema 完整披露通过 |
| 桌面实测 A | 日志记录 43 次调用、19 种工具（含目录入口）。文件、图片、搜索、shell、job、联网和目标工具正常；4 次有意读取不存在文件失败后，官方 read 仍正常 |
| 桌面实测 B | 普通 subagent、fork、代理列表、限时提问正常；自有 WSL job 取消后 Linux PID 已消失。对子代理 UUID 使用 teammate 通信接口不满足前置条件，按此记录，不归因插件故障 |
| 真实插话 | 自动在真实命令开始约 1 秒后发送消息，调用约 2 秒后返回后台 job，原命令继续并完成；区别于伪造事件的单元测试 |
| 重载按钮 | 实际桌面点击成功，界面和会话命令日志均确认；不触发模型调用、不终止后台任务 |
| 打包 | 干净目录中在宿主依赖图下加载通过；交接文档与原始审计数据不进入发行包 |

边界：静态暂停检测不是完整语言解释器，未知时长放行；任意 `run_code`、同步子进程和长 workflow 内部等待不能保证被插话提前结束，应使用受管理的后台任务。`wsl -- sleep 20` 的实际暂停仍被拒绝。实际桌面未提供 workflow；未为测试创建真实定时任务/工作树，未在 macOS 真机执行。报告不宣称穷尽所有 bug 或全部第三方插件组合。

## English

The release fixes stale official-tool quarantine, source-cache refresh, false pause detection, missing-executable classification, oversized schema disclosure, partial registration rollback, and the composer's reset dependency/response handling. It prefers the running host's public PTC registry, discovers installed declarations as fallback, and warns before using a bundled snapshot. Changed declarations refresh new generations without switching leased sessions.

77 regression tests pass, including a 125-case pause table. Actual-host comparison covers the 28 official capabilities and their identity, schema and visibility. Missing optional services, incompatible plugins and adapter failures preserve official operation. Live declaration changes and registration rollback pass.

Desktop audit A records 43 calls across 19 tool names, including the directory; four intentional missing-file reads do not disable official read. File/image/search/shell/job/web/goal operations succeed. Audit B covers subagents, fork, lists and timed questions; cancelling the owned WSL job removes its Linux PID. Teammate-only communication with a subagent UUID is recorded as an unmet precondition, not a plugin defect.

A real interjection sent about one second after command start releases its foreground wait about two seconds later; the job continues and completes. The actual composer reset button and command log both confirm success. Clean-package loading passes; private handoffs and raw session logs are excluded.

Limits: static pause detection is not a full interpreter; unresolved waits pass through. Arbitrary run_code/synchronous/workflow waits cannot guarantee early steering. Use managed jobs. The real `wsl -- sleep 20` pause remains blocked. No workflow was exposed in the desktop session; live schedules/worktrees and native macOS were not exercised. This is bounded coverage, not a universal defect-free claim.
