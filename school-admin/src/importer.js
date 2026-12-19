import {createHash,randomUUID} from 'node:crypto';
import {readXlsx} from './xlsx.js';
import {get,run,transaction,audit,normalize,validDate,hoursToInt} from './db.js';

const previews=new Map();
const subjectFor=(raw)=>{
 const s=normalize(raw);
 if(!s)return null;
 if(/(конц\s*часы|концертм\s*часы|концертмейстерские часы|концертм\s*час)/i.test(s))return {subject:'Концертмейстерские часы',category:'acc'};
 if(/(спец|специальност)/i.test(s))return {subject:'Специальность',category:'ped'};
 if(/ансамбл/.test(s))return {subject:'Ансамбль',category:'ped'};
 if(/оркестр/.test(s))return {subject:'Оркестр',category:'ped'};
 if(/музицир/.test(s))return {subject:'Музицирование',category:'ped'};
 if(/хоров|^хор$/.test(s))return {subject:'Хор',category:'ped'};
 if(/конц\s*класс/.test(s))return {subject:'Концертмейстерский класс (уточнить роль)',category:'ped'};
 if(/общее\s*ф/.test(s))return {subject:'Общее фортепиано',category:'ped'};
 if(/выбор/.test(s))return {subject:'Предмет по выбору',category:'ped'};
 return null;
};
function departmentFromFile(name){
 const s=normalize(name);
 if(s.includes('фортепиан'))return 'Фортепианное';
 if(s.includes('синтезатор'))return 'Синтезатор';
 if(s.includes('хоров'))return 'Хоровое';
 if(s.includes('струнн'))return 'Струнное';
 if(s.includes('народн'))return 'Народное';
 if(s.includes('духов'))return 'Духовое и ударное';
 return 'Не определено';
}
function parseClass(x){const s=String(x??'').trim();const m=s.match(/^(\d{1,2})\s*[\\/]\s*(\d{1,2})/);if(m)return {grade:+m[1],duration:+m[2]};const g=s.match(/^(\d{1,2})$/);return g?{grade:+g[1],duration:null}:null;}
export function previewImport(buf,filename,asOf){
 if(!validDate(asOf))throw Error('Выберите дату, на которую актуальна нагрузка');
 if(!/\.xlsx$/i.test(filename)||buf.length>10*1024*1024)throw Error('Поддерживается только XLSX размером до 10 МБ');
 const sha256=createHash('sha256').update(buf).digest('hex'),sheets=readXlsx(buf),records=[],notices=[],summary=[];
 const department=departmentFromFile(filename);
 for(const [si,sh] of sheets.entries()){
  const rows=sh.rows||[],head=rows[1]||[],name=String(rows[0]?.[0]??sh.name).trim();
  if(!name||!/учащ|ф\.и\.|фио/i.test(String(head[1]||''))) {notices.push(`${sh.name}: не распознана таблица учеников; лист пропущен`);continue;}
  const teacher={name,department};let count=0;
  for(let ri=2;ri<rows.length;ri++){
   const row=rows[ri]||[];
   if(!(typeof row[0]==='number'&&Number.isInteger(row[0]))||typeof row[1]!=='string'||!row[1].trim())continue;
   const cls=parseClass(row[2]);if(!cls||cls.grade>12||(cls.duration&&cls.duration>12)){notices.push(`${sh.name}, строка ${ri+1}: не распознан класс`);continue;}
   const kind=String(row[3]||'').trim().toUpperCase();
   if(kind!=='ДПП'&&kind!=='ДОП'){notices.push(`${sh.name}, строка ${ri+1}: не распознана программа`);continue;}
   const assignments=[];
   for(let j=4;j<Math.min(row.length,16);j++){
    const value=row[j];if(value===null||value===undefined||value==='')continue;
    const header=subjectFor(head[j]);
    if(typeof value==='number'&&value>0){
      if(!header){notices.push(`${sh.name}, ${ri+1}: числовая ячейка ${j+1} без распознанного предмета`);continue;}
      if(!Number.isFinite(value)||value>100)continue;
      assignments.push({...header,hours:hoursToInt(value),column:j});
    }else if(typeof value==='string'&&/\d+\s*(?:ч|ф-но|час)/i.test(value)){
      notices.push(`${sh.name}, строка ${ri+1}: «${value.slice(0,55)}» — перекрёстное назначение, требуется ручная проверка`);
    }
   }
   if(!assignments.length){notices.push(`${sh.name}, строка ${ri+1}: ученик без распознанных числовых часов`);}
   records.push({teacher,student:{name:row[1].trim(),department,grade:cls.grade,duration:cls.duration,kind},assignments,row:ri+1,sheet:si});count++;
  }
  summary.push({sheet:sh.name,teacher:name,students:count});
 }
 if(!records.length)throw Error('Не найдены строки учащихся. Ожидается файл «Нагрузка ... .xlsx»');
 const token=randomUUID();previews.set(token,{sha256,filename,asOf,records,expires:Date.now()+10*60_000});
 if(previews.size>50)for(const [k,v] of previews)if(v.expires<Date.now())previews.delete(k);
 return {token,summary,students:records.length,assignments:records.reduce((a,x)=>a+x.assignments.length,0),notices:notices.slice(0,80),noticesTotal:notices.length,asOf};
}
export function commitImport(db,token,actor){
 const p=previews.get(token);if(!p||p.expires<Date.now())throw Error('Предпросмотр устарел — загрузите файл ещё раз');
 if(get(db,'SELECT id FROM imports WHERE sha256=?',p.sha256))throw Error('Этот файл уже импортирован');
 const counts=transaction(db,()=>{
  let teachers=0,students=0,assignments=0;
  for(const record of p.records){
   const t=record.teacher,s=record.student;
   let teacher=get(db,'SELECT id FROM teachers WHERE name=? AND department=? COLLATE NOCASE',t.name,t.department);
   if(!teacher){const r=run(db,'INSERT INTO teachers(name,department) VALUES(?,?)',t.name,t.department);teacher={id:Number(r.lastInsertRowid)};teachers++;}
   const progName=`${s.kind} · ${s.duration?`${s.duration} лет`:'срок уточнить'}`;
   let program=get(db,'SELECT id FROM programs WHERE name=? AND department=? AND kind=? AND duration IS ?',progName,s.department,s.kind,s.duration);
   if(!program){const r=run(db,'INSERT INTO programs(name,department,kind,duration) VALUES(?,?,?,?)',progName,s.department,s.kind,s.duration);program={id:Number(r.lastInsertRowid)};}
   let student=get(db,'SELECT id FROM students WHERE name=? AND department=? COLLATE NOCASE AND grade=? AND program_id=?',s.name,s.department,s.grade,program.id);
   if(!student){const r=run(db,'INSERT INTO students(name,department,program_id,grade,started_on,notes) VALUES(?,?,?,?,?,?)',s.name,s.department,program.id,s.grade,p.asOf,'Импорт: '+p.filename);student={id:Number(r.lastInsertRowid)};students++;}
   for(const a of record.assignments){
    const key=`${p.sha256}:${record.sheet}:${record.row}:${a.column}`;
    if(!get(db,'SELECT id FROM assignments WHERE source_key=?',key)){
     run(db,'INSERT INTO assignments(teacher_id,student_id,subject,category,hours,starts_on,origin,notes,source_key) VALUES(?,?,?,?,?,?,?,?,?)',teacher.id,student.id,a.subject,a.category,a.hours,p.asOf,'import',p.filename,key);assignments++;
    }
   }
  }
  run(db,'INSERT INTO imports(sha256,filename,teachers_added,students_added,assignments_added) VALUES(?,?,?,?,?)',p.sha256,p.filename,teachers,students,assignments);
  audit(db,actor,'import',null,'create',JSON.stringify({file:p.filename,teachers,students,assignments,asOf:p.asOf}));
  return {teachers,students,assignments};
 });
 previews.delete(token);return counts;
}
