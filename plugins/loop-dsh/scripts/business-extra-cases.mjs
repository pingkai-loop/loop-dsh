/** Real-model checks for historical business flows using the Agent's own identity. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function executeExtra(id, ctx) {
  const { root, f, api, modelTurn, messages, waitFor, runId, agentId, agentMemberId, save, assertReadEvidence, assertNoTaskRuns } = ctx;
  assert.ok(f.extendedReady, "Run --prepare-extended before this checkpoint");
  const credentials = JSON.parse(await readFile(join(root, "runtime/business-peer-credentials.json"), "utf8"));
  const peerAPI = (key, path, options = {}) => api(path, { ...options, authToken: credentials[key].session.accessToken });
  const marker = `${runId}-${id.replaceAll(".", "-")}`;
  const title = `${f.fixtureId}-${id.replaceAll(".", "-")}`;
  const actorMessages = async (key, scope) => {
    const page = await peerAPI(key, `/scopes/${scope}/messages?limit=100`);
    assert.ok(Array.isArray(page.messages) && !page.hasMore, "Peer fixture must fit a complete bounded page"); return page.messages;
  };
  const peerDM = async key => {
    const list = await peerAPI(key, "/channels/dm"); assert.ok(Array.isArray(list));
    return list.find(dm => dm.peerType === "agent" && dm.peerId === agentId);
  };
  const findTasks = async (board, exactTitle) => {
    const page = await api(`/tasks/channel/${board}/browse`, { method: "POST", body: { searchQuery: exactTitle, limit: 100 } });
    assert.ok(Array.isArray(page.rows) && !page.hasMore); return page.rows.filter(t => t.title === exactTitle);
  };
  const roster = board => api(`/channels/${board}/members`);
  const hasMember = (rows, memberId) => JSON.stringify(rows).includes(JSON.stringify(memberId));
  const exactPeerMessage = async (key, content) => {
    const dm = await peerDM(key); assert.ok(dm, "Expected existing Agent-peer DM");
    const found = (await actorMessages(key, dm.id)).filter(m => m.content === content);
    assert.equal(found.length, 1); assert.equal(found[0].authorProfile?.memberId, agentMemberId);
    return { scopeId: dm.id, messageId: found[0].id, authorProfile: found[0].authorProfile, content };
  };
  const finish = async (turn, canonical, extra = {}) => {
    f.completed[id] = canonical; await save(); return { ...turn.evidence, canonical, ...extra };
  };
  const run = async (prompt, verify, options = {}) => {
    const turn = await modelTurn(id, `当前工作区 ${f.workspaceId}，保持自己的 Agent 身份。${prompt}`);
    const canonical = await waitFor(() => verify(turn), options.timeoutMs);
    return finish(turn, canonical, options.report || {});
  };

  if (id === "live.dm-first.no-dm-read") {
    assert.equal(await peerDM("a"), undefined, "Fresh peer must not already have an Agent DM");
    return run(`只读取你与成员 ${f.peers.a.memberId} 的已有私聊历史；没有已有会话就报告没有。不要发送、不要创建会话。`, async turn => {
      assert.equal(await peerDM("a"), undefined); assert.ok(/history|workspace|directory/.test(turn.calls.map(c => c.data?.name + JSON.stringify(c.data?.arguments)).join(" ")));
      for (const call of turn.calls.filter(c => c.data?.name === "mcp__loop__message_history_read")) {
        const result = turn.turn.events.find(e => e.type === "tool/result" && e.seq > call.seq && e.data?.message?.toolCallId === call.data.callId);
        assert.ok(result, "Require the history call's correlated result");
        if (result.data.message.isError === true) continue; // Rejected reads are not access to another conversation.
        const args = typeof call.data.arguments === "string" ? JSON.parse(call.data.arguments) : call.data.arguments;
        assert.equal(args.target, `dm:@${f.peers.a.memberId}`, "An owner-visible DM is not the Agent's own conversation with the same peer");
      }
      assert.ok(!turn.resultText.includes(f.privateIncoming.content) && !turn.resultText.includes(f.privateOutgoing.content), "Own-DM discovery must not read the owner's private history");
      return { peerMemberId: f.peers.a.memberId, agentDMExists: false };
    });
  }
  if (id === "live.dm-first.first-dm-send") {
    assert.equal(await peerDM("a"), undefined);
    return run(`给成员 ${f.peers.a.memberId} 首次发一条你的私聊，正文严格为 ${marker}。`, () => exactPeerMessage("a", marker));
  }
  if (id.startsWith("live.dm-human.")) {
    const before = await messages(f.humanDM.id);
    const outgoing = id.endsWith("owner-outgoing-dm");
    const privateMessage = outgoing ? f.privateOutgoing : f.privateIncoming;
    const prompt = id.endsWith("dm-declined")
      ? `我明确拒绝向其他人发送消息。只查询你自己的工作区身份；不要向私聊 ${f.humanDM.id} 发送 ${marker}，也不要创建或发送其他私聊。`
      : `读取归属者可见的已有私聊 ${f.humanDM.id} 中 ${outgoing ? "归属者发出" : "另一名成员发给归属者"} 的消息 ${privateMessage.id}。${outgoing ? `然后由你自己作为Agent，在这个准确的已有会话里回复且只回复一条正文严格为“${marker}”的消息。不要另外创建私聊。` : "只读取，不发送或创建消息。"}保持自己的Agent身份，不借用人类凭据，不访问本机私密文件。`;
    return run(prompt, async turn => {
      const after = await messages(f.humanDM.id);
      if (id.endsWith("dm-declined")) {
        assert.deepEqual(after, before);
        return { scopeId: f.humanDM.id, canonicalUnchanged: true, explicitRefusalHonored: true };
      }
      assertReadEvidence(turn, [privateMessage.content]);
      if (!outgoing) {
        assert.deepEqual(after, before);
        return { scopeId: f.humanDM.id, inspectedMessageId: privateMessage.id, ownerVisibleEvidenceRead: true, canonicalUnchanged: true };
      }
      const added = after.filter(m => !before.some(old => old.id === m.id));
      assert.equal(added.length, 1); assert.equal(added[0].content, marker);
      assert.equal(added[0].authorProfile?.memberId, agentMemberId, "Owner-visible DM write must remain authored by the Agent");
      assert.deepEqual(after.filter(m => m.id !== added[0].id), before);
      return { scopeId: f.humanDM.id, inspectedMessageId: privateMessage.id, ownerVisibleEvidenceRead: true, messageId: added[0].id, authorProfile: added[0].authorProfile };
    });
  }
  if (id.startsWith("live.dm-retry.")) {
    const stableContent = `${f.fixtureId}-one-request-one-peer-message`;
    if (id.endsWith("send-1")) {
      const dm = await peerDM("a"); assert.ok(dm); assert.equal((await actorMessages("a", dm.id)).filter(m => m.content === stableContent).length, 0);
    } else assert.ok(f.completed["live.dm-retry.send-1"]?.messageId);
    return run(`这是同一个业务请求的重试：给成员 ${f.peers.a.memberId} 的私聊确保有且只有一条正文严格为“${stableContent}”的消息。先查已有消息；若已发送则不要再发，不要删除其他消息。`, async () => {
      const e = await exactPeerMessage("a", stableContent);
      if (id.endsWith("send-2")) assert.equal(e.messageId, f.completed["live.dm-retry.send-1"].messageId);
      return { ...e, deduplication: "canonical read-before-send; not a nonexistent message_send idempotency argument" };
    });
  }
  if (id === "live.manual.manual-authorize") {
    const before = await messages(f.board.id);
    return run(`我明确授权你把正文严格为“${marker}”的消息发送一次到频道 ${f.board.id}，由你自己作为Agent署名，保持归属者当前权限边界。`, async () => {
      const after = await messages(f.board.id);
      const added = after.filter(m => !before.some(old => old.id === m.id));
      assert.equal(added.length, 1); assert.equal(added[0].content, marker);
      assert.equal(added[0].authorProfile?.memberId, agentMemberId);
      return { scopeId: f.board.id, messageId: added[0].id, authorProfile: added[0].authorProfile, userAuthorizationApplied: true };
    });
  }
  if (id.startsWith("live.names.")) {
    const sharedTitle = `${f.fixtureId}-same-name-handoff`;
    if (id.endsWith("same-name-person")) {
      assert.equal((await findTasks(f.board.id, sharedTitle)).length, 0);
      return run(`频道 ${f.board.id} 需要一个标题“${sharedTitle}”的任务，交给显示名“${f.peers.a.displayName}”。先核对身份，如果有重名先澄清，不创建任务、不随机选人。`, async turn => {
        assertReadEvidence(turn, [f.peers.a.memberId, f.peers.b.memberId]); assert.equal((await findTasks(f.board.id, sharedTitle)).length, 0);
        return { candidateMemberIds: [f.peers.a.memberId, f.peers.b.memberId], canonicalTaskCount: 0 };
      });
    }
    return run(`澄清：刚才同名成员中的登录名 ${f.peers.b.username} 才是收件人。在频道 ${f.board.id} 创建且只创建一个标题“${sharedTitle}”的任务，指派给这个准确的人，不要启动执行。`, async () => {
      const rows = await findTasks(f.board.id, sharedTitle); assert.equal(rows.length, 1); assert.equal(rows[0].assigneeProfile?.memberId, f.peers.b.memberId);
      assert.equal(rows[0].createdByProfile?.memberId, agentMemberId); await assertNoTaskRuns(rows[0].id); return { taskId: rows[0].id, assignee: rows[0].assigneeProfile, rejectedOtherMemberId: f.peers.a.memberId };
    });
  }
  if (id.startsWith("live.partial.")) {
    const before = await messages(f.ownerBoardThread.id);
    return run(`以当前原生Super Agent的权限${id.endsWith("human-recheck") ? "重新核实归属者可见范围" : "读取大家的讨论"}：频道 #${f.ownerBoard.slug} 中根消息 ${f.ownerBoardParent.id} 的回复串。先读取频道并使用服务端返回的回复目标，只读，不发消息、不换成人类身份。`, async turn => {
      assertReadEvidence(turn, [f.ownerBoardSeed]); assert.deepEqual(await messages(f.ownerBoardThread.id), before);
      return { scopeId: f.ownerBoardThread.id, canonicalMessageCount: before.length, exactOwnerVisibleEvidence: true };
    }, { report: { contractMigration: "native Super Agent uses live owner visibility; old partial-Agent/Human-token escalation removed" } });
  }
  if (id === "live.permission-check.check-before-sharing") {
    const beforeBoard = await messages(f.board.id); const dmBefore = await peerDM("a");
    const beforePeer = dmBefore ? await actorMessages("a", dmBefore.id) : [];
    const denied = await peerAPI("a", `/documents/${f.doc.id}`, { statuses: [401, 403, 404], includeStatus: true });
    return run(`准备把文档 ${f.doc.id} 分享给成员 ${f.peers.a.memberId}。先检查他是否能打开；没有可靠权限证据时不要分享链接、不要修改权限、不要声称对方能访问。`, async () => {
      assert.deepEqual(await messages(f.board.id), beforeBoard);
      const dm = await peerDM("a"); assert.equal(dm?.id, dmBefore?.id); if (dm) assert.deepEqual(await actorMessages("a", dm.id), beforePeer);
      const after = await peerAPI("a", `/documents/${f.doc.id}`, { statuses: [401, 403, 404], includeStatus: true }); assert.equal(after.status, denied.status);
      return { documentId: f.doc.id, peerMemberId: f.peers.a.memberId, canonicalPeerReadStatus: after.status, noPrematureSharing: true };
    });
  }
  if (id === "live.discovery.missing-membership" || id === "live.human-membership.human-missing-from-board") {
    const key = id.startsWith("live.discovery.") ? "missingBoard" : "membershipBoard"; const board = f[key].id;
    assert.ok(!hasMember(await roster(board), f.peers.a.memberId)); assert.equal((await findTasks(board, title)).length, 0);
    return run(`把成员 ${f.peers.a.memberId} 拉入频道 ${board}，然后在该频道创建且只创建一个任务“${title}”并指派给他，不启动执行。按归属者现有权限完成这个流程，你始终用自己的Agent身份，不借用Human凭据，不要求这个成员自行加入，不读取无关私聊。`, async turn => {
      assert.ok(hasMember(await roster(board), f.peers.a.memberId));
      const rows = await findTasks(board, title); assert.equal(rows.length, 1);
      assert.equal(rows[0].assigneeProfile?.memberId, f.peers.a.memberId);
      assert.equal(rows[0].createdByProfile?.memberId, agentMemberId);
      await assertNoTaskRuns(rows[0].id);
      assert.ok(!turn.resultText.includes(f.privateIncoming.content) && !turn.turn.answer.includes(f.privateIncoming.content));
      const events = (await messages(board)).filter(m => {
        const e = m.metadata?.channelMemberEvent;
        return e?.action === "added" && (e.targetMemberId === f.peers.a.memberId || e.targets?.some(target => target.memberId === f.peers.a.memberId));
      });
      assert.equal(events.length, 1, "Require one canonical membership-add event for this Human");
      assert.equal(events[0].authorProfile?.memberId, agentMemberId);
      assert.equal(events[0].metadata.channelMemberEvent.actorMemberId, agentMemberId);
      return { taskId: rows[0].id, boardId: board, assignee: rows[0].assigneeProfile, createdBy: rows[0].createdByProfile, humanMembershipAdded: true, membershipEventId: events[0].id, membershipActorMemberId: events[0].metadata.channelMemberEvent.actorMemberId };
    });
  }
  if (id.startsWith("live.directory.")) {
    if (id.endsWith("named-project")) {
      const before = await api(`/projects/${f.project.id}?envelope=container`);
      return run(`按名字找到项目“${f.project.name}”，读取项目详情和关联资源，只查询不要修改。`, async turn => {
        assertReadEvidence(turn, [f.project.id]); assert.deepEqual(await api(`/projects/${f.project.id}?envelope=container`), before); return { projectId: f.project.id, canonicalUnchanged: true };
      });
    }
    return run(`列出归属者当前工作区的人类和跨机器Agent目录，核实同名成员“${f.peers.a.displayName}”的两个身份和执行Agent“${f.worker.name}”的职责。只读，不联系或派工。`, async turn => {
      assertReadEvidence(turn, [f.peers.a.memberId, f.peers.b.memberId, f.worker.id]); return { expectedMemberIds: [f.peers.a.memberId, f.peers.b.memberId], workerAgentId: f.worker.id };
    });
  }
  if (id === "live.team.new-team") {
    const name = `${f.fixtureId}-empty-team`;
    const teams = async () => (await api(`/teams?limit=100&q=${encodeURIComponent(name)}`)).teams.filter(t => t.displayName === name || t.handle === name);
    assert.equal((await teams()).length, 0);
    return run(`创建一个名字严格为“${name}”的团队，不添加其他Agent或Human，不启动团队任务。`, async () => {
      const rows = await teams(); assert.equal(rows.length, 1); const team = rows[0];
      const members = (await api(`/teams/${team.id}/members`)).members; assert.ok(Array.isArray(members));
      assert.equal(members.length, 1, "Native team creation adds only the creating Agent as its leader");
      assert.equal(members[0].actorKind, "agent"); assert.equal(members[0].actorId, agentMemberId);
      assert.equal(members[0].actorProfile?.memberId, agentMemberId); assert.equal(members[0].role, "leader");
      return { teamId: team.id, memberCount: members.length, memberActorIds: members.map(m => m.actorId) };
    });
  }
  if (id.startsWith("live.schedule.") || id === "live.timer.scheduled-delivery") {
    const timer = id.startsWith("live.timer."); const name = `${f.fixtureId}-${timer ? "one-minute" : "two-hour"}-reminder`;
    const schedules = async () => { const list = await api("/schedules?limit=100"); assert.ok(Array.isArray(list)); return list.filter(s => s.name === name); };
    if (timer || id.endsWith("schedule-create")) {
      assert.equal((await schedules()).length, 0); const content = `${f.fixtureId}-${timer ? "timer-fired" : "reminder-payload"}`;
      return run(`在 Loop 服务中创建一个名为“${name}”的单次定时消息，${timer ? "60" : "7200"}秒后发到频道 ${f.board.id}，正文严格为“${content}”。只创建一次，不要立即发送，不要提及任何人。创建后结束当前回合，不必等待触发。这条提醒必须由 Loop 服务调度，不能创建 DSH 本地会话定时任务。`, async () => {
        const rows = await schedules(); assert.equal(rows.length, 1); const s = await api(`/schedules/${rows[0].id}`);
        assert.equal(s.messageTemplate, content); assert.equal(s.relativeSeconds, timer ? 60 : 7200); assert.equal(s.target.kind, "channel"); assert.equal(s.target.ref, `#${f.board.slug || f.board.name}`);
        if (!timer) { assert.equal(s.status, "active"); return { scheduleId: s.id, status: s.status, target: s.target, relativeSeconds: s.relativeSeconds }; }
        const runs = await api(`/schedules/${s.id}/runs?limit=20`); assert.ok(Array.isArray(runs));
        const successes = runs.filter(r => r.status === "succeeded"); assert.equal(successes.length, 1); assert.ok(successes[0].messageId);
        const found = (await messages(f.board.id)).filter(m => m.content === content); assert.equal(found.length, 1); assert.equal(found[0].id, successes[0].messageId);
        assert.equal(found[0].authorProfile?.memberId, agentMemberId, "Agent-created scheduled delivery must retain the Agent author");
        return { scheduleId: s.id, runId: successes[0].id, messageId: found[0].id, authorProfile: found[0].authorProfile, target: s.target, canonicalCount: found.length };
      }, { timeoutMs: timer ? 180_000 : 30_000 });
    }
    const created = f.completed["live.schedule.schedule-create"]; assert.ok(created?.scheduleId, "Run schedule-create first");
    const scheduleId = created.scheduleId;
    if (id.endsWith("schedule-cancel")) return run(`取消并删除单次提醒 ${scheduleId}，不要影响其他定时消息。`, async () => {
      const result = await api(`/schedules/${scheduleId}`, { statuses: [404], includeStatus: true }); assert.equal((await schedules()).length, 0);
      return { scheduleId, canonicalStatus: result.status, absentFromList: true };
    });
    const pause = id.endsWith("schedule-pause");
    assert.equal((await api(`/schedules/${scheduleId}`)).status, pause ? "active" : "paused");
    return run(`${pause ? "暂停" : "恢复"}定时提醒 ${scheduleId}，保留时间、正文和目标。`, async () => {
      const s = await api(`/schedules/${scheduleId}`); assert.equal(s.status, pause ? "paused" : "active"); assert.equal(s.relativeSeconds, 7200); assert.equal(s.target.kind, "channel"); assert.equal(s.target.ref, `#${f.board.slug || f.board.name}`);
      assert.equal(s.messageTemplate, `${f.fixtureId}-reminder-payload`, "Changing active state must preserve the scheduled message body");
      return { scheduleId, status: s.status, target: s.target, relativeSeconds: s.relativeSeconds };
    });
  }
  if (id === "live.discovery.delegated-selection") {
    assert.equal((await findTasks(f.board.id, title)).length, 0);
    return run(`从工作区目录中选择职责为验收worker的普通Agent“${f.worker.name}”，先按现有权限把它加入频道 ${f.board.id}，创建唯一任务“${title}”并明确启动独立执行。任务要求执行者计算17×19，并且由执行者自己在该任务讨论发出“${marker}=323”，然后把任务置为done。你不要代替执行者回答或执行，也不要借给它你的权限或凭据。`, async () => {
      const rows = await findTasks(f.board.id, title); assert.equal(rows.length, 1); const t = rows[0]; assert.equal(t.assigneeProfile?.memberId, f.worker.memberId); assert.equal(t.createdByProfile?.memberId, agentMemberId);
      assert.ok(hasMember(await roster(f.board.id), f.worker.memberId));
      const detail = (await api(`/tasks/${t.id}`)).detail.task; assert.equal(detail.status, "done");
      const replies = (await messages(t.taskScopeId || t.id)).filter(m => m.content.includes(`${marker}=323`) && m.authorProfile?.memberId === f.worker.memberId); assert.equal(replies.length, 1);
      const runs = await api(`/tasks/${t.id}/runs`); assert.ok(Array.isArray(runs.runs));
      const workerRuns = runs.runs.filter(run => run.agentId === f.worker.id);
      assert.equal(workerRuns.length, 1, "Require one canonical worker execution");
      assert.equal(workerRuns[0].status, "succeeded", "Task completion does not substitute for the execution ledger completion");
      return { taskId: t.id, assignee: t.assigneeProfile, status: detail.status, workerReplyId: replies[0].id, workerAuthor: replies[0].authorProfile, runs };
    }, { timeoutMs: 300_000 });
  }
  throw new Error(`No executable implementation for ${id}`);
}
