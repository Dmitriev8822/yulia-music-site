import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const begin=source.indexOf('function assignmentStatus'),end=source.indexOf('function table(headers',begin);
const ctx={today:()=> '2026-12-22'};
runInNewContext(source.slice(begin,end),ctx);
test('date boundaries and planned assignments',()=>{
 assert.equal(ctx.assignmentStatus({starts_on:'2026-12-23'}),'Запланировано');
 assert.equal(ctx.assignmentStatus({starts_on:'2026-09-01',ends_on:'2026-12-22'}),'Действует');
 assert.equal(ctx.assignmentStatus({starts_on:'2026-09-01',ends_on:'2026-12-21'}),'Завершено');
 assert.equal(ctx.studentStatus({started_on:'2027-01-01'}),'Зачисление запланировано');
});
test('summaries exclude inactive assignments and preserve decimal hours',()=>{
 const rows=[{starts_on:'2026-09-01',hours:1.1,category:'ped'},{starts_on:'2026-12-22',hours:2.2,category:'ped'},{starts_on:'2026-01-01',hours:0.5,category:'acc'},{starts_on:'2027-01-01',hours:5,category:'ped'}];
 const t=ctx.loadSummary(ctx.activeLoads(rows));
 assert.equal(t.ped,3.3);assert.equal(t.acc,0.5);assert.equal(t.total,3.8);
});
