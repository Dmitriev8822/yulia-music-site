// Versioned, non-destructive round trip for editable school records.
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,unlinkSync,chmodSync} from 'node:fs';
import {resolve} from 'node:path';
import {readXlsx,writeXlsx,unzipFiles} from './xlsx.js';
import {all,get,run,transaction,audit,validDate,validMonth,hoursToInt,fromInt,ensurePeriod} from './db.js';

export const tables=[
 ['teachers','Преподаватели','id name department role active'],
 ['programs','Программы','id name department kind duration'],
 ['students','Ученики','id name department program_id grade started_on ended_on notes'],
 ['rules','Нормативы','id program_id grade subject category hours'],
 ['assignments','Нагрузка','id teacher_id student_id subject category hours starts_on ends_on notes'],
 ['adjustments','Корректировки','id month teacher_id category kind hours reason']
].map(([table,sheet,cols])=>({table,sheet,cols:cols.split(' ')}));
const blank=v=>v===null||v===undefined||v==='';
const digest=b=>createHash('sha256').update(b).digest('hex');
function records(db,t){return all(db,'SELECT '+t.cols.join(',')+' FROM '+t.table+' ORDER BY id');}
export function revision(db){
 const data=tables.map(t=>records(db,t));
 const closed=all(db,"SELECT month FROM periods WHERE status='closed' ORDER BY month");
 return data.every(r=>!r.length)&&!closed.length?'EMPTY':digest(JSON.stringify([data,closed]));
}
export function exportData(db){
 const meta={name:'Формат',rows:[['key','value'],['version','1'],['revision',revision(db)],['instructions','Не меняйте заголовки и ID существующих строк. Для новых строк задайте свободный положительный ID. Даты YYYY-MM-DD; часы в обычных часах; ped/acc; extra/missed. Отсутствие строки не удаляет данные.'],['scope','Рабочие данные; закрытые табели, журнал и сессии только в резервной копии SQLite.']],widths:[20,95]};
 return writeXlsx([meta,...tables.map(t=>({name:t.sheet,rows:[t.cols,...records(db,t).map(r=>t.cols.map(c=>c==='hours'?fromInt(r[c]):r[c]))],widths:t.cols.map(c=>['name','subject','notes','reason'].includes(c)?42:['department','role'].includes(c)?24:17)}))]);
}
function integer(v,min=1,max=Number.MAX_SAFE_INTEGER){if(blank(v)||typeof v==='boolean'||!Number.isSafeInteger(Number(v))||Number(v)<min||Number(v)>max)throw Error('Некорректное целое число');return Number(v);}
function text(v,max=600,required=false){if(blank(v)){if(required)throw Error('Обязательное поле пустое');return '';}if(typeof v!=='string'||v.length>max||required&&!v.trim())throw Error('Некорректный текст (максимум '+max+' символов)');return v;}
function one(v,values){if(!values.includes(v))throw Error('Допустимые значения: '+values.join(', '));return v;}
function date(v,optional=false){
 if(blank(v)&&optional)return null;
 if(typeof v==='number'&&Number.isInteger(v)&&v>=61&&v<=2958465)v=new Date(Date.UTC(1899,11,30)+v*86400000).toISOString().slice(0,10);
 if(!validDate(v))throw Error('Дата: YYYY-MM-DD');return v;
}
function clean(t,c,v){
 if(c==='id'||c==='teacher_id')return integer(v);
 if(c==='student_id'||c==='program_id'&&t==='students')return blank(v)?null:integer(v);
 if(c==='program_id')return integer(v);
 if(c==='grade')return integer(v,1,12);
 if(c==='duration')return blank(v)?null:integer(v,1,12);
 if(c==='active')return integer(v,0,1);
 if(c==='hours'){if(blank(v)||typeof v==='boolean')throw Error('Укажите часы');const h=hoursToInt(v,{positive:t==='adjustments'});if(t!=='adjustments'&&h>10000)throw Error('Часы превышают предел 100');return h;}
 if(c==='category')return one(v,['ped','acc']);
 if(c==='kind')return one(v,t==='programs'?['ДПП','ДОП']:['extra','missed']);
 if(c==='month'){if(!validMonth(v))throw Error('Месяц: YYYY-MM');return v;}
 if(c==='started_on'||c==='starts_on')return date(v);
 if(c==='ended_on'||c==='ends_on')return date(v,true);
 return text(v,c==='notes'?600:c==='department'?100:c==='role'?120:200,['name','subject','role','reason'].includes(c));
}
export function parseExchange(buf){
 if(buf.length>10*1024*1024)throw Error('Максимум 10 МБ');
 const zip=unzipFiles(buf);
 if(/date1904=["'](?:1|true)["']/.test(zip.get('xl/workbook.xml')?.toString()||''))throw Error('Формат дат 1904 не поддерживается');
 for(const [n,b] of zip)if(/^xl\/worksheets\/sheet[^/]+\.xml$/.test(n)&&/<(?:\w+:)?f(?:\s|>|\/)/.test(b.toString()))throw Error('Формулы не допускаются: вставьте значения');
 const sheets=new Map(readXlsx(buf).map(s=>[s.name,s.rows]));
 const m=sheets.get('Формат');if(!m||m[0]?.[0]!=='key'||m[0]?.[1]!=='value')throw Error('Загрузите книгу из раздела Управление данными');
 const meta=Object.fromEntries(m.slice(1).filter(Boolean).map(r=>[r[0],String(r[1]??'')]));
 if(meta.version!=='1'||!(/^(EMPTY|[a-f0-9]{64})$/.test(meta.revision)))throw Error('Некорректная версия или ревизия книги');
 const data=[];
 for(const t of tables){
  const rows=sheets.get(t.sheet);if(!rows||t.cols.some((c,i)=>rows[0]?.[i]!==c)||rows[0].slice(t.cols.length).some(v=>!blank(v)))throw Error(t.sheet+': неверные заголовки');
  const seen=new Set(),items=[];
  rows.slice(1).forEach((row,i)=>{
   if(!row||row.every(blank))return;
   try{
    if(row.slice(t.cols.length).some(v=>!blank(v)))throw Error('Лишние столбцы');
    const r=t.cols.map((c,j)=>{try{return clean(t.table,c,row[j]);}catch(e){throw Error(c+': '+e.message);}});
    if(seen.has(r[0]))throw Error('Повтор ID '+r[0]);seen.add(r[0]);items.push({values:r,line:i+2});
   }catch(e){throw Error(t.sheet+', строка '+(i+2)+': '+e.message);}
  });data.push({t,items});
 }
 return {revision:meta.revision,hash:digest(buf),data};
}
function apply(db,book){
 if(revision(db)!==book.revision)throw Error('База изменилась после выгрузки. Скачайте актуальную книгу и повторите изменения.');
 const stats=[];
 for(const {t,items} of book.data){
  let added=0,updated=0,unchanged=0;
  const changed=[];
  for(const {values,line} of items){
   try{
    const id=values[0],old=get(db,'SELECT '+t.cols.join(',')+' FROM '+t.table+' WHERE id=?',id),r=Object.fromEntries(t.cols.map((c,i)=>[c,values[i]]));
    if(old&&t.cols.every((c,i)=>old[c]===values[i])){unchanged++;continue;}
    if(t.table==='adjustments'){
     if(old&&get(db,'SELECT status FROM periods WHERE month=?',old.month)?.status==='closed'||get(db,'SELECT status FROM periods WHERE month=?',r.month)?.status==='closed')throw Error('Месяц закрыт');
     ensurePeriod(db,r.month);
    }
    if(t.table==='students'&&old&&(old.grade!==r.grade||old.program_id!==r.program_id||old.started_on!==r.started_on||old.ended_on!==r.ended_on)&&get(db,'SELECT id FROM assignments WHERE student_id=? LIMIT 1',id))throw Error('Для перевода, изменения дат или отчисления ученика с назначениями используйте карточку ученика');
    if(old){run(db,'UPDATE '+t.table+' SET '+t.cols.slice(1).map(c=>c+'=?').join(',')+' WHERE id=?',...values.slice(1),id);updated++;}
    else{run(db,'INSERT INTO '+t.table+'('+t.cols.join(',')+') VALUES('+t.cols.map(()=>'?').join(',')+')',...values);added++;}
    if(changed.length<30)changed.push({id,action:old?'update':'add',label:r.name||r.subject||r.reason||('ID '+id)});
   }catch(e){throw Error(t.sheet+', строка '+line+': '+e.message);}
  }
  stats.push({sheet:t.sheet,added,updated,unchanged,changed});
 }
 // Prevent creation of identical overlapping individual assignments (group work can have repeated subjects).
 const duplicate=get(db,"SELECT a.id,b.id AS other FROM assignments a JOIN assignments b ON a.id<b.id AND a.teacher_id=b.teacher_id AND a.student_id=b.student_id AND a.subject=b.subject AND a.category=b.category AND a.starts_on<=COALESCE(b.ends_on,'9999-12-31') AND b.starts_on<=COALESCE(a.ends_on,'9999-12-31') LIMIT 1");
 if(duplicate)throw Error('Перекрывающиеся назначения ID '+duplicate.id+' и '+duplicate.other+'; проверьте нагрузку');
 return stats;
}
export function previewData(db,buf){
 const book=parseExchange(buf);db.exec('BEGIN IMMEDIATE');
 try{return {hash:book.hash,stats:apply(db,book)};}finally{db.exec('ROLLBACK');}
}
export function saveBackup(db,dir=process.env.BACKUP_DIR||'./backups'){
 mkdirSync(dir,{recursive:true,mode:0o700});
 const path=resolve(dir,'dshi-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID()+'.sqlite');
 try{db.prepare('VACUUM INTO ?').run(path);chmodSync(path,0o600);return path;}catch(e){try{unlinkSync(path);}catch{}throw e;}
}
export function backupBytes(db){const path=saveBackup(db);try{return readFileSync(path);}finally{unlinkSync(path);}}
export function commitData(db,buf,hash,actor,backupDir){
 const book=parseExchange(buf);if(book.hash!==hash)throw Error('Файл изменён. Повторите предпросмотр.');
 // Repeat dry run before creating the backup, then verify revision inside the write transaction.
 const p=previewData(db,buf);
 if(p.stats.every(s=>!s.added&&!s.updated))return {stats:p.stats,backup:false};
 saveBackup(db,backupDir);
 return transaction(db,()=>{const stats=apply(db,book);audit(db,actor,'exchange',null,'import',JSON.stringify(stats.map(({sheet,added,updated,unchanged})=>({sheet,added,updated,unchanged}))));return {stats,backup:true};});
}
