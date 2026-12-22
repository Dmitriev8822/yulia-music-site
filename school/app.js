const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=v=>new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2}).format(Number(v||0));
const today=()=>new Date().toLocaleDateString('sv-SE');
const state={csrf:null,user:'',view:'dashboard',month:today().slice(0,7),data:{},importToken:null,detail:null,request:0};
const titles={dashboard:'Обзор и табель',teachers:'Преподаватели',students:'Ученики',assignments:'Учебная нагрузка',programs:'Программы и нормы',adjustments:'Корректировки месяца',import:'Управление данными',history:'История изменений'};
let modal=null,timer=null;
const labelCat=c=>c==='acc'?'Концертмейстерские':'Педагогические';
const labelKind=k=>k==='missed'?'Пропущенные':'Дополнительные';
function toast(message,error=false){const el=$('#toast');el.textContent=message;el.classList.toggle('error',error);el.hidden=false;clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,5000);}
async function api(path,{method='GET',body}={}){
 const headers={};if(body!==undefined)headers['Content-Type']='application/json';if(method!=='GET')headers['X-CSRF-Token']=state.csrf||'';
 let r;
 try{r=await fetch(path,{method,headers,credentials:'same-origin',body:body===undefined?undefined:JSON.stringify(body)});}catch{throw Error('Не удалось связаться с сервером. Проверьте соединение и настройки Node.js на хостинге.');}
 if(!r.ok){let msg='Ошибка '+r.status;try{msg=(await r.json()).error||msg;}catch{}if(r.status===404&&path.startsWith('/api/'))msg='API не найдено (404). Страница загружена, но Node.js через Passenger не подключён к поддомену.';if(r.status===401){state.csrf=null;$('#login').hidden=false;$('#workspace').hidden=true;}throw Error(msg);}
 return r.headers.get('content-type')?.includes('json')?r.json():r.blob();
}
const opts=(records,selected,emptyLabel='— выбрать —')=>`<option value="">${esc(emptyLabel)}</option>${records.map(x=>`<option value="${x.id}" ${String(x.id)===String(selected)?'selected':''}>${esc(x.name)}${x.department?' · '+esc(x.department):''}</option>`).join('')}`;
const field=(label,content)=>`<label>${label}${content}</label>`;
const input=(key,val='',type='text',attrs='')=>`<input name="${key}" type="${type}" value="${esc(val)}" ${attrs}>`;
const selector=(key,values,val,empty)=>`<select name="${key}">${opts(values,val,empty)}</select>`;
const choose=(key,entries,val)=>`<select name="${key}">${entries.map(([v,t])=>`<option value="${esc(v)}" ${String(v)===String(val)?'selected':''}>${esc(t)}</option>`).join('')}</select>`;
const monthURL=()=>`?month=${encodeURIComponent(state.month)}`;
function content(html){$('#content').innerHTML=html;enhanceTables($('#content'));}
function modalForm(title,html,onsubmit,submitText='Сохранить'){
 if(modal)modal.remove();modal=document.createElement('dialog');
 modal.innerHTML=`<div class="modal-inner"><div class="modal-top"><h2>${esc(title)}</h2><button class="secondary mini" type="button" data-dismiss>Закрыть</button></div><form class="form" id="modalForm">${html}<div class="form-footer"><button type="button" class="secondary" data-dismiss>Отмена</button><button type="submit" class="primary">${esc(submitText)}</button></div></form></div>`;
 document.body.append(modal);modal.querySelectorAll('[data-dismiss]').forEach(x=>x.onclick=()=>modal.close());
 modal.addEventListener('close',()=>{modal.remove();modal=null;});
 modal.querySelector('form').addEventListener('submit',async e=>{e.preventDefault();const btn=modal.querySelector('[type=submit]');btn.disabled=true;const values=Object.fromEntries(new FormData(e.currentTarget));try{await onsubmit(values);modal.close();await refresh();toast('Изменения сохранены');}catch(err){toast(err.message,true);btn.disabled=false;}});
 modal.showModal();
}
async function load(view){
 if(view==='dashboard')return Promise.all([api('/api/overview'+monthURL()),api('/api/adjustments'+monthURL())]);
 if(view==='teachers')return Promise.all([api('/api/teachers'),api('/api/assignments'),api('/api/students')]);
 if(view==='students')return Promise.all([api('/api/students'),api('/api/programs'),api('/api/teachers'),api('/api/assignments')]);
 if(view==='assignments')return Promise.all([api('/api/assignments'),api('/api/teachers'),api('/api/students')]);
 if(view==='programs')return Promise.all([api('/api/programs'),api('/api/rules')]);
 if(view==='adjustments')return Promise.all([api('/api/adjustments'+monthURL()),api('/api/teachers'),api('/api/overview'+monthURL())]);
 if(view==='history')return Promise.all([api('/api/changes')]);
 return [];
}
async function refresh(){
 const view=state.view,request=++state.request;
 $('#pageTitle').textContent=titles[view];$('#periodMonth').closest('.month-control').hidden=!['dashboard','adjustments'].includes(view);$('#periodMonth').value=state.month;
 document.querySelectorAll('.nav').forEach(x=>x.classList.toggle('active',x.dataset.view===view));
 const data=await load(view);if(request!==state.request||view!==state.view)return;state.data[view]=data;
 if(state.detail&&['teachers','students'].includes(view)){personCard();return;}
 ({dashboard,teachers,students,assignments,programs,adjustments,importView,history})[view==='import'?'importView':view]();
}
// Shared table controls: each table has independent filters and ordering.
const tableCollator=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
function filterText(v){return String(v??'').toLocaleLowerCase('ru').replace(/ё/g,'е').trim().replace(/\s+/g,' ');}
function matchesCell(value,query){const v=filterText(value),q=filterText(query);return !q||(q.startsWith('=')?v===q.slice(1).trim():v.includes(q));}
function matchesRow(cells,query,filters){
 const combined=cells.map(filterText).join(' ');
 return filterText(query).split(' ').every(word=>combined.includes(word))&&filters.every(([i,q])=>matchesCell(cells[i],q));
}
function numericCell(v){const s=String(v??'').trim().replace(/[\s\u00a0\u202f]/g,'').replace(',','.');return /^[-+]?\d+(?:\.\d+)?$/.test(s)?Number(s):null;}
function compareCells(a,b){
 const x=numericCell(a),y=numericCell(b);
 if(x!==null&&y!==null)return x-y;
 return tableCollator.compare(String(a??'').trim(),String(b??'').trim());
}
function assignmentStatus(a,date=today()){
 if(a.starts_on>date)return 'Запланировано';
 if(a.ends_on&&a.ends_on<date)return 'Завершено';
 return 'Действует';
}
function studentStatus(s,date=today()){
 if(s.started_on>date)return 'Зачисление запланировано';
 if(s.ended_on&&s.ended_on<date)return 'Завершено';
 return 'Обучается';
}
function activeLoads(rows,date=today()){return rows.filter(a=>assignmentStatus(a,date)==='Действует');}
function loadTotals(rows){
 return rows.reduce((t,a)=>{if(a.category==='acc')t.acc+=Math.round(Number(a.hours)*100);else t.ped+=Math.round(Number(a.hours)*100);return t;},{ped:0,acc:0});
}
function loadSummary(rows){const t=loadTotals(rows);return {ped:t.ped/100,acc:t.acc/100,total:(t.ped+t.acc)/100};}
function table(headers,rows,empty='Записей пока нет'){
 if(!rows.length)return '<div class="empty">'+esc(empty)+'</div>';
 const dataCols=headers.map(h=>!!h&&h!=='Действия');
 const heads=headers.map((h,i)=>'<th scope="col"'+(dataCols[i]?' aria-sort="none"':'')+'>'+(dataCols[i]?'<button type="button" class="table-sort" data-sort-col="'+i+'" aria-label="Сортировать: '+esc(h)+'">'+esc(h)+' <span aria-hidden="true">↕</span></button>':esc(h))+'</th>').join('');
 const fields=headers.map((h,i)=>'<th>'+(dataCols[i]?'<input class="table-column-filter" data-filter-col="'+i+'" aria-label="Фильтр: '+esc(h)+'" placeholder="Фильтр" title="Поиск по столбцу; =значение для точного совпадения">':'')+'</th>').join('');
 return '<div class="data-table"><div class="table-tools"><input type="search" data-table-search aria-label="Поиск по таблице" placeholder="Поиск по таблице"><button type="button" class="secondary mini" data-table-advanced aria-expanded="false">Фильтры</button><button type="button" class="secondary mini" data-table-reset>Сбросить</button><span class="hint table-count" aria-live="polite">Записей: '+rows.filter(r=>!r.includes('class="total-row"')).length+'</span></div><div class="table-wrap"><table><thead><tr>'+heads+'</tr><tr class="table-filters" hidden>'+fields+'</tr></thead><tbody>'+rows.join('')+'</tbody></table></div><p class="hint table-no-results" hidden>Нет записей по выбранным фильтрам.</p><div class="table-pagination" hidden><button type="button" class="secondary mini" data-table-page="prev">Назад</button><span class="hint" data-page-label></span><button type="button" class="secondary mini" data-table-page="next">Далее</button><label class="hint">На странице <select data-table-size><option>50</option><option>100</option><option value="all">Все</option></select></label></div></div>';
}
function tableRows(root){return [...root.querySelectorAll('tbody > tr:not(.total-row)')];}
function tableCells(root,row){const headers=[...root.querySelectorAll('thead tr:first-child th')];return headers.map((h,i)=>h.querySelector('[data-sort-col]')?(row.cells[i]?.textContent||''):'');}
function rememberOrder(root){tableRows(root).forEach((r,i)=>{if(r.dataset.initialOrder===undefined)r.dataset.initialOrder=String(i);});}
function enhanceTables(container){
 for(const root of container.querySelectorAll('.data-table')){
  const rows=tableRows(root);
  for(const input of root.querySelectorAll('[data-filter-col]')){
   const i=Number(input.dataset.filterCol),h=root.querySelectorAll('thead tr:first-child th')[i]?.textContent||'';
   if(!/Отделение|Статус|Категория|Класс|Программа|Роль|Тип|Вид|Должность|Предмет/.test(h))continue;
   const values=[...new Set(rows.map(r=>r.cells[i]?.textContent.trim()).filter(Boolean))].sort(compareCells);
   if(!values.length||values.length>100)continue;
   const select=document.createElement('select');select.className=input.className;select.dataset.filterCol=String(i);select.setAttribute('aria-label',input.getAttribute('aria-label'));
   select.add(new Option('Все',''));for(const v of values)select.add(new Option(v,'='+v));
   input.replaceWith(select);
  }
  applyTableFilters(root);
 }
}
function applyTableFilters(root,{resetPage=false}={}){
 rememberOrder(root);
 const query=root.querySelector('[data-table-search]').value;
 const filters=[...root.querySelectorAll('[data-filter-col]')].map(el=>[Number(el.dataset.filterCol),el.value]);
 const rows=tableRows(root),matching=rows.filter(row=>matchesRow(tableCells(root,row),query,filters));
 const size=root.querySelector('[data-table-size]')?.value||'50',per=size==='all'?Math.max(1,matching.length):Number(size);
 const pages=Math.max(1,Math.ceil(matching.length/per)),page=Math.min(pages,Math.max(1,resetPage?1:Number(root.dataset.page)||1));
 root.dataset.page=String(page);
 const visible=new Set(matching.slice((page-1)*per,page*per));
 for(const row of rows)row.hidden=!visible.has(row);
 root.querySelector('.table-count').textContent='Найдено: '+matching.length+' из '+rows.length;
 root.querySelector('.table-no-results').hidden=matching.length!==0;
 const pagination=root.querySelector('.table-pagination');pagination.hidden=rows.length<=50;
 root.querySelector('[data-page-label]').textContent=page+' / '+pages;
 root.querySelector('[data-table-page="prev"]').disabled=page<=1;
 root.querySelector('[data-table-page="next"]').disabled=page>=pages;
}
function sortTable(root,button){
 rememberOrder(root);
 const col=Number(button.dataset.sortCol),head=button.closest('th');
 const direction=head.getAttribute('aria-sort')==='ascending'?'descending':'ascending';
 for(const b of root.querySelectorAll('[data-sort-col]')){b.closest('th').setAttribute('aria-sort','none');b.querySelector('span').textContent='↕';}
 head.setAttribute('aria-sort',direction);button.querySelector('span').textContent=direction==='ascending'?'↑':'↓';
 const rows=tableRows(root),body=root.querySelector('tbody'),total=body.querySelector('.total-row');
 rows.sort((a,b)=>{const cmp=compareCells(a.cells[col]?.textContent,b.cells[col]?.textContent);return (direction==='ascending'?cmp:-cmp)||Number(a.dataset.initialOrder)-Number(b.dataset.initialOrder);});
 for(const row of rows)body.insertBefore(row,total);
 applyTableFilters(root,{resetPage:true});
}
function resetTable(root){
 rememberOrder(root);
 for(const el of root.querySelectorAll('[data-table-search],[data-filter-col]'))el.value='';
 for(const b of root.querySelectorAll('[data-sort-col]')){b.closest('th').setAttribute('aria-sort','none');b.querySelector('span').textContent='↕';}
 const body=root.querySelector('tbody'),total=body.querySelector('.total-row');
 for(const row of tableRows(root).sort((a,b)=>Number(a.dataset.initialOrder)-Number(b.dataset.initialOrder)))body.insertBefore(row,total);
 applyTableFilters(root,{resetPage:true});
}
function dashboard(){
 const [o,adjustments]=state.data.dashboard,period=o.period,rows=o.rows,tot=rows.reduce((a,r)=>({ped:a.ped+r.ped,acc:a.acc+r.acc}),{ped:0,acc:0}),closed=period.status==='closed';
 const trs=rows.map((r,i)=>`<tr><td>${i+1}</td><td>${personLink('teacher',r.id,r.name)}</td><td>${esc(r.department)}</td><td class="number">${fmt(r.ped)}</td><td class="number">${fmt(r.acc)}</td><td class="number">${fmt(r.missed_ped)}</td><td class="number">${fmt(r.missed_acc)}</td><td class="number">${fmt(r.extra_ped)}</td><td class="number">${fmt(r.extra_acc)}</td></tr>`);
 trs.push(`<tr class="total-row"><td></td><td>ИТОГО по всем</td><td></td><td class="number">${fmt(tot.ped)}</td><td class="number">${fmt(tot.acc)}</td><td colspan="4"></td></tr>`);
 content(`<div class="content-header"><div><h2>Нагрузка за ${esc(o.month)}</h2><p class="muted">Недельные часы на конец месяца; пропуски и дополнения — отдельно за месяц.</p></div><div class="actions"><span class="chip ${closed?'green':'amber'}">${closed?'Период закрыт':'Черновик'}</span><button class="secondary" data-action="go-adjustments">Корректировки</button><button class="secondary" data-action="export">Скачать XLSX</button>${closed?'':`<button class="primary" data-action="close-period">Закрыть месяц</button>`}</div></div><div class="kpi-grid"><div class="kpi"><label>Преподавателей</label><strong>${o.teachers}</strong><span>В справочнике</span></div><div class="kpi"><label>Записей обучения</label><strong>${o.students}</strong><span>На конец выбранного месяца</span></div><div class="kpi"><label>Педагогических часов</label><strong>${fmt(tot.ped)}</strong><span>В неделю</span></div><div class="kpi"><label>Концертмейстерских часов</label><strong>${fmt(tot.acc)}</strong><span>В неделю</span></div></div><section class="panel"><div class="panel-header"><h2>Ежемесячный табель</h2><span class="hint">${rows.length} сотрудников</span></div>${table(['№','Преподаватель','Отделение','Пед., нед.','Конц., нед.','Проп. пед., мес.','Проп. конц., мес.','Доп. пед., мес.','Доп. конц., мес.'],trs)}</section><p class="note">Форма Excel пока предварительная: исходный официальный табель ещё не предоставлен. Недельные часы нельзя складывать с месячными корректировками без утверждённой методики расчёта.</p>`);
}
function personLink(kind,id,name){
 return id?'<button type="button" class="text-link" data-action="open-'+kind+'" data-id="'+Number(id)+'">'+esc(name)+'</button>':esc(name);
}
function teachers(){
 const [arr,loads]=state.data.teachers,active=activeLoads(loads),byTeacher=new Map();
 for(const row of active){if(!byTeacher.has(row.teacher_id))byTeacher.set(row.teacher_id,[]);byTeacher.get(row.teacher_id).push(row);}
 content('<div class="content-header"><p class="muted">Откройте ФИО, чтобы увидеть учеников и часы преподавателя на сегодня.</p><button class="primary" data-action="add-teacher">+ Преподаватель</button></div><section class="panel">'+table(['ФИО','Отделение','Должность','Статус','Ч/нед'],arr.map(x=>'<tr><td>'+personLink('teacher',x.id,x.name)+'</td><td>'+esc(x.department)+'</td><td>'+esc(x.role)+'</td><td><span class="chip '+(x.active?'green':'gray')+'">'+(x.active?'Работает':'Неактивен')+'</span></td><td class="number">'+fmt(loadSummary(byTeacher.get(x.id)||[]).total)+'</td></tr>'))+'</section>');
}
function students(){
 const [arr]=state.data.students;
 content('<div class="content-header"><p class="muted">Откройте ФИО для просмотра предметов, педагогов и действий с обучением.</p><button class="primary" data-action="add-student">+ Ученик</button></div><section class="panel">'+table(['Ученик','Отделение','Программа','Класс','Статус'],arr.map(s=>'<tr><td>'+personLink('student',s.id,s.name)+'</td><td>'+esc(s.department)+'</td><td>'+esc(s.program_name||'Не указана')+'</td><td>'+esc(s.grade)+'</td><td><span class="chip '+(studentStatus(s)==='Обучается'?'green':'gray')+'">'+studentStatus(s)+'</span></td></tr>'))+'</section>');
}
function assignmentRows(arr,{compact=false,kind=''}={}){
 return arr.map(a=>{
  const status=assignmentStatus(a),cells=[];
  if(kind!=='teacher')cells.push(personLink('teacher',a.teacher_id,a.teacher_name));
  if(kind!=='student')cells.push(personLink('student',a.student_id,a.student_name||'Группа / другая работа'));
  cells.push(esc(a.subject),esc(labelCat(a.category)),fmt(a.hours),esc(a.starts_on)+(a.ends_on?' — '+esc(a.ends_on):''),'<span class="chip '+(status==='Действует'?'green':'gray')+'">'+status+'</span>','<button class="secondary mini" data-action="end-assignment" data-id="'+a.id+'">Изменить срок</button>');
  return '<tr>'+cells.map(x=>'<td>'+x+'</td>').join('')+'</tr>';
 });
}
function loadTable(arr,kind=''){
 const headers=[...(kind==='teacher'?[]:['Преподаватель']),...(kind==='student'?[]:['Ученик']),'Предмет','Категория','Ч/нед','Период','Статус','Действия'];
 return table(headers,assignmentRows(arr,{kind}),'Назначений нет');
}
function assignments(){
 const [arr]=state.data.assignments,active=activeLoads(arr),tot=loadSummary(active);
 const old=arr.filter(a=>assignmentStatus(a)!=='Действует');
 content('<div class="content-header"><p class="muted">Действующие недельные часы на сегодня. История и будущие назначения — ниже.</p><button class="primary" data-action="add-assignment">+ Назначить часы</button></div><div class="summary-strip"><span>Педагогические: <strong>'+fmt(tot.ped)+'</strong></span><span>Концертмейстерские: <strong>'+fmt(tot.acc)+'</strong></span><span>Всего: <strong>'+fmt(tot.total)+' ч/нед</strong></span></div><section class="panel">'+loadTable(active)+'</section><details class="panel"><summary>Завершённые и будущие назначения ('+old.length+')</summary>'+loadTable(old)+'</details>');
}
function personCard(){
 const kind=state.view==='teachers'?'teacher':'student',data=state.data[state.view],person=data[0].find(x=>x.id===state.detail.id);
 if(!person){state.detail=null;state.view==='teachers'?teachers():students();return;}
 const loads=kind==='teacher'?data[1]:data[3],related=loads.filter(a=>a[kind+'_id']===person.id),active=activeLoads(related),old=related.filter(a=>assignmentStatus(a)!=='Действует'),tot=loadSummary(active);
 const count=new Set(active.map(a=>a[kind==='teacher'?'student_id':'teacher_id']).filter(Boolean)).size;
 const subject=kind==='teacher'?'учеников (записей обучения)':'преподавателей';
 const description=kind==='teacher'?esc(person.role)+' · '+(person.active?'Работает':'Неактивен'):esc(person.program_name||'Без программы')+' · '+esc(person.grade)+' класс · '+studentStatus(person);
 const dates=kind==='student'?'<p class="hint">Период обучения: '+esc(person.started_on)+(person.ended_on?' — '+esc(person.ended_on):' — по настоящее время')+'</p>':'';
 const notes=kind==='student'&&person.notes?'<p class="hint">'+esc(person.notes)+'</p>':'';
 const transition=kind==='student'&&studentStatus(person)==='Обучается'?'<button class="secondary" data-action="transition" data-id="'+person.id+'">Перевести</button>':'';
 const edit='<button class="secondary" data-action="edit-'+kind+'" data-id="'+person.id+'">Изменить</button>';
 const assign=kind==='teacher'?!!person.active:studentStatus(person)==='Обучается';
 $('#pageTitle').textContent=kind==='teacher'?'Карточка преподавателя':'Карточка ученика';
 content('<div class="content-header"><button class="secondary" data-action="back-list">← К списку</button><div class="actions">'+edit+transition+(assign?'<button class="primary" data-action="add-assignment">+ Назначить часы</button>':'')+'</div></div><section class="panel person-head"><h2>'+esc(person.name)+'</h2><p class="muted">'+esc(person.department||'Отделение не указано')+' · '+description+'</p>'+dates+notes+'<div class="summary-strip"><span><strong>'+count+'</strong> '+subject+'</span><span>Педагогические: <strong>'+fmt(tot.ped)+'</strong></span><span>Концертмейстерские: <strong>'+fmt(tot.acc)+'</strong></span><span>Всего: <strong>'+fmt(tot.total)+' ч/нед</strong></span></div><p class="hint">Действующие назначения на '+today()+'. Групповая нагрузка без привязки к ученику учитывается только у преподавателя.</p></section><section class="panel"><div class="panel-header"><h2>Текущие назначения</h2></div>'+loadTable(active,kind)+'</section><details class="panel"><summary>История и будущие назначения ('+old.length+')</summary>'+loadTable(old,kind)+'</details>');
}
function programs(){
 const [progs,rules]=state.data.programs;
 content(`<div class="content-header"><p class="muted">Правила задают недельные часы по программе, предмету и классу.</p><div class="actions"><button class="secondary" data-action="add-program">+ Программа</button><button class="primary" data-action="add-rule">+ Норма часов</button></div></div><div class="grid-2"><section class="panel"><div class="panel-header"><h2>Учебные программы</h2><span class="hint">${progs.length}</span></div>${table(['Название','Отделение','Тип','Лет'],progs.map(p=>`<tr><td>${esc(p.name)}</td><td>${esc(p.department)}</td><td>${esc(p.kind)}</td><td>${p.duration??'Не указан'}</td></tr>`))}</section><section class="panel"><div class="panel-header"><h2>Нормативы часов</h2><span class="hint">${rules.length}</span></div>${table(['Программа','Класс','Предмет','Роль','Ч/нед'],rules.map(r=>`<tr><td>${esc(r.program_name)}</td><td>${r.grade}</td><td>${esc(r.subject)}</td><td>${esc(labelCat(r.category))}</td><td class="number">${fmt(r.hours)}</td></tr>`))}</section></div><p class="note">Нормы из учебных планов нельзя считать подтверждёнными без проверки конкретной редакции программы. Внесите их в справочник, затем новые ученики будут получать часы автоматически при выборе преподавателя.</p>`);
}
function adjustments(){
 const [arr,teachers,overview]=state.data.adjustments,closed=overview.period.status==='closed';
 content(`<div class="content-header"><p class="muted">Больничные, командировки, замещения и дополнительные часы за выбранный месяц.</p>${closed?`<span class="chip green">Месяц закрыт</span>`:`<button class="primary" data-action="add-adjustment">+ Корректировка</button>`}</div><section class="panel">${table(['Преподаватель','Категория','Вид','Часы / месяц','Причина',''],arr.map(a=>`<tr><td>${esc(a.teacher_name)}</td><td>${esc(labelCat(a.category))}</td><td><span class="chip ${a.kind==='missed'?'amber':'green'}">${esc(labelKind(a.kind))}</span></td><td class="number">${fmt(a.hours)}</td><td>${esc(a.reason)}</td><td>${closed?'':`<button class="danger mini" data-action="del-adjustment" data-id="${a.id}">Удалить</button>`}</td></tr>`),'Корректировок нет')}</section><p class="note">Корректировки не пересчитывают недельную нагрузку. Формула пересчёта недельных часов в месячную оплату уточняется по официальному табелю.</p>`);
}
function importView(){
 state.exchange=null;
 content('<div class="content-header"><p class="muted">Единый формат Excel: выгрузите, отредактируйте и загрузите обратно.</p></div><section class="panel"><div class="panel-header"><h2>Управление данными</h2></div><div class="grid-2"><div><h3>Выгрузка</h3><p class="hint">Все рабочие записи и их ID. Закрытые табели и журнал сохраняются в резервной копии SQLite.</p><p class="space-top"><button class="primary" data-action="data-export">Скачать Excel</button> <button class="secondary" data-action="data-backup">Копия SQLite</button></p></div><form class="form" id="exchangeForm"><div class="upload"><strong>Загрузить Excel того же формата</strong><p class="hint">Не меняйте ID существующих записей. Для новых используйте свободные положительные ID. Удалённые из файла строки не удаляются из базы. Перед записью создаётся резервная копия.</p><input type="file" name="file" accept=".xlsx" required></div><button class="primary" type="submit">Проверить изменения</button></form></div><div id="exchangeResult"></div></section><p class="note">Если база изменилась после выгрузки, скачайте свежий Excel. Для перевода учеников используйте их карточки. Первичный архив нагрузки предварительно преобразуется в единый формат.</p>');
}
async function exchangeUpload(e){
 e.preventDefault();
 // submit is delegated to #content; target is the form, currentTarget is the container.
 const form=e.target,result=$('#exchangeResult'),button=form.querySelector('button[type="submit"]');
 state.exchange=null;
 if(!button||!result)return;
 const originalLabel=button.textContent;
 button.disabled=true;button.textContent='Проверка…';result.textContent='Чтение файла и проверка данных…';
 try{
  const file=form.elements.namedItem('file')?.files?.[0];
  if(!file)throw Error('Выберите Excel-файл');
  if(file.size>10*1024*1024)throw Error('Максимальный размер файла — 10 МБ');
  const base64=await fileBase64(file),p=await api('/api/data/preview',{method:'POST',body:{base64}});
  if($('#exchangeForm')!==form)return;
  state.exchange={base64,hash:p.hash};
  const totals=p.stats.reduce((a,s)=>[a[0]+s.added,a[1]+s.updated], [0,0]);
  result.innerHTML='<div class="progress"><h3>Проверка пройдена</h3>'+table(['Раздел','Новые','Изменённые','Без изменений'],p.stats.map(s=>'<tr><td>'+esc(s.sheet)+'</td><td>'+s.added+'</td><td>'+s.updated+'</td><td>'+s.unchanged+'</td></tr>'))+p.stats.filter(s=>s.changed.length).map(s=>'<details><summary>'+esc(s.sheet)+' — примеры изменений</summary><ul class="list">'+s.changed.map(r=>'<li>'+esc(r.action==='add'?'Добавить':'Обновить')+' #'+r.id+' · '+esc(r.label)+'</li>').join('')+'</ul></details>').join('')+(totals[0]+totals[1]?'<p class="space-top"><button class="primary" data-action="data-commit">Подтвердить импорт</button></p>':'<p>Изменений нет.</p>')+'</div>';
 }catch(err){if($('#exchangeForm')===form){state.exchange=null;toast(err.message,true);result.textContent='Ошибка проверки: '+err.message;}}finally{button.disabled=false;button.textContent=originalLabel;}
}
function history(){
 const [arr]=state.data.history;
 content(`<section class="panel"><div class="panel-header"><h2>Журнал действий</h2><span class="hint">Последние ${arr.length} событий</span></div>${table(['Когда','Кто','Объект','Операция','Подробности'],arr.map(x=>`<tr><td class="nowrap">${esc(x.at)}</td><td>${esc(x.actor)}</td><td>${esc(x.entity)} #${esc(x.entity_id||'')}</td><td>${esc(x.action)}</td><td class="long">${esc(x.details)}</td></tr>`))}</section>`);
}
function teacherDialog(t){modalForm(t?'Изменить преподавателя':'Новый преподаватель',`${field('ФИО',input('name',t?.name,'text','required'))}${field('Отделение',input('department',t?.department,'text','required'))}${field('Должность',input('role',t?.role||'Преподаватель'))}${t?field('Статус',choose('active',[['true','Работает'],['false','Неактивен']],String(!!t.active))):''}`,v=>api(t?'/api/teachers/'+t.id:'/api/teachers',{method:t?'PUT':'POST',body:{...v,active:v.active!=='false'}}));}
function studentDialog(s){
 const [,,teachers]=state.data.students,programs=state.data.students[1];
 const html=`${field('ФИО ученика',input('name',s?.name,'text','required'))}<div class="field-row">${field('Отделение',input('department',s?.department||'','text','required'))}${field('Класс',input('grade',s?.grade||1,'number','min="1" max="12" required '+(s?'readonly':'')))}</div>${field('Программа',selector('program_id',programs,s?.program_id,'Без программы'))}${s?'':field('Преподаватель (для назначения часов по нормам)',selector('teacher_id',teachers,null,'Указать позже'))}<div class="field-row">${field('Дата зачисления',input('started_on',s?.started_on||today(),'date','required '+(s?'readonly':'')))}${s?field('Последний день обучения (необязательно)',input('ended_on',s.ended_on||'','date')):''}</div>${field('Заметка',`<textarea name="notes" maxlength="500">${esc(s?.notes||'')}</textarea>`)}`;
 modalForm(s?'Изменить ученика':'Новый ученик',html,v=>api(s?'/api/students/'+s.id:'/api/students',{method:s?'PUT':'POST',body:v}));
}
function transitionDialog(s){
 const programs=state.data.students[1];
 modalForm('Перевести ученика: '+s.name,`<p class="hint">С указанной даты действующие назначения переносятся на новый класс. Если норма найдена, часы пересчитываются; иначе часы сохраняются с пометкой для проверки.</p>${field('Новый класс',input('grade',s.grade+1,'number','required min="1" max="12"'))}${field('Программа',selector('program_id',programs,s.program_id))}${field('Дата начала нового класса',input('effective_on',today(),'date','required'))}`,async v=>{const r=await api('/api/students/'+s.id+'/transition',{method:'POST',body:v});if(r.requiresReview)toast(`Требуют проверки: ${r.requiresReview} назначений`);},'Перевести');
}
function assignmentDialog(a){
 const d=state.data[state.view];
 const teachers=state.view==='teachers'?d[0]:state.view==='students'?d[2]:d[1];
 const students=state.view==='teachers'?d[2]:state.view==='students'?d[0]:d[2];
 const teacherId=state.view==='teachers'?state.detail?.id:null,studentId=state.view==='students'?state.detail?.id:null;
 if(a){modalForm('Изменить срок назначения',`${field('Окончание (последний день начисления)',input('ends_on',a.ends_on||today(),'date','required'))}${field('Причина',input('reason','','text','required'))}${field('Комментарий',`<textarea name="notes">${esc(a.notes)}</textarea>`)}`,v=>api('/api/assignments/'+a.id,{method:'PUT',body:v}));return;}
 modalForm('Назначить недельные часы',`${field('Преподаватель',selector('teacher_id',teachers.filter(t=>t.active),teacherId))}${field('Ученик (необязательно)',selector('student_id',students.filter(s=>studentStatus(s)!=='Завершено'),studentId,'Групповая или иная нагрузка'))}<div class="field-row">${field('Предмет',input('subject','Специальность','text','required'))}${field('Категория',choose('category',[['ped','Педагогические'],['acc','Концертмейстерские']],'ped'))}</div><div class="field-row three">${field('Часов в неделю',input('hours',1,'number','step="0.01" min="0" max="1000" required'))}${field('С',input('starts_on',today(),'date','required'))}${field('По (необязательно)',input('ends_on','','date'))}</div>${field('Причина / пояснение',`<textarea name="notes"></textarea>`)}`,v=>api('/api/assignments',{method:'POST',body:v}));}
function programDialog(){modalForm('Новая учебная программа',`${field('Название',input('name','','text','required'))}${field('Отделение',input('department','','text','required'))}<div class="field-row">${field('Тип',choose('kind',[['ДПП','ДПП'],['ДОП','ДОП']],'ДПП'))}${field('Срок обучения (лет)',input('duration',8,'number','min="1" max="12" required'))}</div>`,v=>api('/api/programs',{method:'POST',body:v}));}
function ruleDialog(){const [progs]=state.data.programs;modalForm('Норма недельных часов',`${field('Программа',selector('program_id',progs,null))}<div class="field-row">${field('Класс',input('grade',1,'number','min="1" max="12" required'))}${field('Категория',choose('category',[['ped','Педагогические'],['acc','Концертмейстерские']],'ped'))}</div>${field('Предмет',input('subject','Специальность','text','required'))}${field('Часов в неделю',input('hours',2,'number','step="0.01" min="0" required'))}`,v=>api('/api/rules',{method:'POST',body:v}),'Записать норму');}
function adjustmentDialog(){const [,teachers]=state.data.adjustments;modalForm('Корректировка за '+state.month,`${field('Преподаватель',selector('teacher_id',teachers,null))}<div class="field-row">${field('Категория',choose('category',[['ped','Педагогические'],['acc','Концертмейстерские']],'ped'))}${field('Вид',choose('kind',[['extra','Дополнительные часы'],['missed','Пропущенные часы']],'extra'))}</div>${field('Количество часов за месяц',input('hours',1,'number','step="0.01" min="0.01" required'))}${field('Причина',input('reason','','text','required'))}`,v=>api('/api/adjustments',{method:'POST',body:{...v,month:state.month}}));}
async function fileBase64(file){const bytes=new Uint8Array(await file.arrayBuffer());let result='';for(let i=0;i<bytes.length;i+=8192)result+=String.fromCharCode(...bytes.slice(i,i+8192));return btoa(result);}
async function upload(e){e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');const file=form.elements.namedItem('file').files[0];if(!file)return;
 button.disabled=true;try{
  const p=await api('/api/import/preview',{method:'POST',body:{filename:file.name,asOf:form.elements.namedItem('asOf').value,base64:await fileBase64(file)}});
  state.importToken=p.token;
  $('#importResult').innerHTML=`<div class="progress"><h3>Предпросмотр импорта</h3><p>${p.students} строк учащихся, ${p.assignments} назначений часов</p><p class="hint">${esc(p.asOf)} · ${p.summary.length} листов</p>${table(['Лист','Преподаватель','Строк'],p.summary.map(s=>`<tr><td>${esc(s.sheet)}</td><td>${esc(s.teacher)}</td><td>${s.students}</td></tr>`))}${p.noticesTotal?`<p class="warning"><strong>${p.noticesTotal} замечаний</strong> (показаны первые ${p.notices.length})</p><details><summary>Посмотреть замечания</summary><ul class="list">${p.notices.map(n=>`<li>${esc(n)}</li>`).join('')}</ul></details>`:'<p>Замечаний нет</p>'}<p class="space-top"><button class="primary" data-action="commit-import">Подтвердить импорт</button></p></div>`;
 }catch(err){toast(err.message,true);}finally{button.disabled=false;}
}
async function actions(e){
 const btn=e.target.closest('[data-action]');if(!btn)return;
 const action=btn.dataset.action,record=Number(btn.dataset.id);btn.disabled=true;
 try{
  const d=state.data[state.view];
  if(action==='data-export'||action==='data-backup'){
   const backup=action==='data-backup',blob=await api(backup?'/api/data/backup':'/api/data/export'),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=backup?'dshi.sqlite':'dshi-data.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }else if(action==='data-commit'){
   if(!state.exchange)throw Error('Сначала проверьте файл');if(!confirm('Записать проверенные изменения?'))return;
   const r=await api('/api/data/commit',{method:'POST',body:state.exchange});state.exchange=null;
   $('#exchangeResult').innerHTML='<p class="success-note">Импорт завершён. '+(r.backup?'Резервная копия создана.':'Изменений нет.')+'</p>';toast('Данные сохранены');
  }else if(action==='open-teacher'||action==='open-student'){
   state.view=action==='open-teacher'?'teachers':'students';state.detail={id:record};await refresh();
  }else if(action==='back-list'){
   state.detail=null;await refresh();
  }else if(action==='go-adjustments'){
   state.view='adjustments';state.detail=null;await refresh();
  }else if(action==='add-teacher')teacherDialog();
  else if(action==='edit-teacher')teacherDialog(d[0].find(x=>x.id===record));
  else if(action==='add-student')studentDialog();
  else if(action==='edit-student')studentDialog(d[0].find(x=>x.id===record));
  else if(action==='transition')transitionDialog(d[0].find(x=>x.id===record));
  else if(action==='add-assignment')assignmentDialog();
  else if(action==='end-assignment')assignmentDialog((state.view==='teachers'?d[1]:state.view==='students'?d[3]:d[0]).find(x=>x.id===record));
  else if(action==='add-program')programDialog();
  else if(action==='add-rule')ruleDialog();
  else if(action==='add-adjustment')adjustmentDialog();
  else if(action==='del-adjustment'&&confirm('Удалить корректировку? Действие останется в журнале.')){await api('/api/adjustments/'+record,{method:'DELETE'});await refresh();toast('Корректировка удалена');}
  else if(action==='close-period'&&confirm(`Закрыть ${state.month}? После закрытия корректировки месяца станут недоступны, а табель зафиксируется.`)){await api('/api/periods/close',{method:'POST',body:{month:state.month}});await refresh();toast('Месяц закрыт и зафиксирован');}
  else if(action==='export'){
   const blob=await api('/api/export'+monthURL());const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='tabel-'+state.month+'.xlsx';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }else if(action==='commit-import'){
   if(!state.importToken)throw Error('Сначала проверьте файл');if(!confirm('Создать преподавателей, учеников и назначения?'))return;
   const r=await api('/api/import/commit',{method:'POST',body:{token:state.importToken}});state.importToken=null;toast(`Импорт: ${r.teachers} преподавателей, ${r.students} учеников, ${r.assignments} назначений`);$('#importResult').innerHTML=`<p class="success-note">Импорт выполнен: ${r.teachers} преподавателей, ${r.students} учеников, ${r.assignments} назначений. Проверьте неоднозначные случаи вручную.</p>`;
  }
 }catch(err){toast(err.message,true);}finally{btn.disabled=false;}
}
async function enter(){const me=await api('/api/me');state.csrf=me.csrf;state.user=me.user;$('#login').hidden=true;$('#workspace').hidden=false;$('#currentUser').textContent=me.user;await refresh();}
$('#loginForm').addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,button=form.querySelector('button');button.disabled=true;const originalLabel=button.textContent;button.textContent='Проверка входа…';$('#loginError').hidden=true;
 try{const b=Object.fromEntries(new FormData(form));const r=await api('/api/login',{method:'POST',body:b});state.csrf=r.csrf;await enter();}catch(err){$('#loginError').textContent=err.message;$('#loginError').hidden=false;}finally{button.disabled=false;button.textContent=originalLabel;}
});
$('#navigation').addEventListener('click',async e=>{const b=e.target.closest('[data-view]');if(!b)return;state.view=b.dataset.view;state.detail=null;state.importToken=null;try{await refresh();}catch(err){toast(err.message,true);}});
$('#periodMonth').addEventListener('change',async e=>{state.month=e.target.value;try{await refresh();}catch(err){toast(err.message,true);}});
$('#logout').addEventListener('click',async()=>{try{await api('/api/logout',{method:'POST'});}finally{state.csrf=null;$('#workspace').hidden=true;$('#login').hidden=false;}});
$('#content').addEventListener('click',actions);
$('#content').addEventListener('submit',e=>{if(e.target.id==='exchangeForm')exchangeUpload(e);});
$('#content').addEventListener('input',e=>{
 if(!e.target.matches('[data-table-search],[data-filter-col]'))return;
 const root=e.target.closest('.data-table');if(root)applyTableFilters(root,{resetPage:true});
});
$('#content').addEventListener('click',e=>{
 const button=e.target.closest('[data-sort-col],[data-table-reset],[data-table-advanced],[data-table-page]');if(!button)return;
 const root=button.closest('.data-table');if(!root)return;
 if(button.hasAttribute('data-table-reset'))resetTable(root);
 else if(button.hasAttribute('data-table-advanced')){const filters=root.querySelector('.table-filters');filters.hidden=!filters.hidden;button.setAttribute('aria-expanded',String(!filters.hidden));}
 else if(button.hasAttribute('data-table-page')){root.dataset.page=String((Number(root.dataset.page)||1)+(button.dataset.tablePage==='next'?1:-1));applyTableFilters(root);}
 else sortTable(root,button);
});
$('#content').addEventListener('change',e=>{
 if(!e.target.matches('[data-table-size],[data-filter-col]'))return;
 const root=e.target.closest('.data-table');if(root)applyTableFilters(root,{resetPage:true});
});
$('#periodMonth').value=state.month;
$('#jsStatus').hidden=true;
enter().catch(async(err)=>{
 $('#login').hidden=false;$('#workspace').hidden=true;
 if(err.message.includes('API не найдено')||err.message.includes('Не удалось связаться')){
  $('#loginError').textContent=err.message;$('#loginError').hidden=false;
 }
});
