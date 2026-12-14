(() => {
if(!localStorage.getItem("session_id")){const bytes=new Uint8Array(18);crypto.getRandomValues(bytes);localStorage.setItem("session_id",Array.from(bytes,b=>b.toString(36).padStart(2,"0")).join(""));}
const key="bsms_auth_session",grid=document.getElementById("gamesGrid"),search=document.getElementById("gameSearch"),filters=document.getElementById("azFilters"),user=document.getElementById("globalUserBtn");
const FAV_PREFIX="bsms_favorite_games_v1:",FAV_API="/api/games/favorites";
const GRID_KEY="bsms_vault_grid_columns",GRID_MIN=4,GRID_MAX=10,gridSize=document.getElementById("gameGridSize");
let games=[],letter="All",auth=null,signedIn=false,favorites=new Set(),lastSaved=new Set(),favLoadedFor="",favQueue=Promise.resolve(),columns=5;

// Broken-game reports go to the same bug report queue as /support?type=bug,
// so staff see them in the admin console under Reports & Requests.
const reportOverlay=document.getElementById("reportGameOverlay"),reportForm=document.getElementById("reportGameForm"),reportProblem=document.getElementById("reportGameProblem"),reportSteps=document.getElementById("reportGameSteps"),reportMessage=document.getElementById("reportGameMessage"),reportName=document.getElementById("reportGameName"),reportSubmit=document.getElementById("reportGameSubmit");
let reportGameId="";
function reportSignedIn(){return signedIn}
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
    const res=await fetch("/api/reports",{method:"POST",headers:{"Content-Type":"application/json","X-Session-ID":sessionId()},body:JSON.stringify({type:"bug",category:"games",title:("Broken game: "+(reportName.textContent||"Untitled game")).slice(0,120),description,steps:reportSteps.value.trim(),page:"/g/"+encodeURIComponent(reportGameId)})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok)throw Error(data.error||"Your report could not be saved. Please try again.");
    reportForm.hidden=true;
    setReportMessage("Report sent to the BSMS Web team. Reference: "+(data.reportId||"saved")+".","success");
    notify("Bug report sent. Thank you!");
  }catch(err){setReportMessage(err&&err.message?err.message:"Your report could not be saved. Please try again.","error")}
  finally{reportSubmit.disabled=false;reportSubmit.textContent="Submit bug report"}
}
// How many games fit in one row. Saved on this device and kept between 4 and 10.
function readColumns(){let n=5;try{const raw=localStorage.getItem(GRID_KEY);if(raw!==null)n=Number(raw)}catch{}if(!Number.isFinite(n)||n<1)n=5;return Math.min(GRID_MAX,Math.max(GRID_MIN,Math.round(n)))}
function applyColumns(){grid.style.setProperty("--vault-cols",String(columns))}
function initGridSize(){columns=readColumns();if(!gridSize)return;gridSize.replaceChildren();for(let n=GRID_MIN;n<=GRID_MAX;n++){const o=document.createElement("option");o.value=String(n);o.textContent=String(n);gridSize.append(o)}gridSize.value=String(columns);applyColumns();gridSize.addEventListener("change",()=>{const n=Number(gridSize.value);if(Number.isFinite(n)&&n>0)columns=Math.min(GRID_MAX,Math.max(GRID_MIN,Math.round(n)));gridSize.value=String(columns);applyColumns();try{localStorage.setItem(GRID_KEY,String(columns))}catch(e){console.warn("[BSMS Web :: Game Vault] Could not save grid size",e)}})}

// Favorites belong to the signed-in account. The local copy is only a cache so
// the list shows instantly; the account copy is the source of truth.
function safeId(v){return String(v||"").replace(/[^a-zA-Z0-9_-]/g,"").slice(0,80)}
function sessionId(){return (localStorage.getItem("session_id")||"").trim()}
function favKey(){return FAV_PREFIX+"u_"+safeId(auth&&auth.uid)}
function readFavorites(){favorites=new Set();if(!signedIn||!auth||!auth.uid)return;try{const raw=localStorage.getItem(favKey());const list=raw?JSON.parse(raw):[];if(Array.isArray(list))list.forEach(id=>{if(typeof id==="string"&&id)favorites.add(id)})}catch(e){console.warn("[BSMS Web :: Game Vault] Could not read favorites",e)}}
function saveFavoritesCache(){if(!signedIn)return;try{localStorage.setItem(favKey(),JSON.stringify(Array.from(favorites)))}catch(e){console.warn("[BSMS Web :: Game Vault] Could not cache favorites",e)}}
function notify(text){let el=document.getElementById("favToast");if(!el){el=document.createElement("div");el.id="favToast";el.className="fav-toast";el.setAttribute("role","status");document.body.append(el)}el.textContent=text;el.classList.add("show");clearTimeout(el._timer);el._timer=setTimeout(()=>{el.classList.remove("show")},4000)}

async function loadFavorites(){
  if(!signedIn)return;
  try{
    const who=safeId(auth&&auth.uid);
    const res=await fetch(FAV_API,{headers:{"X-Session-ID":sessionId(),"X-UID":who},cache:"no-store"});
    // A newer sign-in replaced this one, so this answer is for the wrong account.
    if(who!==safeId(auth&&auth.uid))return;
    if(!res.ok){if(res.status===401){favLoadedFor="";notify("Sign in again to load your favorite games.")}return}
    const data=await res.json().catch(()=>({}));
    if(!Array.isArray(data.favorites))return;
    favorites=new Set(data.favorites.filter(id=>typeof id==="string"&&id));
    lastSaved=new Set(favorites);
    saveFavoritesCache();if(games.length){drawFilters();render()}
  }catch(e){console.warn("[BSMS Web :: Game Vault] Could not load favorites",e)}
}

function persistFavorites(){
  const who=safeId(auth&&auth.uid);
  if(!signedIn||!who)return;
  // Send a copy of the list now, so a later toggle cannot change this request.
  const ids=Array.from(favorites);
  favQueue=favQueue.then(async()=>{
    try{
      const res=await fetch(FAV_API,{method:"PUT",headers:{"Content-Type":"application/json","X-Session-ID":sessionId(),"X-UID":who},body:JSON.stringify({favorites:ids})});
      if(!res.ok){
        const data=await res.json().catch(()=>({}));
        // Do not revert another account's list onto this page.
        if(who!==safeId(auth&&auth.uid))return;
        throw Error(data.error||"Favorites could not be saved.");
      }
      lastSaved=new Set(ids);
    }catch(e){
      if(who!==safeId(auth&&auth.uid))return;
      favorites=new Set(lastSaved);
      saveFavoritesCache();
      if(games.length)render();
      notify(e&&e.message&&!/^failed to fetch$/i.test(e.message)?e.message:"Favorites could not be saved. Check your connection and try again.");
    }
  });
}

function toggleFavorite(id){
  if(!id)return;
  if(!signedIn){notify("Sign in to save favorite games.");setTimeout(()=>{location.href="/accounts#signup"},900);return}
  if(favorites.has(id))favorites.delete(id);else favorites.add(id);
  saveFavoritesCache();render();persistFavorites();
}

function readAuth(){
  try{auth=JSON.parse(localStorage.getItem(key)||"null")}catch{auth=null}
  signedIn=!!(auth&&auth.loggedIn&&auth.uid);
  user.replaceChildren();
  if(auth&&auth.loggedIn&&auth.pfp){const i=document.createElement("img");i.src=auth.pfp;i.alt="Account";user.append(i);user.style.border="none"}
  else if(auth&&auth.loggedIn){user.textContent=String(auth.displayName||auth.username||"?").charAt(0).toUpperCase();user.style.border="2px solid var(--border)"}
  else{user.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>';user.style.border="2px solid var(--border)"}
  readFavorites();
  if(!signedIn&&letter==="Favorites")letter="All";
  if(games.length){drawFilters();render()}
  if(signedIn){
    const uid=safeId(auth.uid);
    if(uid&&uid!==favLoadedFor){favLoadedFor=uid;loadFavorites()}
  }else favLoadedFor="";
}
user.addEventListener("click",()=>{if(!auth||!auth.loggedIn){location.href="/accounts#signup";return}document.getElementById("accPopupName").textContent=auth.displayName||auth.username||"Account";document.getElementById("accPopupUser").textContent=auth.username||"";const a=document.getElementById("accPopupAvatar");a.replaceChildren();if(auth.pfp){const i=document.createElement("img");i.src=auth.pfp;i.alt="";i.style.cssText="width:100%;height:100%;object-fit:cover";a.append(i)}else a.textContent=String(auth.displayName||auth.username||"?").charAt(0).toUpperCase();document.getElementById("accountPopup").classList.add("show")});
addEventListener("storage",e=>{if(e.key===key)readAuth();else if(e.key===favKey()&&signedIn){readFavorites();render()}});
readAuth();
// Game ids must match the server rule: letters, digits, underscore and hyphen only.
function slug(g){try{const p=new URL(g.launchUrl).pathname.split("/misc/")[1];if(p)return p.split("/")[0].toLowerCase().replace(/[^a-z0-9_-]/g,"").slice(0,120)}catch{}return String(g.name||"").toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,120)}
function cdn(v){return String(v||"").replace(/^https:\/\/raw\.githubusercontent\.com\/55gms\/(55GMS|assets)\/([^/]+)\/(.+)$/i,"https://cdn.jsdelivr.net/gh/55gms/$1@$2/$3")}
function drawFilters(){filters.replaceChildren();if(signedIn){const fav=document.createElement("button");fav.type="button";fav.className="az-btn fav-filter-btn"+(letter==="Favorites"?" active":"");fav.textContent="★ Favorites";fav.setAttribute("aria-pressed",letter==="Favorites"?"true":"false");fav.onclick=()=>{letter="Favorites";drawFilters();render()};filters.append(fav)}["All",..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].forEach(c=>{const b=document.createElement("button");b.type="button";b.className="az-btn"+(letter===c?" active":"");b.textContent=c;b.onclick=()=>{letter=c;drawFilters();render()};filters.append(b)})}
function drawEmpty(text){const e=document.createElement("div");e.className="games-empty";e.textContent=text;grid.append(e)}
function render(){const q=search.value.trim().toLowerCase(),onlyFav=letter==="Favorites",list=games.filter(g=>{const name=(g.name||"").toLowerCase();if(onlyFav&&!favorites.has(slug(g)))return false;if(!onlyFav&&letter!=="All"&&!name.startsWith(letter.toLowerCase()))return false;return name.includes(q)});grid.replaceChildren();if(!list.length){if(onlyFav)drawEmpty(q?"No favorite games match your search.":"No favorite games yet. Select the star on a game to save it here.");else drawEmpty("No games found matching your search.");return}list.forEach((g,n)=>{const card=document.createElement("article");card.className="app-card";card.style.animationDelay=(n%20)*.025+"s";const id=slug(g),on=favorites.has(id);const fav=document.createElement("button");fav.type="button";fav.className="fav-btn"+(on?" active":"");fav.textContent=on?"★":"☆";fav.title=on?"Remove from favorites":(signedIn?"Add to favorites":"Sign in to save favorites");fav.setAttribute("aria-pressed",on?"true":"false");fav.setAttribute("aria-label",(on?"Remove ":"Add ")+(g.name||"game")+(on?" from favorites":(signedIn?" to favorites":" to favorites. Sign in first.")));fav.onclick=e=>{e.preventDefault();e.stopPropagation();toggleFavorite(id)};const img=document.createElement("img");img.className="game-thumb";img.alt="";img.loading="lazy";img.decoding="async";img.src=cdn(g.image);img.onerror=()=>img.classList.add("image-failed");const h=document.createElement("h3");h.className="app-title";h.textContent=g.name||"Untitled game";const author=document.createElement("span");author.className="game-source";author.textContent=g.author?"By "+g.author:"55GMS";const a=document.createElement("a");a.className="btn";a.textContent="Play";a.href="/g/"+encodeURIComponent(id);const report=document.createElement("button");report.type="button";report.className="game-report-btn";report.textContent="Report broken game";report.title="Report this game as broken";report.setAttribute("aria-label","Report "+(g.name||"this game")+" as broken");report.onclick=e=>{e.preventDefault();e.stopPropagation();openReport(g.name||"Untitled game",id)};card.append(fav,img,h,author,a,report);grid.append(card)})}
async function init(){try{const r=await fetch("/data/55gms-games.json",{cache:"no-store"});if(!r.ok)throw Error("Catalog request failed");const d=await r.json();if(!Array.isArray(d))throw Error("Invalid catalog");games=d.filter(g=>g&&typeof g.name==="string"&&typeof g.launchUrl==="string"&&g.launchUrl.startsWith("https://raw.githubusercontent.com/55gms/55GMS/"));drawFilters();render()}catch(e){console.error("[BSMS Web :: Game Vault]",e);grid.innerHTML='<div class="games-empty">The game library could not be loaded. Please try again later.</div>'}}
search.addEventListener("input",render);reportForm.addEventListener("submit",submitReport);addEventListener("keydown",e=>{if(e.key==="Escape")reportOverlay.classList.remove("show")});initGridSize();drawFilters();init();
})();