import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.PORT || 3000);
const MAX_ROOMS = 100;
const rooms = new Map();
const clients = new Map();
const ADMIN_EMAIL = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const ADMIN_BOOTSTRAP_SECRET = String(process.env.ADMIN_BOOTSTRAP_SECRET || '');
const TOKEN_SECRET = String(process.env.TOKEN_SECRET || '');
const ACCOUNT_STORE_PATH = process.env.ACCOUNT_STORE_PATH || './data/accounts.json';
const accounts = new Map();
function loadAccounts(){
  try { const data=JSON.parse(fs.readFileSync(ACCOUNT_STORE_PATH,'utf8')); for(const a of data) if(a&&a.email) accounts.set(a.email,a); }
  catch(e){ if(e.code!=='ENOENT') console.error('Falha lendo contas:',e.message); }
}
function saveAccounts(){
  fs.mkdirSync(path.dirname(path.resolve(ACCOUNT_STORE_PATH)),{recursive:true});
  const tmp=ACCOUNT_STORE_PATH+'.tmp'; fs.writeFileSync(tmp,JSON.stringify([...accounts.values()],null,2),{mode:0o600}); fs.renameSync(tmp,ACCOUNT_STORE_PATH);
}
function passwordHash(password,salt){ return scryptSync(password,salt,64).toString('hex'); }
function safeEqual(a,b){ try { const x=Buffer.from(String(a),'hex'), y=Buffer.from(String(b),'hex'); return x.length===y.length&&timingSafeEqual(x,y); } catch { return false; } }
function makeToken(email){ return createHmac('sha256',TOKEN_SECRET).update(email+':pipa-rj3d').digest('hex'); }
function publicProfile(a){ return {email:a.email,is_admin:!!a.is_admin,coins:a.coins||0,level:a.level||1,cuts:a.cuts||0,flights:a.flights||0,relo:a.relo||0,xp:a.xp||0}; }
loadAccounts();
if(!ADMIN_EMAIL || !ADMIN_BOOTSTRAP_SECRET || !TOKEN_SECRET) console.warn('Configure ADMIN_EMAIL, ADMIN_BOOTSTRAP_SECRET e TOKEN_SECRET antes de liberar o servidor.');
const server = http.createServer((req,res)=>{
  if (req.url === '/health') { res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify({ok:true,service:'pipa-rj3d-online',accounts:accounts.size,authConfigured:!!(ADMIN_EMAIL&&ADMIN_BOOTSTRAP_SECRET&&TOKEN_SECRET)})); return; }
  res.writeHead(200,{'content-type':'text/plain; charset=utf-8'}); res.end('Pipa RJ 3D online server');
});
const wss = new WebSocketServer({server,path:'/ws'});
function send(ws,obj){ if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function roomSummary(r){return {id:r.id,name:r.name,map:r.map,capacity:r.capacity,players:r.players.size};}
function broadcastRoomList(){const data=[...rooms.values()].filter(r=>r.players.size>0).map(roomSummary); for(const ws of wss.clients) send(ws,{type:'room_list',rooms:data});}
function broadcast(r,obj,except=null){for(const [ws,p] of r.players){if(ws!==except) send(ws,obj);}}
function vec3(v){return Array.isArray(v)&&v.length===3?v.map(n=>Number.isFinite(Number(n))?Number(n):0):[0,0,0];}
function segmentDistance(p1,p2,q1,q2){
  const d1=p2.map((v,i)=>v-p1[i]), d2=q2.map((v,i)=>v-q1[i]), r=p1.map((v,i)=>v-q1[i]);
  const dot=(a,b)=>a.reduce((sum,v,i)=>sum+v*b[i],0);
  const a=dot(d1,d1), e=dot(d2,d2), f=dot(d2,r); let s=0,t=0;
  if(a<=1e-8&&e<=1e-8)return Math.hypot(...r);
  if(a<=1e-8)t=Math.max(0,Math.min(1,f/e));
  else {const c=dot(d1,r); if(e<=1e-8)s=Math.max(0,Math.min(1,-c/a)); else {const b=dot(d1,d2),den=a*e-b*b;if(Math.abs(den)>1e-8)s=Math.max(0,Math.min(1,(b*f-c*e)/den));t=(b*s+f)/e;if(t<0){t=0;s=Math.max(0,Math.min(1,-c/a));}else if(t>1){t=1;s=Math.max(0,Math.min(1,(b-c)/a));}}}
  const c1=p1.map((v,i)=>v+d1[i]*s),c2=q1.map((v,i)=>v+d2[i]*t); return Math.hypot(...c1.map((v,i)=>v-c2[i]));
}
function ropeGap(a,b){let best=Infinity;for(let i=0;i<a.length-1;i++)for(let j=0;j<b.length-1;j++)best=Math.min(best,segmentDistance(a[i],a[i+1],b[j],b[j+1]));return best;}
function endDuel(r,winner,loser){
  if(!r.duel)return; const duel=r.duel; r.duel=null; r.duelCooldown=Date.now()+1800;
  const winnerEntry=[...r.players.values()].find(p=>p.id===winner);
  const loserEntry=[...r.players.values()].find(p=>p.id===loser);
  if(loserEntry) loserEntry.has_kite=false;
  broadcast(r,{type:'duel_end',duel_id:duel.id,winner_id:winner,loser_id:loser});
  // Publica imediatamente o estado sem pipa para impedir que um pacote antigo a ressuscite.
  if(loserEntry) broadcast(r,{type:'state',player_id:loser,pos:loserEntry.pos,kite:loserEntry.kite,has_kite:false,yaw:loserEntry.yaw,palette:loserEntry.palette,kite_rotation:loserEntry.kite_rotation,line_color:loserEntry.line_color,kite_velocity:[0,0,0],line_length:loserEntry.line_length,tension:0,pulling:false,releasing:false,launch:0,tie:0,running:loserEntry.running,tail_style:loserEntry.tail_style,spool_rotation:loserEntry.spool_rotation,tail_points:[],tail_rotations:[],rope_points:[],line_power:loserEntry.line_power});
}
function maybeStartDuel(r){
  if(r.duel||Date.now()<(r.duelCooldown||0))return;
  const entries=[...r.players.values()].filter(p=>p.has_kite&&p.rope_points.length>=2&&p.rope_points.some((pt,i)=>i>0&&Math.hypot(pt[0]-p.rope_points[i-1][0],pt[1]-p.rope_points[i-1][1],pt[2]-p.rope_points[i-1][2])>0.05));
  for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
    const a=entries[i],b=entries[j]; if(ropeGap(a.rope_points,b.rope_points)<0.42){
      let contact=[0,0,0]; const pa=a.rope_points[Math.floor(a.rope_points.length/2)],pb=b.rope_points[Math.floor(b.rope_points.length/2)];contact=pa.map((v,k)=>(v+pb[k])*0.5);
      r.duel={id:randomUUID(),a:a.id,b:b.id,started:Date.now(),scoreA:0,scoreB:0,lastTick:Date.now()};
      broadcast(r,{type:'duel_start',duel_id:r.duel.id,player_a:a.id,player_b:b.id,contact}); return;
    }
  }
}
function leave(ws, removeClient=true){const p=clients.get(ws); if(!p)return; const r=rooms.get(p.roomId); if(r){r.players.delete(ws); if(r.duel&&(r.duel.a===p.id||r.duel.b===p.id)) r.duel=null; broadcast(r,{type:'player_left',player_id:p.id}); if(r.players.size===0) rooms.delete(r.id);} p.roomId=null; if(removeClient) clients.delete(ws); broadcastRoomList();}
wss.on('connection',ws=>{
  clients.set(ws,{id:randomUUID(),name:'Jogador',roomId:null,account:null});
  send(ws,{type:'connected',protocol:2});
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw.toString())}catch{return;}
    const p=clients.get(ws); if(!p)return;
    if(m.type==='register' || m.type==='login'){
      if(!ADMIN_EMAIL || !ADMIN_BOOTSTRAP_SECRET || !TOKEN_SECRET){send(ws,{type:'auth_error',message:'Servidor ainda não configurado: o administrador precisa definir as variáveis de segurança no Render.'});return;}
      const email=String(m.email||'').trim().toLowerCase(); const password=String(m.password||'');
      if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8 || password.length>128){send(ws,{type:'auth_error',message:'Informe um e-mail válido e senha com pelo menos 8 caracteres.'});return;}
      let a=accounts.get(email);
      if(m.type==='register'){
        if(a){send(ws,{type:'auth_error',message:'Este e-mail já possui cadastro. Entre na sua conta.'});return;}
        const isAdminEmail=!!ADMIN_EMAIL && email===ADMIN_EMAIL;
        if(isAdminEmail && (!ADMIN_BOOTSTRAP_SECRET || String(m.admin_setup_secret||'')!==ADMIN_BOOTSTRAP_SECRET)){
          send(ws,{type:'auth_error',message:'A conta de administrador precisa do código de configuração definido pelo dono do servidor.'});return;
        }
        const salt=randomUUID().replace(/-/g,'');
        a={email,salt,password_hash:passwordHash(password,salt),is_admin:isAdminEmail,coins:0,level:1,cuts:0,flights:0,relo:0,xp:0,created_at:Date.now()};
        accounts.set(email,a); saveAccounts();
      } else {
        if(!a || !safeEqual(passwordHash(password,a.salt),a.password_hash)){send(ws,{type:'auth_error',message:'E-mail ou senha incorretos.'});return;}
        // O privilégio nunca é aceito do cliente; vem apenas da configuração e do cadastro protegido.
        a.is_admin=!!a.is_admin && email===ADMIN_EMAIL;
      }
      p.account=email; p.name=email.split('@')[0].slice(0,20)||'Jogador';
      send(ws,{type:'auth_success',token:makeToken(email),profile:publicProfile(a)}); return;
    }
    if(m.type==='list_rooms'){ if(!p.account){send(ws,{type:'error',message:'Faça login para acessar o modo online.'});return;} broadcastRoomList();return;}
    if(m.type==='profile'){ if(!p.account){send(ws,{type:'auth_error',message:'Faça login primeiro.'});return;} send(ws,{type:'profile',profile:publicProfile(accounts.get(p.account))});return; }
    if(m.type==='admin_add_coins'){
      if(!p.account || !accounts.get(p.account)?.is_admin || p.account!==ADMIN_EMAIL){send(ws,{type:'error',message:'Acesso administrativo negado.'});return;}
      const amount=Math.max(0,Math.min(1000000,Math.floor(Number(m.amount)||0))); const a=accounts.get(p.account); a.coins=(a.coins||0)+amount; saveAccounts(); send(ws,{type:'profile',profile:publicProfile(a)}); return;
    }
    if(m.type==='stat_event'){
      if(!p.account){send(ws,{type:'auth_error',message:'Faça login primeiro.'});return;}
      const a=accounts.get(p.account); const now=Date.now();
      if(!p.lastStatAt || now-p.lastStatAt>1500){
        p.lastStatAt=now; const event=String(m.event||'');
        if(event==='flight') a.flights=(a.flights||0)+1;
        else if(event==='relo') a.relo=(a.relo||0)+1;
        else if(event==='cut'){a.cuts=(a.cuts||0)+1;a.xp=(a.xp||0)+100;a.level=1+Math.floor((a.xp||0)/500);}
        else return;
        saveAccounts(); send(ws,{type:'profile',profile:publicProfile(a)});
      } return;
    }
    if(m.type==='create_room'){
      if(!p.account){send(ws,{type:'error',message:'Faça login para criar uma sala.'});return;}
      if(p.roomId) leave(ws,false);
      if(rooms.size>=MAX_ROOMS){send(ws,{type:'error',message:'Limite de salas atingido.'});return;}
      const capacity=[2,4,6,8,10,12,16].includes(Number(m.capacity))?Number(m.capacity):4;
      const map=m.map==='campo'?'campo':'rj';
      const name=String(m.name||'Sala do RJ').trim().slice(0,28)||'Sala do RJ';
      const r={id:randomUUID().slice(0,8),name,map,capacity,players:new Map(),duel:null,duelCooldown:0};
      rooms.set(r.id,r); p.roomId=r.id; p.name=String(m.player_name||'Jogador').slice(0,20); r.players.set(ws,{id:p.id,name:p.name,pos:[0,0,0],kite:[0,0,0],has_kite:false,yaw:0,palette:0,kite_rotation:[0,0,0,1],line_color:[0.95,0.9,0.8],kite_velocity:[0,0,0],line_length:34,tension:0,pulling:false,releasing:false,launch:0,tie:0,running:false,tail_style:0,tail_points:[],tail_rotations:[],rope_points:[],line_power:0.8,spool_rotation:0});
      send(ws,{type:'room_created',room:roomSummary(r),player_id:p.id}); broadcastRoomList(); return;
    }
    if(m.type==='join_room'){
      if(!p.account){send(ws,{type:'error',message:'Faça login para entrar em uma sala.'});return;}
      const r=rooms.get(String(m.room_id||'')); if(!r){send(ws,{type:'error',message:'Essa sala não existe mais.'});return;}
      if(r.players.size>=r.capacity){send(ws,{type:'error',message:'Sala cheia.'});return;}
      if(p.roomId) leave(ws,false);
      p.roomId=r.id; p.name=String(m.player_name||'Jogador').slice(0,20); const entry={id:p.id,name:p.name,pos:[0,0,0],kite:[0,0,0],has_kite:false,yaw:0,palette:0,kite_rotation:[0,0,0,1],line_color:[0.95,0.9,0.8],kite_velocity:[0,0,0],line_length:34,tension:0,pulling:false,releasing:false,launch:0,tie:0,running:false,tail_style:0,tail_points:[],tail_rotations:[],rope_points:[],line_power:0.8,spool_rotation:0}; r.players.set(ws,entry);
      send(ws,{type:'joined_room',room:roomSummary(r),player_id:p.id,players:[...r.players.values()].filter(x=>x.id!==p.id)});
      broadcast(r,{type:'player_joined',player:entry},ws); broadcastRoomList(); return;
    }
    if(m.type==='state' && p.roomId){
      const r=rooms.get(p.roomId); if(!r)return; const entry=r.players.get(ws); if(!entry)return;
      const vec=(v)=>Array.isArray(v)&&v.length===3?v.map(x=>Number.isFinite(Number(x))?Math.max(-10000,Math.min(10000,Number(x))):0):[0,0,0];
      const quat=(v)=>Array.isArray(v)&&v.length===4?v.map(x=>Number.isFinite(Number(x))?Math.max(-1,Math.min(1,Number(x))):0):[0,0,0,1];
      const rgb=(v)=>Array.isArray(v)&&v.length>=3?v.slice(0,3).map(x=>Number.isFinite(Number(x))?Math.max(0,Math.min(1,Number(x))):1):[0.95,0.9,0.8];
      entry.pos=vec(m.pos); entry.kite=vec(m.kite); entry.has_kite=!!m.has_kite; entry.yaw=Number.isFinite(Number(m.yaw))?Number(m.yaw):0; entry.palette=Math.max(0,Math.min(11,Number(m.palette)||0));
      entry.kite_rotation=quat(m.kite_rotation); entry.line_color=rgb(m.line_color);
      entry.kite_velocity=vec(m.kite_velocity);
      entry.line_length=Number.isFinite(Number(m.line_length))?Math.max(0,Math.min(300,Number(m.line_length))):34;
      entry.tension=Number.isFinite(Number(m.tension))?Math.max(0,Math.min(1,Number(m.tension))):0;
      entry.pulling=!!m.pulling; entry.releasing=!!m.releasing;
      entry.launch=Number.isFinite(Number(m.launch))?Math.max(0,Math.min(5,Number(m.launch))):0;
      entry.tie=Number.isFinite(Number(m.tie))?Math.max(0,Math.min(1,Number(m.tie))):0;
      entry.running=!!m.running; entry.tail_style=Math.max(0,Math.min(3,Number(m.tail_style)||0));
      entry.spool_rotation=Number.isFinite(Number(m.spool_rotation))?Number(m.spool_rotation):0;
      entry.tail_points=Array.isArray(m.tail_points)?m.tail_points.slice(0,30).map(vec):[];
      entry.tail_rotations=Array.isArray(m.tail_rotations)?m.tail_rotations.slice(0,30).map(vec):[];
      entry.rope_points=Array.isArray(m.rope_points)?m.rope_points.slice(0,32).map(vec):[];
      entry.line_power=Number.isFinite(Number(m.line_power))?Math.max(0.2,Math.min(1.5,Number(m.line_power))):0.8;
      broadcast(r,{type:'state',player_id:p.id,pos:entry.pos,kite:entry.kite,has_kite:entry.has_kite,yaw:entry.yaw,palette:entry.palette,kite_rotation:entry.kite_rotation,line_color:entry.line_color,kite_velocity:entry.kite_velocity,line_length:entry.line_length,tension:entry.tension,pulling:entry.pulling,releasing:entry.releasing,launch:entry.launch,tie:entry.tie,running:entry.running,tail_style:entry.tail_style,spool_rotation:entry.spool_rotation,tail_points:entry.tail_points,tail_rotations:entry.tail_rotations,rope_points:entry.rope_points,line_power:entry.line_power},ws);
      if(r.duel){
        const d=r.duel; const a=[...r.players.values()].find(x=>x.id===d.a), b=[...r.players.values()].find(x=>x.id===d.b);
        if(!a||!b||!a.has_kite||!b.has_kite){if(a&&b)endDuel(r,a.has_kite?a.id:b.id,a.has_kite?b.id:a.id);else r.duel=null;}
      } else maybeStartDuel(r);
      return;
    }
    if(m.type==='leave_room'){leave(ws);send(ws,{type:'left_room'});return;}
  });
  ws.on('close',()=>leave(ws));
  ws.on('error',()=>leave(ws));
});
setInterval(()=>{
  const now=Date.now();
  for(const r of rooms.values()){
    const d=r.duel; if(!d)continue;
    const a=[...r.players.values()].find(p=>p.id===d.a), b=[...r.players.values()].find(p=>p.id===d.b);
    if(!a||!b||!a.has_kite||!b.has_kite){if(a&&b)endDuel(r,a?.has_kite?a.id:b.id,a?.has_kite?b.id:a.id);else r.duel=null;continue;}
    const dt=Math.min(0.25,Math.max(0,(now-d.lastTick)/1000)); d.lastTick=now;
    const powerA=a.line_power+(a.pulling?0.72:0)+(a.tension*0.12);
    const powerB=b.line_power+(b.pulling?0.72:0)+(b.tension*0.12);
    d.scoreA+=powerA*dt; d.scoreB+=powerB*dt;
    if(now-d.started>=3400){
      let winner=d.scoreA===d.scoreB?(Math.random()<0.5?d.a:d.b):(d.scoreA>d.scoreB?d.a:d.b);
      endDuel(r,winner,winner===d.a?d.b:d.a);
    }
  }
},100);
server.listen(PORT,'0.0.0.0',()=>console.log(`Pipa RJ online listening on ${PORT}`));
