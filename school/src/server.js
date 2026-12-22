import {createServer} from 'node:http';
import {readFileSync,existsSync} from 'node:fs';
import {resolve,dirname,extname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {randomBytes,createHash,scryptSync,timingSafeEqual} from 'node:crypto';
import {openDB,get,all,run,transaction,audit,validDate,validMonth,monthEnd,hoursToInt,fromInt,ensurePeriod,assertOpen,monthlyRows} from './db.js';
import {previewImport,commitImport} from './importer.js';
import {writeXlsx} from './xlsx.js';
import {exportData,previewData,commitData,backupBytes} from './exchange.js';

const here=dirname(fileURLToPath(import.meta.url));
// Passenger may start the process from the public document root. Resolve SQLite and other relative paths against the private app root.
if(process.cwd()!==resolve(here,'..'))process.chdir(resolve(here,'..'));
if(existsSync(resolve(here,'../.env')))process.loadEnvFile(resolve(here,'../.env'));
const toDay=()=>new Date().toISOString().slice(0,10);
const monthNow=()=>toDay().slice(0,7);
const str=(v,max=200)=>typeof v==='string'?v.trim().slice(0,max):'';
const name=(v)=>{const a=str(v,160);if(!a)throw Error('Укажите ФИО / название');return a;};
const id=(v)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<=0)throw Error('Некорректный ID');return n;};
const requiredDate=(v)=>{if(!validDate(v))throw Error('Дата должна быть в формате YYYY-MM-DD');return v;};
const optDate=(v)=>v===null||v===''||v===undefined?null:requiredDate(v);
const category=(v)=>{if(v!=='ped'&&v!=='acc')throw Error('Некорректная категория часов');return v;};
const getMonth=(v)=>{const m=v||monthNow();if(!validMonth(m))throw Error('Неверный месяц');return m;};
const must=(row,label='Запись')=>{if(!row)throw Error(label+' не найдена');return row;};
const padHours=(row)=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,["ped","acc","missed_ped","missed_acc","extra_ped","extra_acc","hours"].includes(k)?fromInt(v):v]));
const send=(res,status,value,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers});res.end(JSON.stringify(value));};
const noCache={'Cache-Control':'no-store'};
function deriveHash(pass,salt){return scryptSync(pass,salt,32);}
function secureEquals(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y);}
function requestOriginOK(req){const origin=req.headers.origin;if(!origin)return true;try{const u=new URL(origin);return u.host===req.headers.host&&(u.protocol==='http:'||u.protocol==='https:');}catch{return false;}}
async function parseBody(req,max=1024*1024){
 let size=0;const bufs=[];
 for await(const b of req){size+=b.length;if(size>max)throw Error('Слишком большой запрос');bufs.push(b);}
 try{return JSON.parse(Buffer.concat(bufs).toString('utf8')||'{}');}catch{throw Error('Некорректный JSON');}
}
function evaluateRows(db,month){return monthlyRows(db,month).map(padHours);}
function exportBook(db,month){
 const status=get(db,'SELECT * FROM periods WHERE month=?',month);
 const rows=evaluateRows(db,month);
 const adj=all(db,`SELECT a.*, t.name teacher_name FROM adjustments a JOIN teachers t ON t.id=a.teacher_id WHERE month=? ORDER BY t.name,a.id`,month);
 const changes=all(db,`SELECT at,entity,action,details FROM changes ORDER BY id DESC LIMIT 300`);
 const label='Неделя — нагрузка на конец периода; месяц — учтённые отсутствия / дополнения';
 const tab=[['№','Преподаватель','Отделение','Педагогические, ч/нед','Концертмейстерские, ч/нед','Пропущено педагог., ч/мес','Пропущено концертм., ч/мес','Дополнительно педагог., ч/мес','Дополнительно концертм., ч/мес']];
 let sums=[0,0,0,0,0,0];
 rows.forEach((r,i)=>{tab.push([i+1,r.name,r.department,r.ped,r.acc,r.missed_ped,r.missed_acc,r.extra_ped,r.extra_acc]);sums=sums.map((v,j)=>v+[r.ped,r.acc,r.missed_ped,r.missed_acc,r.extra_ped,r.extra_acc][j]);});
 tab.push(['','ИТОГО','',...sums]);
 tab.push(['',`Табель за ${month} · ${status?.status==='closed'?'ЗАКРЫТ':'ЧЕРНОВИК'}`]);
 tab.push(['',label]);
 tab.push(['','Форма предварительная: для официального бланка нужен исходный образец табеля.']);
 const ad=[['Преподаватель','Месяц','Категория','Вид','Часы','Причина','Создано']];
 adj.forEach(a=>ad.push([a.teacher_name,month,a.category==='ped'?'Педагогические':'Концертмейстерские',a.kind==='missed'?'Пропущено':'Дополнительно',fromInt(a.hours),a.reason,a.created_at]));
 const log=[['Дата','Сущность','Действие','Изменения'],...changes.map(x=>[x.at,x.entity,x.action,x.details])];
 return writeXlsx([{name:'Табель',rows:tab,widths:[6,36,23,23,25,26,27,27,27]},{name:'Корректировки',rows:ad,widths:[34,12,25,18,12,60,24]},{name:'Журнал',rows:log,widths:[24,18,20,90]}]);
}
export function createApp({db=openDB(),adminUsername=process.env.ADMIN_USERNAME||'admin',adminPassword=process.env.ADMIN_PASSWORD||'',sessionSecret=process.env.SESSION_SECRET||''}={}){
 const salt=createHash('sha256').update(sessionSecret).digest(),passHash=adminPassword?deriveHash(adminPassword,salt):null;
 const api=async(req,res,url,session)=>{
  const method=req.method,path=url.pathname;
  if(path==='/api/login'&&method==='POST'){
   const b=await parseBody(req),given=deriveHash(String(b.password||'').slice(0,256),salt);
   const valid=!!passHash&&secureEquals(String(b.username||''),adminUsername)&&timingSafeEqual(given,passHash);
   if(!valid){send(res,401,{error:'Неверные учётные данные'});return;}
   const token=randomBytes(32).toString('base64url'),csrf=randomBytes(24).toString('base64url'),hash=createHash('sha256').update(token).digest('hex');
   run(db,'INSERT INTO sessions(hash,username,csrf,expires_at) VALUES(?,?,?,?)',hash,adminUsername,csrf,Date.now()+12*3600*1000);
   const secure=req.socket.encrypted||process.env.TRUST_PROXY==='1'&&req.headers['x-forwarded-proto']==='https';
   send(res,200,{user:adminUsername,csrf},{'Set-Cookie':`sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure?'; Secure':''}`});return;
  }
  if(path==='/api/health'&&method==='GET'){send(res,200,{ok:true,storage:'sqlite'});return;}
  if(!session){send(res,401,{error:'Требуется вход'});return;}
  if(path==='/api/me'&&method==='GET'){send(res,200,{user:session.username,csrf:session.csrf});return;}
  if(method!=='GET'&&(req.headers['x-csrf-token']!==session.csrf)){send(res,403,{error:'Неверный CSRF-токен'});return;}
  if(path==='/api/logout'&&method==='POST'){run(db,'DELETE FROM sessions WHERE hash=?',session.hash);send(res,200,{ok:true},{'Set-Cookie':'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});return;}
  if(path==='/api/data/export'&&method==='GET'){
   const buf=exportData(db);res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename="dshi-data.xlsx"','Cache-Control':'no-store'});res.end(buf);return;
  }
  if(path==='/api/data/backup'&&method==='GET'){
   const buf=backupBytes(db);res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="dshi.sqlite"','Cache-Control':'no-store'});res.end(buf);return;
  }
  if((path==='/api/data/preview'||path==='/api/data/commit')&&method==='POST'){
   const b=await parseBody(req,15*1024*1024);
   if(typeof b.base64!=='string'||b.base64.length>14*1024*1024||!(/^[A-Za-z0-9+/]*={0,2}$/.test(b.base64)))throw Error('Некорректный XLSX');
   const buf=Buffer.from(b.base64,'base64');
   send(res,200,path.endsWith('/preview')?previewData(db,buf):commitData(db,buf,b.hash,session.username));return;
  }
  if(path==='/api/overview'&&method==='GET'){
   const month=getMonth(url.searchParams.get('month'));ensurePeriod(db,month);
   send(res,200,{month,period:get(db,'SELECT * FROM periods WHERE month=?',month),rows:evaluateRows(db,month),teachers:Number(get(db,'SELECT COUNT(*) AS n FROM teachers').n),students:Number(get(db,'SELECT COUNT(*) AS n FROM students WHERE started_on <= ? AND (ended_on IS NULL OR ended_on >= ?)',monthEnd(month),monthEnd(month)).n),assignments:Number(get(db,'SELECT COUNT(*) AS n FROM assignments').n)});return;
  }
  if(path==='/api/teachers'&&method==='GET'){
   send(res,200,all(db,'SELECT * FROM teachers ORDER BY department,name'));return;
  }
  if(path==='/api/teachers'&&method==='POST'){
   const b=await parseBody(req),n=name(b.name),department=str(b.department,100),role=str(b.role,120)||'Преподаватель';
   const r=run(db,'INSERT INTO teachers(name,department,role) VALUES(?,?,?)',n,department,role);
   audit(db,session.username,'teacher',Number(r.lastInsertRowid),'create',n);send(res,201,{id:Number(r.lastInsertRowid)});return;
  }
  const teacherMatch=path.match(/^\/api\/teachers\/(\d+)$/);
  if(teacherMatch&&method==='PUT'){
   const teacher=id(teacherMatch[1]),b=await parseBody(req);must(get(db,'SELECT * FROM teachers WHERE id=?',teacher),'Преподаватель');
   run(db,'UPDATE teachers SET name=?, department=?, role=?, active=? WHERE id=?',name(b.name),str(b.department,100),str(b.role,120)||'Преподаватель',b.active===false?0:1,teacher);
   audit(db,session.username,'teacher',teacher,'update',JSON.stringify({name:b.name,department:b.department,active:b.active}));send(res,200,{ok:true});return;
  }
  if(path==='/api/programs'&&method==='GET'){
   send(res,200,all(db,'SELECT * FROM programs ORDER BY department,kind,name'));return;
  }
  if(path==='/api/programs'&&method==='POST'){
   const b=await parseBody(req),n=name(b.name),duration=Number(b.duration);
   if(!Number.isInteger(duration)||duration<1||duration>12)throw Error('Срок обучения: 1–12 лет');
   if(!['ДПП','ДОП'].includes(b.kind))throw Error('Программа должна быть ДПП или ДОП');
   const r=run(db,'INSERT INTO programs(name,department,kind,duration) VALUES(?,?,?,?)',n,str(b.department,100),b.kind,duration);
   audit(db,session.username,'program',Number(r.lastInsertRowid),'create',n);send(res,201,{id:Number(r.lastInsertRowid)});return;
  }
  if(path==='/api/rules'&&method==='GET'){
   send(res,200,all(db,'SELECT r.*,p.name program_name,p.department FROM rules r JOIN programs p ON p.id=r.program_id ORDER BY p.name,r.grade,r.subject').map(padHours));return;
  }
  if(path==='/api/rules'&&method==='POST'){
   const b=await parseBody(req),prog=id(b.program_id),grade=Number(b.grade);
   must(get(db,'SELECT id FROM programs WHERE id=?',prog),'Программа');if(!Number.isInteger(grade)||grade<1||grade>12)throw Error('Неверный класс');
   const subj=name(b.subject),cat=category(b.category),h=hoursToInt(b.hours);
   const r=run(db,'INSERT INTO rules(program_id,grade,subject,category,hours) VALUES(?,?,?,?,?) ON CONFLICT(program_id,grade,subject,category) DO UPDATE SET hours=excluded.hours',prog,grade,subj,cat,h);
   audit(db,session.username,'rule',Number(r.lastInsertRowid),'upsert',JSON.stringify({prog,grade,subj,cat,hours:fromInt(h)}));send(res,200,{ok:true});return;
  }
  if(path==='/api/students'&&method==='GET'){
   send(res,200,all(db,`SELECT s.*,p.name program_name,p.kind,p.duration FROM students s LEFT JOIN programs p ON p.id=s.program_id ORDER BY s.name`));return;
  }
  if(path==='/api/students'&&method==='POST'){
   const b=await parseBody(req),n=name(b.name),grade=Number(b.grade),prog=b.program_id?id(b.program_id):null,teacher=b.teacher_id?id(b.teacher_id):null,date=requiredDate(b.started_on||toDay());
   if(!Number.isInteger(grade)||grade<1||grade>12)throw Error('Неверный класс');if(prog)must(get(db,'SELECT id FROM programs WHERE id=?',prog),'Программа');if(teacher)must(get(db,'SELECT id FROM teachers WHERE id=?',teacher),'Преподаватель');
   const result=transaction(db,()=>{
    const r=run(db,'INSERT INTO students(name,department,program_id,grade,started_on,notes) VALUES(?,?,?,?,?,?)',n,str(b.department,100),prog,grade,date,str(b.notes,500));const student=Number(r.lastInsertRowid);
    let assigned=0;
    if(prog&&teacher){const rules=all(db,'SELECT * FROM rules WHERE program_id=? AND grade=?',prog,grade);for(const rule of rules){run(db,'INSERT INTO assignments(teacher_id,student_id,subject,category,hours,starts_on,origin,notes) VALUES(?,?,?,?,?,?,?,?)',teacher,student,rule.subject,rule.category,rule.hours,date,'rule','Автоматически по учебному плану');assigned++;}}
    audit(db,session.username,'student',student,'create',JSON.stringify({name:n,assigned,date}));return {id:student,assignmentsCreated:assigned};
   });send(res,201,result);return;
  }
  const studentMatch=path.match(/^\/api\/students\/(\d+)$/);
  if(studentMatch&&method==='PUT'){
   const student=id(studentMatch[1]);must(get(db,'SELECT * FROM students WHERE id=?',student),'Ученик');const b=await parseBody(req);
   const ended=optDate(b.ended_on),started=requiredDate(b.started_on);if(ended&&ended<started)throw Error('Дата окончания не может быть раньше начала');
   const grade=Number(b.grade);if(!Number.isInteger(grade)||grade<1||grade>12)throw Error('Неверный класс');
   const old=get(db,'SELECT * FROM students WHERE id=?',student);
   if(grade!==old.grade)throw Error('Для смены класса используйте действие «Перевести» — так сохранится история часов');
   if(started!==old.started_on&&get(db,'SELECT id FROM assignments WHERE student_id=? LIMIT 1',student))throw Error('Дату зачисления нельзя менять после назначения часов');
   transaction(db,()=>{
    run(db,'UPDATE students SET name=?,department=?,grade=?,notes=?,started_on=?,ended_on=? WHERE id=?',name(b.name),str(b.department,100),grade,str(b.notes,500),started,ended,student);
    if(ended&&get(db,'SELECT id FROM assignments WHERE student_id=? AND starts_on>? LIMIT 1',student,ended))throw Error('Есть назначения после даты окончания обучения. Сначала проверьте будущую нагрузку.');
    if(ended)run(db,'UPDATE assignments SET ends_on=? WHERE student_id=? AND starts_on<=? AND (ends_on IS NULL OR ends_on>?)',ended,student,ended,ended);
    audit(db,session.username,'student',student,'update',JSON.stringify({name:b.name,ended_on:ended,grade}));
   });send(res,200,{ok:true});return;
  }
  const transition=path.match(/^\/api\/students\/(\d+)\/transition$/);
  if(transition&&method==='POST'){
   const studentId=id(transition[1]),s=must(get(db,'SELECT * FROM students WHERE id=?',studentId),'Ученик'),b=await parseBody(req),effective=requiredDate(b.effective_on);
   if(effective<=s.started_on||(s.ended_on&&effective>s.ended_on))throw Error('Дата перевода вне периода обучения');
   const grade=Number(b.grade),prog=b.program_id?id(b.program_id):s.program_id;
   if(!Number.isInteger(grade)||grade<1||grade>12)throw Error('Неверный класс');if(prog)must(get(db,'SELECT id FROM programs WHERE id=?',prog),'Программа');
   const prev=new Date(Date.parse(effective+'T00:00:00Z')-86400000).toISOString().slice(0,10);
   const outcome=transaction(db,()=>{
    const active=all(db,'SELECT * FROM assignments WHERE student_id=? AND starts_on<? AND (ends_on IS NULL OR ends_on>=?)',studentId,effective,effective);
    let fallback=0;for(const a of active){
     run(db,'UPDATE assignments SET ends_on=? WHERE id=?',prev,a.id);
     const rule=prog?get(db,'SELECT hours FROM rules WHERE program_id=? AND grade=? AND subject=? AND category=?',prog,grade,a.subject,a.category):null;
     const newHours=rule?.hours??a.hours;if(!rule)fallback++;
     run(db,'INSERT INTO assignments(teacher_id,student_id,subject,category,hours,starts_on,origin,notes) VALUES(?,?,?,?,?,?,?,?)',a.teacher_id,studentId,a.subject,a.category,newHours,effective,rule?'rule':'carried',rule?'Перевод по учебному плану':'Перевод: норма не найдена, перенесены прежние часы');
    }
    run(db,'UPDATE students SET grade=?,program_id=? WHERE id=?',grade,prog,studentId);
    audit(db,session.username,'student',studentId,'transition',JSON.stringify({grade,prog,effective,assignments:active.length,fallback}));return {assignmentsCreated:active.length,requiresReview:fallback};
   });send(res,200,outcome);return;
  }
  if(path==='/api/assignments'&&method==='GET'){
   send(res,200,all(db,`SELECT a.*,t.name teacher_name,s.name student_name FROM assignments a JOIN teachers t ON t.id=a.teacher_id LEFT JOIN students s ON s.id=a.student_id ORDER BY a.starts_on DESC,a.id DESC`).map(padHours));return;
  }
  if(path==='/api/assignments'&&method==='POST'){
   const b=await parseBody(req),teacher=id(b.teacher_id),student=b.student_id?id(b.student_id):null,starts=requiredDate(b.starts_on||toDay()),ends=optDate(b.ends_on);
   must(get(db,'SELECT id FROM teachers WHERE id=?',teacher),'Преподаватель');if(ends&&ends<starts)throw Error('Неверный диапазон дат');
   if(student){
    const s=must(get(db,'SELECT * FROM students WHERE id=?',student),'Ученик');
    if(starts<s.started_on||s.ended_on&&(!ends||ends>s.ended_on||starts>s.ended_on))throw Error('Назначение должно находиться в периоде обучения ученика');
    if(get(db,"SELECT id FROM assignments WHERE teacher_id=? AND student_id=? AND subject=? AND category=? AND starts_on<=COALESCE(?,'9999-12-31') AND COALESCE(ends_on,'9999-12-31')>=? LIMIT 1",teacher,student,name(b.subject),category(b.category),ends,starts))throw Error('Такое назначение уже действует в пересекающемся периоде');
   }
   const r=run(db,'INSERT INTO assignments(teacher_id,student_id,subject,category,hours,starts_on,ends_on,origin,notes) VALUES(?,?,?,?,?,?,?,?,?)',teacher,student,name(b.subject),category(b.category),hoursToInt(b.hours),starts,ends,'manual',str(b.notes,600));
   audit(db,session.username,'assignment',Number(r.lastInsertRowid),'create',JSON.stringify({teacher,student,subject:b.subject,hours:b.hours,starts}));send(res,201,{id:Number(r.lastInsertRowid)});return;
  }
  const assignmentMatch=path.match(/^\/api\/assignments\/(\d+)$/);
  if(assignmentMatch&&method==='PUT'){
   const assignment=id(assignmentMatch[1]),old=must(get(db,'SELECT * FROM assignments WHERE id=?',assignment),'Назначение'),b=await parseBody(req),ends=optDate(b.ends_on);
   if(ends&&ends<old.starts_on)throw Error('Дата окончания раньше начала');
   if(!str(b.reason,400))throw Error('Укажите причину изменения');
   run(db,'UPDATE assignments SET ends_on=?, notes=? WHERE id=?',ends,str(b.notes,600),assignment);
   audit(db,session.username,'assignment',assignment,'update',JSON.stringify({ends_on:ends,reason:b.reason}));send(res,200,{ok:true});return;
  }
  if(path==='/api/adjustments'&&method==='GET'){
   const m=getMonth(url.searchParams.get('month'));
   send(res,200,all(db,'SELECT a.*,t.name teacher_name FROM adjustments a JOIN teachers t ON t.id=a.teacher_id WHERE month=? ORDER BY a.id DESC',m).map(padHours));return;
  }
  if(path==='/api/adjustments'&&method==='POST'){
   const b=await parseBody(req),month=getMonth(b.month),teacher=id(b.teacher_id);assertOpen(db,month);must(get(db,'SELECT id FROM teachers WHERE id=?',teacher),'Преподаватель');
   if(!['extra','missed'].includes(b.kind))throw Error('Неверный вид корректировки');
   const reason=name(b.reason),r=run(db,'INSERT INTO adjustments(month,teacher_id,category,kind,hours,reason) VALUES(?,?,?,?,?,?)',month,teacher,category(b.category),b.kind,hoursToInt(b.hours,{positive:true}),reason);
   audit(db,session.username,'adjustment',Number(r.lastInsertRowid),'create',JSON.stringify({month,teacher,reason,hours:b.hours}));send(res,201,{id:Number(r.lastInsertRowid)});return;
  }
  const adjustmentMatch=path.match(/^\/api\/adjustments\/(\d+)$/);
  if(adjustmentMatch&&method==='DELETE'){
   const adjustment=id(adjustmentMatch[1]),a=must(get(db,'SELECT * FROM adjustments WHERE id=?',adjustment),'Корректировка');assertOpen(db,a.month);
   run(db,'DELETE FROM adjustments WHERE id=?',adjustment);audit(db,session.username,'adjustment',adjustment,'delete',a.reason);send(res,200,{ok:true});return;
  }
  if(path==='/api/periods'&&method==='GET'){
   send(res,200,all(db,'SELECT * FROM periods ORDER BY month DESC LIMIT 72'));return;
  }
  if(path==='/api/periods/close'&&method==='POST'){
   const b=await parseBody(req),month=getMonth(b.month);
   const rows=transaction(db,()=>{
    assertOpen(db,month);const data=monthlyRows(db,month);
    for(const r of data)run(db,`INSERT INTO snapshots(month,teacher_id,teacher_name,department,ped,acc,missed_ped,missed_acc,extra_ped,extra_acc) VALUES(?,?,?,?,?,?,?,?,?,?)`,month,r.id,r.name,r.department,r.ped,r.acc,r.missed_ped,r.missed_acc,r.extra_ped,r.extra_acc);
    run(db,"UPDATE periods SET status='closed',closed_at=CURRENT_TIMESTAMP,closed_by=? WHERE month=?",session.username,month);
    audit(db,session.username,'period',null,'close',month);return data.length;
   });send(res,200,{closed:month,teachers:rows});return;
  }
  if(path==='/api/changes'&&method==='GET'){
   send(res,200,all(db,'SELECT * FROM changes ORDER BY id DESC LIMIT 300'));return;
  }
  if(path==='/api/export'&&method==='GET'){
   const month=getMonth(url.searchParams.get('month')),buf=exportBook(db,month);
   res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="tabel-${month}.xlsx"`,'Content-Length':buf.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(buf);return;
  }
  if(path==='/api/import/preview'&&method==='POST'){
   const b=await parseBody(req,14*1024*1024),raw=String(b.base64||'');if(raw.length>14*1024*1024)throw Error('Файл слишком большой');
   send(res,200,previewImport(Buffer.from(raw,'base64'),str(b.filename,180),b.asOf));return;
  }
  if(path==='/api/import/commit'&&method==='POST'){
   const b=await parseBody(req);send(res,200,commitImport(db,str(b.token,80),session.username));return;
  }
  send(res,404,{error:'Маршрут не найден'});
 };
 return createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'");
  try{
   const url=new URL(req.url||'/',`http://${req.headers.host||'localhost'}`);
   if(url.pathname.startsWith('/api/')){
    if(!requestOriginOK(req)){send(res,403,{error:'Недопустимый Origin'});return;}
    const token=(req.headers.cookie||'').split(';').map(s=>s.trim()).find(s=>s.startsWith('sid='))?.slice(4)||'';
    const hash=token?createHash('sha256').update(token).digest('hex'):'';
    const session=hash?get(db,'SELECT * FROM sessions WHERE hash=? AND expires_at>?',hash,Date.now()):null;
    await api(req,res,url,session);return;
   }
   if(req.method!=='GET'&&req.method!=='HEAD'){send(res,405,{error:'Метод не поддерживается'});return;}
   const paths={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/style.css':'style.css'};
   const filename=paths[url.pathname];if(!filename){res.writeHead(404);res.end('Not found');return;}
   const file=readFileSync(resolve(here,'..',filename));res.writeHead(200,{'Content-Type':filename.endsWith('.html')?'text/html; charset=utf-8':filename.endsWith('.js')?'text/javascript; charset=utf-8':'text/css; charset=utf-8','Cache-Control':filename==='index.html'?'no-cache':'private, max-age=120'});if(req.method==='HEAD')res.end();else res.end(file);
  }catch(e){if(!res.headersSent)send(res,e.message?.includes('UNIQUE constraint')?409:400,{error:e.message||'Ошибка сервера'});else res.end();}
 });
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
 if(!process.env.ADMIN_PASSWORD||process.env.ADMIN_PASSWORD.length<12||!process.env.SESSION_SECRET||process.env.SESSION_SECRET.length<32){console.error('Не настроен безопасный доступ. Запустите npm run setup, затем npm start.');process.exit(1);}
 const host=process.env.HOST||'127.0.0.1',port=Number(process.env.PORT||3000);
 createApp().listen(port,host,()=>console.log(`ДШИ: http://${host}:${port} (не публикуйте HTTP наружу без HTTPS)`));
}
