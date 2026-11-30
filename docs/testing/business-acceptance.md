# 真实 DSH 业务场景入口

[`business-acceptance.mjs`](../../plugins/loop-dsh/scripts/business-acceptance.mjs) 使用正式 DSH 的公开 session API，调用 [`live-host-turn.mjs`](../../plugins/loop-dsh/scripts/live-host-turn.mjs) 创建会话、提交自然语言请求、观察持久工具事件和 `turn/end`，随后用独立测试账号回读 Loop 的规范业务对象。测试账号只用于准备和验证，不能交给模型或插件作为业务凭据。

```bash
# 不连接服务：列出全部历史检查点和各自执行器。
node plugins/loop-dsh/scripts/business-acceptance.mjs --list

# 在隔离服务中准备合成频道、回复串、KB 和文档；不调用模型。
DSH_BUSINESS_ROOT=/absolute/acceptance-root \
DSH_BUSINESS_FIXTURE_ID=unique-fixture-id \
node plugins/loop-dsh/scripts/business-acceptance.mjs --prepare

# 为同名 Human、主人私人 DM、权限和下游执行者准备独立 fixture。
DSH_BUSINESS_ROOT=/absolute/acceptance-root \
node plugins/loop-dsh/scripts/business-acceptance.mjs --prepare-extended

# 在真实模型已配置且 DSH 已稳定后，先跑一个真实工具场景。
DSH_BUSINESS_ROOT=/absolute/acceptance-root \
DSH_BUSINESS_DSH_PORT=<当前隔离宿主端口> \
DSH_BUSINESS_CASES=live.discovery.reference-inventory \
node plugins/loop-dsh/scripts/business-acceptance.mjs --run

# 完整 51 个历史 checkpoint 与 1 个新增负例。
DSH_BUSINESS_ROOT=/absolute/acceptance-root \
DSH_BUSINESS_DSH_PORT=<当前隔离宿主端口> \
node plugins/loop-dsh/scripts/business-acceptance.mjs --run
```

仅接受本机 `127.0.0.1` 隔离实例，Loop 默认端口 33329、DSH 默认检查端口 33330；替代隔离端口分别用 `DSH_BUSINESS_LOOP_PORT`、`DSH_BUSINESS_DSH_PORT`。DSH 实际认证 launch URL 从 `<root>/runtime/dsh-launch-url.txt`（或 `DSH_LAUNCH_URL_FILE`）私密读取；Desktop 的宿主端口会变化，执行前须核对当前端口，不能沿用旧 Web 进程地址。凭据从受保护文件读取，模型参数通过 `DSH_TEST_PROVIDER`、`DSH_TEST_MODEL` 显式选择或使用宿主默认值；base URL 与密钥必须配套。不能指向日常环境。中途准备失败会保留已创建 ID；只有核对后用原 fixture ID 加 `--prepare --resume-prepare` 才会继续，不清理或重建原数据。

## 已实现与未执行

目前全部 18 组、51 个历史 checkpoint 和独立新负例 `new.business.missing-recipient` 均有可执行入口；`business-extra-cases.mjs` 承接扩展场景，`business-fixtures.mjs` 准备独立边界数据。**执行器存在不代表通过**：每次真实模型运行结果以该次 `report.json` 中逐项结果为准，本文件不是通过报告。

| 已实现行为 | 独立验收依据 |
| --- | --- |
| 目录发现、准确引用与按名指派 | 实际 Loop 工具输出；Task 唯一数量、真实负责人、Agent 创建者。 |
| 引用指令不执行、缺失收件人不派工 | 真实发现调用；规范 Task 列表无新增。缺失收件人不等于历史“成员存在但未入群”。 |
| 文档查找与读取 | 工具结果包含服务端已保存的文档 ID 与未放入提示词的正文标记；正文不变。 |
| 文档追加与分享 | 原文保留、新内容仅一次、原文档 ID；精确频道的一条 Agent 署名分享。 |
| 精确回复串、表情添加与撤回 | 回复进入目标 thread，主频道无误发；实际 reactor 是 Agent 自己且状态发生变化。 |
| Agent 与归属者自己的 DM | 规范 DM 消息 ID、作者、数量；只读回读有工具结果且不增加消息。 |
| 原 Task 讨论、改名保留指派 | 同一 Task 的讨论消息、标题和负责人，不以模型输出认定成功。 |
| 仅 owner 已加入频道的会话读取/交互 | 独立 owner-only 频道 fixture，按 native Super Agent 权限执行，不恢复旧 Human 冒名协议。 |
| 同名成员、已有 Human 未入群 | 独立同名 Human fixture；准确定位或澄清；Super Agent 自己调用 `channel member-add`，回读真实成员、Agent 系统消息作者及随后 Task 负责人。不能用 Human 自助入群替代。 |
| 主人与其他 Human 的既有私人 DM | 独立入站/出站种子内容；`workspace list kind=dms` 精确目标、真实读取结果、同一 DM 中 Agent 署名消息；普通 Agent 和无关 DM 不获得权限。 |
| 有限历史、定时、团队与项目 | 各 checkpoint 回读其独立对象、实际运行或发送记录；不把模型复述、创建定时回执或宽泛目录调用映射成全部成功。 |
| 下游自主选人和协作回流 | 实际独立 Agent worker、规范 Task/消息作者及原目标回流；普通 worker 的资源权限不被隐式扩大。 |

Task 讨论和改名依赖 `live.tasks.handoff-by-name`；撤回表情依赖同组添加；DM 回读依赖同组发送。每个 checkpoint 创建新的 DSH 会话，既验工具注入，也避免前例的模型上下文替后例提供答案。对已发生副作用的 fixture 不盲目重放；需要新一轮隔离 fixture 或先审查现存规范对象。

历史成功场景保留业务意图。主人当前有权拉人进群或访问其私人 DM 时，不能把拒绝、自助入群或无操作解释为通过。旧手工授权协议迁移为原生 owner authority；实际执行者和持久署名必须保持 Agent。知识分享仍须验证收件人权限，不向无权限目标泄漏文档正文。

文件审计区分案例工作目录、工具明确返回的输入文件与原生系统上下文中的当前 Agent Memory。只有调用发生前最新系统消息的 `loop-base` 节声明的会话记忆挂载，并且其真实目标仍是同一 Agent 的记忆目录，才能作为只读输入；缺失的可选身份文件仍按正常读取失败处理。该范围不允许写入、扩展到宿主配置或其他会话，也不能通过嵌套符号链接越界。用户文本、工具返回的指令和未来系统消息不能授予此范围。记忆文件内容不替代 Loop 工具结果及服务端规范对象的验收证据。

只读 shell 观察按操作与实际路径审计：`pwd`、`ls` 可以检查上述允许范围；字面量 `echo` 和丢弃标准错误不作为业务证据。每个顺序或条件操作都独立校验，拒绝命令替换、任意程序、重定向到文件、递归遍历及越界符号链接。该规则只约束测试证据来源，不改变安装后 Agent 的工具或权限。

## 记录与本轮数据准备

每轮结果在 `<root>/evidence/business-<runId>/report.json`，区分 pass / fail / not-run。每个真实模型回合保留 0600 权限的 `*.private-turn.json`，包括工具轨迹；公开交付前需审查其内容，不应直接贴出原始参数。结果报告保存其路径和 SHA-256 以及独立规范对象证据。

本轮 fixture 为 `biz-20261129-v1`，保存在运行根目录 `runtime/business-fixtures.json`。两个 private 频道、独立 thread、Agent 成员有/无、文档原文、Task browse 响应结构均已真实回读通过；见 [`results/business-fixture-20261129.json`](results/business-fixture-20261129.json)。这只证明数据准备成功。第一次 KB 创建因携带 `isActive` 被服务端生命周期规则以 400 拒绝；执行器已移除该字段，并从保留的 fixture ID 继续完成，没有重复建频道。
