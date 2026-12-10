import { api } from "/deals-util.js";
import { accountWords } from "/account-words.js";
import { refreshFeedback,signalsHtml } from "/case-signals-model.js";
import { mountResearch } from "/case-research.js";
export async function mountSignals(root,{ws,id,company,onResearchChange}) {
  const base=`/api/crm/${encodeURIComponent(ws)}/deals/${encodeURIComponent(id)}`;
  const signalsRoot=document.createElement("div"), researchRoot=document.createElement("div");
  const panel=root;
  panel.replaceChildren(signalsRoot,researchRoot);
  root=signalsRoot;
  void mountResearch(researchRoot,{ws,id,onChange:data=>{
    if(!researchRoot.isConnected)return;
    const researchFirst=["awaiting_approval","running","done"].includes(data.run?.state);
    if(panel.firstElementChild!==(researchFirst?researchRoot:signalsRoot))panel.replaceChildren(...(researchFirst?[researchRoot,signalsRoot]:[signalsRoot,researchRoot]));
    onResearchChange?.(data);
  }});
  const w=accountWords().signals;
  let data=await api(base+"/signals"),filter="all",message="",refreshing=false;
  const followRefresh=async()=>{
    if(refreshing)return;
    refreshing=true;message=w.refreshQueued;draw();
    try {
      for(let step=0;step<65&&root.isConnected;step++){
        await new Promise(r=>setTimeout(r,2000));
        if(!root.isConnected)return;
        data=await api(base+"/signals");
        if(data.refresh_state!=="queued"){
          message=data.refresh_state==="done"?w.refreshDone:w.error;
          return;
        }
      }
      message=w.refreshQueued;
    } catch {message=w.error;}
    finally{refreshing=false;if(root.isConnected)draw();}
  };
  const draw=()=>{
    root.innerHTML=signalsHtml(data,w,filter,company);
    const status=root.querySelector("[data-signal-error]");
    status.textContent=message;
    const act=async(url,options,button)=>{
      if(button) button.disabled=true;
      try { await api(base+url,options); data=await api(base+"/signals"); draw(); }
      catch { status.textContent=w.error; if(button) button.disabled=false; }
    };
    root.querySelectorAll("[data-signal-filter]").forEach(b=>b.onclick=()=>{
      filter=b.dataset.signalFilter===filter?"all":b.dataset.signalFilter; draw();
      root.querySelector(`[data-signal-filter="${filter}"]`)?.focus();
    });
    for(const [verb,attr] of [["pin","signalPin"],["dismiss","signalDismiss"]]) {
      root.querySelectorAll(`[data-signal-${verb}]`).forEach(b=>b.onclick=()=>act(`/signals/${encodeURIComponent(b.dataset[attr])}/${verb}`,{method:"POST"},b));
    }
    const refresh=root.querySelector("[data-signal-refresh]");
    if(refresh){
      refresh.disabled=refreshing||data.refresh_state==="queued";
      refresh.onclick=async()=>{
        refresh.disabled=true;
        try{await api(base+"/signals/refresh",{method:"POST"});await followRefresh();}
        catch(e){message=refreshFeedback(w,e?.body?.code);draw();}
      };
    }
    const form=root.querySelector("[data-signal-target]");
    if(form) form.onsubmit=e=>{e.preventDefault();void act("/signal-target",{method:"PUT",body:Object.fromEntries(new FormData(form))},form.querySelector("button"));};
  };
  draw();
  if(data.refresh_state==="queued")void followRefresh();
}
