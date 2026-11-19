import { env } from 'cloudflare:workers';
import { getChatGPTUser, chatGPTSignInPath, chatGPTSignOutPath } from '../../chatgpt-auth';
import { AccountStore, RequestError } from '../../../lib/account-store';
import { predict } from '../../../lib/prediction.js';
export const dynamic = 'force-dynamic';
const reply = (data: unknown, status=200) => Response.json(data,{status,headers:{'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});
async function handle(request: Request) {
  try {
    const path=new URL(request.url).pathname;
    const method=request.method;
    if(method==='GET' && path==='/api/health') return reply({status:'ok',mode:'cloud',storage:'D1'});
    if(method!=='GET') {
      const origin=request.headers.get('origin');
      if(origin && origin!==new URL(request.url).origin) throw new RequestError('Cross-origin writes are not accepted.',403);
    }
    const user=await getChatGPTUser();
    if(!env.DB) throw new Error('Database binding is unavailable.');
    const store=new AccountStore(env.DB);
    const profile=user ? await store.profile(user.userId) : null;
    if(method==='GET' && path==='/api/account') return reply({mode:'cloud',authenticated:!!user,profile,identity:user?{name:user.displayName,email:user.email}:null,signin:chatGPTSignInPath('/workspace.html'),signout:chatGPTSignOutPath('/workspace.html')});
    if(!user) throw new RequestError('Sign in to continue.',401);
    let data:any={};
    if(method==='POST'||method==='PATCH') {
      const raw=await request.text();
      if(raw.length>1000000) throw new RequestError('Request is too large.');
      try { data=JSON.parse(raw); } catch { throw new RequestError('Expected valid JSON.'); }
      if(!data||Array.isArray(data)||typeof data!=='object') throw new RequestError('Expected a JSON object.');
    }
    if(path==='/api/account' && ['POST','PATCH'].includes(method)) return reply(await store.saveProfile(user.userId,user.email,data));
    if(!profile) throw new RequestError('Create your Avela profile first.',403);
    if(path==='/api/records' && method==='GET') return reply(await store.list(user.userId));
    if(path==='/api/records' && method==='POST') return reply(await store.create(user.userId,data),201);
    if(path==='/api/predict' && method==='POST') {
      try { return reply(predict(data.features)); } catch(e) { throw new RequestError((e as Error).message); }
    }
    const match=path.match(/^\/api\/records\/([^/]+)$/);
    if(match && method==='PATCH') return reply(await store.update(user.userId,match[1],data));
    if(match && method==='DELETE') return reply(await store.remove(user.userId,match[1]));
    throw new RequestError('Not found.',404);
  } catch(e) {
    if(e instanceof RequestError) return reply({error:e.message},e.status);
    console.error('Avela API failed',e);
    return reply({error:'The request could not be completed. Please try again.'},500);
  }
}
export {handle as GET,handle as POST,handle as PATCH,handle as DELETE};
