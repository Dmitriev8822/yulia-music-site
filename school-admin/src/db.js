import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';

export function openDB(path=process.env.DB_PATH || resolve(process.env.DATA_DIR||'./data','dshi.sqlite')) {
 mkdirSync(dirname(path),{recursive:true});
 const db=new DatabaseSync(path);
 db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
 db.exec(`
 CREATE TABLE IF NOT EXISTS teachers (
   id INTEGER PRIMARY KEY, name TEXT NOT NULL, department TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT 'Преподаватель',
   active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 );
 CREATE TABLE IF NOT EXISTS programs (
   id INTEGER PRIMARY KEY, name TEXT NOT NULL, department TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'ДОП',
   duration INTEGER CHECK(duration IS NULL OR (duration BETWEEN 1 AND 12)), UNIQUE(name,department,kind,duration)
 );
 CREATE TABLE IF NOT EXISTS rules (
   id INTEGER PRIMARY KEY, program_id INTEGER NOT NULL REFERENCES programs(id), grade INTEGER NOT NULL CHECK(grade BETWEEN 1 AND 12),
   subject TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN('ped','acc')),
   hours INTEGER NOT NULL CHECK(hours >= 0 AND hours <= 10000), UNIQUE(program_id,grade,subject,category)
 );
 CREATE TABLE IF NOT EXISTS students (
   id INTEGER PRIMARY KEY, name TEXT NOT NULL, department TEXT NOT NULL DEFAULT '', program_id INTEGER REFERENCES programs(id),
   grade INTEGER NOT NULL DEFAULT 1 CHECK(grade BETWEEN 1 AND 12), started_on TEXT NOT NULL, ended_on TEXT,
   notes TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
   CHECK(ended_on IS NULL OR ended_on >= started_on)
 );
 CREATE TABLE IF NOT EXISTS assignments (
   id INTEGER PRIMARY KEY, teacher_id INTEGER NOT NULL REFERENCES teachers(id), student_id INTEGER REFERENCES students(id),
   subject TEXT NOT NULL, category TEXT NOT NULL CHECK(category IN('ped','acc')),
   hours INTEGER NOT NULL CHECK(hours >= 0 AND hours <= 10000), starts_on TEXT NOT NULL, ends_on TEXT,
   origin TEXT NOT NULL DEFAULT 'manual', notes TEXT NOT NULL DEFAULT '', source_key TEXT UNIQUE,
   CHECK(ends_on IS NULL OR ends_on >= starts_on)
 );
 CREATE TABLE IF NOT EXISTS periods (
   month TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'open' CHECK(status IN('open','closed')),
   closed_at TEXT, closed_by TEXT
 );
 CREATE TABLE IF NOT EXISTS adjustments (
   id INTEGER PRIMARY KEY, month TEXT NOT NULL REFERENCES periods(month), teacher_id INTEGER NOT NULL REFERENCES teachers(id),
   category TEXT NOT NULL CHECK(category IN('ped','acc')),
   kind TEXT NOT NULL CHECK(kind IN('missed','extra')),
   hours INTEGER NOT NULL CHECK(hours > 0 AND hours <= 100000), reason TEXT NOT NULL,
   created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 );
 CREATE TABLE IF NOT EXISTS snapshots (
   month TEXT NOT NULL REFERENCES periods(month), teacher_id INTEGER NOT NULL REFERENCES teachers(id), teacher_name TEXT NOT NULL,
   department TEXT NOT NULL, ped INTEGER NOT NULL, acc INTEGER NOT NULL,
   missed_ped INTEGER NOT NULL, missed_acc INTEGER NOT NULL, extra_ped INTEGER NOT NULL, extra_acc INTEGER NOT NULL,
   PRIMARY KEY(month,teacher_id)
 );
 CREATE TABLE IF NOT EXISTS changes (
   id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, actor TEXT NOT NULL, entity TEXT NOT NULL,
   entity_id INTEGER, action TEXT NOT NULL, details TEXT NOT NULL DEFAULT ''
 );
 CREATE TABLE IF NOT EXISTS imports (
   id INTEGER PRIMARY KEY, sha256 TEXT UNIQUE NOT NULL, filename TEXT NOT NULL,
   created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, teachers_added INTEGER NOT NULL, students_added INTEGER NOT NULL,
   assignments_added INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS sessions (
   hash TEXT PRIMARY KEY, username TEXT NOT NULL, csrf TEXT NOT NULL,
   expires_at INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS idx_assignment_teacher_dates ON assignments(teacher_id,starts_on,ends_on);
 CREATE INDEX IF NOT EXISTS idx_assignment_student ON assignments(student_id);
 CREATE INDEX IF NOT EXISTS idx_adjustments_month ON adjustments(month,teacher_id);
 `);
 return db;
}
export function transaction(db, fn){db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}}
export const get=(db,sql,...params)=>db.prepare(sql).get(...params);
export const all=(db,sql,...params)=>db.prepare(sql).all(...params);
export const run=(db,sql,...params)=>db.prepare(sql).run(...params);
export function audit(db,actor,entity,id,action,details='') {
 run(db,'INSERT INTO changes(actor,entity,entity_id,action,details) VALUES(?,?,?,?,?)',actor,entity,id,action,details);
}
export function validDate(d){return typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d+'T00:00:00Z').toISOString().slice(0,10)===d;}
export function validMonth(d){return typeof d==='string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(d);}
export function monthEnd(month){return new Date(Date.UTC(+month.slice(0,4),+month.slice(5,7),0)).toISOString().slice(0,10);}
export function hoursToInt(v,{positive=false}={}){
 const n=typeof v==='string'?Number(v.replace(',','.')):v;
 if(!Number.isFinite(n)||n<0||(positive&&n===0)||n>1000||Math.abs(n*100-Math.round(n*100))>1e-8) throw new Error('Часы должны быть числом от '+(positive?'0,01':'0')+' до 1000 с точностью 0,01');
 return Math.round(n*100);
}
export const fromInt=(n)=>(n||0)/100;
export const normalize=(s)=>String(s||'').trim().replace(/\s+/g,' ').toLocaleLowerCase('ru');

export function ensurePeriod(db,month){if(!validMonth(month))throw Error('Неверный месяц');run(db,"INSERT OR IGNORE INTO periods(month,status) VALUES(?,'open')",month);}
export function assertOpen(db,month){ensurePeriod(db,month);if(get(db,'SELECT status FROM periods WHERE month=?',month).status!=='open')throw Error('Месяц закрыт для изменений');}
export function monthlyRows(db,month){
 if(!validMonth(month)) throw Error('Неверный месяц');
 const period=get(db,'SELECT * FROM periods WHERE month=?',month);
 if(period?.status==='closed') return all(db,`SELECT teacher_id AS id,teacher_name AS name,department,ped,acc,missed_ped,missed_acc,extra_ped,extra_acc FROM snapshots WHERE month=? ORDER BY department,teacher_name`,month);
 const date=monthEnd(month);
 return all(db,`SELECT t.id,t.name,t.department,
 COALESCE(SUM(CASE WHEN a.category='ped' THEN a.hours ELSE 0 END),0) AS ped,
 COALESCE(SUM(CASE WHEN a.category='acc' THEN a.hours ELSE 0 END),0) AS acc,
 COALESCE((SELECT SUM(hours) FROM adjustments WHERE teacher_id=t.id AND month=? AND kind='missed' AND category='ped'),0) AS missed_ped,
 COALESCE((SELECT SUM(hours) FROM adjustments WHERE teacher_id=t.id AND month=? AND kind='missed' AND category='acc'),0) AS missed_acc,
 COALESCE((SELECT SUM(hours) FROM adjustments WHERE teacher_id=t.id AND month=? AND kind='extra' AND category='ped'),0) AS extra_ped,
 COALESCE((SELECT SUM(hours) FROM adjustments WHERE teacher_id=t.id AND month=? AND kind='extra' AND category='acc'),0) AS extra_acc
 FROM teachers t LEFT JOIN assignments a ON a.teacher_id=t.id AND a.starts_on <= ? AND (a.ends_on IS NULL OR a.ends_on >= ?)
 GROUP BY t.id ORDER BY t.department,t.name`,month,month,month,month,date,date);
}
