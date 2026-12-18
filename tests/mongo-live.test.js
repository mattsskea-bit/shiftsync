import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {connectMongo,createMongoStore} from '../server/store.js';
const uri=process.env.MONGO_URI;
test('MongoDB persistence, session TTL, tenant separation and atomic OAuth consumption (opt-in local integration)',{skip:process.env.RUN_MONGO_TESTS!=='true'},async t=>{
 assert.ok(uri,'MONGO_URI is required');
 const prefix='test_'+randomBytes(8).toString('hex')+'_';
 let conn=await connectMongo(uri);
 let store=await createMongoStore(conn.db(),prefix);
 try{
  await store.setState('user-a',{calendar:['A']});
  await store.setState('user-b',{calendar:['B']});
  await store.setSession('session-key',{uid:'user-a',expires:new Date(Date.now()+60000),oauth:{role:'source',state:'test-state',expires:Date.now()+60000,nonce:'test'}});
  await conn.close();conn=await connectMongo(uri);store=await createMongoStore(conn.db(),prefix);
  assert.deepEqual(await store.getState('user-a'),{calendar:['A']});assert.deepEqual(await store.getState('user-b'),{calendar:['B']});
  assert.equal((await store.getSession('session-key')).uid,'user-a');
  assert.equal(await store.consumeOAuth('session-key','source','wrong'),null);
  const two=await Promise.all([store.consumeOAuth('session-key','source','test-state'),store.consumeOAuth('session-key','source','test-state')]);
  assert.equal(two.filter(Boolean).length,1);
  await store.setSession('expired',{uid:'user-a',expires:new Date(Date.now()-1000)});assert.equal(await store.getSession('expired'),null);
 }finally{
  await Promise.allSettled([store.states.drop(),store.sessions.drop(),store.registry.drop()]);await conn.close();
 }
});
