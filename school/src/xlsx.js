// Minimal OOXML XLSX reader/writer. No external packages or macros are executed.
// Supports the tabular .xlsx exports used by this project; does not parse legacy .xls.
import {inflateRawSync,deflateRawSync} from 'node:zlib';
import {posix} from 'node:path';

const escapeXml=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const unescapeXml=s=>String(s??'').replace(/&#x([\da-f]+);/gi,(_,x)=>String.fromCodePoint(parseInt(x,16))).replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(+n)).replace(/&(amp|lt|gt|quot|apos);/g,(_,n)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}[n]));
function attr(tag,name){const m=tag.match(new RegExp('(?:^|\\s)'+name.replace(':','\\:')+'\\s*=\\s*["\']([^"\']*)["\']'));return m?unescapeXml(m[1]):null;}
const textTags=(xml)=>[...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m=>unescapeXml(m[1])).join('');
function crc32(buf){let c=0xffffffff;for(const b of buf){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}

export function unzipFiles(input){
 const buf=Buffer.isBuffer(input)?input:Buffer.from(input);
 if(buf.length>20*1024*1024)throw Error('Максимальный размер файла — 20 МБ');
 let eocd=-1;for(let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--)if(buf.readUInt32LE(i)===0x06054b50){eocd=i;break;}
 if(eocd<0)throw Error('Повреждённый архив XLSX');
 const count=buf.readUInt16LE(eocd+10),off=buf.readUInt32LE(eocd+16);
 if(count>2000)throw Error('Слишком много объектов в XLSX');
 let ptr=off,total=0;const out=new Map();
 for(let i=0;i<count;i++){
  if(ptr+46>buf.length||buf.readUInt32LE(ptr)!==0x02014b50)throw Error('Повреждён каталог XLSX');
  const method=buf.readUInt16LE(ptr+10),crc=buf.readUInt32LE(ptr+16),size=buf.readUInt32LE(ptr+20),rawSize=buf.readUInt32LE(ptr+24),nameLen=buf.readUInt16LE(ptr+28),extLen=buf.readUInt16LE(ptr+30),commentLen=buf.readUInt16LE(ptr+32),loc=buf.readUInt32LE(ptr+42);
  const name=buf.subarray(ptr+46,ptr+46+nameLen).toString('utf8'); ptr+=46+nameLen+extLen+commentLen;
  if(!name||name.includes('..')||name.startsWith('/'))continue;
  if(!name.endsWith('/')){
   if(loc+30>buf.length||buf.readUInt32LE(loc)!==0x04034b50)throw Error('Некорректный XLSX');
   const start=loc+30+buf.readUInt16LE(loc+26)+buf.readUInt16LE(loc+28);
   if(start+size>buf.length||rawSize>30*1024*1024)throw Error('Некорректный размер вложения XLSX');
   let data=buf.subarray(start,start+size);
   if(method===8)data=inflateRawSync(data,{maxOutputLength:Math.max(1,rawSize)});else if(method!==0)throw Error('Неподдерживаемое сжатие XLSX');
   if(data.length!==rawSize||crc32(data)!==crc)throw Error('Ошибка контрольной суммы XLSX');
   total+=data.length;if(total>100*1024*1024)throw Error('Слишком большой распакованный XLSX');
   out.set(name,data);
  }
 }
 return out;
}
function readXml(files,path){const d=files.get(path);if(!d)throw Error('В XLSX не найден '+path);return d.toString('utf8').replace(/<(\/?)[A-Za-z_][\w.-]*:(?=[A-Za-z_])/g,'<$1');}
function colIndex(name){let n=0;for(const c of name.toUpperCase())n=n*26+c.charCodeAt(0)-64;return n-1;}
function colName(n){let out='';for(n++;n;n=Math.floor((n-1)/26))out=String.fromCharCode(65+(n-1)%26)+out;return out;}
export function readXlsx(buffer){
 const files=unzipFiles(buffer), wb=readXml(files,'xl/workbook.xml'), rels=readXml(files,'xl/_rels/workbook.xml.rels');
 const relationships=new Map();for(const m of rels.matchAll(/<Relationship\b[^>]*\/?\s*>/g)){relationships.set(attr(m[0],'Id'),attr(m[0],'Target'));}
 let strings=[];if(files.has('xl/sharedStrings.xml')){
  const xml=readXml(files,'xl/sharedStrings.xml');strings=[...xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map(x=>textTags(x[1]));
 }
 const sheets=[];
 for(const m of wb.matchAll(/<sheet\b[^>]*\/?\s*>/g)){
  const tag=m[0],id=attr(tag,'r:id'),target=relationships.get(id);if(!target)continue;
  const path=target.startsWith('/')?target.slice(1):posix.normalize(posix.join('xl',target));
  const xml=readXml(files,path),rows=[];
  for(const rowMatch of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)){
   const rowTag=rowMatch[1],rowNo=+(attr(rowTag,'r')||rows.length+1);
   if(rowNo>20000)throw Error('Слишком много строк');
   const cells=[];
   for(const c of (rowMatch[2]||'').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
    const tag=c[1],body=c[2]||'',pos=attr(tag,'r'),type=attr(tag,'t')||'',idx=pos?colIndex((pos.match(/^[A-Z]+/i)||[''])[0]):cells.length;
    if(idx<0||idx>300)continue;
    let val=null;
    if(type==='inlineStr')val=textTags(body);
    else{const v=body.match(/<v[^>]*>([\s\S]*?)<\/v>/)?.[1];
      if(v!==undefined){val=type==='s'?strings[+v]??'':type==='str'||type==='e'?unescapeXml(v):type==='b'?v==='1':Number(v);if(typeof val==='number'&&!Number.isFinite(val))val=null;}
    }
    cells[idx]=val;
   }
   rows[rowNo-1]=cells;
  }
  sheets.push({name:attr(tag,'name')||'Лист',rows});
 }
 if(!sheets.length)throw Error('В XLSX отсутствуют читаемые листы');
 return sheets;
}
export function zip(files){
 let offset=0;const locals=[],centrals=[];
 for(const [name,contents] of Object.entries(files)){
  const raw=Buffer.from(contents),content=deflateRawSync(raw),nameBuf=Buffer.from(name),crc=crc32(raw);
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(8,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(content.length,18);local.writeUInt32LE(raw.length,22);local.writeUInt16LE(nameBuf.length,26);
  locals.push(local,nameBuf,content);
  const dir=Buffer.alloc(46);dir.writeUInt32LE(0x02014b50,0);dir.writeUInt16LE(20,4);dir.writeUInt16LE(20,6);dir.writeUInt16LE(8,10);dir.writeUInt32LE(crc,16);dir.writeUInt32LE(content.length,20);dir.writeUInt32LE(raw.length,24);dir.writeUInt16LE(nameBuf.length,28);dir.writeUInt32LE(offset,42);
  centrals.push(dir,nameBuf);offset+=local.length+nameBuf.length+content.length;
 }
 const central=Buffer.concat(centrals),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(Object.keys(files).length,8);end.writeUInt16LE(Object.keys(files).length,10);end.writeUInt32LE(central.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...locals,central,end]);
}
export function writeXlsx(sheets){
 const files={};
 const sheetXml=[];
 for(const [i,sheet] of sheets.entries()){
  const rows=sheet.rows.map((row,idx)=>{
   const cells=row.map((v,j)=>{
    if(v===null||v===undefined||v==='')return '';
    const c=colName(j)+(idx+1),style=idx===0?' s="1"':typeof v==='number'?' s="2"':'';
    if(typeof v==='number')return `<c r="${c}"${style}><v>${v}</v></c>`;
    if(typeof v==='boolean')return `<c r="${c}" t="b"><v>${v?1:0}</v></c>`;
    return `<c r="${c}"${style} t="inlineStr"><is><t xml:space="preserve">${escapeXml(v)}</t></is></c>`;
   }).join('');return `<row r="${idx+1}"${idx===0?' ht="30" customHeight="1"':''}>${cells}</row>`;
  }).join('');
  const cols=sheet.widths?.length?`<cols>${sheet.widths.map((w,j)=>`<col min="${j+1}" max="${j+1}" width="${w}" customWidth="1"/>`).join('')}</cols>`:'';
  const xml=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/>${cols}<sheetData>${rows}</sheetData><autoFilter ref="A1:${colName(Math.max(0,(sheet.rows[0]||[]).length-1))}${Math.max(1,sheet.rows.length)}"/></worksheet>`;
  files[`xl/worksheets/sheet${i+1}.xml`]=xml;
  sheetXml.push(`<sheet name="${escapeXml(sheet.name.slice(0,31))}" sheetId="${i+1}" r:id="rId${i+1}"/>`);
 }
 files['[Content_Types].xml']=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`;
 files['_rels/.rels']=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
 files['xl/workbook.xml']=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetXml.join('')}</sheets></workbook>`;
 files['xl/_rels/workbook.xml.rels']=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
 files['xl/styles.xml']=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Aptos"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Aptos"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF17365D"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;
 return zip(files);
}
