# 真实 Daemon 协议验收

入口：[`daemon-protocol-acceptance.mjs`](../../plugins/loop-dsh/scripts/daemon-protocol-acceptance.mjs)。它连接本轮隔离的真实 Loop Server、Daemon 和已附着的正式 DSH，不调用模型。结果层级为 `real-daemon-protocol`，不能当作真实模型业务验收。

最新 `20261129-v9`：**7/7 通过，0 失败、0 未执行**。使用隔离 Server v8、Daemon v9 与真实 Desktop DSH；未重启服务、未修改主绑定。临时独立 OAuth grant 在结束时成功撤销。机器可读报告：[daemon-protocol-20261129-v9.json](results/daemon-protocol-20261129-v9.json)。

```bash
DSH_PROTOCOL_ROOT=/absolute/path/to/acceptance-root \
DSH_PROTOCOL_RUN_ID=unique-run-id \
node plugins/loop-dsh/scripts/daemon-protocol-acceptance.mjs
```

运行根目录必须包含受保护的 `runtime/test-account.json`、`runtime/dsh-home/loop-dsh/config.json` 和 `runtime/loop-home/run/daemon.json`。默认仅允许 `http://127.0.0.1:33329`，其他隔离端口使用 `DSH_PROTOCOL_LOOP_PORT`。脚本核对 receipt PID 属于同根目录的 `bin/loop-headless daemon`，并要求测试期间连接 generation 和实例 ID 不变。先协调稳定窗口，不能与 GUI 断开、重登或重启同时执行。

测试使用唯一命名的合成本地会话，保留目录与绑定供审计；不覆盖主会话，不发送 mention，不启动模型。OAuth 拒绝边界使用独立 PKCE grant，结束后撤销，不刷新或撤销运行插件的 grant。报告仅保存脱敏协议结果、规范消息身份与 ID。

## 场景与证据

| 场景 | 断言 |
| --- | --- |
| 控制面认证 | status/attach 缺令牌、错误令牌均 401；携带 Origin 为 403。 |
| 实际附着 | 正式 DSH 仍 attached，协议与幂等能力符合要求。 |
| OAuth 最小范围 | 新签发的有效 token 可读 bootstrap context，但不能读工作区业务 API。 |
| 两个本地会话 | 独立稳定 key 与 cwd；服务端用户/助手消息分别保留 Human/Agent 作者。 |
| 重放 | 相同 clientMessageId 只产生一条规范消息，ID 不变。 |
| 隐私 | local_only 不上传；迟到 synced 请求不能重新打开同步。 |
| 原有绑定 | 拒绝 cwd 改写；模式更新保留 cwd/key；不覆盖已存在的主绑定。 |

HTTP 202 只表示持久排队，必须等待服务端规范消息回读后才判定同步通过。每组失败会保留首次错误，后续依赖场景记为未执行。

## 首轮：2026-11-29，Daemon v3 / 插件 v5

前 3 组通过。本地同步返回 HTTP 503：`no active Loop Server connection owns this agentId`；后 3 组未执行。Daemon 刚重启后已经连接 Server 并 attached，但 Agent token 尚未进入内存目录，forwarder 在标准 Machine 刷新机制前因空 token 跳过连接。这是首次真实重启协议验收发现的缺口；后续修复了 Machine 刷新与持久 outbox 路径，并由上方 v9 真实协议运行回归。已有模拟 daemon 测试不能代替这一证据。

原始报告：[`results/daemon-protocol-20261129-v3-v5.json`](results/daemon-protocol-20261129-v3-v5.json)。运行目录保存于 `/Users/flow/Documents/Codex/2026-11-29/dsh-daemon-acceptance/evidence/daemon-protocol-20261129-v3-v5/`。临时 OAuth grant 已撤销；未产生规范同步消息，未改变主绑定。
