import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(fileURLToPath(new URL('..',import.meta.url)));
process.loadEnvFile(resolve(root,'.env'));
const base=(process.env.SCHOOL_PUBLIC_URL||'https://school.yulia-dmitrieva.ru').replace(/\/$/,'');
const origin=new URL(base).origin;
const username=process.env.ADMIN_USERNAME||'admin';
const password=process.env.ADMIN_PASSWORD;
assert(password?.length>=12,'Admin credentials have not been configured');

const headers={'Content-Type':'application/json','Origin':origin};
const options={signal:AbortSignal.timeout(20000)};
let cookie='',csrf='';
async function call(path,init={}){
 return fetch(base+path,{...options,...init});
}
function requireStatus(res,status,path){
 assert.equal(res.status,status,path+' returned HTTP '+res.status+', expected '+status);
}
let loginCompleted=false;
try {
 const health=await call('/api/health');
 requireStatus(health,200,'/api/health');
 assert.equal((await health.json()).storage,'sqlite');
 const home=await call('/');
 requireStatus(home,200,'/');
 assert.match(await home.text(),/id="loginForm"/);
 const script=await call('/app.js');
 requireStatus(script,200,'/app.js');
 assert.match(await script.text(),/loginForm/);

 const response=await call('/api/login',{
  method:'POST',headers,body:JSON.stringify({username,password})
 });
 requireStatus(response,200,'/api/login');
 cookie=response.headers.get('set-cookie')?.split(';')[0]||'';
 assert.match(cookie,/^sid=[\w-]+$/,'Session cookie missing');
 csrf=(await response.json()).csrf;
 assert(csrf?.length>10,'CSRF token missing');
 const me=await call('/api/me',{headers:{Cookie:cookie}});
 requireStatus(me,200,'/api/me');
 const who=await me.json();
 assert.equal(who.user,username);
 assert.equal(who.csrf,csrf);
 const teachers=await call('/api/teachers',{headers:{Cookie:cookie}});
 requireStatus(teachers,200,'/api/teachers');
 assert(Array.isArray(await teachers.json()),'SQLite teachers API returned wrong type');
 loginCompleted=true;
 console.log('PASS: HTTPS page, JS, SQLite API, login, session cookie, authenticated data');
} finally {
 if(cookie && csrf) {
  try {
   await call('/api/logout',{method:'POST',headers:{...headers,Cookie:cookie,'X-CSRF-Token':csrf}});
  }catch{}
 }
}
if(!loginCompleted)process.exitCode=1;
