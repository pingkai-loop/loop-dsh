# Desktop 关联与随包首次登录验收

2026-11-29，隔离 final 环境使用同一通用安装包完成真实 Desktop 操作与规范 API 回读。结果见 [机器可读报告](results/desktop-association-bundle-20261129.json)。它只证明下列范围，不代表完整业务验收已结束。

- 插件 `npm run check` 与完整测试：92/92 通过，无跳过。
- 通用包 SHA-256：`2b393ec7398e3a9c6d01f43f799483d063872c0bc2df3e172b1891854c2c14db`。
- Daemon：`2.0.0-dsh-acceptance-v9.6`。六平台编译并随包；仅 macOS arm64 实际执行，二进制 SHA-256 为 `f0e5581646dbd36e7c7d6c44b4c86645ec3cbd9be10013c7625541a7167a23ed`。

## 实际 Desktop 与真实模型

6 组场景、8 个 DeepSeek v4 Pro 实际回合全部通过，浏览器错误为零。模型指令输出唯一标记，事件副作用通过原生规范消息 API 独立回读；这不是自主业务发现测试。

| 场景 | 结果 |
| --- | --- |
| Task 可见编号 `#T...` 预览、明确确认、只投影后续消息，私人副本保留 | 通过 |
| Project 没有可写关联频道时明确说明，不能确认空目标 | 通过 |
| Project 普通链接、按频道显示名选择，只写被选频道 | 通过 |
| 解绑和重绑后，原目标停止接收，历史及旧代际内容不追发 | 通过 |
| local-only 实际回合不上传到私人 DM 或公开目标，恢复同步不补发 | 通过 |
| 移除 Project 频道关联后，私人副本成功、公开投影拒绝，Desktop 显示全局投递失败 | 通过 |

负例记录到新增失败计数 `0 → 1`；截图与原始失败记录先行保留，再经正常 UI 解绑测试会话、恢复测试 Project 关联。最终投递 `pending=0, failed=0`，没有直接修改 journal。

可重跑入口：`plugins/loop-dsh/scripts/session-association-acceptance.mjs`。必须显式指定隔离 `DSH_BUSINESS_ROOT`、DSH/Loop 端口、renderer CDP 和 Playwright 模块。执行期间不能与同一 owner DM 的全量快照业务断言并发。

## 全新目录与 OAuth

另一个全新合成账号、工作区和 Desktop profile 完成 4 组实际流程：无既有 CLI/Daemon 安装同一通用包；真实浏览器验证测试账号；OAuth consent 后从随包 archive 校验安装并连接；仅终止该测试 Daemon 后自动重新发现/启动，保留同一授权身份。

测试明确设置 `autoDownloadBinary=false`，没有 `loopBinaryPath` 或 `LOOP_BINARY_PATH`，没有依赖 PATH 上的 Loop CLI。账号验证代码仅由隔离 E2E 服务的测试 helper 提供，输入与提交在真实 Web UI 完成。临时 Desktop/Daemon 已停止，profile、日志和数据保留；主验收和日常服务未动。

## 失败证据与修复边界

先前失败记录仍保留。真实 public projection HTTP 400 来自 Daemon 将本地 resolved 字段传入严格业务 DTO，v9.6 已改为仅发送原生输入字段并经严格 HTTP 回归。随后发现 local control 空 Project 列表被 `omitempty` 省略，TS 已只对完整 canonical Project 纯预览规范化为空数组；不完整目标仍拒绝。第三次是执行器误用 channel slug 匹配可见显示名，修正执行器后重新跑新会话与标记。

精确源会话回复、多个 worker、coordinator 回流、完整历史业务组和文档链接展示由独立验收报告覆盖，不能从本报告推断通过。
