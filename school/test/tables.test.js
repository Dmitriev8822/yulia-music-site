import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const source=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const start=source.indexOf('const tableCollator='),end=source.indexOf('function dashboard()',start);
const ctx={esc:s=>String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;')};
runInNewContext(source.slice(start,end),ctx);
test('sort numeric Russian values and Cyrillic strings',()=>{
 assert.ok(ctx.compareCells('2,5','10')<0);
 assert.ok(ctx.compareCells('1 073,5','900')>0);
 assert.ok(ctx.compareCells('2026-09-01','2026-12-01')<0);
 assert.ok(ctx.compareCells('Иванов','Петров')<0);
});
test('global and individual filters combine, with exact match and ё normalization',()=>{
 const cells=['Семёнов','Фортепианное','2','Работает'];
 assert.equal(ctx.matchesRow(cells,'семенов фортепианное',[[2,'=2'],[3,'работает']]),true);
 assert.equal(ctx.matchesRow(cells,'семенов',[[2,'=12']]),false);
 assert.equal(ctx.matchesRow(cells,'',[[1,'синтезатор']]),false);
});
test('table renders independent controls for every data column and leaves action column alone',()=>{
 const html=ctx.table(['ФИО','Класс','Действия'],['<tr><td>А</td><td>2</td><td></td></tr>','<tr class="total-row"><td>ИТОГО</td></tr>']);
 assert.match(html,/data-table-search/);
 assert.match(html,/data-sort-col="0"/);
 assert.match(html,/data-filter-col="1"/);
 assert.doesNotMatch(html,/data-sort-col="2"/);
 assert.match(html,/Записей: 1/);
});
