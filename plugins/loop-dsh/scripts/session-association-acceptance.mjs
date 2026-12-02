#!/usr/bin/env node
/** Compatible association RPC + current privacy UI + real model/canonical readback. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdir,readFile,realpath,writeFile} from 'node:fs/promises';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
assert.ok(process.env.DSH_BUSINESS_ROOT && process.env.DSH_BUSINESS_DSH_PORT && process.env.DSH_PLAYWRIGHT_MODULE,'Explicit isolated profile, public port and Playwright module required');
const {chromium}=await import(process.env.DSH_PLAYWRIGHT_MODULE);
const root=resolve(process.env.DSH_BUSINESS_ROOT),scripts=dirname(fileURLToPath(import.meta.url));
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const runtime=resolve(process.env.DSH_ASSOCIATION_RUNTIME_DIR || join(root,'runtime'));
const accountPath=resolve(process.env.DSH_TEST_ACCOUNT_FILE || join(runtime,'test-account.json'));
const launchPath=resolve(process.env.DSH_LAUNCH_URL_FILE || join(runtime,'dsh-launch-url.txt'));
for(const path of [runtime,accountPath,launchPath]){const actual=await realpath(path),base=await realpath(root);assert.ok(actual===base||actual.startsWith(base+'/'),'Use only this isolated acceptance profile');}
const config=await json(join(runtime,'dsh-home/loop-dsh/config-v3.json')),account=await json(accountPath);
const server=`http://127.0.0.1:${process.env.DSH_BUSINESS_LOOP_PORT || '33429'}`,workspace=config.binding.workspaceId;
assert.equal(config.loopServerUrl,server);assert.equal(resolve(config.loopConfigDir),join(runtime,'loop-home'));
const launch=new URL((await readFile(launchPath,'utf8')).trim());assert.equal(launch.hostname,'127.0.0.1');assert.equal(launch.port,process.env.DSH_BUSINESS_DSH_PORT);
const exchange=await fetch(launch,{redirect:'manual'});assert.equal(exchange.status,303);const cookie=exchange.headers.get('set-cookie')?.split(';',1)[0];assert.ok(cookie);await exchange.arrayBuffer();
const runId=`association-${Date.now()}-${randomUUID().slice(0,6)}`,evidence=join(root,'evidence',runId);await mkdir(evidence,{recursive:true,mode:0o700});
const report={runId,status:'running',verificationLevel:process.env.DSH_RENDERER_CDP?'real-desktop-and-model-with-canonical-readback':'real-web-host-and-model-with-canonical-readback',associationEntry:'owner-authenticated compatibility RPC; current Settings only displays/stops existing sharing',startedAt:new Date().toISOString(),cases:[],sessions:[],browserErrors:[]};
const save=async()=>writeFile(join(evidence,'report.private.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
const api=async(path,method='GET',body)=>{const response=await fetch(`${server}/api/v1/workspaces/${workspace}${path}`,{method,headers:{Authorization:`Bearer ${account.session.accessToken}`,'Content-Type':'application/json','X-Workspace-Id':workspace},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(15000)});assert.ok(response.ok,`${path}: ${response.status}`);return response.status===204?null:response.json();};
const rpc=async(method,request)=>{const id=randomUUID(),response=await fetch(new URL(`/api/${method}`,launch),{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:id,method,payload:{args:{request}}}),signal:AbortSignal.timeout(15000)});assert.equal(response.status,200);const e=await response.json();assert.equal(e.result?.ok,true,`${method}: ${e.result?.error?.message}`);return e.result.value;};
const loopUi=async(method,payload)=>{const response=await fetch(new URL(`/loop-dsh/${method}`,launch),{method:'POST',headers:{cookie,'Content-Type':'application/json'},body:JSON.stringify({type:'client-request',rpcId:randomUUID(),method,payload}),signal:AbortSignal.timeout(30000)});assert.equal(response.status,200);const e=await response.json();assert.equal(e.result?.ok,true,`${method}: ${e.result?.error?.message}`);return e.result.value;};
const bindings=async()=>{const r=await json(join(runtime,'loop-home/dsh-daemon/run/daemon.json'));const response=await fetch(r.baseURL+'/api/internal/runtimes/deepseek-harness/bindings',{headers:{'X-Loop-Control-Token':r.controlToken},signal:AbortSignal.timeout(5000)});assert.equal(response.status,200);const body=await response.json();return Array.isArray(body)?body:body.bindings;};
const binding=async id=>(await bindings()).find(b=>b.dshSessionId===id&&b.agentId===config.binding.agentId);
const deliveryStatus=async()=>{const r=await json(join(runtime,'loop-home/dsh-daemon/run/daemon.json'));return (await(await fetch(r.baseURL+'/api/internal/runtimes/deepseek-harness/status',{headers:{'X-Loop-Control-Token':r.controlToken},signal:AbortSignal.timeout(5000)})).json()).localTurnSync;};
const waitFor=async(fn,timeout=30000)=>{const end=Date.now()+timeout;let last;while(Date.now()<end){try{const value=await fn();if(value)return value;}catch(e){last=e;}await new Promise(r=>setTimeout(r,300));}throw last||new Error('Acceptance condition timed out');};
const messages=async scope=>{const all=[];let cursor='';for(let i=0;i<20;i++){const page=await api(`/scopes/${encodeURIComponent(scope)}/messages?limit=100${cursor?`&before=${encodeURIComponent(cursor)}`:''}`);assert.ok(Array.isArray(page.messages));all.push(...page.messages);if(!page.hasMore)return all;assert.ok(page.nextCursor&&String(page.nextCursor)!==cursor);cursor=String(page.nextCursor);}throw new Error('Message pagination exceeded bound');};
const matches=(rows,marker)=>rows.filter(m=>m.content.includes(marker));
const absent=async(scope,markers)=>{const rows=await messages(scope);for(const marker of markers)assert.equal(matches(rows,marker).length,0,`private/stale marker leaked to ${scope}`);};
async function turn(item,label){const marker=`${runId}-${label}`,path=join(evidence,`${label}.model.private.json`);const env={...process.env,DSH_LAUNCH_URL_FILE:launchPath,DSH_SESSION_ID:item.sessionId,DSH_TEST_PROVIDER:'deepseek-official',DSH_TEST_MODEL:'deepseek-v4-pro',DSH_TEST_PROMPT:`Reply with exactly ${marker}. Do not call any tools.`,DSH_TEST_EXPECT:marker,DSH_TEST_REPORT:path,DSH_TEST_TIMEOUT_MS:'180000'};delete env.DSH_BASE_URL;delete env.DSH_AUTH_COOKIE_FILE;const code=await new Promise((done,reject)=>{const c=spawn(process.execPath,[join(scripts,'live-host-turn.mjs')],{env,stdio:['ignore','ignore','pipe']});let stderr='';c.stderr.on('data',x=>{stderr+=x;if(stderr.length>1e6)c.kill('SIGTERM');});c.once('error',reject);c.once('exit',done);});assert.equal(code,0,`Real model ${label} failed; see its private report`);const data=await json(path);assert.equal(data.status,'passed');item.markers.push(marker);await save();return marker;}
async function mirrored(item,marker,scope){return waitFor(async()=>{
 const all=await messages(scope),source=await binding(item.sessionId);
 // Conversation creation stores its first Human input as the topic's opening
 // message. Read that exact parent as well as replies; never synthesize a row
 // from the local transcript or count an unrelated channel message.
 if(source?.scopeId===scope&&source.conversationOpeningId){const thread=await api(`/threads/${scope}`);const opening=(await messages(thread.parentChannelId)).find(row=>row.id===thread.parentMessageId);assert.ok(opening);assert.equal(opening.clientMessageId,source.conversationOpeningId);all.push(opening);}
 const rows=matches(all,marker);assert.equal(rows.length,2);assert.deepEqual(new Set(rows.map(m=>m.authorProfile?.memberId)),new Set([config.binding.ownerMemberId,config.binding.memberId]));return rows.map(m=>({id:m.id,seq:m.seq,author:m.authorProfile?.memberId}));
});}
const browser=process.env.DSH_RENDERER_CDP?await chromium.connectOverCDP(process.env.DSH_RENDERER_CDP):await chromium.launch({headless:true,channel:process.env.DSH_PLAYWRIGHT_CHANNEL});
let page;
if(process.env.DSH_RENDERER_CDP)page=browser.contexts()[0].pages().find(p=>p.url().startsWith('dsh-app:'));
else{const context=await browser.newContext();const at=cookie.indexOf('=');await context.addCookies([{name:cookie.slice(0,at),value:cookie.slice(at+1),url:launch.origin,httpOnly:true}]);page=await context.newPage();await page.goto(launch.origin);}
assert.ok(page);page.setDefaultTimeout(20000);page.on('pageerror',e=>report.browserErrors.push(e.message));
const panel=page.locator('section[aria-label="Loop"]');
const stopSharing=()=>panel.getByRole('button',{name:/^(Stop sharing with this target|停止向此目标共享)$/});
const select=async item=>{const details=panel.locator('details');if(await details.getAttribute('open')!==null){await details.locator('summary').click();await panel.locator('#loop-dsh-local-session').waitFor({state:'hidden'});}await details.locator('summary').click();await panel.locator('#loop-dsh-local-session').selectOption(item.sessionId);};
const choose=async(item,kind,reference,channel)=>{
 const selection=kind==='task'?{kind,taskId:reference}:{kind,projectId:reference};
 const preview=await loopUi('session-association-resolve',{dshSessionId:item.sessionId,association:selection});
 let association=kind==='task'?{kind,taskId:preview.taskId}:{kind,projectId:preview.projectId,channelId:channel?.id};
 if(channel){assert.ok(preview.linkedChannels.some(row=>row.id===channel.id&&row.title===(channel.displayName||channel.name)));const exact=await loopUi('session-association-resolve',{dshSessionId:item.sessionId,association});assert.equal(exact.channelId,channel.id);assert.ok(exact.target&&exact.scopeId);}
 await loopUi('session-association',{dshSessionId:item.sessionId,expectedGeneration:(await binding(item.sessionId))?.associationGeneration||0,association,confirmFutureOnly:true});
 const result=await waitFor(async()=>{const b=await binding(item.sessionId);return b?.association?.kind===kind&&(!channel||b.association.channelId===channel.id)?b:undefined;});
 await select(item);await stopSharing().waitFor();assert.ok((await panel.innerText()).includes(result.association.title||result.association.target));return result;
};
try{
if(!await panel.isVisible()){await page.getByRole('button',{name:'Account menu',exact:true}).click();await page.getByText('Settings',{exact:true}).click();await page.getByText('Loop',{exact:true}).click();}await panel.locator('.loop-status.good').waitFor();assert.equal(await panel.locator('#loop-dsh-association-kind').count(),0,'Settings must not restore manual association creation');
const taskPage=await api('/tasks','POST',{owner:{type:'personal'},tasks:[{title:`${runId} private-history Task`}]}),task=taskPage.tasks[0];assert.ok(task.id&&task.taskScopeId&&task.taskNumber);
const projectResponse=await api('/projects?envelope=container','POST',{name:`${runId} Project`,prefix:'ASC'+randomUUID().slice(0,5).replace(/[0-9]/g,'A').toUpperCase()}),project=projectResponse.project;assert.ok(project.id);
const channelA=await api('/channels','POST',{name:`${runId} Selected`}),channelB=await api('/channels','POST',{name:`${runId} Other`});report.resources={task,project,channelA,channelB};
for(const label of ['task','project']){const cwd=join(root,'workspaces',runId,label);await mkdir(cwd,{recursive:true});const {sessionId}=await rpc('session/create',{cwd});report.sessions.push({label,sessionId,cwd,markers:[]});}const [a,b]=report.sessions;await save();
const beforeA=await turn(a,'before-task'),beforeB=await turn(b,'before-project');const privateA=await waitFor(async()=>(await binding(a.sessionId))?.scopeId),privateB=await waitFor(async()=>(await binding(b.sessionId))?.scopeId);await mirrored(a,beforeA,privateA);await mirrored(b,beforeB,privateB);
const taskBinding=await choose(a,'task',`#T${task.taskNumber}`);assert.equal(taskBinding.association.taskId,task.id);assert.ok(taskBinding.confirmedSourceSequence>=0);await page.screenshot({path:join(evidence,'task-confirmed.png')});const afterTask=await turn(a,'after-task');await mirrored(a,afterTask,task.taskScopeId);await mirrored(a,afterTask,privateA);await absent(task.taskScopeId,[beforeA,beforeB]);report.cases.push({name:'visible-task-number-canonical-confirmation-future-only-private-copy',status:'passed',binding:taskBinding});await save();
const emptyPreview=await loopUi('session-association-resolve',{dshSessionId:b.sessionId,association:{kind:'project',projectId:`${server}/w/${workspace}/projects/${project.id}`}});assert.deepEqual(emptyPreview.linkedChannels,[]);assert.ok(!emptyPreview.target&&!emptyPreview.scopeId);await assert.rejects(loopUi('session-association',{dshSessionId:b.sessionId,expectedGeneration:0,association:{kind:'project',projectId:project.id},confirmFutureOnly:true}),/channel/i);assert.ok(!(await binding(b.sessionId))?.association);report.cases.push({name:'project-with-zero-writable-channels-clear-disabled-preview',status:'passed',entry:'compatibility RPC: empty preview cannot become an association'});
await api(`/projects/${project.id}/resources/channel/${channelA.id}`,'PUT',{});await api(`/projects/${project.id}/resources/channel/${channelB.id}`,'PUT',{});
const projectBinding=await choose(b,'project',`${server}/w/${workspace}/projects/${project.id}`,channelA);await page.screenshot({path:join(evidence,'project-confirmed.png')});const afterProject=await turn(b,'after-project');await mirrored(b,afterProject,channelA.id);await mirrored(b,afterProject,privateB);await absent(channelA.id,[beforeA,beforeB,afterTask]);await absent(channelB.id,[beforeA,beforeB,afterTask,afterProject]);report.cases.push({name:'project-link-named-channel-select-exact-future-destination',status:'passed',binding:projectBinding});await save();
await select(a);await stopSharing().click();await waitFor(async()=>!(await binding(a.sessionId))?.association);const unlinked=await turn(a,'after-unlink');await mirrored(a,unlinked,privateA);await absent(task.taskScopeId,[unlinked]);
await choose(a,'project',`${server}/w/${workspace}/projects/${project.id}`,channelB);const rebound=await turn(a,'after-rebind');await mirrored(a,rebound,channelB.id);await absent(channelB.id,[beforeA,beforeB,afterTask,afterProject,unlinked]);await absent(task.taskScopeId,[rebound]);report.cases.push({name:'unlink-and-rebind-never-replay-prior-generation',status:'passed'});await save();
await select(b);await panel.locator('#loop-dsh-session-privacy').selectOption('local_only');await waitFor(async()=>(await json(join(runtime,'dsh-home/loop-dsh/config-v3.json'))).sessionSyncModes[b.sessionId]==='local_only');const only=await turn(b,'local-only');await absent(privateB,[only]);await absent(channelA.id,[only]);await panel.locator('#loop-dsh-session-privacy').selectOption('synced');await waitFor(async()=>(await json(join(runtime,'dsh-home/loop-dsh/config-v3.json'))).sessionSyncModes[b.sessionId]!=='local_only');await new Promise(r=>setTimeout(r,1500));await absent(privateB,[only]);await absent(channelA.id,[only]);report.cases.push({name:'local-only-real-model-no-public-or-private-upload-and-no-backfill-on-resume',status:'passed'});
const beforeRejected=(await deliveryStatus()).failed;
await api(`/projects/${project.id}/resources/channel/${channelA.id}`,'DELETE');
const rejected=await turn(b,'project-unlinked');await mirrored(b,rejected,privateB);await absent(channelA.id,[rejected]);
await waitFor(async()=>(await deliveryStatus()).failed>beforeRejected);
const rejectedJournal=await json(join(runtime,'loop-home/dsh-daemon/runtimes/host-local-turns/.daemon-state.json'));await writeFile(join(evidence,'rejected-public-outbox.private.json'),JSON.stringify({status:await deliveryStatus(),records:rejectedJournal.hostLocalTurns.filter(row=>row.turn.dshSessionId===b.sessionId&&row.turn.association&&(row.state==='failed'||row.state==='pending'))},null,2)+'\n',{mode:0o600});
await panel.locator('section:has(> details)').getByRole('alert').waitFor();await page.screenshot({path:join(evidence,'failed-delivery-visible.png')});report.cases.push({name:'live-project-unlink-rejects-public-delivery-and-desktop-shows-global-failure',status:'passed',failedBefore:beforeRejected,failedAfter:(await deliveryStatus()).failed});await save();
await select(b);await stopSharing().click();await waitFor(async()=>!(await binding(b.sessionId))?.association);await api(`/projects/${project.id}/resources/channel/${channelA.id}`,'PUT',{});
for(const item of [a,b]){await select(item);if(await stopSharing().count())await stopSharing().click();}await waitFor(async()=>(await deliveryStatus()).failed<=beforeRejected);report.cleanup={testSourcesUnlinked:true,projectChannelRestored:true,deliveryStatus:await deliveryStatus()};assert.equal(report.browserErrors.length,0);report.status='passed';
}catch(e){report.status='failed';report.error=String(e.message).replace(/([?&](?:token|code|state)=)[^&\s]+/g,'$1[redacted]');process.exitCode=1;}finally{
 if(report.status!=='passed'){
  report.failureCleanup=[];
  for(const item of report.sessions){try{const existing=await binding(item.sessionId);if(existing?.association)await loopUi('session-association',{dshSessionId:item.sessionId,expectedGeneration:existing.associationGeneration,association:null});report.failureCleanup.push({sessionId:item.sessionId,unlinked:true});}catch{report.failureCleanup.push({sessionId:item.sessionId,unlinked:false});}}
 }
 report.finishedAt=new Date().toISOString();await save();await browser.close();
}console.log(JSON.stringify({status:report.status,runId,cases:report.cases.map(x=>({name:x.name,status:x.status})),report:join(evidence,'report.private.json'),error:report.error}));
