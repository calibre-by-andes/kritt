import { api } from "/deals-util.js";
import { accountWords } from "/account-words.js";
import { researchHtml } from "/case-research-model.js";
export async function mountResearch(root,{ws,id,onChange}) {
  const w=accountWords().research, path=`/api/crm/${encodeURIComponent(ws)}/deals/${encodeURIComponent(id)}/research`;
  let data,preview=null,timer=null;
  const values={focus:"",competitors:"",fresh:false};
  const load=async()=>{data=await api(path);onChange?.(data);};
  const error=()=>{const box=root.querySelector("[data-research-error]");if(box)box.textContent=w.error;else root.textContent=w.error;};
  const draw=()=>{
    clearTimeout(timer);
    root.innerHTML=researchHtml(data,w,preview,values);
    const act=async(fn)=>{try{await fn();await load();draw();}catch{error();}};
    const form=root.querySelector("[data-research-preview]");
    if(form)form.onsubmit=e=>{e.preventDefault();void act(async()=>{
      const fields=new FormData(form), q=new URLSearchParams();
      values.focus=String(fields.get("focus")??"");
      values.competitors=String(fields.get("competitors")??"");
      values.fresh=fields.get("fresh")==="on";
      q.set("focus",values.focus);
      for(const word of values.competitors.split(",").map(x=>x.trim()).filter(Boolean).slice(0,5))q.append("competitor",word);
      preview=await api(path+"/brief?"+q);
    });};
    const review=root.querySelector("[data-research-review]");
    if(review)review.onclick=()=>act(async()=>{preview=await api(path+"/brief?request="+encodeURIComponent(data.run.id));});
    const start=root.querySelector("[data-research-start]");
    if(start)start.onclick=()=>{start.disabled=true;return act(async()=>{
      const pending=data.run?.state==="awaiting_approval";
      await api(path+(pending?"/"+encodeURIComponent(data.run.id)+"/approve":""),{method:"POST",body:{preview_hash:preview.preview_hash,...(!pending?{fresh:values.fresh}:{})}});
      preview=null;
    }).finally(()=>{start.disabled=false;});};
    root.querySelectorAll("[data-research-action]").forEach(b=>b.onclick=()=>act(async()=>{
      await api(path+"/"+encodeURIComponent(data.run.id)+"/"+b.dataset.researchAction,{method:"POST",body:{}});preview=null;
    }));
    root.querySelectorAll("[data-finding-action]").forEach(b=>b.onclick=()=>act(async()=>{
      await api(path+"/"+encodeURIComponent(data.run.id)+"/findings/"+encodeURIComponent(b.dataset.finding)+"/"+b.dataset.findingAction,{method:"POST",body:{}});
    }));
    schedulePoll();
  };
  const schedulePoll=()=>{
    if(["running","queued"].includes(data.run?.state))timer=setTimeout(async()=>{
      if(!root.isConnected)return;
      const previous=data;
      try{
        await load();
        if(!root.isConnected)return;
        if(previous.run?.state!==data.run?.state||previous.run?.id!==data.run?.id||previous.can_write!==data.can_write||previous.available!==data.available){preview=null;draw();}
        else schedulePoll();
      }catch{error();schedulePoll();}
    },5000);
  };
  try{await load();draw();}catch{error();}
}
