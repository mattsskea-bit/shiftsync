import test from 'node:test';
import assert from 'node:assert/strict';
import {validateConfig,getConfiguredRoles,loginAllowed} from '../server/config.js';
import {roleScopes,validateGrant,readSource,readBusy,listCalendars,exportEvent} from '../server/google.js';
const live={DEMO_MODE:'false',APP_ORIGIN:'http://localhost:3000',MONGO_URI:'mongodb://127.0.0.1:27017/shiftsync',TOKEN_KEY:Buffer.alloc(32,7).toString('base64')};
test('live configuration rejects partial credentials, duplicate clients, and HTTP non-loopback',()=>{
 assert.equal(validateConfig(live).demo,false);
 assert.throws(()=>validateConfig({...live,GOOGLE_LOGIN_ID:'a'}),/Both/);
 assert.throws(()=>validateConfig({...live,GOOGLE_LOGIN_ID:'a',GOOGLE_LOGIN_SECRET:'b',GOOGLE_SOURCE_ID:'a',GOOGLE_SOURCE_SECRET:'c'}),/separate/);
 assert.throws(()=>validateConfig({...live,APP_ORIGIN:'http://192.168.1.2:3000'}),/HTTPS/);
 assert.throws(()=>validateConfig({...live,APP_ORIGIN:'http://localhost:3000/'}),/exact origin/);
 assert.throws(()=>validateConfig({...live,NODE_ENV:'production',APP_ORIGIN:'https://staging.example.com'}),/allowlist/);
 assert.equal(getConfiguredRoles({...live,GOOGLE_LOGIN_ID:'a',GOOGLE_LOGIN_SECRET:'b'}).login,true);
});
test('staging allowlist requires verified email; case-insensitive exact match only',()=>{
 const env={ALLOWED_LOGIN_EMAILS:'tester@example.com,me@example.com'};
 assert.ok(loginAllowed({sub:'x',email_verified:true,email:'TESTER@example.com'},env));
 assert.equal(loginAllowed({sub:'x',email_verified:false,email:'tester@example.com'},env),false);
 assert.equal(loginAllowed({sub:'x',email_verified:true,email:'other@ex.com'},env),false);
});
test('grant scope check rejects expanded permissions and missing required scopes',()=>{
 for(const r of ['login','source','busy','destination'])assert.equal(validateGrant(r,roleScopes(r).join(' ')),true);
 assert.equal(validateGrant('login','openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile'),true);
 assert.throws(()=>validateGrant('source',roleScopes('source').join(' ')+' https://www.googleapis.com/auth/calendar.events'),/Unexpected/);
 assert.throws(()=>validateGrant('source','openid https://www.googleapis.com/auth/calendar.events.readonly'),/Required/);
 assert.throws(()=>validateGrant('source',undefined),/confirm/);
 assert.equal(roleScopes('constructor'),undefined);
});
test('source reading and listing use GET only and fixed Google Calendar host',async()=>{
 const calls=[];const client={request:async r=>{calls.push(r);if(r.url.includes('calendarList'))return {data:{items:[{id:'one@group.calendar.google.com',summary:'Work',accessRole:'reader'}]}};return {data:{items:[{id:'1',summary:'Luna',start:{dateTime:'2027-01-03T08:00:00Z'},end:{dateTime:'2027-01-03T09:00:00Z'}}]}}}};
 assert.equal((await listCalendars(client)).length,1);assert.equal((await readSource(client,{sourceId:'one@group.calendar.google.com',range:30})).length,1);
 assert.ok(calls.every(r=>r.method==='GET'&&new URL(r.url).hostname==='www.googleapis.com'));
});
test('private calendar obtains only free/busy data via query endpoint',async()=>{
 const client={request:async r=>{assert.equal(r.method,'POST');assert.equal(r.url,'https://www.googleapis.com/calendar/v3/freeBusy');return{data:{calendars:{primary:{busy:[{start:'2027-01-03T08:00:00Z',end:'2027-01-03T09:00:00Z'}]}}}}}};
 const [e]=await readBusy(client);assert.equal(e.title,'Busy');assert.equal(e.kind,'busy');
});
test('destination writer makes no HTTP request when target is protected source',async()=>{
 const id='shared@group.calendar.google.com';let calls=0;
 const client={request:async()=>{calls++;}};
 await assert.rejects(exportEvent(client,{destinations:[{id,appCreated:true}],profiles:[{sourceId:id}]},{id:'12'},id,[]),/Protected source/);
 assert.equal(calls,0);
});
