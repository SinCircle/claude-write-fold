import fs from 'node:fs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {parse,tokenizer} from '../vendor/acorn.mjs';
import {adaptGrouping,adaptRenderer,adaptFocusedLoading,adaptAnimationClock} from '../adapter.mjs';

const options={ecmaVersion:'latest',sourceType:'module'};
function walk(n,fn){if(!n||typeof n!=='object')return;if(n.type)fn(n);for(const v of Object.values(n)){if(Array.isArray(v))for(const c of v)walk(c,fn);else if(v&&typeof v==='object')walk(v,fn)}}
function renameBindings(source){
  const ast=parse(source,options),names=new Set(),excluded=new Set(),preserve=new Set();
  walk(ast,n=>{
    if(n.type==='VariableDeclarator'&&n.id.type==='Identifier')names.add(n.id.name);
    if(n.type==='FunctionDeclaration'||n.type==='FunctionExpression'||n.type==='ArrowFunctionExpression'){
      if(n.id)names.add(n.id.name);
      for(const p of n.params)if(p.type==='Identifier')names.add(p.name);
    }
    if(n.type==='ImportSpecifier'||n.type==='ImportDefaultSpecifier'||n.type==='ImportNamespaceSpecifier'){
      names.add(n.local.name);if(n.imported)excluded.add(n.imported.start);
    }
    if(n.type==='MemberExpression'&&!n.computed&&n.property.type==='Identifier')excluded.add(n.property.start);
    if((n.type==='Property'||n.type==='MethodDefinition')&&!n.computed&&n.key.type==='Identifier')excluded.add(n.key.start);
    if(n.type==='ExportSpecifier'){
      excluded.add(n.exported.start);
      if(n.local.start===n.exported.start)preserve.add(n.local.name);
    }
  });
  for(const name of preserve)names.delete(name);
  const edits=[];
  const contextual=new Set(['of','async','await','as','from','get','set','static','yield','let','using']);
  for(const t of tokenizer(source,options))if(t.type.label==='name'&&names.has(t.value)&&!excluded.has(t.start)&&!contextual.has(t.value))edits.push(t);
  const parts=[];let at=0;
  for(const t of edits){parts.push(source.slice(at,t.start),'renamed_'+t.value);at=t.end;}
  parts.push(source.slice(at));source=parts.join('');
  source=source.replaceAll('else if','else\n if').replaceAll('// Version: 2.1.311','// Version: 9.9.999');
  parse(source,options);return source;
}

assert(process.argv[2] && process.argv[3] && process.argv[4] && process.argv[5], 'Pass grouping, renderer, focus and clock source paths.');
const group=fs.readFileSync(process.argv[2],'utf8'),render=fs.readFileSync(process.argv[3],'utf8'),focus=fs.readFileSync(process.argv[4],'utf8'),clock=fs.readFileSync(process.argv[5],'utf8');
const profile=group.includes('workshopEditsByToolUseId')?'workshop':'popOutOnErrorIds';
const changedGroup=adaptGrouping(renameBindings(group));
assert(changedGroup.changes.some(c=>c.reason.includes("native chronological groups")));global.gc?.();
console.log('PASS: '+profile+' grouping adapts to renamed identifiers and whitespace');
const changedRenderer=adaptRenderer(renameBindings(render));
assert(changedRenderer.changes.some(c=>c.reason.includes("native count formatting")));
assert(changedRenderer.changes.every(c=>c.before===''));
assert(changedRenderer.nativeRendererUnchanged);global.gc?.();
console.log('PASS: preview adapts while preserving native renderer bytes');
const changedClock=adaptAnimationClock(renameBindings(clock));
assert.equal(changedClock.changes.length,3);
assert(changedClock.changes.every(c=>c.before===''));
assert.throws(()=>adaptAnimationClock(changedClock.source),/already patched/);
assert.throws(()=>adaptAnimationClock(clock.replaceAll('subscribeLayout','upstreamChangedLayout')),/got 0/);
console.log('PASS: animation visibility reuses the native layout hook; unchanged native code and strict structural checks');
const changedFocus=adaptFocusedLoading(renameBindings(focus));
assert(changedFocus.changes.some(c=>c.reason==='Project paired tool errors before compact grouping'));
assert(changedFocus.changes.every(c=>c.before===''||c.reason==='Use native text-preserving Focus projection'&&c.after==='true'));
assert.throws(()=>adaptFocusedLoading(changedFocus.source),/already patched/);
assert.throws(()=>adaptFocusedLoading(focus.replaceAll('focused.inProgressToolUseIDs','focused.upstreamChangedIDs')),/got 0/);
console.log('PASS: focused-loading adapter preserves native code and rejects unsupported upstream changes');
// Exercise the actual injected routing and native brief-loading expression.
// Tool gaps must use the focused agent flag; main/static views stay unchanged.
const focusPatch=adaptFocusedLoading(focus),focusAst=parse(focusPatch.source,options);
const routing=focusPatch.changes.find(c=>c.reason.startsWith('Use native focused loading')).after;
const routeNames=routing.match(/if\((\w+)\.kind==="live"&&!\1\.focused.isMain\)(\w+)=\1\.focused.isLoading;/);
assert(routeNames);
const loadingNodes=[];
walk(focusAst,node=>{if(node.type==='VariableDeclarator'&&node.init?.type==='ConditionalExpression'&&focusPatch.source.slice(node.init.start,node.init.end).includes('.focused.inProgressToolUseIDs.size>0||'))loadingNodes.push(node)});
assert.equal(loadingNodes.length,1);
const loadingExpr=loadingNodes[0].init,mainName=loadingExpr.test.name;
const foldedName=loadingExpr.consequent.right.argument.name;
for(const mainBusy of [false,true])for(const focusedBusy of [false,true])for(const isMain of [false,true])for(const kind of ['live','static'])for(const executing of [false,true]){
  const context={
    [routeNames[1]]:{kind,focused:{isMain,isLoading:focusedBusy,inProgressToolUseIDs:new Set(executing?['tool']:[])}},
    [routeNames[2]]:mainBusy,[mainName]:kind==='live'&&isMain,[foldedName]:false,
  };
  vm.createContext(context);vm.runInContext(routing,context);
  const expected=kind==='live'&&!isMain?focusedBusy:mainBusy;
  assert.equal(context[routeNames[2]],expected);
  const brief=vm.runInContext(focusPatch.source.slice(loadingExpr.start,loadingExpr.end),context);
  assert.equal(brief,kind==='live'?(isMain?mainBusy:executing||focusedBusy):false);
}
console.log('PASS: 32 focused-loading states keep running agents active between tools and preserve main/static views');

// Replay the real streaming handoff: message_stop clears the streamed list,
// execution starts, and only then does the committed transcript arrive.
const streamClass=focusAst.body.find(n=>n.type==='ClassDeclaration'&&focusPatch.source.slice(n.start,n.end).includes('this.__wfConversation='));
const streamFilter=focusAst.body.find(n=>n.type==='FunctionDeclaration'&&n.params.some(p=>p.name==='__wfHold'));
assert(streamClass&&streamFilter);
const emptyName=streamClass.body.body.find(n=>n.type==='PropertyDefinition'&&n.key.name==='previous').value.name;
const streamContext={};vm.createContext(streamContext);
vm.runInContext(`const ${emptyName}=[];`+focusPatch.source.slice(streamFilter.start,streamFilter.end)+focusPatch.source.slice(streamClass.start,streamClass.end)+`;globalThis.Selector=${streamClass.id.name}`,streamContext);
const select=new streamContext.Selector,empty=new Set;
const a={index:0,contentBlock:{type:'tool_use',id:'edit-a',name:'Edit',input:{}}},b={index:1,contentBlock:{type:'tool_use',id:'write-b',name:'Write',input:{}}};
const streamSaved=JSON.stringify([a,b]);
assert.equal(select.next([a],empty,empty,true,'chat-a')[0],a);
assert.equal(select.next([],empty,empty,true,'chat-a')[0],a);
assert.equal(select.next([],new Set(['edit-a']),empty,true,'chat-a')[0],a);
assert.equal(select.next([],new Set(['edit-a']),new Set(['edit-a']),true,'chat-a').length,0);
assert.equal(select.next([a,b,b],empty,new Set(['edit-a']),true,'chat-a').length,1);
assert.equal(select.next([],empty,empty,true,'chat-b').length,0);
select.next([a],empty,empty,true,'chat-b');
assert.equal(select.next([],empty,empty,false,'chat-b').length,0);
assert.equal(select.next([a],new Set(['edit-a']),empty,false,'chat-b').length,0);
select.next([a],empty,empty,true,'chat-b');
assert.equal(select.next([b],empty,empty,true,'chat-b')[0],b);
assert.equal(select.previous.length,1);
assert.equal(JSON.stringify([a,b]),streamSaved);
console.log('PASS: streamed calls survive clearing/execution until committed, deduplicate by ID, and clear on stop, view change, conversation change or a new stream');
assert.throws(()=>adaptGrouping(changedGroup.source),/already patched/);
assert.throws(()=>adaptRenderer(changedRenderer.source),/already patched/);global.gc?.();
assert.throws(()=>adaptGrouping(group+'\nfunction fake(y){if(!y?.isSearchOrReadCommand)return{isCollapsible:!1};}'),/got 2/);
global.gc?.();
assert.throws(()=>adaptRenderer(render.replaceAll('isActiveGroup','changedUpstreamProperty')),/got 0/);
console.log('PASS: duplicate patches, ambiguous matches and structural drift are rejected');

// Compare the actual native and patched indicator output over animation,
// reduced-motion, static-frame, error and completion states. The indicator is
// now byte-identical to upstream: no special prop, ref policy or remount key.
const patched=adaptRenderer(render).source;
const patchedAst=parse(patched,options),nativeAst=parse(render,options);
const isIndicator=n=>n.type==='FunctionDeclaration'&&n.params[0]?.type==='ObjectPattern'&&n.params[0].properties.some(p=>p.key?.name==='isUnresolved')&&n.params[0].properties.some(p=>p.key?.name==='shouldAnimate');
const externalIndicator=!patchedAst.body.some(isIndicator);
const indicatorBefore=externalIndicator?fs.readFileSync(process.argv[6],'utf8'):render;
const indicatorAfter=externalIndicator?indicatorBefore:patched;
const indicator=parse(indicatorAfter,options).body.find(isIndicator);
assert(indicator);assert(!patched.includes('__wfLiveGroup'));
const original=parse(indicatorBefore,options).body.find(n=>n.type==='FunctionDeclaration'&&n.id.name===indicator.id.name);
if(externalIndicator){
  const binding=nativeAst.body.find(n=>n.type==='ImportDeclaration'&&n.specifiers.some(s=>s.local.name===indicator.id.name));
  assert(binding,'The native renderer must import the validated indicator');
  assert(patched.includes(render.slice(binding.start,binding.end)),'The native indicator import must be preserved');
}
assert.equal(indicatorAfter.slice(indicator.start,indicator.end),indicatorBefore.slice(original.start,original.end));
const declarations=original.body.body[0].declarations;
// 2.1.332 combines the two animation guards in one native hook.
const animationIndex=declarations.findIndex(d=>d.id.type==='ArrayPattern');
assert([1,2].includes(animationIndex));
assert.equal(declarations.length,animationIndex+4);
const sequence=original.body.body.at(-1).argument;
const box=sequence.expressions.at(-1),boxProps=box.arguments[1];
const text=boxProps.properties.find(p=>p.key.name==='children').value;
const textProps=text.arguments[1];
const glyph=textProps.properties.find(p=>p.key.name==='children').value.consequent.name;
const visibilityRef=()=>{};
function renderIndicator(node,code,props,staticFrame,reducedMotion,phase){
  let animationEnabled;
  const guards=animationIndex===1?[staticFrame||reducedMotion]:[staticFrame,reducedMotion];
  const context={
    ...Object.fromEntries(guards.map((value,i)=>[declarations[i].init.callee.name,()=>value])),
    [declarations[animationIndex].init.callee.name]:enabled=>(animationEnabled=enabled,[visibilityRef,phase]),
    [declarations[animationIndex+2].init.callee.name]:()=>()=>{},
    [declarations[animationIndex+3].init.callee.name]:()=>({current:null}),
    [sequence.expressions[0].callee.name]:()=>{},
    [box.callee.name]:(type,props)=>({type,props}),
    [box.arguments[0].name]:'box',
    [text.arguments[0].name]:'text',
    [glyph]:'●',
  };
  vm.createContext(context);
  vm.runInContext(code.slice(node.start,node.end),context);
  return {tree:context[node.id.name](props),animationEnabled};
}
for(let flags=0;flags<128;flags++){
  const props={isError:!!(flags&1),isNeutral:!!(flags&2),isUnresolved:!!(flags&4),shouldAnimate:!!(flags&8)};
  const environment=[!!(flags&16),!!(flags&32),!!(flags&64)];
  const before=renderIndicator(original,indicatorBefore,props,...environment);
  const after=renderIndicator(indicator,indicatorAfter,props,...environment);
  assert.equal(after.tree.props.ref,visibilityRef);
  assert.equal(after.animationEnabled,props.shouldAnimate&&!environment[0]&&!environment[1]);
  assert.equal(after.animationEnabled,before.animationEnabled);
  assert.equal(JSON.stringify(after.tree),JSON.stringify(before.tree));
}
console.log('PASS: native indicator is byte-identical; 128 states preserve output, visibility ref and motion guards');

// Run the actual shipped classifiers and summary against native-shaped rows.
const backgroundGroup=adaptGrouping(group);
const groupAst=parse(backgroundGroup.source,options);
function loadFunction(ast,source,name,context={}){
  const node=ast.body.find(n=>n.type==='FunctionDeclaration'&&n.id.name===name);
  assert(node,name);
  return vm.runInNewContext('('+source.slice(node.start,node.end)+')',context);
}
const monitorReceipt=loadFunction(groupAst,backgroundGroup.source,'__wfMonitorReceipt');
const notice=loadFunction(groupAst,backgroundGroup.source,'__wfTaskNotice',{__wfMonitorReceipt:monitorReceipt});
const ownRow=loadFunction(groupAst,backgroundGroup.source,'__wfNeedsOwnRow');
const launchKind=loadFunction(patchedAst,patched,'__wfLaunchKind');
const operation=loadFunction(patchedAst,patched,'__wfTaskOperation');
const summarize=loadFunction(patchedAst,patched,'__wfSummarizeTasks',{__wfLaunchKind:launchKind,__wfTaskOperation:operation});
const foldAttempts=loadFunction(focusAst,focusPatch.source,'__wfFoldAttempts');
const toolCall=(id,name)=>({type:'assistant',message:{content:[{type:'tool_use',id,name,input:{}}]}});
const toolError=(id,content,extra={})=>({type:'user',message:{content:[{type:'tool_result',tool_use_id:id,is_error:true,content}]},...extra});
const attempts=[toolCall('sleep','Bash'),toolCall('read','Read'),toolCall('exit','Bash')];
const blocked=toolError('sleep','<tool_use_error>Blocked: sleep 45 followed by: cd …</tool_use_error>');
const exited=toolError('exit','Exit code 1\n---');
const body={type:'assistant',message:{content:[{type:'text',text:'Exit code 1'}]}};
const rows=[...attempts,blocked,body,exited],savedAttempts=JSON.stringify(rows),cache=new WeakMap();
const folded=foldAttempts(rows,cache);
assert.deepEqual(Array.from(folded,row=>row.__wfOriginal??row),rows);
assert.equal(folded[1],attempts[1]);assert.equal(folded[4],body);
assert.deepEqual(JSON.parse(JSON.stringify(summarize(folded))),[{key:'tried shell command',verb:'tried',kind:'shell command',count:2}]);
assert(foldAttempts(rows,cache).every((row,i)=>row===folded[i]));
assert.equal(JSON.stringify(rows),savedAttempts);
for(const extra of [{toolDenialKind:'permission-rule'},{toolDenialFromHost:true},
    {toolDenialEndsTurn:true},{userFeedback:'my note'},{toolResultRemedy:'needs action'},{toolUseResult:{isApiErrorMessage:true}}]){
  const denied=[attempts[0],toolError('sleep','denied',extra)];
  assert.equal(foldAttempts(denied,cache),denied);
}
for(const stop of [{toolDenialKind:'user-rejected',toolUseResult:'User rejected tool use'},
    {remoteToolDenialKind:'user-rejected'},{toolDenialKind:'cancelled',toolCallEnded:'not_started'},
    {toolDenialKind:'interrupted',toolDenialEndsTurn:true},{toolUseResult:{interrupted:true}},
    {permissionDecision:{source:'user_reject'}}]){
  const ended=toolError('sleep','Interrupted',stop),sample=[attempts[0],ended,body];
  const view=foldAttempts(sample,cache);
  assert.equal(view[0].__wfOriginal,sample[0]);assert.equal(view[1].__wfOriginal,ended);assert.equal(view[2],body);
}
for(const extra of [{remoteToolDenialKind:'permission-rule'},{toolDenialUnanswered:true},{toolDenialFromHost:true},
    {toolDenialMonitorBlocked:true},{userFeedback:'use the other file'},{holdsPersonsWords:true},{sandboxViolations:['rule']}]) {
  const sample=[attempts[0],toolError('sleep','Interrupted',{toolDenialKind:'interrupted',...extra})];
  assert.equal(foldAttempts(sample,cache),sample);
}
const feedback=[attempts[0],toolError('sleep','To tell you how to proceed, the user said:\nuse another file',{toolDenialKind:'user-rejected'})];
assert.equal(foldAttempts(feedback,cache),feedback);
const partial=toolError('sleep','partial stdout',{toolUseResult:{interrupted:true}});
partial.message.content[0].is_error=false;
assert.equal(foldAttempts([attempts[0],partial],cache)[1].__wfOriginal,partial);
for(const name of ['AskUserQuestion','ExitPlanMode']){
  const question=[toolCall('sleep',name),blocked];
  assert.equal(foldAttempts(question,cache),question);
}
for(const sample of [[exited],[attempts[0]],[{...attempts[0],message:{content:[...attempts[0].message.content,...body.message.content]}},blocked],
    [attempts[0],{...blocked,message:{content:[...blocked.message.content,...body.message.content]}}]]){
  assert.equal(foldAttempts(sample,cache),sample);
}
function notification(summary,status='completed',extra='',origin='task-notification'){
  return {type:'attachment',uuid:'receipt-1',attachment:{type:'queued_command',commandMode:'task-notification',origin:{kind:origin,producer:'session-task'},
    prompt:`<task-notification>\n<task-id>a123</task-id>\n<output-file>x</output-file>\n<status>${status}</status>\n<summary>${summary}</summary>${extra}\n</task-notification>`}};
}
const completed=notification('Agent "port fixture" finished','completed','\n<note>fixture</note>\n<result>agent reply</result>\n<usage><duration_ms>100</duration_ms></usage>');
const shell=notification('Background command "test" completed (exit code 0)');
const nonzero=notification('Background command "test" failed with exit code 7','failed');
assert.equal(notice(nonzero).verb,'tried');
assert.equal(notice(completed).kind,'agent');
assert.equal(notice(shell).kind,'background task');
for (const row of [
  notification('Agent "fixture" finished','completed','','human'),
  {...completed,type:'user'}, {type:'assistant',message:{content:[{type:'text',text:completed.attachment.prompt}]}},
  {...completed,attachment:{...completed.attachment,commandMode:'prompt'}},
  {...completed,attachment:{...completed.attachment,origin:{kind:'task-notification',producer:'another-source'}}}
]) assert.equal(notice(row),undefined);
for(const row of [
  notification('Agent "fixture" finished','failed'),notification('Agent "fixture" finished','killed'),
  notification('Agent "fixture" finished','stopped'),notification('Agent "fixture" needs input'),
  notification('Background command "test" failed with exit code 7'),notification('Monitor event: "alert"'),
  {...completed,attachment:{...completed.attachment,prompt:completed.attachment.prompt+'\nAnd a question'}},
  {...completed,attachment:{...completed.attachment,prompt:completed.attachment.prompt.replace('a123</task-id>','</task-id>')}}
]) assert.equal(notice(row).kind,'task update');
const heartbeat={type:'attachment',attachment:{type:'task_status',taskType:'local_agent',taskId:'a123',status:'running'}};
const denied={type:'attachment',attachment:{type:'task_status',taskId:'a123',taskType:'local_agent',status:'failed'}};
assert.equal(notice(heartbeat).done,false);
assert.equal(notice(denied).verb,'tried');
const shellStatus={...denied,attachment:{...denied.attachment,taskType:'local_bash'}};
assert.equal(notice(shellStatus).verb,'tried');
assert.equal(notice({...shellStatus,attachment:{...shellStatus.attachment,deltaSummary:'needs attention'}}).verb,'tried');
assert(ownRow({type:'system',subtype:'stop_hook_summary',hookErrors:['test']}));
const withNotice=row=>({...row,__wfTask:notice(row)});
const watch=toolCall('watch-call','Monitor');
const watchResult={type:'user',message:{content:[{type:'tool_result',tool_use_id:'watch-call'}]},
  toolUseResult:{taskId:'a123',timeoutMs:330000,persistent:false}};
const watchProgress={...heartbeat,attachment:{...heartbeat.attachment,taskType:'local_bash',shell:{kind:'monitor',toolUseId:'watch-call'}}};
const watchEnd=notification('Monitor "fixture" stream ended','completed','\n<event>last lines of output</event>');
for(const end of [watchEnd,notification('Monitor "fixture" ended without producing output (exit 0)'),
    notification('Monitor "fixture" ended without producing output')]){
  const stop=withNotice(end);
  assert.equal(stop.__wfTask.kind,'monitor');
  assert.deepEqual(JSON.parse(JSON.stringify(summarize([watch,watchResult,withNotice(watchProgress),stop,stop]))),
                   [{key:'completed monitor',verb:'completed',kind:'monitor',count:1}]);
}
assert.equal(summarize([watch])[0].verb,'started');
assert.equal(summarize([watch,watchResult])[0].count,1);
assert.equal(summarize([watch,withNotice(watchProgress)]).length,1);
assert.equal(notice(notification('Monitor "fixture" script failed (exit 7)','failed')).verb,'tried');
assert.equal(notice(notification('Background command "fixture" completed')).kind,'background task');
function remoteNotice(summary,status){
  const row=notification(summary,status);
  row.attachment.prompt=row.attachment.prompt.replace('<output-file>','<task-type>remote_agent</task-type><output-file>');
  return row;
}
assert.equal(notice(remoteNotice('Remote task "fixture" completed successfully')).kind,'remote task');
for(const alert of [notification('Monitor event: "fixture"','completed','<event>action needed</event>'),
    notification('Monitor "fixture" stopped','killed'),notification('Monitor "fixture" script failed','failed'),
    notification('Monitor "fixture" stream ended','completed','<event>ok</event><action>question</action>'),
    notification('Monitor "fixture" stream ended','completed','<note>deadline</note>'),
    remoteNotice('Remote task "fixture" is blocked','blocked'),remoteNotice('custom report to the user')]){
  assert(notice(alert));
  const wake={type:'user',turnOrigin:'task_notification',promptSource:'system',
    origin:alert.attachment.origin,message:{content:alert.attachment.prompt}};
  assert.equal(notice(wake),undefined);assert(ownRow(wake));
}
assert(ownRow({type:'user',origin:{kind:'task-notification'},message:{content:watchEnd.attachment.prompt}}));
for(const name of ['TaskStop','TaskOutput','TaskGet','TaskList','TaskCreate','TaskUpdate','CronCreate','CronList','CronDelete']){
  const call=toolCall('managed',name);
  assert.deepEqual(JSON.parse(JSON.stringify(summarize([call,call]))),[{key:'ran task operation',verb:'ran',kind:'task operation',count:1}]);
}
const start={type:'assistant',message:{content:[{type:'tool_use',id:'call1',name:'Agent',input:{run_in_background:true}}]}};
const result={type:'user',message:{content:[{type:'tool_result',tool_use_id:'call1'}]},toolUseResult:{status:'async_launched',agentId:'a123'}};
const events=[start,result,withNotice(heartbeat),withNotice(completed),withNotice(completed),withNotice(heartbeat)];
const saved=JSON.stringify(events);
assert.deepEqual(JSON.parse(JSON.stringify(summarize(events))),[{key:'completed agent',verb:'completed',kind:'agent',count:1}]);
assert.equal(JSON.stringify(events),saved);
assert.equal(summarize([withNotice(shell)])[0].count,1);
assert.deepEqual(JSON.parse(JSON.stringify(summarize([withNotice(shellStatus),withNotice(nonzero)]))),
                 [{key:'tried background task',verb:'tried',kind:'background task',count:1}]);
assert.equal(summarize([start])[0].verb,'started');
assert.equal(summarize([start,{type:'user',message:{content:[{type:'tool_result',tool_use_id:'call1',is_error:true}]}}]).length,0);
console.log('PASS: standalone/late receipts, running and completed lifecycle deduplication, and error, monitor and human-message boundaries');

// Exercise per-call rollback with a native grouped-tool row: a failed sibling
// must not remove the successful sibling's counts or mutate either message.
const writeBranch=backgroundGroup.changes.find(c=>c.reason.startsWith('Track file calls')).after;
const writeNames=writeBranch.match(/else if\((\w+)\.__wfFileWrite\)\{(\w+)\.editFileCount=.*?\+(\w+);/);
const rowName=writeBranch.match(/of \((\w+)\.type/)[1];
const lineName=writeBranch.match(/let __wfLines=(\w+)\(/)[1];
const cleanName=writeBranch.match(/latestDisplayHint=(\w+)\(/)[1];
const rollback=backgroundGroup.changes.find(c=>c.reason.startsWith('Remove failed file counts')).after;
let rollbackFunction;
if(profile==='workshop'){
  const ast=parse(backgroundGroup.source,options);
  walk(ast,n=>{if(n.type==='FunctionDeclaration'&&backgroundGroup.source.slice(n.start,n.end).includes('continue}'+rollback.split('continue}')[1]))rollbackFunction=backgroundGroup.source.slice(n.start,n.end)});
  assert(rollbackFunction);
}
for(const grouped of [false,true])for(const denied of [false,true]){
  const calls=[{type:'tool_use',id:'bad',name:'Edit',input:{added:1,removed:2}}];
  if(grouped)calls.push({type:'tool_use',id:'good',name:'Edit',input:{added:3,removed:1}});
  const rows=calls.map(call=>({type:'assistant',message:{content:[call]}}));
  const row=grouped?{type:'grouped_tool_use',messages:rows}:rows[0],saved=JSON.stringify(row),state={};
  const context={[writeNames[1]]:{__wfFileWrite:true,toolUseIds:calls.map(c=>c.id),editLines:{added:grouped?4:1,removed:grouped?3:2},name:'Edit',input:{}},[writeNames[2]]:state,[writeNames[3]]:calls.length,[rowName]:row,[lineName]:(name,input)=>input,[cleanName]:v=>v};
  vm.createContext(context);vm.runInContext('if(false){}'+writeBranch,context);
  assert.equal(JSON.stringify(row),saved);
  const failure={type:'user',message:{content:[{type:'tool_result',tool_use_id:'bad',is_error:true}]},...(denied?{toolDenialKind:'permission'}:{})};
  function fail(message){
    if(profile==='workshop')return vm.runInNewContext('('+rollbackFunction+')(message,state)',{message,state});
    const name=rollback.match(/if\((\w+)\.type/)[1];context[name]=message;vm.runInContext(rollback,context);
  }
  for(let repeat=0;repeat<2;repeat++){
    assert.equal(fail(failure),profile==='workshop'&&repeat===0?true:profile==='workshop'?false:undefined);
    assert.equal(state.editFileCount,grouped?1:0);
    assert.equal(state.linesAdded,grouped?3:0);assert.equal(state.linesRemoved,grouped?1:0);
  }
  if(profile==='popOutOnErrorIds')assert.equal(state.popOutOnErrorIds.has('bad'),true);
  if(grouped)fail({type:'user',message:{content:[{type:'tool_result',tool_use_id:'good',is_error:true}]}});
  assert.equal(state.editFileCount,0);assert.equal(state.linesAdded,0);assert.equal(state.linesRemoved,0);
  const forward=backgroundGroup.changes.find(c=>c.reason==='Forward counts and latest preview identity').after;
  const ids=forward.match(/if\((\w+)\.__wfLatestFileWriteId!==void 0\)(\w+)\.editFileCount/),output={};
  vm.runInNewContext(forward,{[ids[1]]:state,[ids[2]]:output});
  assert.equal(output.__wfLatestFileWriteId,calls.at(-1).id);assert.equal(output.editFileCount,0);
}
console.log('PASS: file failures roll back only their own counts once, preserve denial routing and retain failed-only preview identity');

// The original result objects remain available to transcript expansion.
const previewNode=patchedAst.body.find(n=>n.type==='FunctionDeclaration'&&n.id.name==='__writeFoldPreview');
assert(previewNode);
const previewSource=patched.slice(previewNode.start,previewNode.end);
const previewJSX=previewSource.match(/return t\?(\w+)\((\w+),/);
assert(previewJSX);
for(const outcome of ['pending','success','failure']){
  const result={type:'tool_result',tool_use_id:'file',is_error:outcome==='failure',content:'original detail'};
  const message={type:'user',message:{content:[result]}},saved=JSON.stringify(message);
  const props={content:{id:'file'},tools:[],columns:80,fallback:'native hint',lookups:{progressMessagesByToolUseID:new Map,toolResultByToolUseID:new Map(outcome==='pending'?[]:[['file',message]])}};
  const value=vm.runInNewContext('('+previewSource+')(props)',{props,[previewJSX[1]]:(type,props)=>props,[previewJSX[2]]:'native-result'});
  if(outcome==='pending')assert.equal(value,'native hint');
  else{assert.equal(value.param,result);assert.equal(value.message,message)}
  assert.equal(JSON.stringify(message),saved);
}
console.log('PASS: native result previews retain failure details as well as successful results');

const pendingJSX=previewSource.match(/:v\?([\w$]+)\(([\w$]+),\{children:\1\(([\w$]+),/);assert(pendingJSX);
for(const [name,label] of Object.entries({Write:'Writing…',Edit:'Editing…',NotebookEdit:'Editing notebook…',WebFetch:'Fetching…',WebSearch:'Searching…'})){
  const props={content:{id:'streamed',name,input:{}},tools:[],columns:80,fallback:'old thinking',lookups:{progressMessagesByToolUseID:new Map,toolResultByToolUseID:new Map}};
  const value=vm.runInNewContext('('+previewSource+')(props)',{props,[pendingJSX[1]]:(type,props)=>props,[pendingJSX[2]]:'native-indent',[pendingJSX[3]]:'native-text'});
  assert.equal(value.children.children,label);
  props.content.input={file_path:'complete.py'};
  const full=vm.runInNewContext('('+previewSource+')(props)',{props,[pendingJSX[1]]:(type,props)=>props,[pendingJSX[2]]:'native-indent',[pendingJSX[3]]:'native-text'});
  assert.equal(JSON.stringify(full),JSON.stringify(value));
}
console.log('PASS: streamed and complete file/web inputs show the same pending verb, never an empty call or unrelated thinking');

// Execute the adapted native throttle with React-style state, effect cleanup
// and controlled time. Changing tools must never commit the prior tool's hint.
const hintNode=patchedAst.body.find(n=>n.type==='FunctionDeclaration'&&n.params.some(p=>p.name==='__wfIdentity'));
assert(hintNode);
const hintSource=patched.slice(hintNode.start,hintNode.end),hintDecl=hintNode.body.body[0].declarations;
const schedulerName=hintDecl[0].init.callee.name,stateName=hintDecl[1].init.callee.name,refName=hintDecl[2]?.init.callee.name;
const effectName=hintNode.body.body.at(-1).argument.expressions[0].callee.name;
let now=10000,cursor=0,dirty=false,pending=[],hookSlots=[],timers=[];
const scheduler={setTimeout(fn,delay){const timer={fn,at:now+delay};timers.push(timer);return()=>{timers=timers.filter(t=>t!==timer)}}};
const hookContext={Date:{now:()=>now},[schedulerName]:()=>scheduler,
  [stateName](initial){const i=cursor++;if(!(i in hookSlots))hookSlots[i]=typeof initial==="function"?initial():initial;return[hookSlots[i],v=>{if(!Object.is(hookSlots[i],v)){hookSlots[i]=v;dirty=true}}]},
  [refName](initial){const i=cursor++;return hookSlots[i]??=( {current:initial} )},
  [effectName](fn,deps){const i=cursor++,old=hookSlots[i];if(!old||deps.some((d,j)=>!Object.is(d,old.deps[j])))pending.push(()=>{old?.cleanup?.();hookSlots[i]={deps,cleanup:fn()}})},
};
vm.createContext(hookContext);vm.runInContext(hintSource,hookContext);
function hint(value,id){let output,attempts=0;do{cursor=0;dirty=false;pending=[];output=hookContext[hintNode.id.name](value,700,id);assert(++attempts<10)}while(dirty);for(const effect of pending)effect();return output}
assert.equal(hint('Edit(old.txt)','edit'),'Edit(old.txt)');
now+=50;assert.equal(hint('Edit(progress)','edit'),'Edit(old.txt)');assert.equal(timers.length,1);
now+=50;assert.equal(hint('Read(new.txt)','read'),'Read(new.txt)');assert.equal(timers.length,0);
now+=50;assert.equal(hint('Read(progress)','read'),'Read(new.txt)');assert.equal(timers.length,1);
now+=700;for(const timer of [...timers])if(timer.at<=now){timers=timers.filter(t=>t!==timer);timer.fn()}
assert.equal(hint('Read(progress)','read'),'Read(progress)');
now+=10;assert.equal(hint('Fetch(example.com)','fetch'),'Fetch(example.com)');
console.log('PASS: changing tools replaces stale details before commit and cancels pending old updates; same-tool progress keeps the native 700 ms throttle');

const webClass=backgroundGroup.changes.find(c=>c.reason.startsWith('Classify native web')).after;
const wc=webClass.match(/if\((\w+)\(\)&&.*?includes\((\w+)\)&&(.+?)&&(\w+)\((\w+),(\w+)\)/);assert(wc);
for(const fullscreen of [false,true])for(const name of ['WebFetch','WebSearch','Read','Write'])for(const remote of [false,true]){
  const value=vm.runInNewContext('(function(){'+webClass+'return null})()',{[wc[1]]:()=>fullscreen,[wc[2]]:name,[wc[5]]:{},[wc[6]]:{},[wc[4]]:()=>remote?'remote':undefined});
  assert.equal(value?.__wfWebCall===true,fullscreen&&!remote&&['WebFetch','WebSearch'].includes(name));
  if(value){assert.equal(value.isRead,false);assert.equal(value.isSearch,false)}
}
const webCounter=adaptRenderer(render).changes.find(c=>c.reason.startsWith('Count web calls')).after;
const countNames=webCounter.match(/let __wfWebCalls=(\w+)\((\w+)\).*?!(\w+)\.erroredToolUseIDs/);assert(countNames);
const calls=[{id:'fetch1',name:'WebFetch'},{id:'search1',name:'WebSearch'},{id:'search2',name:'WebSearch'},{id:'read',name:'Read'}];
const counts=vm.runInNewContext(webCounter+';[__wfFetch,__wfSearch]',{[countNames[1]]:m=>m.calls,[countNames[2]]:{calls},[countNames[3]]:{erroredToolUseIDs:new Set(['search2'])}});
assert.equal(JSON.stringify(counts),'[1,1]');
console.log('PASS: native web fetch/search join fullscreen groups, keep file counts separate, and exclude failed calls from successful web counts');
