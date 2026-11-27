import {createRequire} from 'node:module';
import {readdirSync,readFileSync,realpathSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
const require=createRequire(realpathSync(new URL('../node_modules/wrangler/package.json',import.meta.url)));
const {build}=require('esbuild');
const {Miniflare}=require('miniflare');
const temp=mkdtempSync(join(tmpdir(),'avela-test-'));
const mf=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:['DB']});
try {
  await build({entryPoints:['lib/account-store.ts'],bundle:true,platform:'node',format:'esm',outfile:join(temp,'store.mjs')});
  const {AccountStore}=await import(join(temp,'store.mjs'));
  const db=await mf.getD1Database('DB');
  for(const file of readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort()){
    const sql=readFileSync(join('drizzle',file),'utf8');
    for(const statement of sql.split('--> statement-breakpoint')) if(statement.trim()) await db.prepare(statement.trim()).run();
  }
  const store=new AccountStore(db);
  await store.saveProfile('one','one@example.test',{name:'First'});
  const tinyPng='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const withAvatar=await store.saveProfile('one','one@example.test',{name:'First',institution:'Uni',avatar:tinyPng});
  assert.equal(withAvatar.avatar,tinyPng);
  const keptAvatar=await store.saveProfile('one','one@example.test',{name:'First Updated',institution:'Uni'});
  assert.equal(keptAvatar.avatar,tinyPng);
  await assert.rejects(store.saveProfile('one','one@example.test',{name:'First',avatar:'data:image/svg+xml;base64,PHN2Zz4='}),{status:400});
  const clearedAvatar=await store.saveProfile('one','one@example.test',{name:'First Updated',avatar:''});
  assert.equal(clearedAvatar.avatar,'');
  await store.saveProfile('two','two@example.test',{name:'Second'});
  const example=JSON.parse(readFileSync('web/examples.json','utf8'))[0];
  const r=await store.create('one',example);
  assert.equal((await store.list('two')).length,0);
  await assert.rejects(store.update('two',r.id,{status:'Closed'}),{status:404});
  await assert.rejects(store.remove('two',r.id),{status:404});
  await assert.rejects(store.create('one',example),{status:409});
  await store.create('two',example);
  await store.update('one',r.id,{notes:'Follow up next week.',status:'Contacted'});
  assert.equal((await store.list('one'))[0].notes,'Follow up next week.');
  assert.equal((await store.list('two'))[0].notes,'');
  await store.remove('one',r.id);
  assert.equal((await store.list('one')).length,0);
  assert.equal((await store.list('two')).length,1);
  console.log('PASS: D1 account isolation, ownership, duplicate checks and follow-ups.');
} finally {await mf.dispose();rmSync(temp,{recursive:true,force:true});}
