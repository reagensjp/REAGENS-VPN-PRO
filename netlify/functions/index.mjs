import { timingSafeEqual, createHash, createHmac } from 'node:crypto';

const OWNER = 'reagensjp', REPO = 'REAGENS-VPN-PRO', USER = 1593021399;
const TARGETS = {'/actualizar_pro':['pro','REAGENS VPN PRO'], '/actualizar_5g':['5g','REAGENS VPN PRO 5G '], '/actulizar_5g':['5g','REAGENS VPN PRO 5G ']};
const LIMIT = 512*1024, COMMAND_TTL=600, ROOT = `https://api.github.com/repos/${OWNER}/${REPO}`;
const API = `https://api.telegram.org/bot${process.env.BOT_TOKEN}/`;
function constant(a,b){let x=Buffer.from(a||''), y=Buffer.from(b||'');return x.length>0 && x.length===y.length && timingSafeEqual(x,y)}
function webhookSecret(){return createHmac('sha256',process.env.BOT_TOKEN).update('reagens-vpn-pro:telegram-webhook:v1').digest('hex')}
function command(text){const t=(text||'').trim().split(/\s+/)[0]?.toLowerCase()||''; const [cmd,bot,...more]=t.split('@'); if(more.length || (bot && bot!=='github2_bot'))return null; return TARGETS[cmd]||null;}
async function tg(method, data){let r=await fetch(API+method,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(10000)});let j=await r.json();if(!r.ok || !j.ok)throw Error('telegram');return j.result;}
async function tell(text){return tg('sendMessage',{chat_id:USER,text,disable_web_page_preview:true});}
async function gh(path, method='GET', data){let r=await fetch(ROOT+path,{method,headers:{Authorization:`Bearer ${process.env.GITHUB_TOKEN}`,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'reagens-update-webhook','content-type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(12000)});if(!r.ok){let e=Error('github');e.status=r.status;e.endpoint=path.startsWith('/git/matching-refs')?'matching-refs':path.startsWith('/git/ref/heads/main')?'read-main':path==='/git/refs'?'create-ref':path.startsWith('/git/refs/heads/')?'delete-ref':path.startsWith('/contents/')?'contents':'other';throw e}return r.status===204?null:await r.json();}
async function pendingRefs(){const data=await gh('/git/matching-refs/heads/telegram-await-');return data.filter(x=>/^refs\/heads\/telegram-await-(pro|5g)-\d+$/.test(x.ref));}
async function clearPending(){for(const ref of await pendingRefs())await gh('/git/refs/heads/'+ref.ref.slice('refs/heads/'.length),'DELETE');}
async function setPending(mode,date){await clearPending();const main=await gh('/git/ref/heads/main');await gh('/git/refs','POST',{ref:'refs/heads/telegram-await-'+mode+'-'+date,sha:main.object.sha});}
async function currentPending(){let refs=await pendingRefs();if(refs.length!==1)return null;let m=refs[0].ref.match(/^refs\/heads\/telegram-await-(pro|5g)-(\d+)$/);if(!m)return null;let age=Math.floor(Date.now()/1000)-Number(m[2]);if(age<0||age>COMMAND_TTL)return null;return Object.values(TARGETS).find(x=>x[0]===m[1])||null;}
async function download(doc){if(!Number.isSafeInteger(doc.file_size)||doc.file_size<1||doc.file_size>LIMIT)throw Error('size');const f=await tg('getFile',{file_id:doc.file_id});if(typeof f.file_path!=='string'||f.file_path.startsWith('/')||f.file_path.split('/').includes('..'))throw Error('file');const url=`https://api.telegram.org/file/bot${process.env.BOT_TOKEN}/${f.file_path.split('/').map(encodeURIComponent).join('/')}`;const r=await fetch(url,{signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('file');let bytes=Buffer.from(await r.arrayBuffer());if(bytes.length!==doc.file_size||bytes.length>LIMIT)throw Error('size');return bytes;}
async function updateFile(doc, selected){const data=await download(doc),path=selected[1],p='/contents/'+encodeURIComponent(path);const existing=await gh(p+'?ref=main');if(existing.type!=='file'||existing.path!==path)throw Error('target');const encoded=data.toString('base64');if((existing.content||'').replace(/\s/g,'')===encoded)return false;try{await gh(p,'PUT',{message:'Actualizar '+path.trimEnd()+' desde Telegram',content:encoded,sha:existing.sha,branch:'main'});}catch(e){if(e.status!==409)throw e;}const actual=await gh(p+'?ref=main');const digest = b=>createHash('sha256').update(b).digest('hex');if(actual.path!==path||digest(Buffer.from((actual.content||'').replace(/\s/g,''),'base64'))!==digest(data))throw Error('verification');return true;}
export async function processMessage(msg){if(msg?.from?.id!==USER||msg?.chat?.id!==USER||msg?.chat?.type!=='private')return;if(!msg.document){let selected=command(msg.text);if(!selected){await tell('Usa /actualizar_pro o /actualizar_5g y envia el archivo como documento.');return;}if(!Number.isSafeInteger(msg.date)||Math.floor(Date.now()/1000)-msg.date>COMMAND_TTL){await tell('Ese comando ya vencio. Envia el comando nuevamente y luego el documento.');return;}await setPending(selected[0],msg.date);await tell('Listo para '+selected[1].trimEnd()+'. Envia el archivo como documento dentro de 10 minutos; actualizare main directamente, sin revision.');return;}
let selected=command(msg.caption);if(!selected && !msg.caption)selected=await currentPending();if(!selected){await tell('Primero envia /actualizar_pro o /actualizar_5g; tambien puedes incluir el comando en el texto del documento.');return;}
let changed;try{changed=await updateFile(msg.document,selected);}catch(e){if(e.message==='size'){await tell('El documento debe pesar entre 1 byte y 512 KB. No se publico.');return;}throw e;}
const url=`https://github.com/${OWNER}/${REPO}/blob/main/${encodeURIComponent(selected[1])}`;
await tell(changed?'Actualizacion completada y verificada: '+selected[1].trimEnd()+' esta en main. Enlace: '+url:'El archivo ya era identico al publicado en main: '+url);await clearPending();
}
export default async (req)=>{
 const url=new URL(req.url);
 if(req.method!=='POST')return new Response('Not found',{status:404});
 // The only administration route is this authenticated setup call. The webhook itself
 // carries Telegram's independent secret header and never receives the GitHub token.
 if(constant(req.headers.get('authorization'),`Bearer ${process.env.GITHUB_TOKEN}`)){
  if(url.searchParams.get('verify')==='read-only'){
   try{const result=await gh('/contents/'+encodeURIComponent('REAGENS VPN PRO')+'?ref=main');return Response.json({authorized:true,repository_readable:result.type==='file'&&result.path==='REAGENS VPN PRO'});}
   catch(e){console.error('GitHub read-only verification failed',Number.isInteger(e.status)?e.status:'no-status');return new Response('GitHub verification failed',{status:502});}
  }
  if(url.searchParams.get('verify')==='write-test'){
   const branch='zapia-permission-check-'+Date.now(), file='.zapia-permission-check';let created=false;
   try{const main=await gh('/git/ref/heads/main');await gh('/git/refs','POST',{ref:'refs/heads/'+branch,sha:main.object.sha});created=true;const written=await gh('/contents/'+file,'PUT',{message:'Temporary permission check',content:Buffer.from('temporary check').toString('base64'),branch});const check=await gh('/contents/'+file+'?ref='+branch);if(check.path!==file)throw Error('verification');await gh('/contents/'+file,'DELETE',{message:'Remove temporary permission check',sha:check.sha,branch});await gh('/git/refs/heads/'+branch,'DELETE');created=false;return Response.json({authorized:true,temporary_branch_write:true,temporary_branch_removed:true});}
   catch(e){if(created)try{await gh('/git/refs/heads/'+branch,'DELETE');}catch{}console.error('GitHub temporary write verification failed',Number.isInteger(e.status)?e.status:'no-status',e.endpoint||'other');return new Response('Temporary GitHub write verification failed',{status:502});}
  }
  try{const result=await tg('setWebhook',{url:url.origin+'/telegram',secret_token:webhookSecret(),allowed_updates:['message'],max_connections:1,drop_pending_updates:false});return Response.json({ok:true,webhook_set:result,drop_pending_updates:false});}
  catch(e){console.error('Webhook registration failed');return new Response('Registration failed',{status:502});}
 }
 if(!constant(req.headers.get('x-telegram-bot-api-secret-token'),webhookSecret()))return new Response('Forbidden',{status:403});
 try{const update=await req.json();await processMessage(update.message);return new Response('ok');}
 catch(e){console.error('Webhook processing failed', ['size','telegram','github','file','target','verification'].includes(e.message) ? e.message : 'internal', Number.isInteger(e.status) ? e.status : 'no-status',e.endpoint||'none');return new Response('retry',{status:503});}
};
