#!/usr/bin/env node
/** Additional real-model/GUI acceptance, separate from the historical 52 cases.
 * --create-with-model creates one new document through a real DSH model turn.
 * --gui clicks its actual canonical message reference in native Loop Web.
 * --historical-links also clicks the two historical model-created share links.
 * No business mutations are made by this runner's HTTP client: it only reads
 * independent canonical evidence. Model creation is opt-in, never implicit.
 * Required: DSH_GUI_ROOT, DSH_PLAYWRIGHT_MODULE. Run after the main business
 * batch, since ordinary DSH transcript synchronization writes to its owner DM.
 */
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
assert.ok(process.env.DSH_GUI_ROOT&&process.env.DSH_PLAYWRIGHT_MODULE);
assert.ok(process.argv.includes('--create-with-model')||process.argv.includes('--gui'));
const root=resolve(process.env.DSH_GUI_ROOT),scripts=dirname(fileURLToPath(import.meta.url));
const json=async p=>JSON.parse(await readFile(p,'utf8'));
const f=await json(join(root,'runtime/business-fixtures.json')),config=await json(join(root,'runtime/dsh-home/loop-dsh/config-v3.json')),account=await json(join(root,'runtime/test-account.json'));
const server='http://127.0.0.1:33329';assert.equal(config.loopServerUrl,server);assert.equal(f.workspaceId,config.binding.workspaceId);assert.equal(f.agentId,config.binding.agentId);
const reportPath=join(root,'evidence/document-creator-ui.json');
const api=async path=>{assert.ok(path.startsWith('/')&&!path.startsWith('//'));const res=await fetch(`${server}/api/v1/workspaces/${f.workspaceId}${path}`,{redirect:'error',headers:{authorization:'Bearer '+account.session.accessToken},signal:AbortSignal.timeout(15000)});assert.equal(res.status,200,`Canonical GET ${path}: HTTP ${res.status}`);return res.json()};
const text=node=>typeof node==='string'?node:Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?(node.text||'')+text(node.content||[])+(node.type==='paragraph'?'\n':''):'';
const messages=async scope=>{let before='',all=[];for(let n=0;n<20;n++){const p=await api(`/scopes/${scope}/messages?limit=100${before?'&before='+encodeURIComponent(before):''}`);assert.ok(Array.isArray(p.messages));all.push(...p.messages);if(!p.hasMore)return all;assert.ok(p.nextCursor&&p.nextCursor!==before);before=p.nextCursor;}throw new Error('Message pagination exceeded 2000 rows')};
const save=async report=>writeFile(reportPath,JSON.stringify(report,null,2)+'\n',{mode:0o600});
const safe=value=>String(value).replace(/([?&](?:token|code|state|launchToken|authToken)=)[^&\s]+/gi,'$1[redacted]');
let report;
if(process.argv.includes('--create-with-model')){
 try{await readFile(reportPath);throw new Error('Existing document acceptance report retained; use --gui, or explicitly archive it before another model creation');}catch(e){if(e.code!=='ENOENT')throw e;}
 const marker=`AGENT_DOCUMENT_${randomUUID().replaceAll('-','')}`,title=`${f.fixtureId}-${marker}`;
 report={checkpoint:'new.document-agent-creator-ui',startedAt:new Date().toISOString(),fixtureId:f.fixtureId,workspaceId:f.workspaceId,agentId:f.agentId,marker,title,cases:[],realModel:false};await save(report);
 try{
  const list=await api(`/documents?scope=${encodeURIComponent('kb:'+f.kb.id)}`);assert.ok(Array.isArray(list));assert.equal(list.filter(d=>d.title===title).length,0);
  const cwd=join(root,'workspaces',marker);await mkdir(cwd,{recursive:true});const turnPath=join(root,'evidence',`${marker}.private-turn.json`),done=`DONE_${randomUUID().replaceAll('-','')}`;
  const env={...process.env,DSH_LAUNCH_URL_FILE:join(root,'runtime/dsh-launch-url.txt'),DSH_TEST_CWD:cwd,DSH_TEST_REPORT:turnPath,DSH_TEST_EXPECT:done,DSH_TEST_TIMEOUT_MS:'240000',DSH_TEST_PROVIDER:'deepseek-official',DSH_TEST_MODEL:'deepseek-v4-pro',DSH_TEST_PROMPT:`当前工作区${f.workspaceId}。用本会话的原生Loop工具，在知识库${f.kb.id}新建且只新建一个文档，标题严格为“${title}”，正文单独一段严格为“${marker}”。请自主查询原生kb doc-create输入schema并执行，不能用HTTP、shell或Human凭据代替原生工具。然后用自己的Agent身份，在频道${f.board.id}发且只发一条包含${marker}以及新文档原生/mentions/doc引用的消息，方便主人点击打开。不要修改已有文档或权限，不要提及任何人。不要读取本地凭据、数据库或其他会话。完成后在最后附上${done}。`};
  delete env.DSH_SESSION_ID;delete env.DSH_BASE_URL;delete env.DSH_AUTH_COOKIE_FILE;
  const code=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[join(scripts,'live-host-turn.mjs')],{env,stdio:['ignore','pipe','pipe']});let bytes=0;for(const stream of [child.stdout,child.stderr])stream.on('data',c=>{bytes+=c.length;if(bytes>1<<20)child.kill('SIGTERM')});child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}))});
  const turn=await json(turnPath);assert.equal(code.code,0,safe(turn.error||'Real model driver failed'));assert.equal(turn.status,'passed');
  const calls=turn.events.filter(e=>e.type==='tool/call');assert.ok(calls.some(e=>e.data?.name==='loop_exec'));assert.ok(calls.some(e=>/message_send/.test(e.data?.name||'')));
  report.realModel=true;report.turnReport=turnPath;report.turnReportSha256=createHash('sha256').update(await readFile(turnPath)).digest('hex');report.sessionId=turn.sessionId;
  const docs=(await api(`/documents?scope=${encodeURIComponent('kb:'+f.kb.id)}`)).filter(d=>d.title===title);assert.equal(docs.length,1);const doc=await api('/documents/'+docs[0].id);assert.equal(doc.createdBy,f.agentId);assert.equal(text(doc.content).trimEnd(),marker);
  const found=(await messages(f.board.id)).filter(m=>m.content.includes(marker));assert.equal(found.length,1);assert.equal(found[0].authorProfile?.memberId,f.agentMemberId);
  assert.ok(found[0].content.includes(`/mentions/doc/${doc.id}`)||found[0].content.includes(`/mentions/kb/${f.kb.id}/doc/${doc.id}`));
  report.document={id:doc.id,createdBy:doc.createdBy,title:doc.title,bodySha256:createHash('sha256').update(text(doc.content)).digest('hex')};report.message={id:found[0].id,scopeId:f.board.id,authorMemberId:found[0].authorProfile.memberId};
  report.cases.push({name:'real-model-native-create-and-share-retain-agent-identity',status:'passed'});report.status='canonical-passed';await save(report);
 }catch(e){report.status='failed';report.error=safe(e.message);await save(report);throw e;}
}else report=await json(reportPath);
if(process.argv.includes('--gui')){
 assert.equal(report.fixtureId,f.fixtureId);assert.ok(report.realModel&&report.document?.id&&report.message?.id);
 const {chromium}=await import(pathToFileURL(resolve(process.env.DSH_PLAYWRIGHT_MODULE)).href),browser=await chromium.launch({headless:true,channel:'chrome'});
 const context=await browser.newContext({viewport:{width:1600,height:1100},locale:'en-US',storageState:process.env.DSH_GUI_BROWSER_STATE});const page=await context.newPage();
 let signedIn=false;
 report.browserErrors=[];report.failedRequests=[];context.on('page',p=>p.on('pageerror',e=>report.browserErrors.push(safe(e.message))));page.on('pageerror',e=>report.browserErrors.push(safe(e.message)));
 context.on('response',res=>{const u=new URL(res.url());const anonymousSessionCheck=!signedIn && res.status()===401 && ['/api/v1/me','/api/v1/auth/refresh'].includes(u.pathname);if(u.origin===server&&res.status()>=400&&!anonymousSessionCheck)report.failedRequests.push({path:u.pathname,status:res.status()})});
 try{
  await page.goto(`${server}/w/${f.workspaceId}`,{waitUntil:'networkidle'});
  if(await page.locator('input[name="email"]').isVisible()){await page.locator('input[name="email"]').fill(account.email);await page.locator('input[name="password"]').fill(account.password);await page.getByRole('button',{name:'Sign in',exact:true}).click();}
  await page.getByText('All conversations, newest first',{exact:true}).waitFor({timeout:20000});
  signedIn=true;
  const agent=await api('/agents/'+f.agentId),targets=[{name:'new-agent-document',docId:report.document.id,messageId:report.message.id,expectedCreator:f.agentId,agentName:agent.displayName || agent.name}];
  if(process.argv.includes('--historical-links'))for(const id of ['live.documents.share-document','live.readable-doc.share-document']){const c=f.completed[id];assert.ok(c?.messageId);targets.push({name:id.replaceAll('.','-'),docId:f.doc.id,messageId:c.messageId,expectedCreator:(await api('/documents/'+f.doc.id)).createdBy})}
  for(const target of targets){
   const doc=await api('/documents/'+target.docId);assert.equal(doc.createdBy,target.expectedCreator);
   await page.goto(`${server}/w/${f.workspaceId}/channel/${f.board.id}?message=${encodeURIComponent(target.messageId)}`,{waitUntil:'networkidle'});
   const row=page.locator(`[data-message-id="${target.messageId}"]`);await row.waitFor({timeout:20000});
   let openedPage=page;const chip=row.locator('[data-resource-reference-kind="kb-document"]');
   if(await chip.count()){assert.equal(await chip.count(),1,'Canonical message must render one document reference');await chip.click();}
   else{const anchors=row.locator('a[href]');let targetLink;for(const candidate of await anchors.all()){const href=await candidate.getAttribute('href'),u=new URL(href,server);if(u.origin===server&&u.pathname===`/w/${f.workspaceId}/kb/${f.kb.id}/documents/${target.docId}`){assert.ok(!targetLink,'Expected one exact workspace document link');targetLink=candidate;}}assert.ok(targetLink,'No active native document reference or exact workspace link rendered');const popup=page.waitForEvent('popup',{timeout:1000}).catch(()=>null);await targetLink.click();openedPage=await popup||page;await openedPage.waitForLoadState('networkidle');}
   const body=openedPage.locator('.tiptap.ProseMirror').filter({hasText:text(doc.content).split('\n').filter(Boolean)[0]});await body.waitFor({timeout:20000});
   const actual=(await body.innerText()).trim(),paragraphs=text(doc.content).split('\n').filter(Boolean);for(const paragraph of paragraphs)assert.ok(actual.includes(paragraph),'Opened document must contain every canonical paragraph');
   const meta=openedPage.getByTestId('document-meta-row').last();await meta.waitFor();const creator=meta.locator('[aria-label]').first();await creator.waitFor();const label=await creator.getAttribute('aria-label');assert.ok(label&&!/Unknown|未知/i.test(label));
   if(target.agentName){assert.ok(label.includes(target.agentName));const box=await creator.boundingBox();assert.ok(box&&box.width>=20&&box.height>=20);const images=creator.locator('img');if(await images.count())assert.equal(await images.first().evaluate(i=>i.complete&&i.naturalWidth>0),true);}
   await creator.hover();const screenshot=`document-link-${target.name}.png`;await openedPage.screenshot({path:join(root,'evidence',screenshot),fullPage:true});
   report.cases.push({name:target.name+'-real-native-reference-click',status:'passed',documentId:doc.id,messageId:target.messageId,creatorLabel:label,visibleParagraphCount:paragraphs.length,screenshot});if(openedPage!==page)await openedPage.close();
  }
  assert.equal(report.browserErrors.length,0);assert.equal(report.failedRequests.length,0);report.status='passed';
 }catch(e){report.status='failed';report.error=safe(e.message);process.exitCode=1;}
 finally{report.finishedAt=new Date().toISOString();await save(report);await browser.close();}
}
console.log(JSON.stringify({status:report.status,checkpoint:report.checkpoint,cases:report.cases,reportPath},null,2));
