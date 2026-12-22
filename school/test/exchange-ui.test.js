import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=readFileSync(new URL('../app.js',import.meta.url),'utf8');
const handler=source.slice(source.indexOf('async function exchangeUpload(e){'),source.indexOf('function history(){'));
const listener=source.split('\n').find(l=>l.includes("addEventListener('submit'")&&l.includes("exchangeForm"));
function setup({file={size:1024},failure=false}={}){
 const button={disabled:false,textContent:'Проверить изменения'},result={textContent:'',innerHTML:''};
 const form={id:'exchangeForm',querySelector:()=>button,elements:{namedItem:()=>({files:file?[file]:[]})}};
 let callback,requests=0,prevented=false;
 const container={addEventListener:(_,fn)=>{callback=fn;}};
 const state={exchange:null},context={state,$:s=>({'#content':container,'#exchangeResult':result,'#exchangeForm':form}[s]),fileBase64:async()=> 'eA==',api:async(path,opts)=>{requests++;assert.equal(path,'/api/data/preview');assert.equal(opts.body.base64,'eA==');if(failure)throw Error('Сбой API');return {hash:'hash',stats:[{sheet:'Ученики',added:1,updated:0,unchanged:0,changed:[]}]};},toast:()=>{},table:()=>'<table></table>',esc:String};
 runInNewContext(handler+'\n'+listener,context);
 // Real delegated event: currentTarget is not the form and has no elements.
 const submit=()=>context.exchangeUpload({target:form,currentTarget:container,preventDefault(){prevented=true;}});
 return {submit,button,result,state,get requests(){return requests;},get prevented(){return prevented;},callback};
}
test('delegated Excel submit reaches API and shows confirmation',async()=>{
 const t=setup();assert.equal(typeof t.callback,'function');
 await t.submit();assert.equal(t.prevented,true);assert.equal(t.requests,1);
 assert.equal(t.state.exchange.hash,'hash');assert.match(t.result.innerHTML,/Подтвердить импорт/);
 assert.equal(t.button.disabled,false);assert.equal(t.button.textContent,'Проверить изменения');
});
test('Excel upload reports API error without leaving button disabled',async()=>{
 const t=setup({failure:true});await t.submit();assert.match(t.result.textContent,/Сбой API/);assert.equal(t.state.exchange,null);assert.equal(t.button.disabled,false);
});
test('missing Excel file is handled before API request',async()=>{
 const t=setup({file:null});await t.submit();assert.match(t.result.textContent,/Выберите Excel-файл/);assert.equal(t.requests,0);assert.equal(t.button.disabled,false);
});
