(() => {
if(!localStorage.getItem("session_id")){const bytes=new Uint8Array(18);crypto.getRandomValues(bytes);localStorage.setItem("session_id",Array.from(bytes,b=>b.toString(36).padStart(2,"0")).join(""));}
const key="bsms_auth_session",grid=document.getElementById("gamesGrid"),search=document.getElementById("gameSearch"),filters=document.getElementById("azFilters"),user=document.getElementById("globalUserBtn");
let games=[],letter="All",auth=null;
const reportOverlay=document.getElementById("reportGameOverlay"),reportForm=document.getElementById("reportGameForm"),reportProblem=document.getElementById("reportGameProblem"),reportSteps=document.getElementById("reportGameSteps"),reportMessage=document.getElementById("reportGameMessage"),reportName=document.getElementById("reportGameName"),reportSubmit=document.getElementById("reportGameSubmit");
let reportGameId="";

// Broken-game reports go to the same bug report queue as /support?type=bug,
// so staff see them in the admin console under Reports & Requests.
function reportSignedIn(){return !!(auth&&auth.loggedIn&&auth.uid)}
function reportSessionId(){return (localStorage.getItem("session_id")||"").trim()}
function notify(text){let el=document.getElementById("gameToast");if(!el){el=document.createElement("div");el.id="gameToast";el.className="game-toast";el.setAttribute("role","status");document.body.append(el)}el.textContent=text;el.classList.add("show");clearTimeout(el._timer);el._timer=setTimeout(()=>{el.classList.remove("show")},4000)}
function setReportMessage(text,kind){if(!reportMessage)return;reportMessage.textContent=text||"";reportMessage.className="report-game-message"+(kind?" "+kind:"");reportMessage.hidden=!text}
function openReport(name,id){
  if(!reportSignedIn()){notify("Sign in to report a broken game.");setTimeout(()=>{location.href="/accounts#signin"},900);return}
  reportGameId=id;reportName.textContent=name||"Untitled game";reportProblem.value="";reportSteps.value="";
  reportForm.hidden=false;reportSubmit.disabled=false;reportSubmit.textContent="Submit bug report";
  setReportMessage("");reportOverlay.classList.add("show");setTimeout(()=>reportProblem.focus(),80);
}
async function submitReport(e){
  e.preventDefault();
  if(!reportSignedIn()){reportOverlay.classList.remove("show");notify("Sign in to report a broken game.");setTimeout(()=>{location.href="/accounts#signin"},900);return}
  const description=reportProblem.value.trim();
  if(description.length<10){setReportMessage("Please add a little more detail (at least 10 characters).","error");reportProblem.focus();return}
  reportSubmit.disabled=true;reportSubmit.textContent="Submitting…";
  try{
    const res=await fetch("/api/reports",{method:"POST",headers:{"Content-Type":"application/json","X-Session-ID":reportSessionId()},body:JSON.stringify({type:"bug",category:"games",title:("Broken game: "+(reportName.textContent||"Untitled game")).slice(0,120),description,steps:reportSteps.value.trim(),page:"/g/"+encodeURIComponent(reportGameId)})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw Error(data.error||"Your report could not be saved. Please try again.");
    reportForm.hidden=true;
    setReportMessage("Report sent to the BSMS Web team. Reference: "+(data.reportId||"saved")+".","success");
    notify("Bug report sent. Thank you!");
  }catch(err){setReportMessage(err&&err.message?err.message:"Your report could not be saved. Please try again.","error")}
  finally{reportSubmit.disabled=false;reportSubmit.textContent="Submit bug report"}
}

function readAuth(){try{auth=JSON.parse(localStorage.getItem(key)||"null")}catch{auth=null}user.replaceChildren();if(auth&&auth.loggedIn&&auth.pfp){const i=document.createElement("img");i.src=auth.pfp;i.alt="Account";user.append(i);user.style.border="none"}else if(auth&&auth.loggedIn){user.textContent=String(auth.displayName||auth.username||"?").charAt(0).toUpperCase();user.style.border="2px solid var(--border)"}else{user.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>';user.style.border="2px solid var(--border)"}}
user.addEventListener("click",()=>{if(!auth||!auth.loggedIn){location.href="/accounts#signup";return}document.getElementById("accPopupName").textContent=auth.displayName||auth.username||"Account";document.getElementById("accPopupUser").textContent=auth.username||"";const a=document.getElementById("accPopupAvatar");a.replaceChildren();if(auth.pfp){const i=document.createElement("img");i.src=auth.pfp;i.alt="";i.style.cssText="width:100%;height:100%;object-fit:cover";a.append(i)}else a.textContent=String(auth.displayName||auth.username||"?").charAt(0).toUpperCase();document.getElementById("accountPopup").classList.add("show")});
addEventListener("storage",e=>{if(e.key===key)readAuth()});readAuth();
function slug(g){try{const p=new URL(g.launchUrl).pathname.split("/misc/")[1];if(p)return p.split("/")[0].toLowerCase()}catch{}return String(g.name||"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"")}
function cdn(v){return String(v||"").replace(/^https:\/\/raw\.githubusercontent\.com\/55gms\/(55GMS|assets)\/([^/]+)\/(.+)$/i,"https://cdn.jsdelivr.net/gh/55gms/$1@$2/$3")}
function drawFilters(){filters.replaceChildren();["All",..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].forEach(c=>{const b=document.createElement("button");b.type="button";b.className="az-btn"+(letter===c?" active":"");b.textContent=c;b.onclick=()=>{letter=c;drawFilters();render()};filters.append(b)})}
function render(){const q=search.value.trim().toLowerCase(),list=games.filter(g=>(g.name||"").toLowerCase().includes(q)&&(letter==="All"||(g.name||"").toLowerCase().startsWith(letter.toLowerCase())));grid.replaceChildren();if(!list.length){const e=document.createElement("div");e.className="games-empty";e.textContent="No games found matching your search.";grid.append(e);return}list.forEach((g,n)=>{const card=document.createElement("article");card.className="app-card";card.style.animationDelay=(n%20)*.025+"s";const img=document.createElement("img");img.className="game-thumb";img.alt="";img.loading="lazy";img.decoding="async";img.src=cdn(g.image);img.onerror=()=>img.classList.add("image-failed");const h=document.createElement("h3");h.className="app-title";h.textContent=g.name||"Untitled game";const author=document.createElement("span");author.className="game-source";author.textContent=g.author?"By "+g.author:"55GMS";const a=document.createElement("a");a.className="btn";a.textContent="Play";a.href="/g/"+encodeURIComponent(slug(g));const report=document.createElement("button");report.type="button";report.className="game-report-btn";report.textContent="Report broken game";report.title="Report this game as broken";report.setAttribute("aria-label","Report "+(g.name||"this game")+" as broken");report.onclick=e=>{e.preventDefault();e.stopPropagation();openReport(g.name||"Untitled game",slug(g))};card.append(img,h,author,a,report);grid.append(card)})}
async function init(){try{const r=await fetch("/data/55gms-games.json",{cache:"no-store"});if(!r.ok)throw Error("Catalog request failed");const d=await r.json();if(!Array.isArray(d))throw Error("Invalid catalog");games=d.filter(g=>g&&typeof g.name==="string"&&typeof g.launchUrl==="string"&&g.launchUrl.startsWith("https://raw.githubusercontent.com/55gms/55GMS/"));drawFilters();render()}catch(e){console.error("[BSMS Web :: Game Vault]",e);grid.innerHTML='<div class="games-empty">The game library could not be loaded. Please try again later.</div>'}}
search.addEventListener("input",render);reportForm.addEventListener("submit",submitReport);addEventListener("keydown",e=>{if(e.key==="Escape")reportOverlay.classList.remove("show")});drawFilters();init();
})();