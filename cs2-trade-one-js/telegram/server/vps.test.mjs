import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createApp,openKV } from './run.mjs'
import { lab,row } from '../tests/lab.js'

test('SQLite: expiry, revision compare, persistence',t=>{
  const dir=mkdtempSync(join(tmpdir(),'torgash-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const p=join(dir,'kv.sqlite');let now=1000
  let db=openKV(p,()=>now)
  assert.equal(db.add('k',{n:1},{ttl:1}),true)
  assert.equal(db.add('k',3),false)
  assert.equal(db.compareAndSwap('k',{n:2},4).ok,false)
  assert.equal(db.compareAndSwap('k',{n:1},{n:3}).ok,true)
  db.set('expires',1,{ttl:1});now+=1000
  assert.equal(db.get('expires'),null)
  assert.equal(db.add('expires',2),true)
  db.close();db=openKV(p,()=>now)
  assert.deepEqual(db.getMany(['k','expires','missing']),[{n:3},2,null]);db.close()
})

test('Private pairing, duplicate delivery, persisted owner, buttons and two silent scans',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'torgash-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'kv.sqlite'), l=lab([[row(0)]]), calls=[]
  let kv=openKV(path,l.now),app
  const setupCode='a'.repeat(32)
  function connect() { app=createApp({kv,setupCode,now:l.now,fetcher:l.env.fetcher,api:async(method,body)=>{calls.push({method,body})}}) }
  connect()
  let counter=0
  const message=(id,text,type='private',extra={})=>({update_id:++counter,message:{message_id:counter,from:{id,is_bot:false},chat:{id,type},text,...extra}})
  await app.handle(message(7,'/start'))
  await app.handle(message(8,'/start '+setupCode,'group'))
  await app.handle(message(8,'/start '+setupCode,'private',{forward_origin:{}}))
  assert.equal(app.owner(),'')
  const pair=message(7,'/start '+setupCode)
  await app.handle(pair);await app.handle(pair)
  assert.equal(app.owner(),'7');assert.equal(calls.length,1)
  await app.handle(message(8,'/start '+setupCode))
  assert.equal(calls.length,1)
  const flush=async()=>{let n=0;while((await app.state()).job){assert.ok(n++<100);await app.step();l.add(2000)}}
  await flush();const state=await app.state()
  assert.ok(state.checked>0);assert.equal(calls.length,1)
  kv.close();kv=openKV(path,l.now);connect()
  assert.equal(app.owner(),'7')
  l.add(300000)
  l.manifest.time=l.now()/1000-1;l.orders.time=l.manifest.time
  for(const [k,v] of Object.entries(l.fixtures)) if(k.startsWith('v2/full-history/')&&k.endsWith('1000'))v.time=l.now()/1000-60
  await app.step();await flush()
  assert.ok((await app.state()).checked>state.checked)
  assert.equal(calls.length,1)
  await app.handle(message(7,'/start'))
  const buttons=calls.at(-1).body.reply_markup.inline_keyboard.flat()
  const b=buttons.find(b=>b.text==='Пауза')
  assert.ok(b)
  await app.handle({update_id:++counter,callback_query:{id:'pause',data:b.callback_data,from:{id:7,is_bot:false},message:{chat:{id:7,type:'private'},message_id:1}}})
  assert.equal((await app.state()).on,false)
  const count=(await app.state()).checked;l.add(600000);await app.step()
  assert.equal((await app.state()).checked,count);assert.equal((await app.state()).job,null)
  kv.close()
})
