import http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.env.PORT || 3000);
const MAX_ROOMS = 100;
const rooms = new Map();
const clients = new Map();
const server = http.createServer((req,res)=>{
  if (req.url === '/health') { res.writeHead(200,{'content-type':'application/json'}); res.end(JSON.stringify({ok:true,service:'pipa-rj3d-online'})); return; }
  res.writeHead(200,{'content-type':'text/plain; charset=utf-8'}); res.end('Pipa RJ 3D online server');
});
const wss = new WebSocketServer({server,path:'/ws'});
function send(ws,obj){ if(ws.readyState===WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function roomSummary(r){return {id:r.id,name:r.name,map:r.map,capacity:r.capacity,players:r.players.size};}
function broadcastRoomList(){const data=[...rooms.values()].filter(r=>r.players.size>0).map(roomSummary); for(const ws of wss.clients) send(ws,{type:'room_list',rooms:data});}
function broadcast(r,obj,except=null){for(const [ws,p] of r.players){if(ws!==except) send(ws,obj);}}
function leave(ws, removeClient=true){const p=clients.get(ws); if(!p)return; const r=rooms.get(p.roomId); if(r){r.players.delete(ws);broadcast(r,{type:'player_left',player_id:p.id}); if(r.players.size===0) rooms.delete(r.id);} p.roomId=null; if(removeClient) clients.delete(ws); broadcastRoomList();}
wss.on('connection',ws=>{
  clients.set(ws,{id:randomUUID(),name:'Jogador',roomId:null});
  send(ws,{type:'connected',protocol:1});
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw.toString())}catch{return;}
    const p=clients.get(ws); if(!p)return;
    if(m.type==='list_rooms'){broadcastRoomList();return;}
    if(m.type==='create_room'){
      if(p.roomId) leave(ws,false);
      if(rooms.size>=MAX_ROOMS){send(ws,{type:'error',message:'Limite de salas atingido.'});return;}
      const capacity=[2,4,6,8,10,12,16].includes(Number(m.capacity))?Number(m.capacity):4;
      const map=m.map==='campo'?'campo':'rj';
      const name=String(m.name||'Sala do RJ').trim().slice(0,28)||'Sala do RJ';
      const r={id:randomUUID().slice(0,8),name,map,capacity,players:new Map()};
      rooms.set(r.id,r); p.roomId=r.id; p.name=String(m.player_name||'Jogador').slice(0,20); r.players.set(ws,{id:p.id,name:p.name,pos:[0,0,0],kite:[0,0,0],has_kite:false});
      send(ws,{type:'room_created',room:roomSummary(r),player_id:p.id}); broadcastRoomList(); return;
    }
    if(m.type==='join_room'){
      const r=rooms.get(String(m.room_id||'')); if(!r){send(ws,{type:'error',message:'Essa sala não existe mais.'});return;}
      if(r.players.size>=r.capacity){send(ws,{type:'error',message:'Sala cheia.'});return;}
      if(p.roomId) leave(ws,false);
      p.roomId=r.id; p.name=String(m.player_name||'Jogador').slice(0,20); const entry={id:p.id,name:p.name,pos:[0,0,0],kite:[0,0,0],has_kite:false}; r.players.set(ws,entry);
      send(ws,{type:'joined_room',room:roomSummary(r),player_id:p.id,players:[...r.players.values()].filter(x=>x.id!==p.id)});
      broadcast(r,{type:'player_joined',player:entry},ws); broadcastRoomList(); return;
    }
    if(m.type==='state' && p.roomId){
      const r=rooms.get(p.roomId); if(!r)return; const entry=r.players.get(ws); if(!entry)return;
      const vec=(v)=>Array.isArray(v)&&v.length===3?v.map(x=>Number.isFinite(Number(x))?Math.max(-10000,Math.min(10000,Number(x))):0):[0,0,0];
      entry.pos=vec(m.pos); entry.kite=vec(m.kite); entry.has_kite=!!m.has_kite;
      broadcast(r,{type:'state',player_id:p.id,pos:entry.pos,kite:entry.kite,has_kite:entry.has_kite},ws); return;
    }
    if(m.type==='leave_room'){leave(ws);send(ws,{type:'left_room'});return;}
  });
  ws.on('close',()=>leave(ws));
  ws.on('error',()=>leave(ws));
});
server.listen(PORT,'0.0.0.0',()=>console.log(`Pipa RJ online listening on ${PORT}`));
