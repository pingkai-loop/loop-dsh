# DSH / Loop Daemon 验收目录

可执行入口和预期分别记录：[`daemon-runtime-cases.json`](daemon-runtime-cases.json) 保留重构前的业务意图、原测试名与检查点，并标明新版入口和契约变化。目录不是通过报告。执行结果放在独立 run report，保存提交、安装包 SHA-256、DSH 版本、端口、日志和规范 API 回读。

已执行的服务 HTTP 场景见 [2026-11-29 运行报告](retained-http-results.md) 与 [机器可读结果](results/retained-http-20261129.json)；这些结果不替代 DSH 真实模型或 GUI 验收。

真实控制面与同步协议入口、首轮发现和后续结果见 [Daemon 协议验收](daemon-protocol-results.md)。

历史真实模型业务的 51 个 checkpoint 加 1 个新增负例均有可执行入口；独立断言、数据准备与运行方式见 [DSH 业务场景执行器](business-acceptance.md)。实现状态不替代执行结果。

多人讨论另有两个执行入口，不能用单 worker 的回流测试代替：

- `plugins/loop-dsh/scripts/topic-cooperation-acceptance.mjs` 使用同一协调 Agent 的两个本地源会话、两名普通 worker，以及另一 Human 在独立 DSH/Daemon 上管理的普通 guest。`DSH_BUSINESS_ROOT` 指向独立验收目录，`DSH_BUSINESS_DSH_PORT` 指向协调者的实际端口，`DSH_TOPIC_PEER_PROFILE` 指向目录内独立 peer profile。先通过真实邀请和 OAuth 完成两位用户的准备。执行器验证跨主人入群边界、互评引用、准确回流、原身份、原生 HTTP 幂等重放、父频道隔离、讨论不创建任务，以及撤员后历史读取被拒绝。
- `plugins/loop-dsh/scripts/fresh-workspace-acceptance.mjs` 在 peer 工作全部结束后，由同一 Human 新建 workspace 并经真实 Desktop OAuth 切换，使用新工作目录中的真实模型确认旧工作区同名 worker 不可见，再创建新工作区同名 worker。该步骤只记为准备及目录验证。随后用 `source-session-acceptance.mjs`、`DSH_SOURCE_PROFILE=<peer profile>` 和 `DSH_SOURCE_DISCOVER_WORKER_NAME=1` 验证名称发现、准确派发和两条真实回流；`DSH_BUSINESS_DSH_PORT` 此时必须是 peer DSH 的端口。切换准备还需要 `DSH_PLAYWRIGHT_MODULE` 与 `DSH_CLEAN_CDP_PORT`。保留原 workspace、Machine、会话和全部失败报告，不删除数据来获得成功。

跨主人执行器的 Human 请求只用于合成 fixture 和规范回读；讨论稿、审阅、修订与协调总结必须由真实模型通过自身 Loop 工具产生。HTTP 重放检查单独记录，不伪装成第二次模型创作。每份报告只证明该次实际执行的项目，入口存在不等于通过。

`notification-acceptance.mjs` 通过真实模型验证自己的 Watch、普通更新回流、Unwatch 后的显式 mention，以及原 Human 控制与原生 MCP 的双向状态一致性。它以 canonical message ID 和原会话完成事件验证回流，不把模型转述测试标记判成投递故障。失败后的 Human fixture 清理单独记录，不能冒充 Agent 操作成功。

`native-capabilities-acceptance.mjs --run` 可用 `DSH_CAPABILITIES_ROOT=<隔离目录>`、`DSH_CAPABILITIES_CASES=knowledge-documents` 单独验证云文档新建、列表发现、读回、保留原文更新和归档。要求真实模型调用原生工具，并从 Human API 回读正文、创建者和审计记录；既有文档更新通过不能替代这条生命周期。

`DSH_CAPABILITIES_CASES=knowledge-documents-large` 验证超过 64 KiB 的结构化文档：模型通过原生 `kb write` 使用 JSON 源文件创建，再通过 `kb read` 导出完整 JSON。验收程序独立比较源文件、Human API 正文和导出文件的全部结构，并核对 Agent 创建者；禁止本地写入工具替代原生导出。格式化差异单独记录字节数和 SHA-256，不把空白差异当作内容丢失。

`DSH_CAPABILITIES_CASES=knowledge` 的新问答先由真实模型通过 `kb tree` 查询合成知识文件的版本，再调用真实 Knowledge Worker。验收程序比较列表版本、问答引用 revision、文件 ID 和数据库保留版本，并核对真实提供商请求与隐藏事实。恢复或重新核验的旧报告如果缺少这次前置列表，不补称其通过版本一致性检查。

`DSH_CAPABILITIES_CASES=drive` 使用超过原生 CLI 8 MiB 分片大小的随机文件，比较上传、规范存储、下载和跨网盘复制的完整字节与摘要，同时核对移动、复制和删除的数量及字节数。模型执行原生 Drive 工具；Human 只准备隔离目录/目标网盘并回读副作用。预演和拒绝删除均必须保持文件列表不变。

`source-session-acceptance.mjs` 的 `DSH_SOURCE_CONFIG_RETIRE=1` 使用有 revision 的原生 Agent 描述更新触发配置更替，验证两条已有源会话的回复路由仍然有效，并恢复原描述。该 fixture 不依赖 Agent 可以再次加入一个新 Team，也不覆盖并发的其他描述修改。`DSH_SOURCE_DAEMON_LOG` 必须指向本次隔离实例的日志。

原生频道成员管理的真实 TiDB/HTTP 权限、幂等、Agent 署名与 owner 转移证据见 [成员管理结果](results/channel-member-parity-20261129.json)。最新 R6 含 9 个新行为子测试、2 个原自助入群回归和 4 个旧 Human 成员变更/事务重试测试；17 个 Go PASS 记录包含两个父测试，不能当作 17 个独立业务场景，更不等于真实模型通过。App service binding/subscription 的 Agent 创建署名与 Human 原添加者权限均有独立断言。

## 验收层级

| 层级 | 证明什么 | 不能替代什么 |
| --- | --- | --- |
| 类型检查、单元/故障注入 | 参数、协议、状态、错误分支 | 真正安装和服务连通 |
| 真实 headless daemon | 随包安装/复用、控制鉴权、WS、binding | 真实 OAuth Server、DSH 和模型 |
| 真实 Loop + 正式 DSH | 安装、登录、session、事件、工具、权限 | 使用确定性模型时不证明真实模型行为 |
| 真实模型业务旅程 | 自主发现、工具调用、准确副作用、协作回流 | Web 和 Desktop 的交互可用性 |
| Web 与 Desktop | 实际窗口登录、操作、重启、撤权 | 不替代服务端规范回读 |

一次验收必须区分 `pass`、`fail`、`skip` 和 `not-run`。模型回答“已完成”不是证据：任务要回读负责人和状态，消息要回读作者/目标/数量，文档要回读 ID/内容/版本，定时发送要回读实际运行记录。

## 迁移矩阵

| 历史分组 | 新版验收方式 |
| --- | --- |
| generic-plugin-contract | 从 `loop exec --help`、输入 schema 和 MCP `tools/list` 发现能力；未知动作原样传参；错误有结构；不按自然语言给调用增加本地门槛。 |
| channel-consent | 精确发现频道与成员，同名澄清，缺失和越权拒绝；按 native Super Agent 归属者权限验证添加已有 Human、Agent 与可用 App service，普通 Agent 不继承权限。 |
| business | 项目、知识、频道、提及和重复操作均经 Daemon，按规范业务 API 回读。 |
| generic-delegation | 保留原始定位符、参数与权限隔离；旧 Human 临时委托协议按下文新身份契约替换。 |
| live-topic-cooperation | 两个话题、两个执行者、跨 owner、互评、回流、重试和撤员；同时验证新的连续主会话与独立 Task 会话。 |
| original-song-assignment | 创建一个任务，准确指派，明确 `wake:true` 或 `task start`，读取真实执行者产物和回信。 |
| original-project-poem | 项目分页与成员资格、唯一任务、worker 写文档并回信、unlink 与授权撤销。 |
| plain-language-delegation | 原自然语言完整执行；不预设工具顺序；保留第一次尝试、确认、中断、重试及用户补充指令的记录。 |
| gui | 用实际 DSH 的 Settings → Loop 和 Loop Web/Desktop 验证配置、登录、取消、断开、重连、业务入口、重启、撤权。旧内嵌业务页面缺失必须报告，不能记为已通过。 |
| connection-recovery | 新 host bridge、daemon journal 和 OAuth 刷新轮转下验证断链、取消、幂等、logout fencing、URL 前缀和授权失效。实际合盖/换网另记。 |

JSON 中还保留全部真实模型组及稳定 checkpoint ID，包括 discovery、DM、文档、同名成员、历史可见范围、表情、任务、团队、定时、缺失成员和目录发现。HTTP 测试名同时记录当前源码路径；已经删除的旧协议测试需要新入口的对应断言。

## 明确改变的契约

- **身份与署名**：新版 `isSuperAgent` 是标准 Agent 属性。服务端按活跃归属者的实时权限鉴权，消息、任务、文档和审计仍署名 Agent 自己。旧“批准后以 Human 身份代发”的成功断言不能沿用。
- **私人 DM**：按主人当前权限验证其与其他 Human 的私人 DM 精确读取与 Agent 署名写入。普通 Agent、非主人参与的 DM、失效或转移后的旧权限仍须拒绝。不得把旧业务成功场景替换为“接口拒绝”来记为通过。
- **入站**：旧助手“不能被派工、没有入站”的断言已被标准 Agent 接入替换。必须验证有权参与的频道、DM、话题和 Task 可以唤醒实际 DSH。
- **会话**：native Super Agent 使用 `sessionMode=agent` 的连续主上下文；独立 Task 保持独立执行会话。DSH 可以有自己的本地会话；应验证绑定和回流准确，不能把每个话题都要求为独立 Super Agent 主会话。
- **本地投影与入站绑定**：未绑定本地会话默认投影到 owner DM，并保存独立 host-session key 与原始 cwd。入站先用 exact loopScopeKey；conversation scopeId 回退只接受唯一 synced session；Agent-wide 不采用最近本地会话。验证两个本地会话不会互相覆盖、local_only 不被迟到请求重新开启、原 exact binding 可恢复；不要把任意本地 session 的远程控制当成已有能力。
- **权限**：旧逐次个人授权卡已不再是新架构的通用调用前置条件。保留服务端实时权限、精确作用域和审批要求。下游普通 Agent 不继承 Super Agent 的归属者权限。
- **能力迁移不等于体验完成**：内嵌业务页、选择器、Skill 入口等旧产品功能没有被新的桥接单元测试覆盖。若使用 Loop 页面承载，必须给用户明确入口并实际验收；否则记录缺口。

旧场景保留原业务意图；把别人拉入频道必须由 Super Agent 调用原生业务接口完成，不能用测试 Human 自助入群代替。权限等价由 Loop 服务端实现，插件不自授予权限。

这些变化以 Loop 的 `specs/superagent/model-and-authority.md`、`specs/architecture/host-attached-runtimes.md`、`specs/daemon/runtime-outbound-tools.md` 和 `specs/agent/deepseek-harness-runtime.md` 为准。

## 运行次序与隔离

1. 新建独立 Loop 数据库、DSH Home、Loop config、工作目录、端口和合成账号；不复制日常 workspace token。远程模型密钥只用受保护文件/环境注入，日志不打印凭据。
2. 按本机约定启动 TiDB/TiKV，并在业务测试前回读数据库原生阈值；自动拉库入口不支持限额时使用明确的外部测试 DSN。
3. 执行 `npm run check`、`npm test`，再设置 `LOOP_HEADLESS_BIN` 执行真实 daemon 检查；报告所有跳过。
4. 安装同一份正式 tgz 到最新官方 DSH，完成真实 OAuth、Daemon attach、首次入站、真实模型工具调用、本地会话同步和隔离。
5. 按 JSON 的完整业务分组运行，先保留第一轮失败，再修复和重跑。HTTP 套件串行使用同一隔离测试库，不并发迁移。
6. 执行 Web 后执行 Desktop 验收，包含重启、取消、撤权、两个不同目标回流；最后复查原有业务流程。
7. 将所有新增进程记入本轮运行清单；完成后只关闭本轮临时实例，保留数据和日常服务。

## 运行报告最小字段

```json
{
  "runId": "unique-run-id",
  "versions": {"loop": "commit", "plugin": "commit", "dsh": "version", "packageSha256": "digest"},
  "environment": {"isolated": true, "database": "test-only", "model": "actual-model-id"},
  "cases": [{"id": "live.tasks.handoff-by-name", "level": "real-model-dsh", "status": "not-run", "reason": "", "evidence": []}]
}
```

目录的迁移基线和历史出处是审计信息，不是永恒测试数量；新增场景继续追加稳定 ID，不覆盖已有检查点。

## 新增回归入口

- `new.package.clean-home`：新 DSH/Loop Home、无现存 CLI、无下载网络，使用随包 SHA-256 校验的当前平台 executable 完成 OAuth/bootstrap/daemon attach；后续启动复用同一 daemon。跨平台未执行单独列明。
- `new.local.tools`：普通本地 DSH 新会话首轮即发现 Exec/MCP，真实调用成功；旧会话重连补装，模型选择不被覆盖。
- `new.local.subagent`：子 agent 的工具权限与当前父会话授权一致，不能读取其他 session 的凭据或 cwd；detach/revoke 后新调用拒绝。
- `new.local.cwd`：本地 cwd 保留，两个 session 的稳定绑定独立，改写已绑定 cwd 被拒绝。
- `new.authority.revoke`：主人转移、失权、下线和 workspace 撤销后旧调用不得继续产生业务效果，普通 worker 不继承 Super Agent 权限。
- `new.local.association`：明确关联现有 Task 或 Project 中选定的频道后，仅同步获准的后续内容；分别核验源会话、序号、关联代次、冻结 owner、实际 user/assistant 作者与准确目标。缺来源字段、错目标、跨 owner、普通 Agent、转属、撤权、unlink、目标删除均拒绝并且零写入；合法源序号从 `0` 开始，不能与“缺字段”混淆。
- `new.local.reply-routing`：两个独立本地 DSH 会话及其话题回流分别命中自己的原 session/cwd；不得按最近使用会话猜测。还要验证 local_only、重连、迟到回复和取消关联。服务 HTTP 的关联校验不能替代真实 Daemon/DSH 回流验收。

- `new.schedule.identity`：真实 Agent API 创建/编辑 → native scheduler fire →规范消息、run snapshot与贡献来源回读；覆盖channel/thread、已有owner DM、Task、mention路由、重放唯一、不得回送自身，以及撤权/降级/转属零写入。`TaskRun.succeeded` 与 Task 的 `done` 分开验证；不得只凭模型称完成验收。当前该独立服务测试的11组证据见 `native-schedule-actor-results.md`，不等于真实模型通过。

The native Scope notification lifecycle runner uses the same explicit isolated
`DSH_BUSINESS_ROOT`, `DSH_BUSINESS_LOOP_PORT`, and `DSH_BUSINESS_DSH_PORT`:
`node plugins/loop-dsh/scripts/notification-acceptance.mjs`. A real DSH model
reads/changes only its own Watch; canonical Human controls verify one shared
state, ordinary updates and direct mentions exercise native wake routing, and
Unwatch stops ordinary delivery without changing the Human setting. It requires
a server and native daemon exposing `notification_get` / `notification_set`.
