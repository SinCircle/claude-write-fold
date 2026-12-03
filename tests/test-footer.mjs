import fs from 'node:fs';
import assert from 'node:assert/strict';
import {adaptAgentFooter} from '../adapter.mjs';
import {tokenizer} from '../vendor/acorn.mjs';

const source=fs.readFileSync(process.argv[2],'utf8');
const result=adaptAgentFooter(source);
assert.equal(result.changes.length,1);
assert.match(result.changes[0].before,/^\w+=1$/);
assert.equal(result.source.replace(result.changes[0].after,result.changes[0].before),source);
assert.throws(()=>adaptAgentFooter(result.source),/already patched/);
assert.throws(()=>adaptAgentFooter(source.replace(result.changes[0].before,result.changes[0].before.replace('=1','=2'))),/structural match/);
assert.throws(()=>adaptAgentFooter(source+source),/structural match|already been declared/);

// Minifier identifier changes and formatting must not change the match.
const tokens=Array.from(tokenizer(source,{ecmaVersion:'latest',sourceType:'module'}));
const name=result.changes[0].before.split('=')[0];
let renamed=source;
for(const token of tokens.reverse()){
  if(token.type.label==='name'&&token.value===name)renamed=renamed.slice(0,token.start)+'__footerMargin'+renamed.slice(token.end);
}
renamed=renamed.replace('__footerMargin=1','__footerMargin = 1');
assert.match(adaptAgentFooter(renamed).changes[0].after,/^__footerMargin=0/);
console.log('PASS: agent footer spacing, exact scope, rename, whitespace, duplicate and changed-layout guards');
