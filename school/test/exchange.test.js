import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDB,get,run} from '../src/db.js';
import {exportData,previewData,commitData} from '../src/exchange.js';
import {readXlsx,writeXlsx} from '../src/xlsx.js';

test('round trip, preview rollback, backup, stale revision, invalid FK',()=>{
 const dir=mkdtempSync(join(tmpdir(),'dshi-exchange-')),db=openDB(join(dir,'test.sqlite'));
 try{
  const sheets=readXlsx(exportData(db));
  sheets.find(s=>s.name==='Преподаватели').rows.push([1,'Тестовый педагог','Синтезатор','Преподаватель',1]);
  sheets.find(s=>s.name==='Программы').rows.push([1,'ДОП 5 лет','Синтезатор','ДОП',5]);
  sheets.find(s=>s.name==='Ученики').rows.push([1,'Тестовый ученик','Синтезатор',1,1,'2026-09-01',null,'']);
  sheets.find(s=>s.name==='Нагрузка').rows.push([1,1,1,'Специальность','ped',1.5,'2026-09-01',null,'']);
  const bytes=writeXlsx(sheets),p=previewData(db,bytes);
  assert.equal(get(db,'SELECT count(*) n FROM teachers').n,0);
  assert.equal(p.stats[0].added,1);
  assert.equal(commitData(db,bytes,p.hash,'test',dir).backup,true);
  assert.equal(get(db,'SELECT hours FROM assignments').hours,150);
  assert.ok(readdirSync(dir).some(x=>x.startsWith('dshi-')));
  assert.throws(()=>previewData(db,bytes),/База изменилась/);
  const current=exportData(db),q=previewData(db,current);
  assert.ok(q.stats.every(x=>x.added===0&&x.updated===0));
  const bad=readXlsx(current);bad.find(s=>s.name==='Нагрузка').rows.push([2,999,1,'Ансамбль','ped',1,'2026-09-01',null,'']);
  assert.throws(()=>previewData(db,writeXlsx(bad)),/Нагрузка/);
  assert.equal(get(db,'SELECT count(*) n FROM assignments').n,1);
  const edited=readXlsx(current);edited.find(s=>s.name==='Преподаватели').rows[1][1]='Изменённое имя';
  const changed=writeXlsx(edited),r=previewData(db,changed);assert.equal(r.stats[0].updated,1);
  commitData(db,changed,r.hash,'test',dir);assert.equal(get(db,'SELECT name FROM teachers').name,'Изменённое имя');
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
