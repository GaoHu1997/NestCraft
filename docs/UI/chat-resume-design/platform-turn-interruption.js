/* 静态合成场景，只在明确 query 选择时展示；不接入业务。 */
(function(){
  const query=new URLSearchParams(location.search);
  if(query.get('scenario')!=='platform-interrupted')return;
  document.documentElement.dataset.turnDesign='true';
  document.getElementById('platform-turn-stage').hidden=false;
  setTheme(query.get('theme')==='dark'?'dark':'light');
  const scenes=['interrupted','tool-unknown','long','new-message','completed'];
  const select=document.getElementById('turn-scene');
  window.turnDemo={sends:0,modelRequests:0,toolExecutions:0};
  function show(value){
    const scene=scenes.includes(value)?value:'interrupted';
    select.value=scene;
    document.getElementById('turn-notice').hidden=scene==='completed';
    document.getElementById('turn-completed-answer').hidden=scene!=='completed';
    document.getElementById('turn-new-user').hidden=scene!=='new-message';
    document.getElementById('turn-new-answer').hidden=scene!=='new-message';
    document.getElementById('turn-reason').textContent=scene==='tool-unknown'
      ?'上一轮有工具调用结果尚未核实。原问题和调用记录已保留，未自动重新执行；需先在原操作记录中对账。'
      :'应用在上一轮回复完成前退出。原问题已保留，未自动重新发送。可输入新的消息继续。';
    document.getElementById('turn-history').replaceChildren();
    if(scene==='long'){
      for(let i=0;i<16;i++){
        const msg=document.createElement('div');msg.className='msg assistant';
        const bubble=document.createElement('div');bubble.className='bubble';
        bubble.textContent='已保存的历史说明 '+(i+1)+'：这是合成滚动夹具，用于检查消息位置、嵌套滚动和输入草稿保持，不代表真实执行。';
        msg.append(bubble);document.getElementById('turn-history').append(msg);
      }
      document.getElementById('turn-draft').value=Array.from({length:20},(_,i)=>'尚未发送的草稿第'+(i+1)+'行').join('\n');
    }else document.getElementById('turn-draft').value='先说明当前登录超时的行为。';
    document.getElementById('turn-messages').scrollTop=0;
    document.documentElement.dataset.turnScene=scene;
  }
  select.addEventListener('change',()=>show(select.value));
  document.getElementById('turn-send').addEventListener('click',()=>{
    const input=document.getElementById('turn-draft');
    if(!input.value.trim())return;
    const user=document.getElementById('turn-new-user');
    user.querySelector('.bubble').textContent=input.value;user.hidden=false;
    document.getElementById('turn-new-answer').hidden=false;
    input.value='';window.turnDemo.sends++;
  });
  show(query.get('state'));
})();
