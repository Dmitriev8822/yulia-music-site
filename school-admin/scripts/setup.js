import {randomBytes} from 'node:crypto';
import {existsSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve,dirname} from 'node:path';
const file=resolve(process.cwd(),'.env');
if(existsSync(file)){console.error('.env уже существует; настройки не изменены.');process.exitCode=1;}
else {
 const password=randomBytes(18).toString('base64url');
 const text=`ADMIN_USERNAME=admin\nADMIN_PASSWORD=${password}\nSESSION_SECRET=${randomBytes(32).toString('hex')}\nHOST=127.0.0.1\nPORT=3000\nDATA_DIR=./data\n`;
 mkdirSync(dirname(file),{recursive:true}); writeFileSync(file,text,{mode:0o600,flag:'wx'});
 console.log('Создан .env. Логин: admin\nНачальный пароль: '+password+'\nСохраните пароль в менеджере паролей. Для доступа через интернет настройте HTTPS.');
}
