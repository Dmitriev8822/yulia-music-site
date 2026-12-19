import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDB,monthlyRows,hoursToInt,monthEnd} from '../src/db.js';
import {writeXlsx,readXlsx} from '../src/xlsx.js';
import {previewImport,commitImport} from '../src/importer.js';
import {createApp} from '../src/server.js';

const dir=mkdtempSync(join(tmpdir(),'dshi-test-'));after(()=>rmSync(dir,{recursive:true,force:true}));
function fixture(){return writeXlsx([{name:'Иванова А.А.',rows:[['ИВАНОВА АННА АНДРЕЕВНА'],['№п/п','Ф.И. учащегося','Класс','Программа','Спец-ть','Ансамбль','Конц часы'],[1,'Тестовый Ученик','3\\8','ДПП',2,1,0.5]]}]);}

test('OOXML roundtrip: Cyrillic, decimals and multiple worksheets',()=>{
 const output=writeXlsx([{name:'Табель',rows:[['Преподаватель','Часы'],['Иванова',2.5]]},{name:'Изменения',rows:[['Тип'],['Замещение']]}]);
 const wb=readXlsx(output);assert.deepEqual(wb.map(x=>x.name),['Табель','Изменения']);assert.equal(wb[0].rows[1][1],2.5);assert.equal(wb[1].rows[1][0],'Замещение');
});
test('Import workbook: teacher, student, separate pedagogical/accompaniment',()=>{
 const db=openDB(join(dir,'import.sqlite'));const preview=previewImport(fixture(),'Нагрузка струнное отделение.xlsx','2026-09-01');
 assert.equal(preview.students,1);assert.equal(preview.assignments,3);
 const result=commitImport(db,preview.token,'test');assert.deepEqual(result,{teachers:1,students:1,assignments:3});
 const rows=monthlyRows(db,'2026-09');assert.equal(rows.length,1);assert.equal(rows[0].ped,300);assert.equal(rows[0].acc,50);
 assert.equal(hoursToInt('2,5'),250);assert.equal(monthEnd('2026-02'),'2026-02-28');
 db.close();
});
test('HTTP auth, rules -> student hours -> adjustment -> snapshot -> XLSX',async()=>{
 const db=openDB(join(dir,'server.sqlite'));
 const server=createApp({db,adminUsername:'admin',adminPassword:'strong-test-password',sessionSecret:'x'.repeat(48)});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+server.address().port;
 let cookie='',csrf='';
 async function request(path,method='GET',body){const headers={};if(body!==undefined)headers['content-type']='application/json';if(method!=='GET')headers.origin=url;if(csrf&&method!=='GET')headers['x-csrf-token']=csrf;if(cookie)headers.cookie=cookie;const r=await fetch(url+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});return r;}
 try{
  assert.equal((await request('/')).status,200);
  assert.equal((await request('/app.js')).status,200);
  assert.equal((await request('/style.css')).status,200);
  assert.equal((await request('/src/server.js')).status,404);
  const health=await request('/api/health');assert.equal(health.status,200);assert.deepEqual(await health.json(),{ok:true,storage:'sqlite'});
  assert.equal((await request('/api/me')).status,401);
  const siteRoot=await request('/');assert.equal(siteRoot.status,200);assert.match(await siteRoot.text(),/id="loginForm"/);
  assert.equal((await request('/app.js')).status,200);
  assert.equal((await request('/style.css')).status,200);
  assert.equal((await request('/src/server.js')).status,404);
  const evil=await fetch(url+'/api/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://outside.example'},body:JSON.stringify({username:'admin',password:'strong-test-password'})});assert.equal(evil.status,403);
  let r=await request('/api/login','POST',{username:'admin',password:'wrong'});assert.equal(r.status,401);
  r=await request('/api/login','POST',{username:'admin',password:'strong-test-password'});assert.equal(r.status,200);cookie=r.headers.get('set-cookie').split(';')[0];csrf=(await r.json()).csrf;assert.ok(csrf);const authenticated=await request('/api/me');assert.equal(authenticated.status,200);assert.equal((await authenticated.json()).user,'admin');
  r=await request('/api/teachers','POST',{name:'Иванова А.А.',department:'Фортепианное',role:'Преподаватель'});const teacher=(await r.json()).id;assert.equal(r.status,201);
  r=await request('/api/programs','POST',{name:'Фортепиано ДПП',department:'Фортепианное',kind:'ДПП',duration:8});const program=(await r.json()).id;
  r=await request('/api/rules','POST',{program_id:program,grade:4,subject:'Специальность',category:'ped',hours:2.5});assert.equal(r.status,200);
  r=await request('/api/students','POST',{name:'Ученик Тестовый',department:'Фортепианное',program_id:program,teacher_id:teacher,grade:4,started_on:'2026-09-01'});const created=await r.json();assert.equal(created.assignmentsCreated,1);
  r=await request('/api/overview?month=2026-09');let report=await r.json();assert.equal(report.rows[0].ped,2.5);
  r=await request('/api/adjustments','POST',{month:'2026-09',teacher_id:teacher,category:'ped',kind:'extra',hours:4,reason:'Замещение'});assert.equal(r.status,201);
  r=await request('/api/overview?month=2026-09');report=await r.json();assert.equal(report.rows[0].extra_ped,4);
  r=await request('/api/periods/close','POST',{month:'2026-09'});assert.equal(r.status,200);
  r=await request('/api/adjustments','POST',{month:'2026-09',teacher_id:teacher,category:'ped',kind:'extra',hours:2,reason:'После закрытия'});assert.equal(r.status,400);
  r=await request('/api/students/'+created.id+'/transition','POST',{grade:5,program_id:program,effective_on:'2026-10-01'});assert.equal(r.status,200);
  r=await request('/api/overview?month=2026-09');report=await r.json();assert.equal(report.rows[0].ped,2.5);assert.equal(report.rows[0].extra_ped,4);
  r=await request('/api/export?month=2026-09');assert.equal(r.status,200);const file=Buffer.from(await r.arrayBuffer());const wb=readXlsx(file);assert.equal(wb[0].rows[1][3],2.5);assert.equal(wb[0].rows[1][7],4);
  // Deliberately omit CSRF token
  r=await fetch(url+'/api/teachers',{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({name:'Bad',department:'A'})});assert.equal(r.status,403);
 }finally{await new Promise(resolve=>server.close(resolve));db.close();}
});
