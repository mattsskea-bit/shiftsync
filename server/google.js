import {OAuth2Client} from 'google-auth-library';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
const scopes={login:['openid','email','profile'],source:['openid','https://www.googleapis.com/auth/calendar.events.readonly','https://www.googleapis.com/auth/calendar.calendarlist.readonly'],busy:['openid','https://www.googleapis.com/auth/calendar.freebusy'],destination:['openid','https://www.googleapis.com/auth/calendar.app.created']};
export const roleScopes=role=>Object.hasOwn(scopes,role)?scopes[role]:undefined;
const canonicalScope=s=>({'https://www.googleapis.com/auth/userinfo.email':'email','https://www.googleapis.com/auth/userinfo.profile':'profile'}[s]||s);
// Scope claims from Google must be a strict subset and contain every requested Calendar permission.
export function validateGrant(role,scope){
 if(!roleScopes(role)||typeof scope!=='string')throw Error('Google did not confirm the requested permissions');
 const allowed=new Set(roleScopes(role)),received=new Set(scope.trim().split(/\s+/).filter(Boolean).map(canonicalScope));
 if(!received.size||[...received].some(s=>!allowed.has(s)))throw Error('Unexpected Google permissions. Revoke the grant and reconnect.');
 for(const required of allowed){if(required.startsWith('https://www.googleapis.com/auth/calendar')&&!received.has(required))throw Error('Required calendar permission was not granted');}
 if(!received.has('openid'))throw Error('Google identity permission not granted');
 return true;
}
export function oauth(role,origin){if(!roleScopes(role))throw Error('Invalid connection role');const p='GOOGLE_'+role.toUpperCase();if(!process.env[p+'_ID']||!process.env[p+'_SECRET'])throw Error('OAuth role is not configured');return new OAuth2Client(process.env[p+'_ID'],process.env[p+'_SECRET'],origin+'/auth/'+role+'/callback')}
function key(){const k=Buffer.from(process.env.TOKEN_KEY||'','base64');if(k.length!==32)throw Error('TOKEN_KEY must contain 32 random bytes');return k}
export function seal(value,context){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key(),iv);c.setAAD(Buffer.from(context));const result=Buffer.concat([c.update(JSON.stringify(value)),c.final()]);return [iv,c.getAuthTag(),result].map(x=>x.toString('base64')).join('.')}
export function unseal(value,context){const [iv,tag,data]=value.split('.').map(x=>Buffer.from(x,'base64'));const d=createDecipheriv('aes-256-gcm',key(),iv);d.setAAD(Buffer.from(context));d.setAuthTag(tag);return JSON.parse(Buffer.concat([d.update(data),d.final()]).toString())}
export function calendarId(input){
 const x=input.trim();if(x.length>512)throw Error('Calendar ID too long');
 if(!x.includes('://')){if(!/^[a-zA-Z0-9._%+@-]+$/.test(x)||x.toLowerCase()==='primary')throw Error('Enter a specific calendar ID, not primary');return x.toLowerCase()}
 const u=new URL(x);if(u.protocol!=='https:'||u.hostname!=='calendar.google.com'||u.username||u.password||u.port)throw Error('Use a Google Calendar URL or calendar ID. External feeds are not enabled.');
 const src=u.searchParams.get('src'),cid=u.searchParams.get('cid');
 if(src)return calendarId(src);
 if(cid){let decoded;try{decoded=Buffer.from(cid,'base64url').toString('utf8')}catch{};return calendarId(decoded?.includes('@')?decoded:cid)}
 throw Error('This link does not identify a calendar. Select it from your Google calendars or copy its ID in Settings.')
}
export function assertWrite(state,destinationId,allSourceIds=[]){if(!state.destinations.some(d=>d.id===destinationId&&d.appCreated===true))throw Error('Destination is not explicitly app-created');if(state.profiles.some(p=>p.sourceId.toLowerCase()===destinationId.toLowerCase())||allSourceIds.some(x=>x.toLowerCase()===destinationId.toLowerCase()))throw Error('Protected source calendar: writes are forbidden')}
export function clientFor(state,role,userId,origin){const c=state.connections.find(x=>x.role===role);if(!c)throw Error('Connect your '+role+' Google account first');const client=oauth(role,origin);client.setCredentials(unseal(c.secret,userId+':'+role));return client}
async function request(client,method,path,params,data){const r=await client.request({method,url:'https://www.googleapis.com/calendar/v3'+path,params,data,retry:false,timeout:15000});return r.data}
export const listCalendars=async(client)=>{let pageToken,items=[];do{const page=await request(client,'GET','/users/me/calendarList',{pageToken,maxResults:250});items.push(...(page.items||[]).filter(x=>['owner','writer','reader'].includes(x.accessRole)).map(x=>({id:x.id,name:x.summaryOverride||x.summary,role:x.accessRole})));pageToken=page.nextPageToken}while(pageToken);return items};
export const readEvent=async(client,sourceId,eventId)=>{try{return await request(client,'GET','/calendars/'+encodeURIComponent(sourceId)+'/events/'+encodeURIComponent(eventId))}catch(err){if([404,410].includes(err.response?.status))return {id:eventId,status:'cancelled'};throw err}};
function toRaw(e){return {sourceEventId:e.id,title:e.summary||'',details:(e.description||'').slice(0,2000),start:e.start?.dateTime||e.start?.date,end:e.end?.dateTime||e.end?.date,allDay:!!e.start?.date,timeZone:e.start?.timeZone||'',cancelled:e.status==='cancelled'}}
export async function readSource(client,profile,known=[]){const path='/calendars/'+encodeURIComponent(profile.sourceId)+'/events';let pageToken,raw=[];const until=new Date(Date.now()+profile.range*86400000).toISOString();do{const page=await request(client,'GET',path,{timeMin:new Date().toISOString(),timeMax:until,singleEvents:true,showDeleted:true,maxResults:2500,pageToken});raw.push(...(page.items||[]).map(toRaw));pageToken=page.nextPageToken;if(raw.length>15000)throw Error('Source too large for this MVP');}while(pageToken);
 // Missing events are not automatically deletions. Re-check specific previously copied future events.
 for(const e of known.filter(e=>!e.removed&&Date.parse(e.start)>Date.now()&&!raw.some(r=>r.sourceEventId===e.sourceEventId))){raw.push(toRaw(await readEvent(client,profile.sourceId,e.sourceEventId)))}
 return raw.filter(e=>e.cancelled||(e.start&&e.end&&Date.parse(e.start)<Date.parse(e.end)))}
export async function createDestination(client){return request(client,'POST','/calendars',{}, {summary:'ShiftSync · My Work Schedule'})}
export async function exportEvent(client,state,e,dest,sourceIds){assertWrite(state,dest,sourceIds);const base='/calendars/'+encodeURIComponent(dest)+'/events';
 const eventId='ss'+e.id.replace(/-/g,'').toLowerCase(); // UUID hex fits Calendar's base32hex alphabet.
 if(e.removed){try{const existing=await request(client,'GET',base+'/'+eventId);if(existing.extendedProperties?.private?.shiftsyncId!==e.id)throw Error('Existing event not owned by ShiftSync');await request(client,'DELETE',base+'/'+eventId,{sendUpdates:'none'})}catch(err){if(![404,410].includes(err.response?.status))throw err}return}
 const body={summary:e.title,description:e.details||'',start:e.allDay?{date:e.start}:{dateTime:e.start},end:e.allDay?{date:e.end}:{dateTime:e.end},extendedProperties:{private:{shiftsyncId:e.id}}};
 try{await request(client,'POST',base,{sendUpdates:'none'},{...body,id:eventId})}catch(err){if(err.response?.status!==409)throw err;const existing=await request(client,'GET',base+'/'+eventId);if(existing.extendedProperties?.private?.shiftsyncId!==e.id)throw Error('Existing event not owned by ShiftSync');await request(client,'PATCH',base+'/'+eventId,{sendUpdates:'none'},body)}
 e.destinationEventId=eventId;
}

// The freeBusy endpoint is a read operation despite its HTTP POST method.
// No titles, descriptions, attendees or private appointment identifiers are retrieved.
export async function readBusy(client){const from=new Date(),until=new Date(Date.now()+90*86400000);const result=await request(client,'POST','/freeBusy',{}, {timeMin:from.toISOString(),timeMax:until.toISOString(),items:[{id:'primary'}]});const primary=result.calendars?.primary;if(!primary||primary.errors?.length)throw Error('Free/busy access is not available');return (primary.busy||[]).map(b=>({id:'busy:'+b.start+':'+b.end,profileId:'busy',kind:'busy',title:'Busy',start:b.start,end:b.end,notes:'',label:'',exportStatus:'local'}))}
