const API_BASE = "/api";
const $ = id => document.getElementById(id);
const todayISO = () => new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
const uid = () => "mom_" + Date.now().toString(36) + Math.random().toString(36).slice(2,7);
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmtDate = value => value ? new Date(value+"T00:00:00").toLocaleDateString(undefined,{day:"2-digit",month:"short",year:"numeric"}) : "—";
const timeRange = m => [m.startTime,m.endTime].filter(Boolean).join(" – ") || "Time not set";
const DEPARTMENTS = ["Data Management","IT","Software Team","Sales","HR"];
function deptOptions(selected){
 const cur=(selected||"").trim();
 const list=cur&&!DEPARTMENTS.includes(cur)?[...DEPARTMENTS,cur]:DEPARTMENTS;
 return '<option value="">Select department</option>'+list.map(d=>`<option value="${escapeHTML(d)}"${d===cur?" selected":""}>${escapeHTML(d)}</option>`).join("");
}
let db = {meetings:[]};
let authUser = null;
let userDirectory = [];

/* ===================== UX helpers: toasts, confirm dialog, busy buttons, modals ===================== */
const ERR_RE=/fail|could not|cannot|error|offline|denied|invalid|not allowed|unable/i;
function toast(msg,type,opts={}){
 let stack=document.querySelector(".toast-stack");
 if(!stack){stack=document.createElement("div");stack.className="toast-stack";stack.setAttribute("role","status");stack.setAttribute("aria-live","polite");document.body.appendChild(stack)}
 type=type||(ERR_RE.test(msg)?"error":"success");
 const icons={success:"✓",error:"⚠",info:"ℹ",warn:"⚠"};
 const el=document.createElement("div");el.className="toast-item "+type;
 el.innerHTML=`<span class="t-ico">${icons[type]||"ℹ"}</span><span class="t-msg"></span>`;
 el.querySelector(".t-msg").textContent=msg;
 if(opts.action){const b=document.createElement("button");b.type="button";b.className="t-act";b.textContent=opts.action.label;b.onclick=ev=>{ev.stopPropagation();opts.action.fn();dismiss()};el.appendChild(b)}
 let timer;const dismiss=()=>{clearTimeout(timer);if(el.classList.contains("leave"))return;el.classList.add("leave");setTimeout(()=>el.remove(),230)};
 el.onclick=dismiss;el.onmouseenter=()=>clearTimeout(timer);el.onmouseleave=()=>{timer=setTimeout(dismiss,1800)};
 stack.appendChild(el);while(stack.children.length>4)stack.firstElementChild.remove();
 timer=setTimeout(dismiss,opts.duration||(type==="error"?5500:3200));
 return dismiss;
}
function uiConfirm({title="Are you sure?",message="",okText="Confirm",cancelText="Cancel",danger=false,icon}={}){
 return new Promise(resolve=>{
  const prev=document.activeElement;
  const bd=document.createElement("div");bd.className="ui-dialog-backdrop";
  bd.innerHTML=`<div class="ui-dialog" role="alertdialog" aria-modal="true"><h3><span>${icon||(danger?"⚠️":"❓")}</span><span class="d-title"></span></h3><p class="d-msg"></p><div class="d-actions"><button type="button" class="btn btn-outline d-cancel"></button><button type="button" class="btn ${danger?"btn-danger":"btn-primary"} d-ok"></button></div></div>`;
 bd.querySelector(".d-title").textContent=title;bd.querySelector(".d-msg").textContent=message;bd.querySelector(".d-ok").textContent=okText;bd.querySelector(".d-cancel").textContent=cancelText;
  const done=v=>{document.removeEventListener("keydown",onKey,true);bd.classList.add("closing");setTimeout(()=>bd.remove(),150);prev?.focus?.();resolve(v)};
  const onKey=e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();done(false)}else if(e.key==="Tab"){const f=[bd.querySelector(".d-cancel"),bd.querySelector(".d-ok")];const i=f.indexOf(document.activeElement);e.preventDefault();f[i===0?1:0].focus()}};
  bd.querySelector(".d-ok").onclick=()=>done(true);bd.querySelector(".d-cancel").onclick=()=>done(false);
  bd.addEventListener("mousedown",e=>{if(e.target===bd)done(false)});
  document.addEventListener("keydown",onKey,true);document.body.appendChild(bd);
  (danger?bd.querySelector(".d-cancel"):bd.querySelector(".d-ok")).focus();
 });
}
async function withBusy(btn,fn){
 if(!btn)return fn();if(btn.classList.contains("is-busy"))return;
 btn.classList.add("is-busy");btn.disabled=true;btn.setAttribute("aria-busy","true");
 try{return await fn()}finally{btn.classList.remove("is-busy");btn.disabled=false;btn.removeAttribute("aria-busy")}
}
function openModal(el){el.classList.remove("closing","hidden");document.body.style.overflow="hidden"}
function closeModalEl(el){
 if(el.classList.contains("hidden")||el.classList.contains("closing"))return;
 el.classList.add("closing");
 setTimeout(()=>{el.classList.add("hidden");el.classList.remove("closing");if(document.querySelectorAll(".modal-backdrop:not(.hidden)").length===0)document.body.style.overflow=""},180);
}
const debounce=(fn,ms=150)=>{let t;return(...a)=>{clearTimeout(t);t=setTimeout(()=>fn(...a),ms)}};
function countUp(el,to){
 const from=Number(el.textContent)||0;if(from===to){el.textContent=to;return}
 const start=performance.now(),dur=550;el.classList.remove("bump");void el.offsetWidth;el.classList.add("bump");
 const step=now=>{const p=Math.min(1,(now-start)/dur),e=1-Math.pow(1-p,3);el.textContent=Math.round(from+(to-from)*e);if(p<1)requestAnimationFrame(step)};requestAnimationFrame(step);
}
function animateView(view){const v=$(view+"View");if(!v)return;v.classList.remove("animate");void v.offsetWidth;v.classList.add("animate");clearTimeout(v._animT);v._animT=setTimeout(()=>v.classList.remove("animate"),900)}
const fx=i=>`fx-in" style="--i:${Math.min(i,14)}`;
const emptyState=(icon,text)=>`<span class="e-ico">${icon}</span>${text}`;
let formSnapshot="";
const formState=()=>JSON.stringify([...$("meetingForm").querySelectorAll("input,textarea,select")].map(x=>x.type==="checkbox"?x.checked:x.value));
const formDirty=()=>!$("meetingModal").classList.contains("hidden")&&formState()!==formSnapshot;

async function apiRequest(path, options={}) {
 const response = await fetch(API_BASE + path, {
  credentials: "same-origin",
  headers: {"Content-Type":"application/json", ...(options.headers||{})},
  ...options
 });
 const payload = await response.json().catch(()=>({}));
 if (!response.ok) { if(response.status===401 && !path.startsWith("/auth/")) showLogin(); throw new Error(payload.error || `Server error (${response.status})`); }
 return payload;
}
function showLogin(){ authUser=null; closePalette(); showAuthPanel(false); lastDataSig=""; document.querySelectorAll(".modal-backdrop").forEach(m=>m.classList.add("hidden")); document.body.style.overflow=""; $("loginScreen").classList.remove("hidden","leaving"); document.querySelector(".app-shell").style.visibility="hidden"; setTimeout(()=>$("loginUsername").focus(),50); }
function showAuthPanel(signup){ $("loginForm").classList.toggle("hidden",signup); $("signupForm").classList.toggle("hidden",!signup); }
function enterApp(){ const ls=$("loginScreen"),shell=document.querySelector(".app-shell"); shell.style.visibility="visible"; shell.classList.add("entering"); setTimeout(()=>shell.classList.remove("entering"),500); if(ls.classList.contains("hidden"))return; ls.classList.add("leaving"); setTimeout(()=>{ls.classList.add("hidden");ls.classList.remove("leaving")},300); }
function applyRole(){
 const role=authUser?.role; const canEdit=role==="admin"||role==="editor";
 $("newMeetingBtn").classList.toggle("hidden",!canEdit); {const n=authUser?.fullName||authUser?.username||"";$("signedInUser").textContent=n;$("signedInUser").title=n;$("signedInRole").textContent=role||"";$("userAvatar").textContent=([...n.trim()][0]||"").toUpperCase()}
 $("backupBtn").classList.toggle("hidden",role!=="admin"); document.querySelector(".import-label").classList.toggle("hidden",role!=="admin"); $("userAdminLink").classList.toggle("hidden",role!=="admin");
}
async function startAuthenticatedApp(){
 try { const me=await apiRequest("/auth/me"); authUser=me.user; enterApp(); applyRole(); await refreshData(); animateView("dashboard"); }
 catch(e){ showLogin(); }
}
$("loginForm").addEventListener("submit",async e=>{e.preventDefault();const form=$("loginForm"),btn=form.querySelector('button[type="submit"]');$("loginError").textContent="";
 await withBusy(btn,async()=>{try{const r=await apiRequest("/auth/login",{method:"POST",body:JSON.stringify({username:$("loginUsername").value,password:$("loginPassword").value,otp:$("loginOtp").value})});if(r.requires2FA){$("otpWrap").classList.remove("hidden");$("loginOtp").required=true;$("loginOtp").focus();$("loginError").textContent="Enter your authenticator code to continue.";return;}authUser=r.user;$("loginPassword").value="";$("loginOtp").value="";$("otpWrap").classList.add("hidden");enterApp();applyRole();showView("dashboard");await refreshData();animateView("dashboard");toast(`Welcome, ${authUser.fullName||authUser.username}`,"success")}catch(err){$("loginError").classList.remove("info");$("loginError").textContent=err.message;form.classList.add("has-error");form.classList.remove("shake");void form.offsetWidth;form.classList.add("shake");$("loginPassword").select()}});});
$("loginOtp").addEventListener("input",e=>{e.target.value=e.target.value.replace(/\D/g,"").slice(0,6);if(e.target.value.length===6)$("loginForm").requestSubmit()});
{const t=$("pwToggle");if(t){const EYE='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',EYE_OFF='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7c1.9 0 3.6-.6 5-1.5"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/><path d="m3 3 18 18"/></svg>';
 const bindEye=(t,i,also)=>{const paint=()=>{const shown=i.type==="text";t.innerHTML=shown?EYE:EYE_OFF;t.setAttribute("aria-pressed",shown);t.setAttribute("aria-label",shown?"Hide password":"Show password")};paint();
  t.onclick=()=>{i.type=i.type==="password"?"text":"password";if(also)also.type=i.type;paint();i.focus()}};
 bindEye(t,$("loginPassword"));bindEye($("signupPwToggle"),$("signupPassword"),$("signupConfirm"))}}
/* Sign up: sends a request; an admin approves it in User Management before the person can sign in */
$("showSignup").onclick=()=>{$("signupDone").classList.add("hidden");$("signupError").textContent="";showAuthPanel(true);$("signupName").focus()};
$("showSignin").onclick=()=>{showAuthPanel(false);$("loginUsername").focus()};
$("signupForm").addEventListener("input",()=>{$("signupError").textContent="";$("signupDone").classList.add("hidden")});
$("signupForm").addEventListener("submit",async e=>{e.preventDefault();const form=$("signupForm"),err=$("signupError");err.textContent="";$("signupDone").classList.add("hidden");
 if($("signupPassword").value!==$("signupConfirm").value){err.textContent="Passwords do not match.";$("signupConfirm").focus();return}
 await withBusy(form.querySelector('button[type="submit"]'),async()=>{try{const r=await apiRequest("/signup",{method:"POST",body:JSON.stringify({fullName:$("signupName").value,email:$("signupEmail").value,password:$("signupPassword").value})});form.reset();$("signupDone").textContent=r.message;$("signupDone").classList.remove("hidden")}catch(x){err.textContent=x.message}})});
{const f=$("forgotPwLink");if(f)f.onclick=()=>{const e=$("loginError");e.classList.add("info");e.textContent="Please contact the portal administrator to reset your password.";}}
$("loginUsername").addEventListener("input",()=>$("loginError").classList.remove("info"));
function changePasswordDialog(){return new Promise(res=>{const prev=document.activeElement,bd=document.createElement("div");bd.className="ui-dialog-backdrop";
 const fld='style="width:100%;padding:10px 12px;border:1px solid #ccd3dc;border-radius:8px;font:14px inherit;margin-top:6px"';
 bd.innerHTML=`<form class="ui-dialog" role="dialog" aria-modal="true" style="display:grid;gap:12px"><h3><span>🔑</span><span>Change password</span></h3><label style="font-size:12px;font-weight:700">Current password<input type="password" name="cur" autocomplete="current-password" required ${fld}></label><label style="font-size:12px;font-weight:700">New password (12+ characters)<input type="password" name="n1" minlength="12" autocomplete="new-password" required ${fld}></label><label style="font-size:12px;font-weight:700">Confirm new password<input type="password" name="n2" minlength="12" autocomplete="new-password" required ${fld}></label><p class="d-err" style="margin:0;min-height:16px;font-size:12px;color:#b42318"></p><div class="d-actions"><button type="button" class="btn btn-outline d-cancel">Cancel</button><button type="submit" class="btn btn-primary d-ok">Change password</button></div></form>`;
 const f=bd.querySelector("form"),err=bd.querySelector(".d-err");
 const close=v=>{document.removeEventListener("keydown",key,true);bd.classList.add("closing");setTimeout(()=>bd.remove(),150);prev?.focus?.();res(v)};
 const key=e=>{if(e.key==="Escape"){e.preventDefault();close(false)}};
 bd.querySelector(".d-cancel").onclick=()=>close(false);
 f.onsubmit=async e=>{e.preventDefault();err.textContent="";if(f.n1.value!==f.n2.value){err.textContent="New passwords do not match.";f.n2.focus();return}
  await withBusy(bd.querySelector(".d-ok"),async()=>{try{await apiRequest("/auth/change-password",{method:"POST",body:JSON.stringify({currentPassword:f.cur.value,newPassword:f.n1.value})});close(true)}catch(x){err.textContent=x.message}})};
 document.addEventListener("keydown",key,true);document.body.appendChild(bd);f.cur.focus()})}
{const b=$("changePwBtn");if(b)b.addEventListener("click",async()=>{if(await changePasswordDialog())toast("Password changed","success")})}
{const em=$("loginUsername"),rm=$("rememberEmail"),pw=$("loginPassword"),cw=$("capsWarn"),f=$("loginForm");
 try{const saved=localStorage.getItem("mom_login_email");if(saved&&em&&!em.value){em.value=saved;if(rm)rm.checked=true;setTimeout(()=>pw&&pw.focus(),80)}}catch(_){}
 if(f)f.addEventListener("submit",()=>{try{if(rm&&rm.checked)localStorage.setItem("mom_login_email",em.value.trim());else localStorage.removeItem("mom_login_email")}catch(_){}},true);
 const caps=e=>{if(cw&&e.getModifierState)cw.classList.toggle("on",e.getModifierState("CapsLock"))};
 if(pw){pw.addEventListener("keydown",caps);pw.addEventListener("keyup",caps);pw.addEventListener("blur",()=>cw&&cw.classList.remove("on"))}
 [em,pw].forEach(i=>i&&i.addEventListener("input",()=>{f.classList.remove("has-error");const e=$("loginError");if(e&&!e.classList.contains("info"))e.textContent=""}));
}
$("logoutBtn").addEventListener("click",async()=>{if(formDirty()&&!await uiConfirm({title:"Sign out?",message:"You have unsaved changes in the meeting form. They will be lost.",okText:"Sign out",danger:true}))return;try{await apiRequest("/auth/logout",{method:"POST"});}catch(e){}finally{showLogin();toast("Signed out","info");}});
async function loadDB() {
 const result = await apiRequest("/meetings");
 db = {meetings: result.meetings || []};
}
function setDbStatus(ok){const t=$("storageTitle"),s=$("storageSubtitle"),d=document.querySelector("#storageStatus .status-dot");if(t)t.textContent=ok?"Central database":"Database offline";if(s)s.textContent=ok?"Connected to company MySQL server":"Cannot reach the MySQL server";if(d)d.style.background=ok?"":"#c24141";}
let lastDataSig="",dbWasOk=true,refreshing=false;
async function refreshData(force=false) {
 if(refreshing)return; refreshing=true; $("storageStatus")?.classList.add("syncing");
 try {
  await loadDB(); setDbStatus(true);
  const s=$("storageSubtitle"); if(s) s.textContent="Synced "+new Date().toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
  if(!dbWasOk) toast("Reconnected to database","success"); dbWasOk=true;
  const sig=JSON.stringify(db.meetings);
  // Skip re-rendering when nothing changed, or while the user is changing a status dropdown: avoids flicker.
  if(force||sig!==lastDataSig){ const busy=document.activeElement?.classList?.contains("status-select")||dragging; if(!busy||force){ lastDataSig=sig; rerender(); } }
 }
 catch(err) { if(!authUser) return; setDbStatus(false); if(dbWasOk) toast("Database connection failed: " + err.message,"error"); dbWasOk=false; }
 finally { refreshing=false; $("storageStatus")?.classList.remove("syncing"); }
}
async function reloadAndRender(){ await loadDB(); lastDataSig=JSON.stringify(db.meetings); rerender(); }
const isDraft=m=>m.state==="draft";
const lockTag=a=>a.restrictedTo?.length?`<br><span class="pill restricted">🔒 Restricted: ${escapeHTML((a.restrictedNames||[]).join(", ")||a.restrictedTo.length+" people")}</span>`:"";
async function ensureDirectory(){if(userDirectory.length||!(authUser?.role==="admin"||authUser?.role==="editor"))return;try{const r=await apiRequest("/users/directory");userDirectory=r.users||[]}catch(e){toast("Could not load user list: "+e.message)}}
function userPicker({cls,title,selected,fmt,empty,hint}){
 const sel=(selected||[]).map(Number),known=new Set(userDirectory.map(u=>u.id));
 const items=[...userDirectory.map(u=>({id:u.id,label:`${u.fullName} (${u.username})`})),...sel.filter(id=>!known.has(id)).map(id=>({id,label:`User #${id} (inactive)`}))];
 const label=sel.length?fmt.replace("{n}",sel.length):empty;
 return `<div class="wide vis-box"><details class="vis-pick" data-fmt="${escapeHTML(fmt)}" data-empty="${escapeHTML(empty)}"><summary><b>${title}</b> <span class="vis-count">${escapeHTML(label)}</span></summary><div class="vis-body"><input type="search" class="vis-filter" placeholder="Search name..."><div class="vis-list">${items.map(i=>`<label class="vis-item"><input type="checkbox" class="pick-cb ${cls}" value="${i.id}"${sel.includes(i.id)?" checked":""}> ${escapeHTML(i.label)}</label>`).join("")||"<small>No users found.</small>"}</div><small class="vis-hint">${hint}</small></div></details></div>`;
}
const restrictBox=sel=>userPicker({cls:"ar-restrict",title:"🔒 Who can see this row?",selected:sel,fmt:"Only {n} selected user(s)",empty:"Everyone",hint:"Nothing ticked = everyone can see this row. If you tick people, only they (and you, as creator) can see it. Set this before saving as final."});
const assignBox=sel=>userPicker({cls:"ar-assign",title:"👤 Assign to portal user(s)",selected:sel,fmt:"{n} user(s) assigned",empty:"Not assigned (text only)",hint:"Assigned users see this action under My Actions, get overdue alerts, and can press Acknowledge. Set this before saving as final."});
const iAmAssignee=a=>(a.assigneeIds||[]).includes(authUser?.id);
const canChangeStatus=a=>authUser?.role==="admin"||authUser?.role==="editor"||iAmAssignee(a);
const isOverdue=a=>a.status!=="Completed"&&!!a.dueDate&&a.dueDate<todayISO();
const myAckAt=a=>(a.assignees||[]).find(x=>x.id===authUser?.id)?.ackAt||null;
const pendingMyAck=a=>iAmAssignee(a)&&!myAckAt(a);
const pendingAck=a=>(a.assignees||[]).some(x=>!x.ackAt);
const fmtDT=v=>v?new Date(v).toLocaleString(undefined,{day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit"}):"";
const ackLine=a=>(a.assignees||[]).length?`<span class="ack-line">${a.assignees.map(x=>x.ackAt?`<span class="ok" title="Acknowledged ${escapeHTML(fmtDT(x.ackAt))}">✓ ${escapeHTML(x.name)}</span>`:`<span class="wait" title="Not acknowledged yet">⏳ ${escapeHTML(x.name)}</span>`).join(" · ")}</span>`:"";
const mineList=()=>allActions().filter(iAmAssignee);
function rerender(){renderDashboard();const v=document.querySelector(".nav-link.active")?.dataset.view;if(v==="meetings")renderMeetings();if(v==="actions")renderActions();if(v==="my")renderMy();if(v==="calendar")renderCalendar()}
function updateAlerts(){
 const mine=mineList(),od=mine.filter(isOverdue).length,pend=mine.filter(pendingMyAck).length;
 const badge=$("myBadge");if(badge){badge.textContent=(od+pend)||"";badge.classList.toggle("hidden",!(od+pend));badge.classList.toggle("bad",od>0)}
 const bn=$("alertBanner");if(bn){const parts=[];if(od)parts.push(`<b>${od}</b> overdue action(s)`);if(pend)parts.push(`<b>${pend}</b> waiting for your acknowledgement`);bn.innerHTML=parts.length?`⚠ You have ${parts.join(" and ")}. <button class="text-btn" data-go-dyn="my">Open My Actions →</button>`:"";bn.classList.toggle("hidden",!parts.length)}
}
function renderMy(){
 const list=mineList().sort((x,y)=>(x.dueDate||"9999").localeCompare(y.dueDate||"9999"));
 const pend=list.filter(pendingMyAck).length,open=list.filter(x=>x.status!=="Completed").length,od=list.filter(isOverdue).length;
 $("myStats").innerHTML=`<div class="my-chip warn"><b>${pend}</b> awaiting your acknowledgement</div><div class="my-chip"><b>${open}</b> not completed</div><div class="my-chip ${od?"bad":""}"><b>${od}</b> overdue</div>`;
 $("myTable").innerHTML=list.length?list.map((x,i)=>`<tr class="${isOverdue(x)?"row-overdue":""} ${fx(i)}"><td>${escapeHTML(x.decision)}${lockTag(x)}</td><td>${escapeHTML(x.meetingName)}</td><td>${x.dueDate?fmtDate(x.dueDate):escapeHTML(x.timeline||"—")}${isOverdue(x)?' <span class="pill restricted">Overdue</span>':""}</td><td><select class="status-select" data-status="${escapeHTML(x.status||"Open")}" data-meeting="${x.meetingId}" data-action="${x.id}"><option ${x.status==="Open"?"selected":""}>Open</option><option ${x.status==="In Progress"?"selected":""}>In Progress</option><option ${x.status==="Completed"?"selected":""}>Completed</option></select></td><td>${myAckAt(x)?`<span class="ack-done">✓ Acknowledged<br><small>${escapeHTML(fmtDT(myAckAt(x)))}</small></span>`:`<button class="btn btn-primary btn-small" data-ack data-meeting="${x.meetingId}" data-action="${x.id}">Acknowledge</button>`}</td><td><button class="table-action" data-open="${x.meetingId}">View</button></td></tr>`).join(""):`<tr><td colspan="6" class="empty">${emptyState("☕","No actions are assigned to you.")}</td></tr>`;
}

function allActions(){return db.meetings.filter(m=>!isDraft(m)).flatMap(m=>(m.actions||[]).map(a=>({...a,meetingId:m.id,meetingName:m.name,meetingRef:m.reference})))}
function showView(view){window.scrollTo({top:0,behavior:"smooth"});animateView(view);document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden"));$(view+"View").classList.remove("hidden");document.querySelectorAll(".nav-link[data-view]").forEach(b=>b.classList.toggle("active",b.dataset.view===view));$("pageTitle").textContent=({dashboard:"Dashboard",my:"My Actions",meetings:"All Meetings",calendar:"Calendar",actions:"Action Tracker"})[view];if(view==="dashboard")renderDashboard();if(view==="my")renderMy();if(view==="meetings")renderMeetings();if(view==="actions")renderActions();if(view==="calendar")renderCalendar()}
const dateTile=d=>{const x=d?new Date(d+"T00:00:00"):null;return x&&!isNaN(x)?`<div class="date-tile"><b>${x.getDate()}</b><small>${x.toLocaleDateString(undefined,{month:"short"})}</small></div>`:`<div class="date-tile"><b>—</b></div>`};
function renderHero(total,done,overdue){
 const h=new Date().getHours(),part=h<12?"Good morning":h<17?"Good afternoon":"Good evening",pct=total?Math.floor(done/total*100):0;
 $("heroTitle").textContent=`${part}, ${authUser?.fullName||authUser?.username||""}`;
 $("heroSub").textContent=!total?"No actions recorded yet. They appear here once a meeting is saved.":done===total?`All ${total} actions are completed.`:`${done} of ${total} actions completed.`+(overdue?` ${overdue} overdue and waiting for follow-up.`:" Nothing is overdue.");
 $("heroPct").textContent=pct+"%";$("heroArc").style.strokeDasharray=`${pct} 100`;$("heroArc").style.opacity=pct?1:0;$("heroRing").setAttribute("aria-label",`${pct}% of actions completed`);
}
function renderDashboard(){
 updateAlerts();
 const actions=allActions(),open=actions.filter(a=>a.status!=="Completed"),done=actions.filter(a=>a.status==="Completed"),overdue=actions.filter(a=>a.status!=="Completed"&&a.dueDate&&a.dueDate<todayISO());
 renderInsights(actions);renderHero(actions.length,done.length,overdue.length);
 countUp($("statMeetings"),db.meetings.filter(m=>!isDraft(m)).length);countUp($("statOpen"),open.length);countUp($("statDone"),done.length);countUp($("statOverdue"),overdue.length);
 const recent=[...db.meetings.filter(m=>!isDraft(m))].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5);
 $("recentMeetings").innerHTML=recent.length?recent.map((m,i)=>`<div class="meeting-item ${fx(i)}" data-open="${m.id}" tabindex="0" role="button">${dateTile(m.date)}<div class="mi-text"><div class="item-title">${escapeHTML(m.name)}</div><div class="item-meta">${fmtDate(m.date)} · ${escapeHTML(m.facilitator||"No facilitator")}</div></div><span class="ref-tag">${escapeHTML(m.reference||"No reference")}</span></div>`).join(""):`<div class="empty">${emptyState("🗂","No meetings yet. Create your first meeting.")}</div>`;
 const pending=actions.filter(a=>a.status!=="Completed").slice(0,6);
 $("dashboardActions").innerHTML=pending.length?pending.map((a,i)=>`<div class="action-item ${fx(i)}" data-open="${a.meetingId}" tabindex="0" role="button"><span class="action-bullet ${isOverdue(a)?"late":a.status==="In Progress"?"progress":""}"></span><div><p>${escapeHTML(a.decision)}</p><small>${escapeHTML(a.owner||"Unassigned")} · ${escapeHTML(a.meetingName)}</small></div>${a.dueDate?`<span class="due ${isOverdue(a)?"late":""}">${isOverdue(a)?"Overdue":"Due"} ${fmtDate(a.dueDate)}</span>`:""}</div>`).join(""):`<div class="empty">${emptyState("🎉","No open action items. All caught up!")}</div>`;
}
function progressBar(m){const t=(m.actions||[]).length,d=(m.actions||[]).filter(a=>a.status==="Completed").length;return t&&!isDraft(m)?`<div class="bar ${d===t?"full":""}"><i style="--p:${d/t*100}%"></i><span>${d} of ${t} done</span></div>`:""}
function renderMeetings(){
 const q=$("meetingSearch").value.toLowerCase(),dept=$("departmentFilter").value;
 const depts=[...new Set(allActions().map(a=>a.department).filter(Boolean))].sort();
 $("departmentFilter").innerHTML='<option value="">All departments</option>'+depts.map(d=>`<option ${d===dept?"selected":""}>${escapeHTML(d)}</option>`).join("");
 const list=[...db.meetings].sort((a,b)=>b.date.localeCompare(a.date)).filter(m=>([m.name,m.reference,m.facilitator,m.venue].join(" ").toLowerCase().includes(q))&&(!dept||(m.actions||[]).some(a=>a.department===dept)));
 $("meetingCards").innerHTML=list.length?list.map((m,i)=>`<article class="meeting-card ${fx(i)}" data-open="${m.id}" tabindex="0" role="button"><div class="card-top"><span class="ref-tag">${escapeHTML(m.reference||"No reference")}</span><span>${isDraft(m)?'<span class="pill draft">Draft · only you</span> ':""}<span class="pill">${fmtDate(m.date)}</span></span></div><h3>${escapeHTML(m.name)}</h3><p>${escapeHTML(m.facilitator||"Facilitator not set")} · ${escapeHTML(m.venue||"Venue not set")}</p>${progressBar(m)}<div class="card-footer"><span>${(m.present||[]).length} attendees</span><span>${(m.actions||[]).length} action rows</span><span>Open details →</span></div></article>`).join(""):`<div class="panel empty">${emptyState("🔍","No matching meetings found. Try a different search or department.")}</div>`;
}
function statusPill(status){const cl=status==="Completed"?"completed":status==="In Progress"?"progress":"open";return `<span class="pill ${cl}">${escapeHTML(status||"Open")}</span>`}
function renderActions(){
 const q=$("actionSearch").value.toLowerCase(),status=$("actionStatusFilter").value;fillDeptFilter();const dept=$("actionDeptFilter").value;
 const list=allActions().filter(a=>([a.decision,a.owner,a.department,a.meetingName].join(" ").toLowerCase().includes(q))&&(!status||(status==="Not completed"?a.status!=="Completed":status==="Overdue"?isOverdue(a):status==="Not acknowledged"?pendingAck(a):a.status===status))&&(!dept||deptOf(a)===dept));
 renderBoard(list);
 $("actionsTable").innerHTML=list.length?list.map((a,i)=>`<tr class="${isOverdue(a)?"row-overdue":""} ${fx(i)}"><td>${escapeHTML(a.decision)}${lockTag(a)}</td><td>${escapeHTML(a.meetingName)}</td><td>${escapeHTML(a.department||"—")}</td><td>${escapeHTML(a.owner||"—")}${ackLine(a)}</td><td>${escapeHTML(a.timeline||fmtDate(a.dueDate))}${isOverdue(a)?' <span class="pill restricted">Overdue</span>':""}</td><td><select class="status-select" data-status="${escapeHTML(a.status||"Open")}" data-meeting="${a.meetingId}" data-action="${a.id}" ${canChangeStatus(a)?"":"disabled"}><option ${a.status==="Open"?"selected":""}>Open</option><option ${a.status==="In Progress"?"selected":""}>In Progress</option><option ${a.status==="Completed"?"selected":""}>Completed</option></select></td><td><button class="table-action" data-open="${a.meetingId}">View</button></td></tr>`).join(""):`<tr><td colspan="7" class="empty">${emptyState("🔍","No action items found.")}</td></tr>`;
}
function renumberRows(){$("actionRows").querySelectorAll(".action-row:not(.row-leave) .row-num").forEach((n,i)=>n.textContent=i+1)}
function addActionRow(a={},animate=false){
 const wrap=document.createElement("div");wrap.className="action-row"+(animate?" row-enter":"");
 wrap.innerHTML=`<div class="action-row-head"><span><span class="row-num"></span>Discussion / decision</span><button type="button" class="remove-row">Remove row ×</button></div><div class="action-grid">
 <label>Main topic<input class="ar-main" value="${escapeHTML(a.mainTopic||"")}" placeholder="Main topic"></label>
 <label>Topic<input class="ar-topic" value="${escapeHTML(a.topic||"")}" placeholder="Sub-topic"></label>
 <label>Division / Department<select class="ar-dept">${deptOptions(a.department)}</select></label>
 <label class="wide">Major decision / action<textarea class="ar-decision" placeholder="Describe the decision or required action" required>${escapeHTML(a.decision||"")}</textarea></label>
 <label>Timeline<input class="ar-timeline" value="${escapeHTML(a.timeline||"")}" placeholder="Daily / 09 Dec 2025"></label>
 <label>Due date<input class="ar-due" type="date" value="${escapeHTML(a.dueDate||"")}"></label>
 <label>Actioner / Owner<input class="ar-owner" value="${escapeHTML(a.owner||"")}" placeholder="Responsible person / team"></label>
 <label>Status<select class="ar-status"><option ${a.status==="Open"||!a.status?"selected":""}>Open</option><option ${a.status==="In Progress"?"selected":""}>In Progress</option><option ${a.status==="Completed"?"selected":""}>Completed</option></select></label>
 ${assignBox(a.assigneeIds)}
 ${restrictBox(a.restrictedTo)}
 </div>`;
 wrap.querySelector(".remove-row").onclick=()=>{
  const next=wrap.nextElementSibling,parent=wrap.parentNode;
  wrap.classList.add("row-leave");
  setTimeout(()=>{wrap.remove();wrap.classList.remove("row-leave");renumberRows();toast("Row removed","info",{action:{label:"Undo",fn:()=>{parent.insertBefore(wrap,next&&next.parentNode===parent?next:null);wrap.classList.remove("row-enter");void wrap.offsetWidth;wrap.classList.add("row-enter");renumberRows()}}})},210);
 };
 $("actionRows").appendChild(wrap);renumberRows();
 if(animate){wrap.scrollIntoView({behavior:"smooth",block:"center"});setTimeout(()=>wrap.querySelector(".ar-main").focus({preventScroll:true}),250)}
}
async function openForm(meeting=null){
 const nb=$("newMeetingBtn");nb.classList.add("is-busy");try{await ensureDirectory()}finally{nb.classList.remove("is-busy")}
 $("meetingForm").reset();$("actionRows").innerHTML="";$("meetingId").value=meeting?.id||"";$("modalTitle").textContent=meeting?"Edit draft":"New Meeting";
 const fields={meetingName:"name",meetingRef:"reference",meetingDate:"date",startTime:"startTime",endTime:"endTime",facilitator:"facilitator",venue:"venue",remarks:"remarks",recordedBy:"recordedBy",designation:"designation",email:"email"};
 Object.entries(fields).forEach(([id,key])=>$(id).value=meeting?.[key]||"");
 {const d=$("designation"),v=meeting?.designation||"";if(v&&![...d.options].some(o=>o.value===v)){const o=document.createElement("option");o.value=o.textContent=v;d.appendChild(o);d.value=v;}}
 $("present").value=(meeting?.present||[]).join(", ");$("absent").value=(meeting?.absent||[]).join(", ");
 (meeting?.actions?.length?meeting.actions:[{}]).forEach(addActionRow);
 openModal($("meetingModal"));$("meetingModal").querySelector(".modal").scrollTop=0;formSnapshot=formState();
 setTimeout(()=>$("meetingName").focus(),60);
}
function closeForm(){closeModalEl($("meetingModal"))}
async function requestCloseForm(){if(formDirty()&&!await uiConfirm({title:"Discard changes?",message:"You have unsaved changes in this meeting. Close without saving?",okText:"Discard",cancelText:"Keep editing",danger:true}))return;closeForm()}
function collectRows(){return [...$("actionRows").querySelectorAll(".action-row")].map(row=>({id:uid(),mainTopic:row.querySelector(".ar-main").value.trim(),topic:row.querySelector(".ar-topic").value.trim(),department:row.querySelector(".ar-dept").value.trim(),decision:row.querySelector(".ar-decision").value.trim(),timeline:row.querySelector(".ar-timeline").value.trim(),dueDate:row.querySelector(".ar-due").value,owner:row.querySelector(".ar-owner").value.trim(),status:row.querySelector(".ar-status").value,restrictedTo:[...row.querySelectorAll(".ar-restrict:checked")].map(c=>Number(c.value)),assigneeIds:[...row.querySelectorAll(".ar-assign:checked")].map(c=>Number(c.value))})).filter(a=>a.decision)}
async function saveMeeting(state,btn){
 const id=$("meetingId").value, existing=db.meetings.find(m=>m.id===id);
 const meeting={id:id||uid(),name:$("meetingName").value.trim(),reference:$("meetingRef").value.trim(),date:$("meetingDate").value,startTime:$("startTime").value,endTime:$("endTime").value,facilitator:$("facilitator").value.trim(),venue:$("venue").value.trim(),remarks:$("remarks").value.trim(),present:$("present").value.split(",").map(s=>s.trim()).filter(Boolean),absent:$("absent").value.split(",").map(s=>s.trim()).filter(Boolean),recordedBy:$("recordedBy").value.trim(),designation:$("designation").value.trim(),email:$("email").value.trim(),actions:collectRows(),state};
 try {
  if(!meeting.name||!meeting.date){toast("Please enter the meeting name and date before saving.","warn");($("meetingName").value.trim()?$("meetingDate"):$("meetingName")).focus();return}
  await withBusy(btn,async()=>{
   await apiRequest(existing?`/meetings/${encodeURIComponent(id)}`:"/meetings",{method:existing?"PUT":"POST",body:JSON.stringify(meeting)});
   formSnapshot=formState(); await reloadAndRender(); closeForm(); showView("meetings"); toast(state==="draft"?"Draft saved (only you can see it)":"Meeting saved as final","success");
  });
 } catch(err) { toast("Could not save meeting: "+err.message,"error"); }
}
async function submitFinal(e){e.preventDefault();const btn=e.submitter||$("meetingForm").querySelector('button[type="submit"]');if(await uiConfirm({title:"Save this meeting as final?",message:"Once saved as final, it cannot be edited again. Use \"Save as Draft\" if you still need changes.",okText:"Save as final",icon:"🔒"}))saveMeeting("final",btn)}
function openDetail(id){
 const m=db.meetings.find(x=>x.id===id);if(!m)return;
 $("detailContent").innerHTML=`<div class="modal-header"><div><div class="eyebrow">MINUTES OF THE MEETING</div><h2>${escapeHTML(m.name)} ${isDraft(m)?'<span class="pill draft">Draft</span>':'<span class="pill locked">Final · locked</span>'}</h2></div><button class="icon-btn" id="closeDetail" aria-label="Close" title="Close (Esc)">×</button></div>
 <div class="detail-body"><div class="detail-meta"><div><small>Date & time</small><strong>${fmtDate(m.date)} · ${escapeHTML(timeRange(m))}</strong></div><div><small>Meeting reference</small><strong>${escapeHTML(m.reference||"—")}</strong></div><div><small>Venue</small><strong>${escapeHTML(m.venue||"—")}</strong></div><div><small>Facilitator</small><strong>${escapeHTML(m.facilitator||"—")}</strong></div><div><small>Members present</small><strong>${(m.present||[]).length}</strong></div><div><small>Members absent</small><strong>${(m.absent||[]).length}</strong></div></div>
 <div class="detail-section"><h3>Remarks</h3><p>${escapeHTML(m.remarks||"—")}</p></div>
 <div class="detail-section"><h3>Members present</h3><p>${escapeHTML((m.present||[]).join(", ")||"—")}</p></div><div class="detail-section"><h3>Members absent</h3><p>${escapeHTML((m.absent||[]).join(", ")||"—")}</p></div>
 <div class="detail-section"><h3>Major decisions & action items</h3><div class="table-scroll"><table><thead><tr><th>S/N</th><th>Main topic / topic</th><th>Division / Dept.</th><th>Major decision</th><th>Timeline</th><th>Actioner</th><th>Status</th></tr></thead><tbody>${(m.actions||[]).map((a,i)=>`<tr><td>${i+1}</td><td><b>${escapeHTML(a.mainTopic||"—")}</b><br>${escapeHTML(a.topic||"")}</td><td>${escapeHTML(a.department||"—")}</td><td>${escapeHTML(a.decision)}${lockTag(a)}</td><td>${escapeHTML(a.timeline||fmtDate(a.dueDate))}</td><td>${escapeHTML(a.owner||"—")}${ackLine(a)}</td><td>${statusPill(a.status)}</td></tr>`).join("")||'<tr><td colspan="7">No action rows.</td></tr>'}</tbody></table></div></div>
 <div class="detail-section"><h3>Recorded by</h3><p>${escapeHTML(m.recordedBy||"—")} · ${escapeHTML(m.designation||"—")} · ${escapeHTML(m.email||"—")}</p></div>
 <div class="detail-actions">${(isDraft(m)&&m.isMine&&(authUser?.role==="admin"||authUser?.role==="editor"))?'<button class="btn btn-primary" id="editMeeting">Edit draft</button>':""}<button class="btn btn-outline" id="printMeeting">Print / Save PDF</button>${((isDraft(m)&&m.isMine&&authUser?.role!=="viewer")||(!isDraft(m)&&authUser?.role==="admin"))?'<button class="btn btn-outline" id="deleteMeeting">Delete Meeting</button>':""}</div></div>`;
 openModal($("detailModal"));$("detailModal").querySelector(".modal").scrollTop=0;setTimeout(()=>$("closeDetail")?.focus(),60);
 $("closeDetail").onclick=()=>closeModalEl($("detailModal"));
 if($("editMeeting")) $("editMeeting").onclick=()=>{closeModalEl($("detailModal"));openForm(m)};
 $("printMeeting").onclick=()=>printMeeting(m);
 if($("deleteMeeting")) $("deleteMeeting").onclick=async()=>{const btn=$("deleteMeeting");if(await uiConfirm({title:"Delete this meeting?",message:`"${m.name}" and all its action items will be permanently deleted.`,okText:"Delete",danger:true,icon:"🗑"})){try{await withBusy(btn,async()=>{await apiRequest(`/meetings/${encodeURIComponent(id)}`,{method:"DELETE"});await reloadAndRender();closeModalEl($("detailModal"));showView("meetings");toast("Meeting deleted","success")})}catch(err){toast("Delete failed: "+err.message,"error")}}};
}
function printMeeting(m){
 const rows=(m.actions||[]).map((a,i)=>`<tr><td>${i+1}</td><td>${escapeHTML(a.mainTopic)}<br>${escapeHTML(a.topic)}</td><td>${escapeHTML(a.department)}</td><td>${escapeHTML(a.decision)}</td><td>${escapeHTML(a.timeline||"")}</td><td>${escapeHTML(a.owner)}</td></tr>`).join("");
 const w=window.open("","_blank");if(!w){toast("Please allow pop-ups to print");return}
 w.document.write(`<!doctype html><html><head><title>Meeting Minutes - ${escapeHTML(m.reference)}</title><style>body{font:12px Arial;color:#111;margin:28px}h1{text-align:center;font-size:22px;margin:0 0 22px}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{border:1px solid #999;padding:7px;text-align:left;vertical-align:top}th{background:#eee}.meta td{width:50%}.muted{color:#555}</style></head><body><h1>Minutes of the Meeting</h1><table class="meta"><tr><td><b>Meeting Name</b><br>${escapeHTML(m.name)}</td><td><b>Date</b><br>${fmtDate(m.date)}<br><b>Time</b> ${escapeHTML(timeRange(m))}</td></tr><tr><td><b>Facilitator</b><br>${escapeHTML(m.facilitator)}</td><td><b>Meeting Reference</b><br>${escapeHTML(m.reference)}</td></tr><tr><td><b>Venue</b><br>${escapeHTML(m.venue)}</td><td><b>Remarks</b><br>${escapeHTML(m.remarks)}</td></tr><tr><td colspan="2"><b>Members Present</b><br>${escapeHTML((m.present||[]).join(", "))}</td></tr><tr><td colspan="2"><b>Members Absent</b><br>${escapeHTML((m.absent||[]).join(", "))}</td></tr></table><h3>Major Decisions & Action Items</h3><table><thead><tr><th>S/N</th><th>Main topic / topic</th><th>Division / Dept.</th><th>Major Decisions</th><th>Timeline</th><th>Actioner</th></tr></thead><tbody>${rows}</tbody></table><p><b>Recorded by:</b> ${escapeHTML(m.recordedBy)} &nbsp; <b>Designation:</b> ${escapeHTML(m.designation)} &nbsp; <b>Email:</b> ${escapeHTML(m.email)}</p><script>window.onload=()=>window.print()<\/script></body></html>`);w.document.close();
}
function exportJSON(){toast("Backup file downloaded","success");const blob=new Blob([JSON.stringify({version:1,exportedAt:new Date().toISOString(),meetings:db.meetings},null,2)],{type:"application/json"});downloadBlob(blob,"meeting-backup-"+todayISO()+".json")}
function downloadBlob(blob,name){const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download=name;a.click();URL.revokeObjectURL(url)}
function importJSON(file){const reader=new FileReader();reader.onload=async()=>{try{const parsed=JSON.parse(reader.result),meetings=Array.isArray(parsed)?parsed:parsed.meetings;if(!Array.isArray(meetings))throw Error("Invalid backup");if(await uiConfirm({title:`Import ${meetings.length} meeting(s)?`,message:"This imports meetings into the shared MySQL database. Existing final meetings are never overwritten.",okText:"Import",icon:"⇧"})){const stop=toast("Importing…","info",{duration:60000});try{const r=await apiRequest("/meetings/import",{method:"POST",body:JSON.stringify({meetings})});await reloadAndRender();showView("dashboard");toast(`Imported ${r.count}`+(r.skipped?`, skipped ${r.skipped} (already final)`:""),"success")}finally{stop()}}}catch(e){toast("Import failed: "+e.message,"error")}};reader.readAsText(file)}
function bindEvents(){
 document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>showView(b.dataset.view));
 document.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>showView(b.dataset.go));
 $("newMeetingBtn").onclick=()=>openForm();$("closeModal").onclick=requestCloseForm;$("cancelModal").onclick=requestCloseForm;$("meetingForm").onsubmit=submitFinal;$("saveDraftBtn").onclick=()=>saveMeeting("draft",$("saveDraftBtn"));$("addActionRow").onclick=()=>addActionRow({},true);
 $("meetingSearch").oninput=debounce(renderMeetings,140);$("departmentFilter").onchange=renderMeetings;$("actionSearch").oninput=debounce(renderActions,140);$("actionStatusFilter").onchange=renderActions;
 $("backupBtn").onclick=exportJSON;$("importFile").onchange=e=>{if(e.target.files[0])importJSON(e.target.files[0]);e.target.value=""};
 $("printListBtn").onclick=()=>window.print();
 document.body.addEventListener("input",e=>{const f=e.target.closest(".vis-filter");if(!f)return;const q=f.value.toLowerCase();f.closest(".vis-body").querySelectorAll(".vis-item").forEach(l=>l.classList.toggle("hidden",!l.textContent.toLowerCase().includes(q)))});
 document.body.addEventListener("change",e=>{const c=e.target.closest(".pick-cb");if(!c)return;
  if(c.classList.contains("ar-assign")&&c.checked){const rs=[...c.closest(".action-row").querySelectorAll(".ar-restrict")];if(rs.some(x=>x.checked)){const t=rs.find(x=>x.value===c.value);if(t&&!t.checked){t.checked=true;t.dispatchEvent(new Event("change",{bubbles:true}))}}}
  const box=c.closest(".vis-pick"),n=box.querySelectorAll(".pick-cb:checked").length;box.querySelector(".vis-count").textContent=n?box.dataset.fmt.replace("{n}",n):box.dataset.empty});
 document.body.addEventListener("click",async e=>{
  const g=e.target.closest("[data-go-dyn]");if(g){showView(g.dataset.goDyn);return}
  const b=e.target.closest("[data-ack]");if(!b)return;
  try{await withBusy(b,async()=>{await apiRequest(`/meetings/${encodeURIComponent(b.dataset.meeting)}/actions/${encodeURIComponent(b.dataset.action)}/ack`,{method:"POST"});await reloadAndRender();toast("Acknowledged. Thank you.","success")})}
  catch(err){toast("Could not acknowledge: "+err.message,"error")}});
 document.body.addEventListener("click",e=>{const open=e.target.closest("[data-open]");if(open)openDetail(open.dataset.open)});
 document.body.addEventListener("change",async e=>{const s=e.target.closest(".status-select");if(!s)return;const m=db.meetings.find(x=>x.id===s.dataset.meeting),a=m?.actions.find(x=>x.id===s.dataset.action);if(a){s.dataset.status=s.value;s.classList.add("saving");try{await apiRequest(`/meetings/${encodeURIComponent(m.id)}/actions/${encodeURIComponent(a.id)}`,{method:"PATCH",body:JSON.stringify({status:s.value})});s.blur();await reloadAndRender();toast(`Status changed to "${s.value}"`,"success")}catch(err){toast("Status update failed: "+err.message,"error");rerender()}finally{s.classList.remove("saving")}}});
 // Keyboard: Enter/Space opens focused cards; Esc closes dialogs; "/" focuses search; "N" new meeting; Ctrl+S saves draft
 document.body.addEventListener("keydown",e=>{const o=e.target.closest?.("[data-open][role=button]");if(o&&(e.key==="Enter"||e.key===" ")){e.preventDefault();openDetail(o.dataset.open)}});
 document.addEventListener("keydown",e=>{
  if(!authUser||document.querySelector(".ui-dialog-backdrop"))return;
  const formOpen=!$("meetingModal").classList.contains("hidden"),detailOpen=!$("detailModal").classList.contains("hidden");
  if(e.key==="Escape"){if(detailOpen){e.preventDefault();closeModalEl($("detailModal"))}else if(formOpen){e.preventDefault();requestCloseForm()}return}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="s"&&formOpen){e.preventDefault();saveMeeting("draft",$("saveDraftBtn"));return}
  const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)||document.activeElement?.isContentEditable;
  if(typing||formOpen||detailOpen||e.ctrlKey||e.metaKey||e.altKey)return;
  if(e.key==="/"){const v=document.querySelector(".nav-link.active")?.dataset.view;const inp=v==="actions"?$("actionSearch"):$("meetingSearch");if(v!=="actions"&&v!=="meetings")showView("meetings");e.preventDefault();setTimeout(()=>inp.focus(),30)}
  else if(e.key.toLowerCase()==="n"&&!$("newMeetingBtn").classList.contains("hidden")){e.preventDefault();openForm()}
 });
 // Click outside closes the details popup; the form asks first if there are unsaved changes
 $("detailModal").addEventListener("mousedown",e=>{if(e.target===$("detailModal"))closeModalEl($("detailModal"))});
 $("meetingModal").addEventListener("mousedown",e=>{if(e.target===$("meetingModal"))requestCloseForm()});
 window.addEventListener("beforeunload",e=>{if(formDirty()){e.preventDefault();e.returnValue=""}});
 window.addEventListener("offline",()=>toast("You are offline. Changes cannot be saved until the connection returns.","warn"));
 window.addEventListener("online",()=>{toast("Back online","success");if(authUser)refreshData(true)});
 {const bt=document.createElement("button");bt.className="back-top";bt.type="button";bt.textContent="↑ Back to top";bt.onclick=()=>window.scrollTo({top:0,behavior:"smooth"});document.body.appendChild(bt);window.addEventListener("scroll",()=>bt.classList.toggle("show",window.scrollY>600),{passive:true})}
}
/* ===================== Dark mode ===================== */
const isDark=()=>document.documentElement.dataset.theme==="dark";
function paintTheme(){const d=isDark();$("themeLabel").textContent=d?"Light mode":"Dark mode";$("themeIcon").setAttribute("href",d?"#i-sun":"#i-moon")}
function toggleTheme(){if(isDark())delete document.documentElement.dataset.theme;else document.documentElement.dataset.theme="dark";try{localStorage.setItem("mh_theme",isDark()?"dark":"light")}catch(_){}paintTheme()}

/* ===================== Dashboard insights ===================== */
const isoOf=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
const deptOf=a=>(a.department||"").trim()||"No department";
function renderInsights(actions){
 const open=actions.filter(a=>a.status!=="Completed"),end=new Date();end.setDate(end.getDate()+7);
 const from=todayISO(),to=isoOf(end),soon=open.filter(a=>a.dueDate&&a.dueDate>=from&&a.dueDate<=to).sort((x,y)=>x.dueDate.localeCompare(y.dueDate));
 const left=d=>{const n=Math.round((new Date(d+"T00:00:00")-new Date(from+"T00:00:00"))/864e5);return n===0?"Today":n===1?"Tomorrow":`In ${n} days`};
 $("dueSoon").innerHTML=soon.length?soon.slice(0,5).map(a=>`<div class="action-item" data-open="${escapeHTML(a.meetingId)}" tabindex="0" role="button">${dateTile(a.dueDate)}<div><p>${escapeHTML(a.decision)}</p><small>${escapeHTML(a.owner||"Unassigned")} · ${escapeHTML(deptOf(a))}</small></div><span class="due">${left(a.dueDate)}</span></div>`).join("")+(soon.length>5?`<p class="more-note">${soon.length-5} more due in this period</p>`:""):`<div class="empty">${emptyState("📅","No deadlines in the next 7 days.")}</div>`;
 const by=new Map();open.forEach(a=>{const r=by.get(deptOf(a))||{n:0,late:0};r.n++;if(isOverdue(a))r.late++;by.set(deptOf(a),r)});
 const rows=[...by].sort((x,y)=>y[1].n-x[1].n||x[0].localeCompare(y[0])),max=rows[0]?.[1].n||1;
 $("deptLoad").innerHTML=rows.length?`<div class="legend"><span><i class="k-open"></i>On time or no date</span><span><i class="k-late"></i>Overdue</span></div>`+rows.slice(0,6).map(([d,r])=>`<button type="button" class="dept-row" data-dept="${escapeHTML(d)}" title="${escapeHTML(d)}: ${r.n} not completed, ${r.late} overdue. Click to open them."><span class="dept-name">${escapeHTML(d)}</span><span class="dept-bar">${r.n-r.late?`<i class="k-open" style="width:${(r.n-r.late)/max*100}%"></i>`:""}${r.late?`<i class="k-late" style="width:${r.late/max*100}%"></i>`:""}</span><b>${r.n}</b></button>`).join("")+(rows.length>6?`<p class="more-note">${rows.length-6} more departments in the tracker</p>`:""):`<div class="empty">${emptyState("🎉","No pending work in any department.")}</div>`;
}

/* ===================== Board view (Action Tracker) ===================== */
let dragging=null,actionMode="table";
try{if(localStorage.getItem("mh_actions")==="board")actionMode="board"}catch(_){}
function setActionMode(mode){actionMode=mode;try{localStorage.setItem("mh_actions",mode)}catch(_){}paintActionMode()}
function paintActionMode(){const b=actionMode==="board";$("actionsBoard").classList.toggle("hidden",!b);$("actionsTablePanel").classList.toggle("hidden",b);document.querySelectorAll("[data-mode]").forEach(x=>x.setAttribute("aria-pressed",x.dataset.mode===actionMode))}
const STATUSES=["Open","In Progress","Completed"];
function renderBoard(list){
 paintActionMode();
 $("actionsBoard").innerHTML=STATUSES.map(st=>{const c=list.filter(a=>(a.status||"Open")===st);return `<section class="kb-col" data-status="${st}" aria-label="${st}"><header><i></i><h3>${st}</h3><b>${c.length}</b></header><div class="kb-list">${c.map(a=>{const can=canChangeStatus(a);return `<article class="kb-card ${isOverdue(a)?"late":""}" ${can?'draggable="true"':""} data-meeting="${escapeHTML(a.meetingId)}" data-action="${escapeHTML(a.id)}"><p>${escapeHTML(a.decision)}${lockTag(a)}</p><small>${escapeHTML(a.meetingName)}</small><div class="kb-meta"><span>${escapeHTML(a.owner||"Unassigned")}</span>${a.dueDate?`<span class="due ${isOverdue(a)?"late":""}">${isOverdue(a)?"Overdue":"Due"} ${fmtDate(a.dueDate)}</span>`:""}</div>${ackLine(a)}<div class="kb-foot"><select class="status-select" aria-label="Status" data-status="${st}" data-meeting="${escapeHTML(a.meetingId)}" data-action="${escapeHTML(a.id)}" ${can?"":"disabled"}>${STATUSES.map(o=>`<option ${o===st?"selected":""}>${o}</option>`).join("")}</select><button class="table-action" data-open="${escapeHTML(a.meetingId)}">View</button></div></article>`}).join("")||'<div class="kb-empty">No actions here</div>'}</div></section>`}).join("");
}
async function moveAction(mid,aid,status){
 const a=db.meetings.find(m=>m.id===mid)?.actions.find(x=>x.id===aid);if(!a||(a.status||"Open")===status)return;
 const old=a.status;a.status=status;rerender();   // move the card at once, put it back if the server says no
 try{await apiRequest(`/meetings/${encodeURIComponent(mid)}/actions/${encodeURIComponent(aid)}`,{method:"PATCH",body:JSON.stringify({status})});await reloadAndRender();toast(`Moved to "${status}"`,"success")}
 catch(err){const cur=db.meetings.find(m=>m.id===mid)?.actions.find(x=>x.id===aid);if(cur)cur.status=old;rerender();toast("Status update failed: "+err.message,"error")}
}
function bindBoard(){
 const board=$("actionsBoard"),clear=()=>board.querySelectorAll(".drop").forEach(c=>c.classList.remove("drop"));
 board.addEventListener("dragstart",e=>{const c=e.target.closest?.(".kb-card[draggable]");if(!c)return;dragging={mid:c.dataset.meeting,aid:c.dataset.action};e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("text/plain",c.dataset.action);setTimeout(()=>c.classList.add("dragging"))});
 board.addEventListener("dragend",()=>{dragging=null;clear();board.querySelectorAll(".dragging").forEach(c=>c.classList.remove("dragging"))});
 board.addEventListener("dragover",e=>{const col=e.target.closest(".kb-col");if(!dragging||!col)return;e.preventDefault();e.dataTransfer.dropEffect="move";if(!col.classList.contains("drop")){clear();col.classList.add("drop")}});
 board.addEventListener("dragleave",e=>{if(!board.contains(e.relatedTarget))clear()});
 board.addEventListener("drop",e=>{const col=e.target.closest(".kb-col");if(!dragging||!col)return;e.preventDefault();const d=dragging;dragging=null;clear();moveAction(d.mid,d.aid,col.dataset.status)});
 document.querySelectorAll("[data-mode]").forEach(b=>b.onclick=()=>setActionMode(b.dataset.mode));
 $("actionDeptFilter").onchange=renderActions;
 $("deptLoad").addEventListener("click",e=>{const r=e.target.closest("[data-dept]");if(!r)return;$("actionSearch").value="";$("actionStatusFilter").value="Not completed";fillDeptFilter(r.dataset.dept);showView("actions")});
}
function fillDeptFilter(value){const sel=$("actionDeptFilter"),cur=value??sel.value,ds=[...new Set(allActions().map(deptOf))].sort();if(cur&&!ds.includes(cur))ds.push(cur);sel.innerHTML='<option value="">All departments</option>'+ds.map(d=>`<option value="${escapeHTML(d)}" ${d===cur?"selected":""}>${escapeHTML(d)}</option>`).join("")}

/* ===================== Meeting calendar ===================== */
let calMonth=new Date(new Date().getFullYear(),new Date().getMonth(),1);const calOpen=new Set();
function renderCalendar(){
 const y=calMonth.getFullYear(),mo=calMonth.getMonth(),first=new Date(y,mo,1-calMonth.getDay()),weeks=Math.ceil((calMonth.getDay()+new Date(y,mo+1,0).getDate())/7),today=todayISO();
 const by={};db.meetings.forEach(m=>(by[m.date]=by[m.date]||[]).push(m));Object.values(by).forEach(l=>l.sort((a,b)=>(a.startTime||"").localeCompare(b.startTime||"")));
 $("calTitle").textContent=calMonth.toLocaleDateString(undefined,{month:"long",year:"numeric"});
 let html=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(d=>`<div class="cal-head">${d}</div>`).join(""),count=0;
 for(let i=0;i<weeks*7;i++){
  const d=new Date(first.getFullYear(),first.getMonth(),first.getDate()+i),iso=isoOf(d),list=by[iso]||[],inMonth=d.getMonth()===mo,show=calOpen.has(iso)||list.length<=3?list:list.slice(0,2);if(inMonth)count+=list.length;
  html+=`<div class="cal-day ${inMonth?"":"out"} ${iso===today?"today":""}"><span class="cal-num">${d.getDate()}</span>${show.map(m=>`<button type="button" class="cal-ev ${isDraft(m)?"draft":""}" data-open="${escapeHTML(m.id)}" title="${escapeHTML(m.name)}${isDraft(m)?" (draft)":""}">${m.startTime?`<b>${escapeHTML(m.startTime)}</b> `:""}${escapeHTML(m.name)}</button>`).join("")}${list.length>show.length?`<button type="button" class="cal-more" data-cal-more="${iso}">+${list.length-show.length} more</button>`:""}</div>`;
 }
 $("calGrid").innerHTML=html;$("calCount").textContent=count===1?"1 meeting this month":`${count} meetings this month`;
}
function bindCalendar(){
 const go=n=>{calMonth=n===0?new Date(new Date().getFullYear(),new Date().getMonth(),1):new Date(calMonth.getFullYear(),calMonth.getMonth()+n,1);renderCalendar()};
 $("calPrev").onclick=()=>go(-1);$("calNext").onclick=()=>go(1);$("calToday").onclick=()=>go(0);
 $("calGrid").addEventListener("click",e=>{const b=e.target.closest("[data-cal-more]");if(b){calOpen.add(b.dataset.calMore);renderCalendar()}});
}

/* ===================== Ctrl+K smart search ===================== */
let closePalette=()=>{};
function openPalette(){
 if(!authUser||document.querySelector(".ui-dialog-backdrop")||!$("meetingModal").classList.contains("hidden"))return;
 const prev=document.activeElement,bd=document.createElement("div");bd.className="ui-dialog-backdrop pal-back";
 bd.innerHTML='<div class="pal" role="dialog" aria-modal="true" aria-label="Search"><div class="pal-in"><svg class="ic" aria-hidden="true"><use href="#i-search"/></svg><input type="text" placeholder="Search meetings, actions or pages" aria-label="Search meetings, actions or pages" role="combobox" aria-expanded="true" aria-controls="palList" autocomplete="off" spellcheck="false"><span class="kbd">Esc</span></div><div class="pal-list" id="palList" role="listbox"></div></div>';
 const inp=bd.querySelector("input"),box=bd.querySelector(".pal-list");let items=[],at=0;
 const go=(label,view,icon)=>({group:"Pages",label,icon,run:()=>showView(view)});
 const fixed=[go("Dashboard","dashboard","grid"),go("My Actions","my","star"),go("All Meetings","meetings","doc"),go("Calendar","calendar","cal"),go("Action Tracker","actions","check")];
 if(authUser.role==="admin")fixed.push({group:"Pages",label:"User Management",icon:"users",run:()=>{location.href="admin-users.html"}});
 if(!$("newMeetingBtn").classList.contains("hidden"))fixed.push({group:"Commands",label:"New meeting",icon:"plus",run:()=>openForm()});
 fixed.push({group:"Commands",label:isDark()?"Switch to light mode":"Switch to dark mode",icon:isDark()?"sun":"moon",run:toggleTheme});
 const meetings=[...db.meetings].sort((a,b)=>b.date.localeCompare(a.date)).map(m=>({group:"Meetings",icon:"doc",label:m.name,sub:[fmtDate(m.date),m.reference,isDraft(m)?"Draft":""].filter(Boolean).join(" · "),text:[m.name,m.reference,m.facilitator,m.venue,m.recordedBy,...(m.present||[])].join(" "),run:()=>openDetail(m.id)}));
 const actions=allActions().map(a=>({group:"Actions",icon:"check",label:a.decision,sub:[a.owner||"Unassigned",isOverdue(a)?"Overdue":a.status,a.meetingName].join(" · "),text:[a.decision,a.mainTopic,a.topic,a.owner,a.department,a.meetingName,(a.assignees||[]).map(x=>x.name).join(" ")].join(" "),run:()=>openDetail(a.meetingId)}));
 const draw=()=>{
  const words=inp.value.toLowerCase().split(/\s+/).filter(Boolean),hit=x=>{const t=(x.text||x.label).toLowerCase();return words.every(w=>t.includes(w))},top=(l,n)=>l.filter(hit).sort((a,b)=>words.length?(b.label.toLowerCase().startsWith(words[0])-a.label.toLowerCase().startsWith(words[0])):0).slice(0,n);
  items=words.length?[...top(fixed,4),...top(meetings,6),...top(actions,6)]:[...fixed,...meetings.slice(0,4)];at=0;
  let g="";box.innerHTML=items.length?items.map((x,i)=>`${x.group!==g?`<div class="pal-group" role="presentation">${g=x.group}</div>`:""}<div class="pal-item" role="option" id="pal${i}" data-i="${i}"><svg class="ic" aria-hidden="true"><use href="#i-${x.icon}"/></svg><span><b>${escapeHTML(x.label)}</b>${x.sub?`<small>${escapeHTML(x.sub)}</small>`:""}</span></div>`).join(""):'<div class="empty">Nothing found. Try another word.</div>';mark();
 };
 const mark=scroll=>{box.querySelectorAll(".pal-item").forEach((e,i)=>e.setAttribute("aria-selected",i===at));inp.setAttribute("aria-activedescendant",items.length?"pal"+at:"");if(scroll)$("pal"+at)?.scrollIntoView({block:"nearest"})};
 const close=()=>{closePalette=()=>{};document.removeEventListener("keydown",key,true);bd.remove();prev?.focus?.()};closePalette=close;
 const run=i=>{const x=items[i];if(x){close();x.run()}};
 const key=e=>{if(e.key==="Escape"){e.preventDefault();e.stopPropagation();close()}else if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();if(items.length){at=(at+(e.key==="ArrowDown"?1:-1)+items.length)%items.length;mark(true)}}else if(e.key==="Enter"&&!e.isComposing){e.preventDefault();e.stopPropagation();run(at)}else if(e.key==="Tab"){e.preventDefault()}};
 inp.oninput=draw;box.onmousemove=e=>{const r=e.target.closest(".pal-item");if(r&&+r.dataset.i!==at){at=+r.dataset.i;mark()}};box.onclick=e=>{const r=e.target.closest(".pal-item");if(r){e.stopPropagation();run(+r.dataset.i)}};
 bd.addEventListener("mousedown",e=>{if(e.target===bd)close()});document.addEventListener("keydown",key,true);document.body.appendChild(bd);draw();inp.focus();
}
function bindFeatures(){
 bindBoard();bindCalendar();paintTheme();paintActionMode();$("themeBtn").onclick=toggleTheme;$("paletteBtn").onclick=openPalette;
 document.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==="k"&&authUser){e.preventDefault();openPalette()}});
}

$("todayLabel").textContent=new Date().toLocaleDateString(undefined,{weekday:"short",day:"numeric",month:"short",year:"numeric"});
bindEvents();bindFeatures();
(async()=>{await startAuthenticatedApp();})();
setInterval(() => {
 if (!authUser || document.hidden || !$("meetingModal").classList.contains("hidden")) return;
 refreshData();
}, 15000);
/* Open tabs pick up a new portal version by themselves, but never while a form, popup or text box is in use. */
let uiVersion="";
async function checkUiVersion(){
 if(document.hidden)return;
 try{
  const rs=await Promise.all(["/","/app.js","/styles.css"].map(u=>fetch(u,{method:"HEAD",cache:"no-store"}))),tags=rs.map(r=>r.ok?r.headers.get("ETag"):null);
  if(tags.some(t=>!t))return;const v=tags.join("|");if(!uiVersion){uiVersion=v;return}
  const typing=/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||"")&&document.activeElement.value;
  if(v!==uiVersion&&!dragging&&!typing&&!document.querySelector(".modal-backdrop:not(.hidden),.ui-dialog-backdrop"))location.reload();
 }catch(_){}
}
checkUiVersion();setInterval(checkUiVersion,30000);
document.addEventListener("visibilitychange", () => {
 if (!document.hidden && authUser) refreshData();
});