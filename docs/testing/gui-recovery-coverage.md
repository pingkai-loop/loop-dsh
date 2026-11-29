# GUI 与连接恢复逐项证据

已核对原目录 GUI 6 项、恢复 10 项及手工 2 项。当前运行 v16 / native v9.8；v17 插件所有权与心跳修复是尚未安装到主环境的候选。**这两组均不能标成全部通过**，模型 52 项不能代替这些验收。

| 原检查项 | 当前证据等级 | 已验证与剩余 |
|---|---|---|
| use isolated profile; token sign-in | real-migrated-pass / real-desktop-oauth | v14 r2 通用包全新独立 Desktop：无 CLI/Daemon/override、禁下载，真实 OAuth、随包安装、attach、Daemon 重启恢复；v15 原生升级身份不变。 **剩余：** v15 同包全新 OAuth 尚未重复；不能把旧 token/iframe 流程写成恢复。 |
| authorize personal pages | partial-migrated / real-web-and-protocol | 原生外部 Loop 浏览器会话正确打开 owner 工作区；bootstrap token 对业务 HTTP 返回401。 **剩余：** 原 personal-page token 不再作为业务凭据；App 授权 GUI 尚缺，不能因旧协议退役自动算全过。 |
| open Tasks, Projects, Knowledge, Drive, Data Spaces, Experts & Skills, Contacts, Workflows | partial-current-real / real-web | 最终33429/v16真实Settings链接导航7页通过、0JS错误；第8页期间Contacts异步平台目录503使严格整组失败，已定位TestHub漏接现有owner。 **剩余：** TestHub接线真实HTTP权限测试通过，待统一新server后重跑8页。 |
| restart and reopen Tasks | historical-real-pass / real-desktop-and-web | 真实 Desktop 重启后重新打开 Tasks。 **剩余：** 最终33429/v15同项未重跑。 |
| exercise ordinary request, decline, approve, reuse, revoke, app authorization | partial-real / real-desktop-and-model | v11.1 Desktop OAuth取消/错误地址/断开/重登复用/外部bootstrap grant撤销后重登6项过；v14 GUI明确关联确认、解绑重绑、权限失败可见。 **剩余：** 最终包连接全套和原生 App 授权GUI缺；旧逐次Human代理授权不用于Agent业务。 |
| revoke login token and confirm iframe exits | partial-migrated / real-desktop-and-server | 真实外部 bootstrap grant 撤销使 bootstrap HTTP401；Machine业务身份独立。真实错误Machine握手时UI显示revoked而非Connected。 **剩余：** 不能要求OAuth撤销等于全业务撤权；真实Agent archive/owner撤权后工具失效与UI提示尚无完整最终验收。旧iframe不再存在。 |
| silent OPEN transport timeout and acknowledged cursor replay | partial-real / real-native-tcp-and-component | 修复前真实native OPEN黑洞35秒仍Connected；修复后双向/up/down黑洞均45秒内断开，恢复TCP自动连回同instance。 **剩余：** 此探针不含已ACK业务正文；cursor与Host wake重放需分别以持久输入/协议证据验收。 |
| idle control heartbeat and slow application consumer | partial-real / real-native-and-component | 原生JSON ping/pong双向验证；组件覆盖正常idle、延迟pong、单未完成probe、任意RPC不延长deadline、旧timer不伤替换连接。 **剩余：** 真实长模型空闲与应用慢consumer仍不是本轮TCP探针内容。 |
| sleep-sized forward clock jump and backwards clock adjustment | component-only / component | 单调performance.now实现，组件将Date.now向前和向后调整7天，连接和单probe保持稳定。 **剩余：** 没有修改系统时钟或真实sleep/WiFi。 |
| stream cancellation and no duplicate Host wake after replay | partial-real / real-model-and-protocol | v12真实模型busy turn经原生interrupt取消，durable terminal，无假成功；v11真实daemon同clientMessageId规范消息恰好1条。 v15独立Daemon真实commit后丢响应→restart+reconnect→同clientID回原messageID，Human恰好1条；预取消无journal/Server effect。 **剩余：** 仍无真实Host wake重放计数；此新增证据是local-turns持久输入，不是任意MCP新调用跨进程去重。 |
| unknown refresh restored only after explicit Human confirmation | not-run-migrated / real-oauth-partial | 真实新OAuth人工确认已测。 **剩余：** unknown/lost refresh响应后的新确认未测；不能以初次登录代替。 |
| same grant, device, principal and generation preserved | partial-real / real-desktop | Web/Desktop重登保留Machine/Agent；v15升级同principal/binding。 **剩余：** 未证明同OAuth grant/refresh generation轮转；新授权可以合法创建新grant。 |
| two independent providers and separate processes serialize recovery | component-only / component-with-real-child-process | 跨tab controller互斥、跨process config fence和真实fake-CLI取消已测。 **剩余：** 两个真实provider/process同时refresh同grant未测。 |
| cancel, lost exchange response, replacement login and logout fencing | partial-real / real-oauth-and-component | Desktop取消/重登/logout与配置代际fence已测；真实OAuth callback撞Daemon drain自动恢复同Machine/Agent，无第二次登录。 **剩余：** 真实token exchange响应丢失与replacement callback交错仍缺；drain不是lost exchange。 |
| reverse-proxy URL prefix | component-only / component | URL normalize/identity保留prefix有组件断言。 **剩余：** 无实际prefix反向代理下OAuth→Machine→WSS→工作区链接完整链。 |
| revoked device or unsupported recovery fails closed with explicit reconnect guidance | partial-real / real-native-daemon-and-desktop | 旧不兼容CLI/service daemon拒绝假Connected且原生包升级成功；Machine握手revoked可见并经OAuth恢复同身份。 **剩余：** 错误Machine握手不证明现有Agent bearer业务撤权；需明确Agent archive/owner revoke最终真实工具负例。 |
| actual macOS sleep/wake and Wi-Fi change | not-run / none | 未执行全机sleep/Wi-Fi变更。 **剩余：** 会影响日常服务；不能把组件clock或TCP断开算作此项。 |
| native Desktop confirmation window | partial-migrated / real-desktop-oauth | Desktop正常打开外部浏览器并完成人工OAuth consent。 **剩余：** 原生App授权确认窗口仍未测；旧Human委托卡不是新架构授权来源。 |

完整证据路径与版本边界见 [最新候选记录](results/gui-recovery-coverage-v17-candidate-20261129.json)；[v15 历史记录](results/gui-recovery-coverage-v15-20261129.json) 保留不变。新增 [local-turns 持久恢复证据](results/local-turns-durable-recovery-v15-20261129.json) 不等于原生 MCP 新调用去重。历史失败保留，没有修改原验收目录的初始状态。
