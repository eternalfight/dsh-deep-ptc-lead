# LEAD-CONTRACT — 台账投影 / pre-step 身份锚 / persona 替换（接口契约）

作者 core-builder（task-1 产出）。依据：docs/HOST-PROBE.md（rev edc20442…）、docs/GUARD-SPEC.md（rev a2888781…）、工作副本 commit b34b3230（HEAD v1.9.8）的盘上 lib/*。本文是唯一接口真源：ledger/anchor/persona 的实现（task-2，core-builder）与 guard/watchdog/radar 的实现（task-4+，他人）都只依赖本文签名，不互读实现。

## 0. 归属边界
- core-builder（task-2）：`lib/lead/ledger.mjs`、`lib/lead/anchor.mjs`、`lib/lead/persona.mjs`、`test/lead-ledger.test.mjs`、`test/lead-anchor.test.mjs`（persona 纯函数的断言并入 anchor 测试文件）。
- lead：`lib/index.mjs` 接线与 Config 键（本文 §4）、侧栏设置卡键名同步（lib/client.js wave3）、`lib/official-names.mjs` 类 allowlist 若需新增插件名（本项目不新增 preset 行，理论无需改）。
- 他人（task-4+）：`lib/lead/guard.mjs`、`watchdog.mjs`、`radar.mjs`、`compaction.mjs`（签名见 §5）。
- 环境无执行器：全部代码写而不可运行；测试 node --test + assert 风格；lead 在执行器恢复后补跑。

## 1. 投影 `deepPtcLeadState`
注册方式照抄 lib/cards-context.mjs 模式：`ctx.plugin({ name:'deep-ptc-lead-layer', inject:['sessionProjections','tools'], apply:install }).await().catch(错误降级为 warn)` → `await ctx.sessionProjections.register({ key:'deepPtcLeadState', stateVersion:1, stateSchema:{parse}, init:blank, apply:fold, wire:{ viewSchema, view:state=>state, summary:false } })` + `ctx.effect(()=>()=>projection.dispose())`。折叠输入 = `session/event` 流的 SessionEventMap（`turn/start`、`tool/call {turn,step,callId,name,arguments:string}`、`tool/result {message,error?,meta?}`…；`arguments` 是字符串须 JSON.parse，失败视作中立工具）。持久化 `appendPluginRecord(session,LEAD_EVENT,state)`，其中 `LEAD_EVENT = 'plugin:dsh-deep-ptc-lead/lead'`（importHost('@deepseek-ai/dsh-session')，照 cards-context 可注入 sessionRecords 供测试）。**类型名必须匹配宿主的 `PLUGIN_RECORD_TYPE = /^plugin:[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/`，否则 `appendPluginRecord` 直接 throw，写回全废**（曾用裸名 `'deep-ptc-lead'`，静默失败三个版本）。`foldLead` 必须自己认这条记录（cards 的 `if (event.type !== CARDS_EVENT) return state` 模式），且在 `leadSession` 闸门**之前**处理——这条记录同时也是「会话在不可变创建头之后才选定 deep-ptc 预设」的唯一采纳通道。读取 `projection.stateOf(session) ?? blank()`，并在 `leadSession!==true` 时用 `isDeepPtcSession(ctx, session)` 复核；命中则缓存一份 `{...state, leadSession:true}` 并 `appendPluginRecord` 一条，使它落盘到投影缓存。

### 1.1 state v1（字段名即规范名；GUARD-SPEC 的 ledgerOf 返回体与此 1:1）
```js
{
  v: 1,
  leadSession: boolean,            // init(header) 时按 header.agentPreset==='deep-ptc' 置位；但空白会话的预设是创建头之后才选的，故 view() 还会用 agentPresets.presetForSession 复核并写回（见 §1）；fold 对 false 会话整体 no-op
  turn: number,
  objective: { text: string, status: 'none'|'active'|'paused'|'blocked'|'complete' },
  roster: [ { name, status, lastSeenAt } ],
  board:  [ { id, subject, status, owner, writeScopes: [], blockedBy: [] } ],
  jobs:   [ { id, kind, purpose, startedAt, status, lastActedAt, owner } ],  // cap 24（MAX_JOBS，结束行先淘汰）；owner 为会话 id，非本会话的 registered 不入账（JOB_FOREIGN_SESSION）
  directWork: { count: number, lastTool?: string, overrides: number, turn: number, files: string[] },
  nudges: { jobStall?: Record<jobId, { warnedAt: number }>, idleWarnedAt?: number[], escalated?: boolean },
  lastTaskGetAt?: number,
  alerts: string[],                // ⚠ 行区：看门狗唯一注入通道（HOST-PROBE §6）；renderLedger 渲染
  seen: string[]                   // 已折叠 callId/eventId 去重memo，cap 64（折叠幂等保证）
}
```
等价映射（vs lead 最初 m00001 草拟命名 → 现规范名；GUARD-SPEC 判定表只依赖三个语义块 directWork / lastTaskGetAt / nudges）：`directWork.writes→count`、`directWork.sinceCoordinationEvent→删除`（协调动作直接把 count 归 0，轮次语义由 `directWork.turn` 承担）、`directWork.files→files: string[]`（cap 20，供 maxDirectFiles 与 §3 scopes 冲突用）；`nudges.count/lastAt→idleWarnedAt: number[]`；`jobs[].lastActedAt` 保留；新增 `lastTaskGetAt`、`alerts`、`seen`、`leadSession`。

### 1.2 折叠表（幂等：同 callId 重放不重复计；`seen` memo）
| 事件 | 更新 |
|---|---|
| `turn/start` | `turn=data.turn`；若轮次变化 → `directWork.overrides=0`（GUARD-SPEC §2 逃生通道计数按轮） |
| `subagent` / `subagent_fork` 的 `tool/call` | roster upsert `{name: args.label ?? args.name ?? args.description, status:null, lastSeenAt:ts}`（status 留空：活状态归 subagent 树，台账只记名字；`spawn_teammate` 已被宿主删除） |
| send_message / wait_agent / interrupt_agent 的 `tool/call` | roster[name].lastSeenAt=ts（status 未知则保持） |
| team_task_create result | board upsert（id 取 result.taskId/id；args.subject/write_scopes/blocked_by） |
| team_task_get | `lastTaskGetAt=ts`（假完成验收证据，GUARD-SPEC §4）；result 快照 upsert board 行 |
| team_task_list result | 整板替换（全量快照；按 id upsert 并剔除快照中不存在的 id） |
| team_task_update | claim→owner；complete→status='completed'；edit→subject/writeScopes；reopen→status='pending'；set_dependencies→blockedBy |
| create_goal / `goal/changed` 服务事件（ctx.goals） | objective.text/status（GoalView.phase 直映射） |
| todo_write | 条目并入 board，id=`todo:<index>`，status=pending/in_progress/completed（供「未认领」行与 next-action 优先级 §5 使用） |
| `ctx.jobs.events` `registered`/`settled`/`output` | jobs upsert {id,kind,label→purpose,startedAt,status,owner}；`output{id,total}` → lastActedAt=ts；settled→status（`job.status` 优先，否则 cause 映射 completed/killed/failed）并可用 `finishedAt` 刷新 lastActedAt。**两种形状都要认**：实时流是 `{type,job:view,cause,awaited}`（`view` 带 `owner`），会话日志是扁平 `{jobId,owner,kind,label,startedAt[,status,cause]}` —— 只读 `data.job` 会让重启重放一条行都建不起来（实测 job rows 0）。`owner !== leadSessionId` 的 registered 直接丢弃 |
| write/edit/ops_write_file/ops_edit_file/ops_replace/ops_copy/ops_move/ops_remove/ops_bash/bash/pwsh/zsh（= GUARD-SPEC §1 PRODUCTION） | `directWork.count+1`、lastTool=name、files push 规范化 path（args 的 path/file_path/target；cap 20）。shell 中纯 `git status|log|diff|show --stat`、`npm test|run check|run lint` 前缀 = VERIFICATION：count+1 但不重置、不拒绝（isVerificationCommand 保守前缀表，与 guard 共享同一实现约定） |
| **`tool/ptc-dispatch-start`（PTC 传输上的真实子调用）** | 同 PRODUCTION/COORDINATION 分类，但**按 `data.name` 判**、dedupe 用 `subCallId`。这是 PTC 会话里唯一能看到真实工具名的事件；`tool/call` 那一条永远是 `run_code` 包装（见下行） |
| run_code（= GUARD-SPEC §1 TRANSPORT） | **no-op**（既不计 production 也不计 coordination）：PTC 下它是传输层，不是一件活。旧实现把它当 PRODUCTION，导致连击每步 +1 而与实际动作无关、协调子调用全不可见、拒绝落在整个会话的工具面上（实测 486 连击 / 越权 0 / 连拒 7 次） |
| COORDINATION 集（GUARD-SPEC §1 全表，含 list_agents/team_task_*/goal 类/todo_write/plan/ask_user_question/schedule_*/subagent(_fork)/workflow/web_* /ops_read*/ops_glob/ops_grep/ops_stat/acp_status/cordis_inspect_* 等只读类） | `directWork.count=0` |
| update_goal（任意 action；含 complete 尝试） | 只更新 objective.status；**不改 count**（GUARD-SPEC §4 特判属 guard 职责，ledger 仅记账） |
| 中立工具（present/skill/render_ui/plugin_*/read/…）| no-op |
分类名表以 GUARD-SPEC §1 为规范源；ledger 内联一份字符串集（文件级 const），两处在 GUARD-SPEC 修订时同步。

### 1.3 模块签名（lib/lead/ledger.mjs）
```js
export function blankLeadState(header = {}) → state          // 纯函数；leadSession 由 header 推
export function foldLead(state, event) → state                // 纯函数折叠（含 seen 去重）；测试直测
export async function registerLeadLedger(ctx, config = {}) → {
  fold(session, event),      // 投影内部 + 供测试手工喂事件
  view(session),             // state ?? blank
  of(agent),                 // GUARD-SPEC ledgerOf：{ directWork, board, roster, jobs, nudges, lastTaskGetAt, alerts }
  setAlerts(session, lines), // 看门狗注入 ⚠ 行（整组替换，cap 4）
  mutate(session, updater),  // watchdog/radar 写 nudges（投影 store 写回，同 cards.mjs cardStore 通道）
  dispose()
}
```
内部另订 `ctx.jobs.events.subscribe({ owners:'scope' }, …)` 与 `ctx.on('goal/changed', …)`（两者均可能 undefined → 降级 warn，不抛）。

### 1.4 配置键（index.mjs Config 增补；与侧栏 lib/client.js 卡键名逐字一致）
`leadMode: 'off'|'advise'|'strict'`（默认 **advise**）、`maxDirectWrites=5`、`maxDirectFiles=3`、`maxOverridesPerTurn=3`、`idleNudgeMinutes=2`、`stallMinutes=5`、`falseCompletionGuard: boolean`（默认 true；GUARD-SPEC §6 独立开关）。

## 2. 身份锚（lib/lead/anchor.mjs）
- `export function renderLedger(state, { now = Date.now(), lang = 'zh', stallMinutes = 5, maxOverridesPerTurn = 3, night = null } = {}) → string`：**纯函数**，≤~400 token。`night` 由 `installLeadAnchor` 通过 `config.readNight(session)` 注入（夜班状态在独立投影里，ledger 看不到）；为 null 或 `phase !== 'running'` 时不出现夜班行。版式：
  1. 首行 `【LEAD LEDGER】身份五职责：拆解→分发→盯梢→验收→整合。刚刚发生过压缩时，以本块为准（不要凭记忆单干）。`
  2. `⚠` 行区：`state.alerts` 逐行（看门狗的 job 挂死/连击/升级提示；HOST-PROBE §6 唯一注入通道）。
  3. 目标行：objective.text（status）。
  4. 花名册行：`name:status`（附 min 年龄），cap 8。
  5. 看板行：ready-unclaimed ids 优先，`id→owner` 进行中行，cap 10。
  6. Jobs 行：`id label（age min）status`，cap 6；`now-lastActedAt > stallMinutes*60e3` 的行内附 `⚠stall`。
  7. 夜班行（仅 `night.phase === 'running'`）：`夜班：进行中，剩 N 分钟、第 X/Y 轮，清单 D/T（无人值守：不提问、不问确认，做完用 deep_night check 打勾）`。**这一行的存在意义**：夜班中途发生压缩时，模型若只看到一份没有夜班的账本，就会重新向用户要确认，而这正是夜班要消除的行为。
  8. 直写行：`直写连击 count（overrides overrides/max）`，**始终是最后一行**。
- `export function installLeadAnchor(ctx, ledger, config) → disposer`：`ctx.effect(() => ctx.on('agent/pre-step', async (payload, next) => …))`（照 lib/skill-context.mjs 挂载先例）。门控：`config.leadMode !== 'off'` && `isDeepPtcSession(ctx, payload.agent?.session)` && `isLead(payload.agent)`（`isLead` 默认实现 = `lib/lead/team.mjs` 的 `makeIsLead(ctx)`：`isDeepPtcSession(ctx, agent.session)` && `isTeamRoot(agent)`（无 `parentSession` 且 `origin !== 'subagent'`）；**不看 `agentTeams.isEnabled`**（那是 Team 工具开关，默认 false，会把所有 Lead 判成非 Lead），`membership`/`tryMembership` 已被宿主删除，config 可注入覆盖供测试——队友会话同样有 deep-ptc 投影，必须挡）。动作：先 `await next()` 拿到 decision，**只在 `decision.kind === 'enter'` 时**把 `renderLedger(ledger.view(session), {now})` 包成一条消息前置到 `decision.messages` 并原样返回 `{...decision, messages}`；注册时带 `{ prepend: true }`。**不得改 `payload.messages`**：dsh-agent-loop 的 `preStep` 只吃 waterfall 返回的 decision，payload 是私有副本，改它等于没注入（这是 1.10.x 里锚长期"挂载成功却不出现"的真实原因）。锚消息由 `lib/lead/anchor-message.mjs` 的 `createLeadAnchorMessage` 构造：优先用运行时 `createUserMessage`（它 mint id/role 并冻结），解析不到就本地 mint 同样形状——`{id, role:'user', content:[{type:'text',text}], source:{kind:'deep-ptc-lead', form:'snapshot', sections:[{name,text}]}}`；旧实现缺 id/role、文本放在 `content` 之外、`kind` 也不在 MessageSourceMap 的声明里。`decision.messages` 已有锚时不重复插入。任何异常 → 原样返回 decision。

## 3. persona 替换（lib/lead/persona.mjs）
- `export function leadPersonaText(lang = 'zh') → string`：完整替换节文本，节标题 `## You are the Team Lead`，内容含：身份五职责；委派循环（拆解→team_task_create→指派→盯梢→team_task_get 验收→complete）；**「差距→派生」决策树**——收口前跑差距检查，命中任一即派生/执行：①整合活（跨队友产物合并、最终 diff 审）②验证活（跑测试/验收证据缺失项）③衍生活（next-action 优先级：ready 未认领→pending 无阻塞→idle 队友+未分配→向用户交付）④三类皆空才允许亲自交付；固定话术见 GUARD-SPEC §2 与 §5 的 next-action 四条。
- `export function replaceDelegateSection(suffix, leadText) → string`：边界识别 = 从行首 `## Delegate deliberately` 到下一个行首 `## `（v1.9.8 中即 `## Honor the selected execution environment`；无下一节则至串尾）整节替换；幂等（已是 `## You are the Team Lead` 开头则原样返回）。
- **替换条件与挂载位（lead 接线，不在派生内）**：会话工具目录（`ctx.tools.definitions(exec.agent, exec.toolSet)`，lib/tool-compatibility.mjs 通道）含 team 工具（`subagent`、`team_task_create`、`send_message` 任一）且 `leadMode !== 'off'` → 换。**必须运行时换**（包装 `agentPresets.composedPreset`，照 lib/preset-compat.mjs 的 PATCH_MARK 幂等包装先例），`deriveDeepPtc`/`personaFrom` 派生结果与 `lib/model.mjs` 本体零改动 → `scripts/check.mjs` 的 persona 严格相等断言与派生快照校验天然通过，check.mjs 无需改。

## 4. apply(ctx,config) 挂载草图（注释形式；index.mjs 逻辑改动属 lead scope，本文件只给形状）
```js
// apply(ctx, config) 尾部、presetLifecycle 注册之前（与 applyActivity 平级）：
// const leadConfig = {
//   leadMode: config.leadMode ?? 'advise', maxDirectWrites: config.maxDirectWrites ?? 5,
//   maxDirectFiles: config.maxDirectFiles ?? 3, maxOverridesPerTurn: config.maxOverridesPerTurn ?? 3,
//   idleNudgeMinutes: config.idleNudgeMinutes ?? 2, stallMinutes: config.stallMinutes ?? 5,
//   falseCompletionGuard: config.falseCompletionGuard ?? true,
// };
// if (leadConfig.leadMode !== 'off') {
//   const ledger = await registerLeadLedger(ctx, leadConfig);
//   ctx.effect(() => installLeadAnchor(ctx, ledger, leadConfig));
// }
// task-4：const dg = delegationGuard(leadConfig, ledger?.of, () => ctx.get('agentTeams'), lang);
// ctx 'tools/pre-execute' guard：先 leadFalseCompletionGuard(...)（§4 先于 §2 分类，off 模式也挂），
// 再 dg（leadMode==='off' 时不挂 dg）。
// persona 换节：composedPreset 包装（§3），在 installPresetCompat 之后叠加。
```

## 5. 预留模块签名（他人实现；改动需回本文修订）
```js
// lib/lead/watchdog.mjs
installLeadWatchdog(ctx, ledger, config) → disposer
//   活源：ctx.jobs.events.subscribe({owners:'scope'},…)；{type:'output',id,total} 刷 lastActedAt；
//   停滞 = now − lastActedAt > stallMinutes*60e3（startedAt 兜底）→ ledger.setAlerts + nudges.jobStall 销账；
//   空闲 = agent/status idle + idleNudgeMinutes → nudges.idleWarnedAt；升级 = overrides≥max → nudges.escalated + ⚠ 行。
//   禁读 jobs.read（消费游标）；只用事件与 readAt(id,from)。
// lib/lead/guard.mjs
delegationGuard(config, ledgerOf, teamsOf = () => undefined, langOf = () => undefined)
  → (exec) => denialReason | undefined            // 与 lib/rules.mjs reachabilityGuard 同形状（GUARD-SPEC §2/§3）
leadFalseCompletionGuard(config, ledgerOf, teamsOf = () => undefined, langOf)
  → (exec) => denialReason | undefined            // update_goal(action==='complete') 特判（GUARD-SPEC §4）；leadMode=off 仍挂
// lib/lead/radar.mjs
installLeadRadar(ctx, ledger, config) → { snapshot(agent) }
//   subagents.rootOf + agents.list 实时读（HOST-PROBE §4）与台账折叠双轨；升级行转卡片经 ledger.setAlerts。
// lib/lead/compaction.mjs
installLeadCompaction() → undefined               // RESERVED no-op：compaction 无完成事件（HOST-PROBE §5），
                                                  // pre-step 重注入已覆盖；仅留 compaction/summary-error 钩子扩展位。
```

## 6. 宿主 TBD 状态（HOST-PROBE 对应）
- TBD-1 程序化唤醒/steer 通道：**OPEN**（HOST-PROBE §6，无公开 self-inbox API）。基线=⚠ 行写 ledger 头、下个 pre-step 必达；唤醒 API（候选 schedule 一次性投递/sessionController append）落地时只改 watchdog，不动本契约。
- TBD-2 compaction 可包装性：**CLOSED—不可包装**（无完成事件，仅 compaction/summary-error 恢复钩子），已由 pre-step 锚替代。
- TBD-3 job 输出活动读取：**CLOSED**（JobEvents 'output' + JobView.output.total 增量 + readAt 非消费）。

## 7. 测试契约（task-2，node --test + assert，风格照 test/reachability.test.mjs / test/cards-context.test.mjs）
- `test/lead-ledger.test.mjs`：blankLeadState/foldLead 纯函数直测——tool/call+result 喂事件（arguments 为 JSON.stringify 字符串）、COORDINATION 重置、PRODUCTION 计数、VERIFICATION 不重置、update_goal(complete) 不改 count、team_task_get→lastTaskGetAt、todo→board、jobs 事件折叠（**实时 `{job}` 与日志扁平 `{jobId}` 两种形状各一组**）、settle 指向具名行而非首行、队友 job（`owner !== leadSessionId`）不入账、旧 `jobRule` 的 running 行退役、jobs cap 24（结束行先淘汰）、seen 重放幂等、turn 变化清 overrides、cap（files 20/seen 64/alerts 4）、非 deep-ptc 会话 no-op。
- `test/lead-anchor.test.mjs`：renderLedger 纯测（首行/⚠ 区存在与顺序/roster/ready ids/job 年龄/截断上限/长度 < 1600 字符）；pre-step 挂载用最小 fake ctx（ctx.on waterfall + effect，模式照 cards-context.test fakeHost）：旧锚剔除、每步恰一条、leadMode=off 与非 lead agent 不注入、异常透传 next；persona：replaceDelegateSection 边界/幂等 + leadPersonaText 含决策树关键词。

## 8. 子集与全量测试注意（lead m00377 定）
本工作区 `WS/dsh-deep-ptc-lead/` 是 **Lead 模块开发子集**：只含 commit b34b3230 的 29 个文件（package.json、compatibility.json、cordis.patch.yml、.gitignore、.gitattributes、lib/ 20 个 mjs+json、scripts/check.mjs、test/ 3 个）加本 docs/。原仓库还有 lib/client.js（135174B，侧栏设置卡，wave3）、CHANGELOG.md、README.md、test/fixtures/ptc-*.patch.yml、其余 lib/*（tool-policy、tool-catalog、tool-state、cards、upstream、base-snapshot 等被 import 的支撑模块在子集内缺失）。
**后果与规定**：package.json 的 test/check 脚本若 glob 全部文件（`node --test test/`、`node scripts/check.mjs`）在子集内会因缺依赖文件/fixture 失败——这是**预期内**的，不算 task-2 测试的失败。task-2 验收 = lead 在执行器恢复后、于**完整仓库**（git checkout b34b3230 + 叠加 lib/lead/ 与本 docs/）跑全量 `node --test` + `node scripts/check.mjs`（task-6 收口项）。子集内允许单文件跑 `node --test test/lead-ledger.test.mjs` 类直测（lead/anchor/persona 三模块零外部 import 依赖，见 §1.3/§2/§3 签名——只用 host 注入的 ctx 服务与 stdlib assert）。README/client.js 键名同步等留 wave 3/6，不在 task-2 取。

## 9. 夜班模式（lib/lead/night.mjs）
- 投影：`NIGHT_KEY = 'deepPtcNight'`、`NIGHT_EVENT = 'plugin:dsh-deep-ptc-lead/night'`、`STATE_VERSION = 1`、`phase ∈ off | running | wrapped`。折叠 `foldNight` 只认五类事件：`user/message`（`data.source.kind === 'user'` 才记 `lastUserAt`；目标轮 `source.kind === 'goal'` 不算）、`turn/start`（`zeroStreak = produced ? 0 : zeroStreak + 1`、`produced = false`、`goalRounds += 1`）、`tool/call` 与 `tool/ptc-dispatch-start`（命中 PRODUCTION 集才 `produced = true`）、`tool/result`（`isError === true || ok === false` 才按 sig 累计）、`NIGHT_EVENT`（整体替换，便于重放）。任何未识别的早退分支必须返回 `base`——返回入参会让首条 user/message 被丢掉。
- 点火闸门：`userJustSpoke(state)` = `state.lastUserAt > 0 && state.lastUserAt >= state.turnStartedAt`。`deep_night action=start` 在三种情况拒绝：设置里 `night.enabled === false`、已 running、用户这一轮没说话。start 必须带非空 `objective` 与非空 `checklist`。
- 四条硬预算 `evaluateBudget(state, now)`：`endsAt`（墙钟）、`goalRounds >= maxRounds`、`zeroStreak >= idleRounds`、`errors` 中任一 `count >= repeatErrors`。检查点在 `agent/pre-step`（先 `await next()`，再决定是否在 `decision.messages` 前置收工报告），**不依赖模型自觉**。
- 收工 `closeShift`：`buildReport` → `pauseGoal` → 写 `phase: 'wrapped'` → `deliver(agent, { text: NIGHT_MARK + report, summary: '夜班收工报告' }, 'deep-ptc-night')`。
- 工具 `deep_night` 五个 action：`start` / `status` / `check`（`done=cN` 打勾，未知 id 报错并列出已有 id）/ `stop` / `note`（追加 `decisions`，收工报告里的「夜里替你定了哪些主意」来源于此）。
- **装配签名与深度睡眠层同形**：`install(ctx, records_ = sessionRecords, { config, isLead })`，记录追加器作为第二参数注入（默认取 `../cards-context.mjs` 的 `sessionRecords`，内部走 importHost）。**禁止在模块顶层直接 importHost 宿主模块**：离开宿主模块树就会抛 `ERR_MODULE_NOT_FOUND`，测试也无法在没有宿主的机器上跑。
- 挂载：`lib/lead/mount.mjs` 的 optional 层循环里 `['./night.mjs', 'installLeadNight']`（该循环不 await，所以 `installLeadNight` 内部必须 try/catch 并 warn，否则是 unhandled rejection）。
- 锚点联动：`installLeadAnchor` 拿到 `config.readNight`（mount 里绑定到 `night.nightRuntime.read`），夜班 running 时把 `nightLine` 渲染进账本。夜班层没装上时读到的就是 `blankNight()`，锚点照常工作、只是没有夜班行。

## 10. 队友模型（teammate route，lib/model.mjs）
- **目标**：Lead 保持会话自己的模型，派出去的队友跑另一条路由；留空则跟随 Lead。
- **设置位置**：设置行（`dsh-deep-ptc-lead`）顶层三项，**不在 `lead` 之下**——它与 Lead 强度无关，只是派生预设时的输入：`teammateProvider` / `teammateModel` / `teammateReasoningEffort`，都是 `z.string().default('')`。`lib/index.mjs` 的 `settingsOf()` 原样带出。面板写入路径是 `['teammateProvider']` 这类**行级**路径（`test/panel-ui.test.mjs` 有断言），不是 `['lead', ...]`。
- **派生**：`teammateRoute(options)` 只接受**成对**的路由——provider 或 model 任一为空（trim 后）就返回 `undefined`，避免发布一条解析不了的 route。`applyTeammateRoute(plugins, options)` 把完整路由合并进官方 `tool-subagent` 行的 `agentOptions`（保留该行原有字段），返回可读报告（`provider/model`，带 effort 时附 `(effort)`）；找不到行时返回 `'no subagent row'` 并且**不造行**。`deriveDeepPtc` 在 persona 处理之后、safe 模式早退之前调用它，因此 safe 模式也带路由。报告字段 `report.teammateRoute`。
- **易错点**：`tool-subagent` 与 `tool-subagent-fork` **共用同一个包名** `@deepseek-ai/dsh-tool-subagent`，而 `findRow` 的 names 匹配会命中先遍历到的那一个（实测命中 fork 行）。所以这里**只按行 id 匹配再校验 name**。
- **为什么不需要 allowlist**：宿主 `requestedAgentOptions`（`@deepseek-ai/dsh-tool-subagent`）在调用方 `hasDelegationModelRequest(request)` 为假时直接返回 configured `agentOptions`，**不经过 `assertAllowedModelSelection`**；只有当调用本身指名 route 时才校验 `subagent/model-selection-policy`。所以插件层配置默认值不会被会话白名单挡下，用户也不必去开宿主那个 `subagentModelSelection` 设置。
- **刻意不覆盖的两处**：①`subagent_fork` —— `inheritsParentContext: true`，换模型会让父会话那段 KV 缓存作废；②`spawn_teammate`（Team 模式）—— 所属 `dsh-tool-agent-team` 的 `Config` 是空对象，没有任何模型参数入口，插件层无注入点。
- **测试**：`test/teammate-model.test.mjs` 6 项（成对校验、落点只在 spawn、重复派生以后者覆盖、无路由原样发布、safe 模式仍生效、缺行报错）+ `test/panel-ui.test.mjs` 2 项（行级写入路径、清空写空串回到跟随）。

### 10.1 面板控件（1.16.0 起是两级下拉框）
- **数据来源**：宿主的模型目录 RPC `remote.session.modelCatalog()`（客户端插件命名空间 `remote.session`，与输入框上方的模型选择器同源），返回 `{ok, value: {groups: [{id, name, models: [{id, name, badge?, reasoning?: {defaultEffort?, efforts: [{id, name}]}}]}]}}`。本插件通过 `ctx.inject(['remote', 'remote.session'], child => { REMOTE_SESSION.current = child; })` 拿到它（`src/client/index.js`），**不新增宿主依赖、不复用宿主的 ModelDirectory 实例**（那要 `remote.session` 的 sessionId 绑定与配额门，面板在设置页没有会话）。
- **懒加载与缓存**：`loadModelCatalog()` 只在设置页挂载时发一次请求，成功后在页面生命周期内复用同一份 `groups`（模块级 `MODEL_CATALOG`），失败或宿主没有该 RPC 时返回 `undefined`，控件退回原来的两个文本框——降级路径必须保留，因为不是每个宿主版本都提供这个 RPC。
- **选项值是扁平下标**：`modelRoutes(groups)` 把目录摊平成 `[{provider, model, providerName, modelName, entry}]`，`<option value>` 是这个数组的下标，渲染时用 `optgroup` 按 provider 分组。**不要用 `provider/model` 拼接字符串当 value**——id 里可能出现分隔符，且同一个下标在每次渲染时都能稳定对应同一条路由。
- **两级联动**：思考强度下拉的选项来自所选模型自己的 `entry.reasoning.efforts`。模型没声明 effort 时该下拉禁用并显示「该模型没有思考强度」；换模型时旧的 effort 只有在**新模型也列出同一级 id** 时才保留，否则清空交回模型默认。
- **一次落盘**：`saveRoute(provider, model, effort)` 一次 `form.mutate` 写三条（`teammateProvider` / `teammateModel` / `teammateReasoningEffort`），因为半条路由会让下一个 spawn 落在没有模型的 provider 上。模型本身未保存时界面上只有一个保存按钮（它把强度草稿一起带上），避免出现「先存模型再存强度」的两步陷阱。
- **旧路由可见**：保存过但当前目录没列出的路由，单独放进 `leadTeamStoredGroup` 的 `optgroup`（值 `routes.length - 1`），保证控制显示的就是当前生效的值，而不是显示成「跟随 Lead」。
- **测试**：`test/panel-ui.test.mjs` 用 `fixture({ routeCatalog })` 注入 `remote.session.modelCatalog()`，断言选项按 provider 分组、无 effort 的模型禁用强度框、一次保存写三条、旧路由出现在保留分组并被选中。
