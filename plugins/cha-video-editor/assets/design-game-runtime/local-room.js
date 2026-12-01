// CHA-ve local room adapter for the OpenMotion co-op client. Game rules remain in editable logic.js.
import * as rules from './logic.js';
const match=window.name.match(/^cha-seat-(\d+)-(\d+)$/);
const seat=match?Number(match[1]):0,count=match?Number(match[2]):1,ids=Array.from({length:count},(_,i)=>'player-'+(i+1));
const self=ids[seat];let socket,state,clock=0,running=false;
const ctx={tick:0,now:0,random(){return .5;}};
function receive(packet){if(packet.type==='input'&&seat===0){const id=ids[packet.seat];if(id&&state&&rules.validateAction(state,id,packet.action,ctx))state=rules.applyAction(state,id,packet.action,ctx);}else if(packet.type==='start'&&seat===0){running=true;}else if(packet.type==='state'&&packet.seat===seat){socket?.onmessage?.({data:JSON.stringify({type:'state',view:packet.view,tick:packet.tick})});}}
function send(packet){if(count===1)return receive(packet);parent.postMessage({type:'cha-room-relay',packet},'*');}
addEventListener('message',e=>{if(e.source===parent&&e.data?.type==='cha-room-packet')receive(e.data.packet);});
export class LocalRoomSocket{
 static OPEN=1;readyState=1;
 constructor(){socket=this;setTimeout(()=>this.onopen?.(),0);}
 send(value){const msg=JSON.parse(value);
 if(msg.type==='join'){this.onmessage?.({data:JSON.stringify({type:'joined',playerId:self,room:'local',players:ids.map(id=>({id,name:id})),maxPlayers:4,reconnectToken:self})});if(seat===0&&!state){state=rules.setup(ctx,ids);setInterval(()=>{if(!running)return;ctx.tick=++clock;ctx.now=clock*1000/rules.meta.tickRate;state=rules.applyAction(state,null,{type:'tick'},ctx);for(let i=0;i<count;i++)send({type:'state',seat:i,tick:clock,view:rules.viewFor(state,ids[i],ctx)});},1000/rules.meta.tickRate);}return;}
 if(msg.type==='start')send({type:'start',seat});if(msg.type==='input')send({type:'input',seat,action:msg.action});}
 close(){this.readyState=3;}
}
