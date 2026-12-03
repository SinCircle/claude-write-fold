// Structural adapter for the native Claude Code fullscreen grouping pipeline.
// All matches are unique, token-aware, and checked before any output is written.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {parse, tokenizer} from './vendor/acorn.mjs';

export const revision = '23-tool-interruptions';
// Preserve the established grouping and preview markers.
const marker = '/* write-fold:8-background-failure */';
const options = {ecmaVersion:'latest',sourceType:'module'};
function insist(ok,message){if(!ok)throw new Error(message);}
function walk(node,fn){
  if(!node||typeof node!=='object')return;
  if(node.type)fn(node);
  for(const [key,value] of Object.entries(node)){
    if(key==='start'||key==='end')continue;
    if(Array.isArray(value))for(const child of value)walk(child,fn);
    else if(value&&typeof value==='object')walk(value,fn);
  }
}
function lex(source){return Array.from(tokenizer(source,options)).filter(t=>t.type.label!=='eof');}
function key(token){return token.type.label+':'+String(token.value??'');}
class Editor {
  constructor(source,label){
    insist(!source.includes('write-fold:')&&!source.includes('__wfFileWrite'),label+': already patched');
    this.source=source;this.label=label;this.ast=parse(source,options);this.tokens=lex(source);this.edits=[];this.functions=[];
    walk(this.ast,n=>{if(n.type==='FunctionDeclaration'||n.type==='FunctionExpression'||n.type==='ArrowFunctionExpression')this.functions.push(n)});
  }
  fn(at){
    const candidates=this.functions.filter(n=>n.start<=at&&n.end>at).sort((a,b)=>(a.end-a.start)-(b.end-b.start));
    insist(candidates.length,this.label+': enclosing function missing');return candidates[0];
  }
  find(template,names='',scope=null,seed={}){
    const pattern=lex(template),variable=new Set(names.split(/\s+/).filter(Boolean));
    const hits=[],start=scope?.start??0,end=scope?.end??this.source.length;
    for(let i=0;i<=this.tokens.length-pattern.length;i++){
      const first=this.tokens[i];if(first.start<start||first.end>end)continue;
      if(!variable.has(pattern[0].value)&&key(first)!==key(pattern[0]))continue;
      const bindings={...seed};let good=true;
      for(let j=0;j<pattern.length;j++){
        const a=pattern[j],b=this.tokens[i+j];
        if(b.end>end){good=false;break;}
        if(a.type.label==='name'&&variable.has(a.value)){
          if(b.type.label!=='name'||(bindings[a.value]!==undefined&&bindings[a.value]!==b.value)){good=false;break;}
          bindings[a.value]=b.value;
        }else if(key(a)!==key(b)){good=false;break;}
      }
      if(good)hits.push({start:first.start,end:this.tokens[i+pattern.length-1].end,b:bindings});
    }
    return hits;
  }
  match(template,names='',scope=null,seed={}){
    const hits=this.find(template,names,scope,seed);
    insist(hits.length===1,`${this.label}: expected one structural match, got ${hits.length}: ${template.slice(0,100)}`);
    return hits[0];
  }
  add(start,end,text,reason){this.edits.push({start,end,text,reason});}
  replace(hit,text,reason){this.add(hit.start,hit.end,text,reason);}
  finish(){
    const sorted=this.edits.toSorted((a,b)=>a.start-b.start);
    for(let i=1;i<sorted.length;i++)insist(sorted[i].start>=sorted[i-1].end,this.label+': overlapping edits');
    let output=this.source;
    for(const change of [...sorted].reverse())output=output.slice(0,change.start)+change.text+output.slice(change.end);
    parse(output,options);
    return {source:output,changes:sorted.map(c=>({reason:c.reason,before:this.source.slice(c.start,c.end),after:c.text}))};
  }
}

// These functions are also embedded verbatim in the native display modules.
// The normalizer has already split tool calls and results into individual
// rows here. Pair by ID before native grouping can bundle parallel siblings.
// Only the compact view receives wrappers. Lookups still use the source rows.
function __wfFoldAttempts(rows, cache) {
  function isStop(kind) {
    return kind === 'user-rejected' || kind === 'interrupted' || kind === 'cancelled';
  }
  const errors = new Map();
  for (const row of rows) {
    if (row.type !== 'user' || row.message.content.length !== 1) continue;
    const block = row.message.content[0];
    if (block?.type !== 'tool_result' || !block.tool_use_id) continue;
    const local = row.toolDenialKind, remote = row.remoteToolDenialKind;
    if ((local && !isStop(local)) || (remote && !isStop(remote)) || row.toolDenialFromHost ||
        row.toolDenialMonitorBlocked || row.toolDenialUnanswered || row.sandboxViolations?.length ||
        row.toolResultRemedy || row.userFeedback || row.holdsPersonsWords ||
        row.toolResultTypedCommand || row.toolUseResult?.isApiErrorMessage || row.isApiErrorMessage) continue;
    const stopped = isStop(local) || isStop(remote) || row.permissionDecision?.source === 'user_reject' ||
      row.toolUseResult?.interrupted === true || row.toolUseResult === 'User rejected tool use';
    // Older transcripts can carry the person's reply inside the result alone.
    if (stopped && (Array.isArray(block.content) || (typeof block.content === 'string' &&
        block.content.includes('To tell you how to proceed, the user said:')))) continue;
    if (!stopped && (block.is_error !== true || row.toolDenialEndsTurn || row.toolCallEnded)) continue;
    errors.set(block.tool_use_id, row);
  }
  if (!errors.size) return rows;

  const replacements = new Map();
  function wrap(row, activity) {
    let view = cache.get(row);
    if (!view) {
      view = {type: 'attachment', uuid: row.uuid, timestamp: row.timestamp,
        attachment: {type: 'write_fold_tool_attempt'}, __wfOriginal: row, __wfTask: activity};
      cache.set(row, view);
    }
    replacements.set(row, view);
  }
  for (const row of rows) {
    if (row.type !== 'assistant' || row.message.content.length !== 1 || row.isApiErrorMessage) continue;
    const call = row.message.content[0];
    if (call?.type !== 'tool_use' || call.name === 'AskUserQuestion' || call.name === 'ExitPlanMode') continue;
    const result = errors.get(call.id);
    if (!result) continue;
    wrap(row, {id: call.id, kind: call.name === 'Bash' ? 'shell command' : 'tool call', done: true, verb: 'tried'});
    wrap(result);
  }
  return replacements.size ? rows.map(row => replacements.get(row) ?? row) : rows;
}

function __wfLaunchKind(name, input) {
  if (name === 'Monitor') return 'monitor';
  if (input?.run_in_background !== true) return;
  if (name === 'Agent' || name === 'Task') return 'agent';
  if (name === 'Bash') return 'background task';
}

function __wfTaskOperation(name) {
  return ['TaskStop', 'TaskOutput', 'TaskGet', 'TaskList', 'TaskCreate', 'TaskUpdate',
          'CronCreate', 'CronList', 'CronDelete'].includes(name);
}

function __wfMonitorReceipt(summary) {
  const match = /^Monitor "([^\r\n]+)" (?:(stream ended|ended without producing output(?: \(exit 0\))?)|script failed \(exit -?[1-9]\d*\))$/.exec(summary);
  if (match) return {title: match[1], status: match[2] ? 'completed' : 'failed'};
}

function __wfTaskNotice(row) {
  if (row.type !== 'attachment') return;
  const a = row.attachment;
  // In-turn deliveries are attachments. A notification that starts a turn
  // is a separate user row, even when its envelope is byte-for-byte identical.
  const update = () => ({id: a.delivery_id ?? row.uuid ?? row, kind: 'task update', done: true, verb: 'received'});
  if (a.type === 'task_status') {
    if (!a.taskId || (a.taskType !== 'local_agent' && a.taskType !== 'local_bash')) return update();
    const kind = a.taskType === 'local_agent' ? 'agent' : a.shell?.kind === 'monitor' ? 'monitor' : 'background task';
    const callId = a.shell?.toolUseId;
    if (a.status === 'failed') return {id: a.taskId, callId, kind, done: true, verb: 'tried'};
    if (a.status === 'killed' || a.status === 'stopped') return {id: a.taskId, callId, kind, done: true, verb: 'stopped'};
    if (a.status === 'running' || a.status === 'completed') return {id: a.taskId, callId, kind, done: a.status === 'completed'};
    return update();
  }
  if (a.type !== 'queued_command' || a.commandMode !== 'task-notification' ||
      a.origin?.kind !== 'task-notification' || (a.origin.producer && a.origin.producer !== 'session-task')) return;
  if (typeof a.prompt !== 'string') return update();

  // Use only the machine header to name the activity. Unrecognized headers
  // still count as in-turn updates; the full body stays in the native record.
  const text = a.prompt.trim();
  const head = /^<task-notification>\s*<task-id>([\w-]+)<\/task-id>\s*(?:<tool-use-id>([\w-]+)<\/tool-use-id>\s*)?(?:<task-type>([\w-]+)<\/task-type>\s*)?(?:<output-file>[^\r\n]+?<\/output-file>\s*)?<status>(completed|failed)<\/status>\s*<summary>([^\r\n]*?)<\/summary>/.exec(text);
  if (!head || !text.endsWith('</task-notification>')) return update();
  const [, id, callId, type, status, summary] = head;
  if (type === 'remote_agent' && status === 'completed' &&
      /^Remote task "[^\r\n]+" completed successfully$/.test(summary)) {
    return {id, callId, kind: 'remote task', done: true};
  }
  if (type) return update();
  const monitor = __wfMonitorReceipt(summary)?.status === status;
  if (monitor) return {id, callId, kind: 'monitor', done: true, verb: status === 'failed' ? 'tried' : 'completed'};
  if (status === 'failed') {
    if (/^Background command "[^\r\n]+" failed with exit code -?[1-9]\d*$/.test(summary)) {
      return {id, callId, kind: 'background task', done: true, verb: 'tried'};
    }
    return update();
  }
  if (/^Agent "[^\r\n]+" finished$/.test(summary)) return {id, callId, kind: 'agent', done: true};
  if (/^Background command "[^\r\n]+" completed(?: \(exit code 0\))?$/.test(summary)) {
    return {id, callId, kind: 'background task', done: true};
  }
  return update();
}

function __wfNeedsOwnRow(row) {
  if (row.type === 'user') return row.turnOrigin === 'task_notification' || row.origin?.kind === 'task-notification';
  if (row.type === 'system') {
    return row.level === 'error' || row.level === 'warning' || row.preventedContinuation ||
      Boolean(row.hookErrors?.length || row.stopReason);
  }
  if (row.type === 'assistant') {
    if (row.isApiErrorMessage || row.sessionFailureNotice) return true;
    const call = row.message.content[0];
    return call?.type === 'tool_use' && (call.name === 'AskUserQuestion' || call.name === 'ExitPlanMode');
  }
  if (row.type !== 'attachment') return false;
  // In-turn task records have already been consumed. Other messages on
  // these channels can be a question or a user's own words.
  if (row.attachment.type === 'hook_permission_decision') return row.attachment.decision !== 'allow';
  return ['queued_command', 'task_status', 'teammate_mailbox'].includes(row.attachment.type);
}

function addTaskGrouping(ed,fullscreen){
  const boundary=ed.match('else if(i1o(Oe)||Ge!==void 0&&BWt(Ge.message))flush(),out.push(Oe);','i1o Oe Ge BWt flush out');
  const fn=ed.fn(boundary.start),row=boundary.b.Oe;
  const state=ed.match('z.bashCommands?.set(pt,nt)','z pt nt',fn).b.z;
  const push=ed.match('if(je){z.latestThinkingSummary=void 0','je z',fn,{z:state});
  ed.add(fn.start,fn.start,__wfLaunchKind.toString()+__wfTaskOperation.toString()+__wfMonitorReceipt.toString()+__wfTaskNotice.toString()+__wfNeedsOwnRow.toString(),'Recognize routine native task notifications and important boundaries');
  ed.add(push.start,push.start,`const __wfNotice=${fullscreen}()?__wfTaskNotice(${row}):undefined;`,'Classify each incoming notification once');
  // A notice can start a group, even if its originating call finished in
  // another turn. Native flush, memoization and transcript merging all use
  // messages; no second notification list or custom flush path is needed.
  const hooks=ed.match('else if(z.messages.length>0&&hook(row)){let{hookCount:','z hook row',fn,{row,z:state});
  ed.add(hooks.start,hooks.start,`else if(${row}.__wfOriginal||__wfNotice){${state}.messages.push(__wfNotice?{...${row},__wfTask:__wfNotice}:${row})}else if(${fullscreen}()&&__wfNeedsOwnRow(${row})){${boundary.b.flush}();${boundary.b.out}.push(${row})}`,'Keep routine activity records in native chronological groups');

  const error=ed.match('else if(check(row,state.toolUseIds)&&(','check row state',fn,{row,state});
  const branch=[];
  walk(fn.body,node=>{if(node.type==='IfStatement'&&node.start>error.start&&node.start<error.end)branch.push(node)});
  insist(branch.length===1 && branch[0].test.right?.type==='LogicalExpression','Native failure routing changed');
  ed.add(branch[0].test.right.end,branch[0].test.right.end,`||(${fullscreen}()&&${row}.type==="user"&&${row}.message.content.some(block=>block.type==="tool_result"&&block.is_error))`,'Pass grouped tool failures to the native standalone error row');

  const keep=ed.match('if(text(item)){kept.add(index);continue}if(item.type==="assistant")','text item kept index');
  const test=ed.match('text(item)','text item',keep,keep.b);
  ed.add(test.end,test.end,`||__wfNeedsOwnRow(${keep.b.item})`,'Keep original alerts and questions visible in Focus');
  const split=ed.match('if(opts.keepAllText===!0&&(kept.has(i)||i===last)&&text(rows[i]))flush()','opts kept i last text rows flush',ed.fn(keep.start),{kept:keep.b.kept,text:keep.b.text});
  const textOnly=ed.match('&&text(rows[i])','text rows i',split,split.b);
  ed.replace(textOnly,'','End Focus groups at every protected row');
}

function shellSummary(ed,fn){
  const matches=[
    ...ed.find('if(b&&Co>0)eo("bash",T?"running":"ran",r(n,{children:[e(n,{bold:!0,children:Co})," shell"," ",Co===1?"command":"commands"]}));','b Co eo T r n e',fn),
    ...ed.find('if(b&&Co>0)eo("bash",T?"running":"ran",e(Count,{count:Co,noun:"shell command"}));','b Co eo T e Count',fn),
  ];
  insist(matches.length===1,'Native shell summary is missing or ambiguous');
  return matches[0];
}

function countedNoun({r,n,e,Count},count,noun,plural){
  if(Count)return `${e}(${Count},{count:${count},noun:${noun},nouns:${plural}})`;
  return `${r}(${n},{children:[${e}(${n},{bold:!0,children:${count}})," ",${count}===1?${noun}:${plural}]})`;
}

function __wfSummarizeTasks(messages) {
  const tasks = new Map();
  const launches = new Map();
  const confirmed = new Set();
  function update(id, kind, done, verb = done ? 'completed' : 'started') {
    if (!id || tasks.get(id)?.done) return;
    tasks.set(id, {kind, done, verb});
  }
  for (const row of messages) {
    if (row.__wfTask) {
      const {id, callId, kind, done, verb} = row.__wfTask;
      if (callId) confirmed.add(callId);
      update(id, kind, done, verb);
    } else if (row.type === 'assistant' || row.type === 'grouped_tool_use') {
      for (const item of row.messages ?? [row]) {
        const call = item.message.content[0];
        if (call?.type !== 'tool_use') continue;
        const kind = __wfLaunchKind(call.name, call.input);
        if (kind) launches.set(call.id, kind);
        else if (__wfTaskOperation(call.name)) update(call.id, 'task operation', true, 'ran');
      }
    } else if (row.type === 'user') {
      const result = row.toolUseResult;
      for (const block of row.message.content) {
        if (block.type !== 'tool_result') continue;
        if (block.is_error) { confirmed.add(block.tool_use_id); continue; }
        const agent = result?.status === 'async_launched' && result.agentId;
        const monitor = launches.get(block.tool_use_id) === 'monitor' && result?.taskId;
        const id = agent || monitor || result?.backgroundTaskId;
        if (id) {
          confirmed.add(block.tool_use_id);
          update(id, agent ? 'agent' : monitor ? 'monitor' : 'background task', false);
        }
      }
    }
  }
  for (const [id,kind] of launches) if (!confirmed.has(id)) update(id,kind,false);
  const counts = new Map();
  for (const {kind,verb} of tasks.values()) {
    const key = verb+' '+kind;
    const count = counts.get(key) ?? {key,verb,kind,count:0};
    count.count++;
    counts.set(key,count);
  }
  return [...counts.values()];
}

function addTaskRenderer(ed,fn,message){
  const props=fn.params[0].name;
  ed.add(fn.body.start+1,fn.body.start+1,`if(${props}.verbose&&${props}.message.messages.some(row=>row.__wfOriginal))${props}={...${props},message:{...${props}.message,messages:${props}.message.messages.map(row=>row.__wfOriginal??row)}};`,'Restore original tool rows for expanded group details');
  const bash=shellSummary(ed,fn),{eo,e}=bash.b;
  const expanded=ed.match('if(f){let dT=[];for(const au of V){','f dT au V',fn);
  // The native grouper publishes a new group object after its rows change.
  // Cache on that same identity, so spinner ticks do not rescan old calls.
  ed.add(fn.start,fn.start,'const __wfTaskSummaries=new WeakMap();'+__wfLaunchKind.toString()+__wfTaskOperation.toString()+__wfSummarizeTasks.toString(),'Count distinct task lifecycles in a native group');
  ed.add(expanded.start,expanded.start,`let __wfTasks=__wfTaskSummaries.get(${message});if(!__wfTasks){__wfTasks=__wfSummarizeTasks(${message}.messages);__wfTaskSummaries.set(${message},__wfTasks)}`,'Summarize grouped task records');
  const noun=countedNoun(bash.b,'task.count','task.kind','task.kind+"s"');
  ed.add(bash.end,bash.end,`for(const task of __wfTasks)${eo}(task.key,task.verb,${noun});`,'Use native count formatting for started and completed tasks');
  const attachment=ed.fn(ed.match('case"queued_command":').start);
  insist(attachment.type==='FunctionDeclaration','Native attachment renderer changed');
  const map=ed.match('li=V.map(Ne)','li V Ne',fn);
  const callback=ed.match('Ne','Ne',map,{Ne:map.b.Ne});
  ed.add(callback.start,callback.start,`row=>row.__wfTask?${e}(${attachment.id.name},{attachment:row.attachment,addMargin:!0,verbose:!0,isTranscriptMode:!0,messageId:row.uuid},row.uuid):`,'Show original task notices in expanded detail');
  ed.add(callback.end,callback.end,'(row)','Reuse the native detail renderer for other rows');
  const onlyCalls=ed.match('let t=row.message.content[0]?.type;return row.type==="assistant"?t==="tool_use"','t row');
  ed.add(onlyCalls.start,onlyCalls.start,`if(${onlyCalls.b.row}.type==="attachment")return false;`,'Use the mixed group renderer for attachments');
  const stopped=ed.match('if(hidden()&&!verbose()&&a.status==="killed"){return null}if(enabled()&&a.taskType==="in_process_teammate")','hidden verbose a enabled');
  const status=ed.match('a.status==="killed"','a',stopped,stopped.b);
  ed.add(status.end,status.end,`&&${status.b.a}.taskType!=="local_agent"&&${status.b.a}.taskType!=="local_bash"`,'Keep local task termination visible even without a delivery notification');

  // The upstream event parser already verifies origin, decodes the event,
  // strips control characters and limits output. Reuse its expanded body.
  const event=ed.match(`if(!title.startsWith(prefix)||!title.endsWith('"')||title.length<=prefix.length)return null;`,'title prefix');
  const parser=ed.fn(event.start),{title,prefix}=event.b;
  ed.add(parser.start,parser.start,__wfMonitorReceipt.toString(),'Recognize terminal monitor receipts in detail view');
  ed.add(event.start,event.start,`const __wfEnd=__wfMonitorReceipt(${title});if(__wfEnd)${title}=${prefix}+__wfEnd.title+'"';`,'Use native event decoding for the final output batch');
  const payload=ed.match('return{description:', '',parser);
  const description=ed.match('description','',payload);
  ed.add(description.start,description.start,'__wfTerminal:!!__wfEnd,','Mark terminal output for expanded rendering');
  const draw=ed.match('monitorEvent:label===original?parsed:null,status:state,durationMs:duration,taskDelivery:delivery,messageId:id,verbose:detail,isExpanded:expanded','label original parsed state duration delivery id detail expanded');
  const same=ed.match('label===original','label original',draw,draw.b);
  ed.add(same.end,same.end,`&&(!${draw.b.parsed}?.__wfTerminal||${draw.b.expanded})`,'Only expand final monitor output in the detail view');
}

// Retain per-call counts so a failed member of a native grouped_tool_use does
// not subtract its successful siblings. Line counts use the native calculator.
function fileWriteBranch({state,info,count,message,lineCounter,cleaner,map,popOut=false}){
  return `else if(${info}.__wfFileWrite){${state}.editFileCount=(${state}.editFileCount??0)+${count};${state}.__wfLatestFileWriteId=${info}.toolUseIds.at(-1);${state}.linesAdded=(${state}.linesAdded??0)+(${info}.editLines?.added??0);${state}.linesRemoved=(${state}.linesRemoved??0)+(${info}.editLines?.removed??0);${state}.${map}??=new Map;${popOut?`${state}.popOutOnErrorIds??=new Set;`:''}for(let __wfMessage of (${message}.type==="grouped_tool_use"?${message}.messages:[${message}])){let __wfCall=__wfMessage.message.content[0];if(__wfCall?.type!=="tool_use")continue;let __wfLines=${lineCounter}(__wfCall.name,__wfCall.input);${state}.${map}.set(__wfCall.id,{count:1,added:__wfLines.added,removed:__wfLines.removed,spent:!1,__wfFileWrite:!0});${popOut?`${state}.popOutOnErrorIds.add(__wfCall.id);`:''}}${state}.latestDisplayHint=${cleaner}(${info}.name==="Write"?"Writing…":${info}.name==="NotebookEdit"?"Editing notebook…":"Editing…")}`;
}

function addToolClassification(ed,at,{fullscreen,name,input,tool,remote}){
  const local=`${fullscreen}()&&${tool}&&${remote}(${tool},${input})===void 0`;
  const flags='isCollapsible:!0,isSearch:!1,isRead:!1,isList:!1,isREPL:!1,isMemoryWrite:!1,isScratchpadWrite:!1';
  // A resumed transcript may reference a built-in tool outside the current
  // tool list. The recorded name and input still identify the operation.
  ed.add(at,at,`if(${fullscreen}()&&${name}!=="Bash"&&(__wfLaunchKind(${name},${input})||__wfTaskOperation(${name}))&&(!${tool}||${remote}(${tool},${input})===void 0))return{${flags},isAbsorbedSilently:!0};`,'Group background launches and task management calls');
  ed.add(at,at,`if(${fullscreen}()&&["WebFetch","WebSearch"].includes(${name})&&${tool}&&${remote}(${tool},${input})===void 0)return{${flags},isAbsorbedSilently:!1,__wfWebCall:!0};`,'Classify native web fetch and search without file-read counts');
}
function webCallBranch({state,info,cleaner}){
  return `else if(${info}.__wfWebCall){${state}.latestDisplayHint=${cleaner}(${info}.input.url??${info}.input.query??"")}`;
}
function addWebSummary(ed,fn,message,lookups,toolCalls,active){
  const expanded=ed.match('if(f){let dT=[];for(const au of V){','f dT au V',fn);
  ed.add(expanded.start,expanded.start,`let __wfWebCalls=${toolCalls}(${message}).filter(v=>!${lookups}.erroredToolUseIDs.has(v.id)),__wfFetch=__wfWebCalls.filter(v=>v.name==="WebFetch").length,__wfSearch=__wfWebCalls.filter(v=>v.name==="WebSearch").length;`,'Count web calls from the original messages, excluding failures');
  const empty=ed.match('if(!ue&&!ye&&!Je&&!Ts){','ue ye Je Ts',fn),conditions=[];
  walk(fn.body,n=>{if(n.type==='IfStatement'&&n.start===empty.start)conditions.push(n)});
  insist(conditions.length===1,'Empty-group condition changed');
  ed.add(conditions[0].test.end,conditions[0].test.end,'&&!__wfFetch&&!__wfSearch&&!__wfTasks.length','Keep activity-only groups visible');
  const bash=shellSummary(ed,fn);
  const {eo}=bash.b;
  ed.add(bash.end,bash.end,`if(__wfFetch>0)${eo}("wf-fetch",${active}?"fetching":"fetched",${countedNoun(bash.b,'__wfFetch','"web page"','"web pages"')});if(__wfSearch>0)${eo}("wf-search",${active}?"searching":"searched",${countedNoun(bash.b,'__wfSearch','"web query"','"web queries"')});`,'Summarize web activity with the native formatter');
}

export function adaptGrouping(source){
  if(!source.includes('workshopEditsByToolUseId'))return adaptGroupingModern(source);
  const ed=new Editor(source,'grouping');
  const classify=ed.match('if(!y?.isSearchOrReadCommand)return{isCollapsible:!1','y');
  const fn=ed.fn(classify.start);
  insist(fn.params.length===3&&fn.params.every(n=>n.type==='Identifier'),'classifier parameters changed');
  const [name,input]=fn.params.map(p=>p.name),tool=classify.b.y;
  const fullscreen=ed.match('isBash:sd()?!Se&&we:void 0','sd Se we',fn).b.sd;
  const remote=ed.match('if(Jht(y,n)!==void 0)return{isCollapsible:!1','Jht y n',fn,{y:tool,n:input}).b.Jht;
  addToolClassification(ed,classify.start,{fullscreen,name,input,tool,remote});
  ed.add(classify.start,classify.start,
    `${marker}if(${fullscreen}()&&["Write","Edit","NotebookEdit"].includes(${name})&&${tool}&&${remote}(${tool},${input})===void 0)return{isCollapsible:!0,isSearch:!1,isRead:!1,isList:!1,isREPL:!1,isMemoryWrite:!1,isScratchpadWrite:!1,isWorkshopWrite:!1,isAbsorbedSilently:!1,__wfFileWrite:!0};`,
    'Classify normal local file writes after existing special rules');
  let hit=ed.match('accountMemory:r.accountMemory,isBash:r.isBash}}return null}','r');
  ed.replace(hit,`accountMemory:${hit.b.r}.accountMemory,isBash:${hit.b.r}.isBash,__wfFileWrite:${hit.b.r}.__wfFileWrite,__wfWebCall:${hit.b.r}.__wfWebCall}}return null}`,'Carry the file-write classification');
  hit=ed.match('else if(r.isWorkshopWrite||r.isScratchpadWrite||r.isAbsorbedSilently);','r');
  ed.replace(hit,`else if(${hit.b.r}.__wfFileWrite||${hit.b.r}.__wfWebCall||${hit.b.r}.isWorkshopWrite||${hit.b.r}.isScratchpadWrite||${hit.b.r}.isAbsorbedSilently);`,'Keep writes out of read counts');
  hit=ed.match('let Q=null;if(r.isScratchpadWrite||r.isWorkshopWrite){','Q r');
  ed.replace(hit,`let ${hit.b.Q}=null;if(${hit.b.r}.__wfFileWrite||${hit.b.r}.isScratchpadWrite||${hit.b.r}.isWorkshopWrite){`,'Reuse native line counting');
  const lineCounter=ed.match('let Ce=r9n(r.name,Ee.input);Se+=Ce.added,we+=Ce.removed','Ce r9n r Ee Se we',ed.fn(hit.start)).b.r9n;
  hit=ed.match('else if(je.isWorkshopWrite){if(z.workshopWriteCount=(z.workshopWriteCount??0)+st,je.editLines)','je z st');
  const {je,z,st}=hit.b,groupFn=ed.fn(hit.start);
  const workshopEnd=ed.match('else if(je.isScratchpadWrite){','je',groupFn,{je}).start;
  const cleaner=ed.match('let gt=Soe(je.input),vt=gt?hoe(os(gt)):"";if(vt)z.latestDisplayHint=vt','gt Soe je vt hoe os z',{start:hit.start,end:workshopEnd},{je,z}).b.hoe;
  const callMessage=ed.match('for(let nt of je.toolUseIds)z.toolUseIds.add(nt);z.messages.push(Oe)','nt je z Oe',groupFn,{je,z}).b.Oe;
  const branch=fileWriteBranch({state:z,info:je,count:st,message:callMessage,lineCounter,cleaner,map:'workshopEditsByToolUseId'})+webCallBranch({state:z,info:je,cleaner});
  ed.add(hit.start,hit.start,branch,'Track file calls with native line counts and latest preview identity');
  hit=ed.match('if(n){if((e.bashCount??0)>0)Q.bashCount=','n e Q');
  const state=hit.b.e,out=hit.b.Q;
  ed.add(hit.start,hit.start,`if(${state}.__wfLatestFileWriteId!==void 0)${out}.editFileCount=${state}.editFileCount,${out}.linesAdded=${state}.linesAdded,${out}.linesRemoved=${state}.linesRemoved,${out}.__wfLatestFileWriteId=${state}.__wfLatestFileWriteId;`,'Forward counts and latest preview identity');
  hit=ed.match('if(!h||h.spent)continue;h.spent=!0,n.workshopWriteCount=','h n');
  const errFn=ed.fn(hit.start),changed=ed.match(',r=!0}return r}','r',errFn).b.r;
  const {h,n}=hit.b;
  ed.replace(hit,`if(!${h}||${h}.spent)continue;if(${h}.__wfFileWrite){${h}.spent=!0;${n}.editFileCount=Math.max(0,(${n}.editFileCount??0)-${h}.count);${n}.linesAdded=Math.max(0,(${n}.linesAdded??0)-${h}.added);${n}.linesRemoved=Math.max(0,(${n}.linesRemoved??0)-${h}.removed);${changed}=!0;continue}${h}.spent=!0,${n}.workshopWriteCount=`,'Remove failed file counts before native error display');
  addTaskGrouping(ed,fullscreen);
  return ed.finish();
}

// Newer native builds removed Workshop and replaced its error bookkeeping with
// popOutOnErrorIds. This is a separate reviewed structural profile, not a loose
// fallback: every anchor below still has to match exactly once.
function adaptGroupingModern(source){
  const ed=new Editor(source,'grouping/popOutOnErrorIds');
  const classify=ed.match('if(!y?.isSearchOrReadCommand)return{isCollapsible:!1','y');
  const fn=ed.fn(classify.start);
  insist(fn.params.length===3&&fn.params.every(p=>p.type==='Identifier'),'classifier parameters changed');
  const [name,input]=fn.params.map(p=>p.name),tool=classify.b.y;
  const fullscreen=ed.match('isBash:sd()?!Se&&we:void 0','sd Se we',fn).b.sd;
  const remote=ed.match('if(Jht(y,n)!==void 0)return{isCollapsible:!1','Jht y n',fn,{y:tool,n:input}).b.Jht;
  addToolClassification(ed,classify.start,{fullscreen,name,input,tool,remote});
  ed.add(classify.start,classify.start,`${marker}if(${fullscreen}()&&["Write","Edit","NotebookEdit"].includes(${name})&&${tool}&&${remote}(${tool},${input})===void 0)return{isCollapsible:!0,isSearch:!1,isRead:!1,isList:!1,isREPL:!1,isMemoryWrite:!1,isScratchpadWrite:!1,isAbsorbedSilently:!1,__wfFileWrite:!0};`,'Classify ordinary local file writes');
  let hit=ed.match('accountMemory:r.accountMemory,isBash:r.isBash}}return null}','r');
  ed.replace(hit,`accountMemory:${hit.b.r}.accountMemory,isBash:${hit.b.r}.isBash,__wfFileWrite:${hit.b.r}.__wfFileWrite,__wfWebCall:${hit.b.r}.__wfWebCall}}return null}`,'Carry the file-write classification');
  hit=ed.match('else if(r.isScratchpadWrite||r.isAbsorbedSilently);','r');
  ed.replace(hit,`else if(${hit.b.r}.__wfFileWrite||${hit.b.r}.__wfWebCall||${hit.b.r}.isScratchpadWrite||${hit.b.r}.isAbsorbedSilently);`,'Keep writes out of read counts');
  hit=ed.match('let Q=null;if(r.isScratchpadWrite){','Q r');
  ed.replace(hit,`let ${hit.b.Q}=null;if(${hit.b.r}.__wfFileWrite||${hit.b.r}.isScratchpadWrite){`,'Reuse native line counting');
  const lineCounter=ed.match('let Ce=r9n(r.name,Ee.input);Se+=Ce.added,we+=Ce.removed','Ce r9n r Ee Se we',ed.fn(hit.start)).b.r9n;
  hit=ed.match('else if(je.isScratchpadWrite){if(z.scratchpadWriteCount=(z.scratchpadWriteCount??0)+st,je.editLines)','je z st');
  const {je,z,st}=hit.b,groupFn=ed.fn(hit.start);
  const cleaner=ed.match('let gt=Soe(je.input),vt=gt?hoe(os(gt)):"";if(vt)z.latestDisplayHint=vt','gt Soe je vt hoe os z',groupFn,{je,z}).b.hoe;
  ed.match('z.popOutOnErrorIds??=new Set;for(let nt of je.toolUseIds)z.popOutOnErrorIds.add(nt)','z nt je',groupFn,{z,je});
  const callMessage=ed.match('for(let nt of je.toolUseIds)z.toolUseIds.add(nt);z.messages.push(Oe)','nt je z Oe',groupFn,{je,z}).b.Oe;
  ed.add(hit.start,hit.start,fileWriteBranch({state:z,info:je,count:st,message:callMessage,lineCounter,cleaner,map:'__wfEditsById',popOut:true})+webCallBranch({state:z,info:je,cleaner}),'Track file calls with native line counts and latest preview identity');
  hit=ed.match('if(n){if((e.bashCount??0)>0)Q.bashCount=','n e Q');
  const state=hit.b.e,out=hit.b.Q;
  ed.add(hit.start,hit.start,`if(${state}.__wfLatestFileWriteId!==void 0)${out}.editFileCount=${state}.editFileCount,${out}.linesAdded=${state}.linesAdded,${out}.linesRemoved=${state}.linesRemoved,${out}.__wfLatestFileWriteId=${state}.__wfLatestFileWriteId;`,'Forward counts and latest preview identity');
  const classifyRow=ed.match('let We=W2n(Oe)?Opt(Oe,n):null,Ge=We===null?j2n(Oe):void 0,lt=We===null?Xvs(Oe,z):V2n;','We W2n Oe Opt n Ge j2n lt Xvs z V2n',groupFn,{We:je,z});
  const message=classifyRow.b.Oe;
  ed.add(classifyRow.end,classifyRow.end,`if(${message}.type==="user"&&${z}.__wfEditsById)for(let __wfResult of ${message}.message.content){if(__wfResult.type!=="tool_result"||!__wfResult.is_error)continue;let __wfEdit=${z}.__wfEditsById.get(__wfResult.tool_use_id);if(!__wfEdit)continue;if(__wfEdit.spent)continue;__wfEdit.spent=!0;${z}.editFileCount=Math.max(0,(${z}.editFileCount??0)-__wfEdit.count);${z}.linesAdded=Math.max(0,(${z}.linesAdded??0)-__wfEdit.added);${z}.linesRemoved=Math.max(0,(${z}.linesRemoved??0)-__wfEdit.removed);}`,'Remove failed file counts before native error display');
  addTaskGrouping(ed,fullscreen);
  return ed.finish();
}

// The native focused-conversation projection already supplies isLoading for
// running, non-idle agents. Feed it into the existing group/brief predicates;
// the upstream indicator, task title and detail components need no new rules.
function addStreamingHandoff(ed){
  const next=ed.match('return this.previous=cP(this.previous,m,h,x),this.previous','cP m h x');
  const method=ed.fn(next.start);
  insist(method.params.length===3,'Native streaming selector signature changed');
  ed.add(method.params.at(-1).end,method.params.at(-1).end,',__wfHold,__wfConversation','Pass fullscreen activity and conversation identity to the native streaming selector');
  ed.add(next.start,next.start,'if(this.__wfConversation!==__wfConversation)this.previous=[];this.__wfConversation=__wfConversation;this.__wfHold=__wfHold;','Reset held streaming state at conversation boundaries');
  const select=ed.match('cP(this.previous,m,h,x)','cP m h x',method,next.b);
  ed.add(select.end-1,select.end-1,',__wfHold','Keep the native selector in charge of streaming deduplication');
  const filter=ed.functions.find(n=>n.type==='FunctionDeclaration'&&n.id?.name===next.b.cP);
  insist(filter?.params.length===4,'Native streaming filter signature changed');
  const [previous,current,running,committed]=filter.params.map(p=>p.name);
  ed.add(filter.params.at(-1).end,filter.params.at(-1).end,',__wfHold','Identify the active fullscreen handoff');
  ed.add(filter.body.start+1,filter.body.start+1,`if(__wfHold&&${current}.length===0)${current}=${previous};`,'Retain the pending stream until its committed message arrives');
  const drop=ed.match('if(x.has(D)||T.has(D)||C.has(D))continue','x D T C',filter,{x:running,T:committed});
  const executing=ed.match('x.has(D)','x D',drop,drop.b);
  ed.add(executing.start,executing.start,'!__wfHold&&','Execution starting is not evidence that the transcript already contains the call');
  const props=ed.match('streamingToolUses:W,isLoading:G,hasStreamingText:K','W G K');
  const view=ed.fn(props.start),mode=ed.match('te=Ai(),me=E==="transcript"','te Ai me E',view).b;
  const grouping=ed.match('let{messages:group}=groupTools(rows,tools,verbose','group groupTools rows tools verbose',view);
  const input=ed.match('rows','rows',grouping,{rows:grouping.b.rows});
  ed.add(view.start,view.start,'const __wfAttemptRows=new WeakMap();'+__wfFoldAttempts.toString(),'Project paired tool errors before compact grouping');
  ed.add(input.start,input.start,`${mode.te}&&!${grouping.b.verbose}?__wfFoldAttempts(`,'Limit attempt folding to the compact fullscreen view');
  ed.add(input.end,input.end,`,__wfAttemptRows):${grouping.b.rows}`,'Leave original transcript and tool lookups intact');
  const identity=ed.match('conversationId:I,screen:E','I E',view,{E:mode.E}).b.I;
  const call=ed.match('cn=jt.next(W,C,xt)','cn jt W C xt',view,{W:props.b.W});
  const hold=`${mode.te}&&!${mode.me}&&${props.b.G}`;
  ed.add(call.end-1,call.end-1,`,${hold},${identity}`,'Limit handoff retention to the active fullscreen view');
  const memo=[];
  walk(view.body,n=>{if(n.type==='IfStatement'&&n.start<=call.start&&n.end>=call.end&&n.alternate?.expression?.left?.name===call.b.cn)memo.push(n)});
  insist(memo.length===1,'Native streaming selector memo boundary changed');
  ed.add(memo[0].test.end,memo[0].test.end,`||${call.b.jt}.__wfHold!==(${hold})||${call.b.jt}.__wfConversation!==${identity}`,'Invalidate the native stream memo when activity, view or conversation changes');
}

export function adaptFocusedLoading(source){
  const ed=new Editor(source,'focused-loading');
  const focusOptions=ed.match('keepAllText:keep,transcriptV2:mode','keep mode');
  const keep=ed.match('keep','keep',focusOptions,focusOptions.b);
  ed.replace(keep,'true','Use native text-preserving Focus projection');
  const context=ed.match('D=T.kind==="live"?T.turn:null,L=T.kind==="live"&&T.focused.isMain','D T L');
  const fn=ed.fn(context.start),{D,T,L}=context.b;
  const load=ed.match('G=Oe(D,mL)??!1','G Oe D mL',fn,{D}),G=load.b.G;
  const focused=ed.match('Yt=L?G&&!st:T.kind==="live"&&T.focused.inProgressToolUseIDs.size>0','Yt L G st T',fn,{L,G,T});
  const declarations=[];
  walk(fn.body,node=>{if(node.type==='VariableDeclaration'&&node.start<focused.start&&node.end>focused.end)declarations.push(node)});
  insist(declarations.length===1,'focused loading declaration boundary changed');
  ed.add(declarations[0].start,declarations[0].start,`/* write-fold:10-focused-state */if(${T}.kind==="live"&&!${T}.focused.isMain)${G}=${T}.focused.isLoading;`,'Use native focused loading for the viewed subagent, including gaps between tools');
  const activeTools=ed.match('T.focused.inProgressToolUseIDs.size>0','T',focused,{T});
  ed.add(activeTools.start,activeTools.start,'(','Preserve the native in-progress-tools condition');
  ed.add(activeTools.end,activeTools.end,`||${T}.focused.isLoading)`,'Use the same native focused loading in brief-mode grouping');
  addStreamingHandoff(ed);
  const result=ed.finish();
  insist(ed.edits.every(e=>e.start===e.end||e.start===keep.start),'Native focused loading logic was overwritten');
  return result;
}

// Subscribe to the native layout snapshot instead of relying solely on the
// previous commit's visibility cache. The existing layout hook already handles
// post-commit snapshot changes and schedules the necessary React update.
export function adaptAnimationClock(source){
  const ed=new Editor(source,'animation-clock');
  const context=ed.match('let r=Se(wT),[l,{isVisible:u},d]=qK(),p=Cye(),m=A(p),b=u;if(m.current!==p)m.current=p,b=d();','r Se wT l u d qK p Cye m A b');
  const fn=ed.fn(context.start),bindings=context.b;
  const layout=ed.match('let{subscribeLayout:r}=Se(Ep),l=yt(r,o),[,u]=Uy((d)=>d+1,0);return Gt(()=>{if(!Object.is(o(),l))u()}),l','r Se Ep l yt o u Uy d Gt');
  const layoutFn=ed.fn(layout.start);
  insist(layoutFn.type==='FunctionDeclaration','Native layout subscription hook is no longer a named function');
  const tuple=ed.match('[l,{isVisible:u},d]=qK()','l u d qK',fn,bindings);
  const close=ed.tokens.find(t=>t.start>=tuple.start&&t.end<=tuple.end&&t.type.label===']');
  insist(close,'Native visibility tuple changed');
  ed.add(fn.start,fn.start,'/* write-fold:11-layout-subscription */','Mark the native clock visibility correction');
  ed.add(close.start,close.start,',__wfReadVisibility','Use the native live visibility reader');
  const initial=ed.match('b=u','b u',fn,bindings);
  const value=ed.tokens.find(t=>t.end===initial.end);
  ed.add(value.start,value.start,`${layoutFn.id.name}(__wfReadVisibility)??`,'Reuse native layout subscription and post-commit snapshot synchronization');
  const result=ed.finish();
  insist(ed.edits.every(e=>e.start===e.end),'Native animation or layout code was overwritten');
  return result;
}

export function adaptRenderer(source){
  const ed=new Editor(source,'renderer');
  const props='{message:d,inProgressToolUseIDs:c,shouldAnimate:g,verbose:f,tools:h,lookups:b,isActiveGroup:M,';
  const layouts=['addMargin:C}=m','hasContentAfter:H,replyMayFollow:R,addMargin:C}=m'];
  const groups=layouts.flatMap(layout=>ed.find(props+layout,'d c g f h b M H R C m'));
  insist(groups.length===1,'Native group props structural match: got '+groups.length);
  const [args]=groups;
  const fn=ed.fn(args.start),{d,h,b,M}=args.b;
  insist(fn.type==='FunctionDeclaration','group component is no longer a named function');
  const K=ed.match('{columns:K}=Ce()','K Ce',fn).b.K;
  const toolReaders=new Set(ed.find('Bt(d).filter(BN)','Bt d BN',fn,{d}).map(hit=>hit.b.Bt));
  insist(toolReaders.size===1,'Native tool list reader is missing or ambiguous');
  const [Bt]=toolReaders;
  // Native builds may call the same interruption helper from several branches.
  // Resolve its binding, not a particular call site; conflicting helpers fail.
  const interruptionHelpers=new Set;
  walk(fn.body,node=>{
    if(node.type!=='CallExpression'||node.callee?.type!=='MemberExpression'||node.callee.computed||node.callee.property.name!=='isInterruptedCall'||node.callee.object.type!=='Identifier'||node.arguments.length!==1)return;
    const lookup=node.arguments[0];
    if(lookup.type!=='CallExpression'||lookup.callee?.type!=='MemberExpression'||lookup.callee.computed||lookup.callee.property.name!=='get'||lookup.arguments.length!==1)return;
    const map=lookup.callee.object;
    if(map.type==='MemberExpression'&&!map.computed&&map.object.type==='Identifier'&&map.object.name===b&&map.property.name==='toolResultByToolUseID')interruptionHelpers.add(node.callee.object.name);
  });
  let interrupted;
  if(args.b.R){
    const status=ed.match('isErrored:L.erroredToolUseIDs.has(I),isInterrupted:check(I,L)','L I check');
    const check=status.b.check;
    ed.match('function check(I,L){return predicate(L.toolResultByToolUseID.get(I))}','check I L predicate',null,{check});
    interrupted=`${check}(__wfLast.id,${b})`;
  }else{
    insist(interruptionHelpers.size===1,'Native interruption helper binding is missing or ambiguous');
    const [l3]=interruptionHelpers;
    interrupted=`${l3}.isInterruptedCall(${b}.toolResultByToolUseID.get(__wfLast.id))`;
  }
  // Hint throttling stays native within one tool. A new tool identity resets
  // the value during render, so leaving a preview cannot expose an old hint.
  const hintLayout=args.b.R?'let c=yn(),[g,f]=y(()=>({value:m,at:Date.now()}));':'let c=yn(),[g,f]=y(m),h=A(0);';
  const hintState=ed.match(hintLayout,'c yn g f y m h A');
  const hintFn=ed.fn(hintState.start);
  insist(hintFn.type==='FunctionDeclaration'&&hintFn.params.length===2&&hintFn.params[0].name===hintState.b.m,'Native detail throttle changed');
  const calls=[];
  walk(fn.body,node=>{
    if(node.type==='CallExpression'&&node.callee.name===hintFn.id.name&&node.arguments.length===2)calls.push(node);
  });
  insist(calls.length===1,'Native detail throttle call is missing or ambiguous');
  const [hintExpr]=calls;
  ed.add(hintFn.params[1].end,hintFn.params[1].end,',__wfIdentity','Give the native detail throttle its tool identity');
  ed.add(hintExpr.end-1,hintExpr.end-1,`,${Bt}(${d}).at(-1)?.id`,'Use the same latest tool identity for hint and preview');
  const hs=hintState.b;
  const reset=hs.h?`${hs.h}.current=0;${hs.f}(${hs.m});${hs.g}=${hs.m}`:`${hs.g}={value:${hs.m},at:Date.now()};${hs.f}(${hs.g})`;
  ed.add(hintState.end,hintState.end,`let[__wfPriorId,__wfSetId]=${hs.y}(__wfIdentity);if(__wfPriorId!==__wfIdentity){__wfSetId(__wfIdentity);${reset}}`,'Reset stale hint state synchronously when the tool changes');

  const liveAnchors=[
    ...ed.find('Pm=M&&Vt===null&&download===void 0&&Ea!==void 0&&r(s,{flexDirection:"row",children:','Pm M Vt download Ea r s',fn,{M}),
    ...ed.find('Pm=M&&Vt===null&&Ea!==void 0&&r(s,{flexDirection:"row",children:','Pm M Vt Ea r s',fn,{M}),
  ];
  insist(liveAnchors.length===1,'Native live-detail assignment is missing or ambiguous');
  const [live]=liveAnchors;
  const Pm=live.b.Pm;
  let memo=[];
  walk(fn.body,n=>{
    if(n.type!=='IfStatement')return;
    const a=n.alternate?.expression;
    if(a?.type==='AssignmentExpression'&&a.left.type==='Identifier'&&a.left.name===Pm&&n.start<=live.start&&n.end>=live.end)memo.push(n);
  });
  insist(memo.length===1,'live-detail memo boundary changed');
  const result=ed.match('e(qd,{param:h,message:d,lookups:v,progressMessagesForMessage:f,style:b,tools:g,verbose:M,width:G,isTranscriptMode:B})','e qd h d v f b g M G B').b;
  const pending=ed.match('case"query_update":return e(Ge,{children:r(n,{dimColor:!0,children:["Searching: ",c.query]})})','e Ge r n c').b;
  const helper=`${marker}function __writeFoldPreview(m){let{content:d,tools:h,lookups:b,columns:K}=m,p=b.progressMessagesByToolUseID.get(d.id)??[],u=b.toolResultByToolUseID.get(d.id),t=u?.type==="user"?u.message.content.find(v=>v.type==="tool_result"&&v.tool_use_id===d.id):void 0,v={Write:"Writing…",Edit:"Editing…",NotebookEdit:"Editing notebook…",WebFetch:"Fetching…",WebSearch:"Searching…"}[d.name];return t?${result.e}(${result.qd},{param:t,message:u,lookups:b,progressMessagesForMessage:p,tools:h,verbose:!1,width:Math.max(1,K-5),isTranscriptMode:!1}):v?${pending.e}(${pending.Ge},{children:${pending.e}(${pending.n},{dimColor:!0,children:v})}):m.fallback}`;
  ed.add(fn.start,fn.start,helper,'Add a result-preview-only component; no ToolUse title');
  const inject=`let __wfLast=${M}?${Bt}(${d}).at(-1):void 0;if(__wfLast&&${live.b.download?`${live.b.download}===void 0&&`:''}(__wfLast.id===${d}.__wfLatestFileWriteId||["WebFetch","WebSearch"].includes(__wfLast.name))&&!${interrupted})${Pm}=${result.e}(__writeFoldPreview,{content:__wfLast,tools:${h},lookups:${b},columns:${K},fallback:${Pm}},__wfLast.id);`;
  ed.add(memo[0].end,memo[0].end,inject,'Replace only active detail content; preserve every native title expression');
  addWebSummary(ed,fn,d,b,Bt,M);
  addTaskRenderer(ed,fn,d);
  const output=ed.finish();
  // All renderer changes are insertions. All upstream renderer bytes survive.
  insist(ed.edits.every(e=>e.start===e.end),'Native renderer was overwritten');
  return {...output,nativeRendererUnchanged:true};
}

export function adaptAgentFooter(source){
  const ed=new Editor(source,'agent footer');
  const panels=['flexDirection:Pu,',''].flatMap(direction=>ed.find(`r(Fu,{${direction}marginTop:vl,paddingRight:Rs,children:[xa,sl,El,kd]})`,'r Fu Pu vl Rs xa sl El kd'));
  insist(panels.length===1,'Native agent panel structural match is missing or ambiguous');
  const [panel]=panels;
  const fn=ed.fn(panel.start),b=panel.b;
  ed.match('"tengu_workflow_size_warning_shown"','',fn);
  ed.match('descendantSuffix:','',fn);
  const direction=b.Pu?'Pu="column",':'';
  const layout=ed.match(`const Fu=s,${direction}vl=1,Rs=YT,`,'Fu s Pu vl Rs YT',fn,b);
  const gap=ed.match('vl=1','vl',layout,{vl:b.vl});
  ed.replace(gap,`${b.vl}=0/* write-fold:17-compact-agent-panel */`,'Remove the empty line above the native agent panel');
  return ed.finish();
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const manifestPath=process.argv[2];insist(manifestPath,'Usage: node adapter.mjs manifest.json');
    const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8')),report={revision,modules:[]};
    const prepared=[];
    for(const entry of manifest.modules){
      const before=fs.readFileSync(entry.input,'utf8');
      const adapt={grouping:adaptGrouping,renderer:adaptRenderer,focus:adaptFocusedLoading,clock:adaptAnimationClock,footer:adaptAgentFooter}[entry.kind];
      insist(adapt,'Unknown module kind: '+entry.kind);
      const result=adapt(before);
      prepared.push([entry,result]);report.modules.push({kind:entry.kind,changes:result.changes,nativeRendererUnchanged:result.nativeRendererUnchanged??null});
    }
    for(const [entry,result] of prepared)fs.writeFileSync(entry.output,result.source);
    fs.writeFileSync(manifest.report,JSON.stringify(report,null,2));
    console.log('Structural matching and JavaScript parsing: PASS');
  }catch(error){console.error('Compatibility check failed: '+error.message);process.exitCode=2;}
}
