# HOST-PROBE — 宿主触点实录（Lead 模式设计依据）

来源：对运行中的宿主做 cordis_inspect_query（host 侧 Service.listService / Event.listEvents，只读）。
Service 全目录（107 项）的截断转储：
`C:\Users\Administrator\AppData\Local\Temp\dsh-spill-EZcbOi\session-638c807264f4\efe2c9a40a22-cordis_inspect_query.txt`
本文件只记录 Lead 模式用到的子集，全部为宿主原文语义的压缩转写。
版本口径修正：repo HEAD = 插件 v1.9.8（早期记录 1.9.5 作废；b34b323 快照，29 文件子集已字节级落盘）。

## 1. jobs 服务（`ctx.jobs`，抽象 JobService，一 context 一实现）

访问：`ctx.get("jobs")`（可选，需 undefined 检查）或硬注入 `inject: ['jobs']`。

方法（签名照抄）：
- `start(spec: JobSpec): JobId` — id 形如 `<kind>-<short-uuid>`；kind 目前只有 `bash`。预检失败不留痕。**没有任何已 attach 的 controller 服务于该 owner 时，start 直接拒绝**（owner 相对、按 scope 判定）。
- `list(caller?: SessionId): JobView[]` — caller 拥有的 + 无主任务，按注册序。
- `get(id, caller?): JobView` — 不动游标。
- `read(id, caller?): JobRead` — **消费模型游标**（看门狗禁止用它判活）。
- `readAt(id, from: number, caller?): JobOutputRead {chunks,next,lossy}` — 绝对字节偏移、**不移动模型游标** → 看门狗检查输出活动的正规通道。
- `kill(id, caller?, reason?): 'requested'|'already-finished'`
- `wait(id, timeoutMs, caller?, signal?): Promise<JobView>` — 不取消任务。
- `remove(id, caller?)` — 只能移除已结算的。
- `attachController(name): disposer`

`JobView`: `{ id, kind, label, owner?, outputLimitBytes?, status: 'running'|'stopping'|'completed'|'killed'|'failed', progress?, detail?, startedAt: number, finishedAt?: number, output: { total, earliest, spillPaths? } }`
→ **停滞检测**：`startedAt` + `output.total` 增量，无需碰输出内容。

`events: JobEvents` — `subscribe(filter: {owner} | {owners:'all'|'scope'}, listener): disposer`
`JobEvent`：`{type:'registered'|'progress'|'stopping'|'removed', job}` | `{type:'settled', job, cause:'producer'|'kill'|'teardown', awaited}` | `{type:'output', id, owner?, total}`
→ **`'output'` 事件流 = 任务活动信号**（D 模块 job 看门狗的事件源；不用轮询）。

## 2. jobController（仅 Web GUI 面板的 @Remote 车道）
`list({sessionId})` 全量帧流；`follow({jobId, from?})` 非消费输出流；`kill` 记为人类取消。
→ 团队面板卡的实时数据来源之一；模型侧一律走 ctx.jobs。

## 3. goals 服务（`ctx.goals`，session-log 持久）
`get(agent): GoalView|undefined`；`GoalView extends GoalSnapshot {id, revision, objective, phase:'active'|'paused'|'blocked'|'complete', blockedReason?:{code,message}, maxGoalRounds, roundsStarted, createdAt, updatedAt, activation:'armed'|'disarmed'}`。
写路径 `create/edit/pause/resume/complete/block/clear` 全部 CAS（`GoalRef{id,revision}`）。
事件：`goal/changed`（Scoped<Agent>）、`goal/activation-changed`。
→ 台账 objective 折叠源；**假完成守卫**决定拦 `update_goal` 工具（tools/pre-execute），不拦服务方法。

## 4. agentTeams 服务（以 Lead 的实时会话日志为后盾）
**现行只有 6 个方法**：`isEnabled(caller): boolean` / `setEnabled(agent, enabled)` / `createTask` / `getTask` / `listTasks` / `updateTask`。
`membership` / `tryMembership` / `listMembers` / `spawnTeammate` / `sendMessage` / `waitForChange` / `interrupt` **已从宿主删除**（官方 upgrade-guide："TeamMembership, TeamMemberView … are removed"，`spawn_teammate` 也删了，改用 `subagent` / `subagent_fork`）。
替代：`ctx.subagents.rootOf(caller): Agent` + `namesOf(agent): {self, parent?}`，团队 = 同一 root 下的 subagent 树；`ctx.agents.list()` 拿全部活体 Agent，活状态用 `AgentStatus = 'idle' | 'running'`（**没有 provisioning**；provisioning/failed 只出现在 Team 快照投影 `TeamMemberPhase` 里）。
`isEnabled` 实现是 `projection.stateOf(rootOf(caller).session).enabled === true`，而 `defaultEnabled` 默认 **false**，所以**未显式 setEnabled 的会话 isEnabled 恒 false**——它是「Team 工具开关」，不是身份判据（拿它当 isLead 会永久把 Lead 判成非 Lead）。
→ 名册/看板双轨：台账折叠会话事件（耐久），雷达用 `rootOf` + `agents.list()` 实时读（免解析工具参数）。

## 5. 关键事件（Event.listEvents 实录，名称逐字）
- `agent/pre-step`：**waterfall**。载荷 `{agent, messages: UserMessage[], turn, step, signal, modelSelection}`，next→PreStepDecision——可拒绝一步或**替换进入该步的消息**。← **LEAD LEDGER 锚注入点：每步重注入 ⇒ 天然免疫压缩**（决策：不再需要包 compaction）。**唯一有效的注入方式是返回新 decision**：`const d = await next(); if (d.kind !== 'enter') return d; return {...d, messages: [锚, ...d.messages]}`，并以 `{ prepend: true }` 注册；`dsh-agent-loop` 的 `preStep` 只用 waterfall 的结果（`return {...decision, assembly, selection, toolSet}`），`payload.messages` 不会被回读——改它是空操作，官方注入器（dsh-tmux-context / dsh-agent-instructions / dsh-repeat-tool-reminder）也都是这个写法。
- `agent/turn-stopping`：serial；触发条件“model owes no response (no live tool calls, no fresh steering)”。← C+ 防死停的观察点。**无否决权**（steer 是收件箱插入，不是否决）。
- `agent/status`（idle⇄running）、`agent/error`、`agent/created`/`disposed`；`agent/inbox/inserted|claimed|discarded`。
- `tools/pre-execute`：waterfall PreToolDecision：allow|deny|cancel|ask（exec: ToolExecution）。← **delegationGuard / 假完成守卫挂这里**（与 reachabilityGuard 同形状）。`tools/post-execute`(PostToolDecision)、`tools/result`（冻结终态观察者）。
- `session/event`：提交后 fire-and-forget 追加流；SessionEventMap 含 `turn/start|end`、`step/start|end`、`user/message`、`developer/message`、`assistant/message`、`tool/call {turn,step,callId,name,arguments:string}`、`tool/result {message, error?{name,code,reason?}, meta?}`。← 台账折叠源（cards-context 同款）。
- `fs/write-intent` / `fs/edit-intent` / `fs/delete-intent`：waterfall，`(target: FsTarget, actor: object|undefined, next)`。← 带 actor 的直写计数/拦截备选点。
- `system-prompt/assemble`：waterfall over PromptPresentation。← persona 之外锚的备选面。
- `workspace/session-activity`：waterfall“归档前该会话还有什么在跑”。← 面板集成点（session-activity.mjs 已在用）。
- `subagent/start|end`、`workflow/*`、`api-session/status`、`schedule/changed`、`commands/change`、`tools/change`。
- **compaction：不存在完成事件**（只有 `compaction/summary-error` waterfall 恢复钩子；服务面 = compactIfNeeded/compactNow/compactRegion）。→ 包 compaction 这条路不通，已用 pre-step 重注入替代。

## 6. 其它
- `tokenMeter.contextPressure(session): {pressureTokens, contextWindow}` — 面板预算显示可用。
- TBD-2 程序化唤醒——**已解决（1.10.0 空闲唤醒）**：走公开的服务面 `ctx.get('schedule').create({title, prompt, timing:{kind:'after', after_seconds}, target:{kind:'session', sessionId}}, actorSessionId)`（ScheduleService.create 非 Remote，插件侧可调；投递会创建/恢复目标会话 = 唤醒机制本身；session 目标须存在且不得是被委派子会话）。lib/lead/watchdog.mjs 的 scheduleWake 已接线（idleWake 默认开，无服务退化基线），投递自身引起的回合用 stateSignature 归因、不重置空闲计时。**次选候选保留**：`agent.inbox.nextStep.push({source:{kind:'user'}, content:⚠行})`（lib/reachable.mjs:10 在读该数组，:16-17 订阅 `agent/inbox/inserted`；宿主是否复读/是否需伴随事件仍未活体验证，作为低延迟升级路径备用）。基线不变：⚠ 行写台账头，下个 pre-step 必达。
- 并发铁律：开发并发 ≤2（lead + 同时最多 1 名队友）。
