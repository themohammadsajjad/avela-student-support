'use strict';
const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const percent = value => `${(value * 100).toFixed(1)}%`;
const initials = name => name.split(/\s+/).slice(0,2).map(x=>x[0]).join('').toUpperCase();
const pages = {dashboard:'Overview',students:'Student records',assessment:'New assessment',model:'Model & results',guide:'Getting started',account:'My account'};
const state = {model:null, metrics:null, examples:[], records:[], local:false, page:'dashboard', result:null, draft:null,account:null,authMode:'signin',avatarDraft:undefined};
const SAFE_AVATAR_URL = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/i;
function safeAvatar(value) { return typeof value === 'string' && SAFE_AVATAR_URL.test(value) ? value : ''; }
function avatarMarkup(profile, fallback='A', alt='') {
  const src = safeAvatar(profile?.avatar);
  if (src) return `<img class="avatar-img" src="${src}" alt="${escapeHtml(alt)}">`;
  return escapeHtml(profile ? (initials(profile.name) || fallback) : fallback);
}
let toastTimer;
function toast(message, error=false) {
  $('#toast').textContent = message;
  $('#toast').className = `toast show ${error?'error':''}`;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>$('#toast').className='toast',5000);
}
async function api(path, method='GET', body) {
  const response = await fetch(path,{method,headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
  const data = await response.json();
  if(response.status===401 && state.account?.profile) {state.account.profile=null;state.account.authenticated=false;state.account.identity=null;state.records=[];renderAuth();}
  if(!response.ok) throw new Error(data.error || 'The request could not be completed.');
  return data;
}
const storeKey='dropguard-records-v1';
function persistBrowser(records) { localStorage.setItem(storeKey,JSON.stringify(records)); }
function validate(features) {
  for(const field of state.model.fields){
    const value=features[field.key];
    if(typeof value!=='number'||!Number.isFinite(value)||value<field.min||value>field.max) throw new Error(`${field.label} must be between ${field.min} and ${field.max}.`);
    if(field.step===1&&!Number.isInteger(value)) throw new Error(`${field.label} must be a whole number.`);
  }
  if(features.approved>features.enrolled||features.missed>features.enrolled) throw new Error('Passed units and unassessed units cannot exceed enrolled units.');
  if(features.approved===0&&features.grade!==0) throw new Error('Use a semester average of 0 when no units were passed (UCI convention).');
  if(features.approved>0&&features.grade<10) throw new Error('The UCI average for passed units must be at least 10 out of 20.');
  if(features.evaluations<features.approved) throw new Error('Assessment attempts cannot be fewer than passed units.');
}
function predict(features) {
  validate(features);
  const m=state.model;
  const z=m.fields.map((f,i)=>(features[f.key]-m.mean[i])/m.scale[i]);
  const logits=m.weights.map((w,k)=>w.reduce((s,v,i)=>s+v*z[i],m.intercept[k]));
  const exp=logits.map(x=>Math.exp(x-Math.max(...logits)));
  const total=exp.reduce((a,b)=>a+b,0);
  const probabilities=Object.fromEntries(m.classes.map((c,i)=>[c,exp[i]/total]));
  const risk=probabilities.Dropout;
  const tier=risk>=m.high_threshold?'High':risk>=m.support_threshold?'Review':'Low';
  const d=m.classes.indexOf('Dropout'), g=m.classes.indexOf('Graduate');
  const contributions=m.fields.map((f,i)=>({label:f.label,value:features[f.key],contribution:(m.weights[d][i]-m.weights[g][i])*z[i]})).sort((a,b)=>Math.abs(b.contribution)-Math.abs(a.contribution));
  const actions=[];
  if(features.enrolled&&features.approved/features.enrolled<.6) actions.push('Discuss unfinished units and agree on a manageable tutoring or resit plan.');
  if(features.missed>0) actions.push('Ask about missed assessments and check whether timetable or access barriers can be resolved.');
  if(features.grade>0&&features.grade<12) actions.push('Offer subject-specific practice and an academic advisor check-in.');
  if(tier!=='Low') actions.push('Invite the student to a supportive conversation; confirm their circumstances before taking action.');
  if(!actions.length) actions.push('Continue normal academic check-ins and offer support if the student requests it.');
  const counseling_note=`First-semester assessment: ${tier.toLowerCase()} review priority; estimated dropout probability ${(risk*100).toFixed(0)}%. ${features.approved} of ${features.enrolled} units passed. ${actions.join(' ')} This is a research estimate, not a decision about the student.`;
  return {probabilities,risk,tier,predicted_class:Object.keys(probabilities).reduce((a,b)=>probabilities[a]>probabilities[b]?a:b),contributions,actions,counseling_note,model_version:m.version};
}
async function saveRecord(data) {
  const record=await api('/api/records','POST',data);
  state.records.unshift(record); return record;
}
async function updateRecord(id,updates) {
  const record=await api(`/api/records/${id}`,'PATCH',updates);
  state.records[state.records.findIndex(r=>r.id===id)]=record;
  return record;
}
function heading(eyebrow,title,subtitle,buttons='') {return `<div class="page-heading"><div><p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p class="subtitle">${subtitle}</p></div><div class="button-row">${buttons}</div></div>`;}
function badge(tier){return `<span class="badge ${tier.toLowerCase()}">${tier==='High'?'High priority':tier==='Review'?'Needs review':'Low risk'}</span>`;}
function stats(){
  const high=state.records.filter(r=>r.prediction.tier==='High').length;
  const review=state.records.filter(r=>r.prediction.tier==='Review').length;
  const contacted=state.records.filter(r=>r.status!=='Pending').length;
  return `<div class="stats">${[
    ['Students assessed',state.records.length,'Saved in this workspace','◫'],['High priority',high,'A conversation comes first','↗'],['Needs review',review,'Consider a routine check-in','◷'],['Follow-ups started',contacted,'Contacted, supported or closed','✓']
  ].map(([label,value,note,icon])=>`<div class="stat"><div class="stat-head">${label}<span class="stat-icon">${icon}</span></div><div class="stat-value">${value.toString().padStart(2,'0')}</div><div class="stat-note">${note}</div></div>`).join('')}</div>`;
}
function studentTable(records){
  if(!records.length) return `<div class="empty"><strong>No assessments here yet</strong><p>Add a student or load the anonymous UCI examples to explore the workspace.</p><button class="btn" data-action="demo">Load 10 demo students</button></div>`;
  return `<div class="table-wrap"><table><thead><tr><th>Student</th><th>Risk estimate</th><th>Priority</th><th>Follow-up</th><th></th></tr></thead><tbody>${records.map(r=>`<tr><td><div class="student-cell"><span class="avatar">${escapeHtml(initials(r.name))}</span><div>${escapeHtml(r.name)}${r.is_demo?'<span class="demo-tag">DEMO</span>':''}<small>${escapeHtml(r.student_id)} · ${escapeHtml(r.program||'Unspecified program')}</small></div></div></td><td>${percent(r.prediction.risk)}<div class="risk-bar ${r.prediction.tier.toLowerCase()}"><i style="width:${r.prediction.risk*100}%"></i></div></td><td>${badge(r.prediction.tier)}</td><td><span class="badge neutral">${escapeHtml(r.status)}</span></td><td><button class="text-link" data-open="${r.id}" aria-label="View ${escapeHtml(r.name)}">View ↗</button></td></tr>`).join('')}</tbody></table></div>`;
}
function dashboard(){
  const records=[...state.records].sort((a,b)=>b.prediction.risk-a.prediction.risk);
  const high=records.filter(r=>r.prediction.tier==='High').length, review=records.filter(r=>r.prediction.tier==='Review').length, low=records.length-high-review;
  const h=records.length?high/records.length*100:0, rev=records.length?review/records.length*100:0;
  const model=state.metrics.models[1];
  return heading('YOUR SPACE FOR STUDENT SUCCESS',`Good to see you, ${escapeHtml(state.account.profile.name.split(' ')[0])}.`,'A clearer view of who might need a little more support.',`<button class="btn" data-action="export">↓ Export records</button><a class="btn primary" href="#assessment">＋ New assessment</a>`)+
  `<div class="welcome-grid"><section class="hero-strip"><div><p class="eyebrow">ROOM TO GROW</p><h2>A little support.<br>A brighter next chapter.</h2><p>Notice the signals. Make space for a conversation. Help every student find their way forward.</p><a href="#assessment" class="text-link">Start a thoughtful check-in →</a></div><img src="favicon.svg" alt="" class="hero-mark"></section><section class="today-card"><p class="eyebrow">ONE SMALL STEP</p><h2>${records.filter(r=>r.status==='Pending'&&r.prediction.tier!=='Low').length} conversations</h2><p>Students waiting for a supportive check-in. A little time can make a difference.</p><a href="#students" class="text-link">Open your student list →</a></section></div>`+stats()+
  `<div class="dashboard-grid"><div><section class="panel"><div class="panel-header"><div><h2>Students to keep in view</h2><p>Sorted by estimated dropout probability</p></div><a href="#students" class="text-link">View all →</a></div>${studentTable(records.slice(0,5))}</section><section class="panel"><div class="panel-header"><div><h2>The next small step</h2><p>Pending conversations, ordered by priority</p></div><span class="model-label">SUPPORT QUEUE</span></div>${records.filter(r=>r.status==='Pending'&&r.prediction.tier!=='Low').slice(0,3).map((r,i)=>`<div class="queue-item"><span class="queue-number">0${i+1}</span><div><strong>${escapeHtml(r.name)}</strong><p>${escapeHtml(r.prediction.actions[0])}</p><button class="text-link" data-open="${r.id}">Review support plan →</button></div></div>`).join('')||'<p class="note">No pending priority conversations. New assessments will appear here when a review is suggested.</p>'}</section></div><div class="right-column"><section class="panel"><div class="panel-header"><div><h2>A snapshot of support</h2><p>Current assessment distribution</p></div><span class="stat-icon">◔</span></div><div class="donut" style="background:conic-gradient(#d48c7c 0 ${h}%,#d8b878 ${h}% ${h+rev}%,#92b59a ${h+rev}% 100%)"><div><strong>${records.length}</strong><small>students assessed</small></div></div>${[['High priority',high,'high'],['Needs review',review,'review'],['Low risk',low,'low']].map(([label,n,c])=>`<div class="legend-row"><span class="dot ${c}"></span>${label}<b>${n}</b></div>`).join('')}<div class="callout">Priority levels organize follow-up. They do not determine a student's academic future.</div></section><section class="panel research-card"><p class="eyebrow">TRANSPARENT BY DESIGN</p><h2>Real data. Measured results.</h2><div class="big-score">${percent(model.accuracy)}</div><p>Three-class accuracy on ${state.metrics.split.test} held-out records. See the benchmarks and limitations behind this number.</p><a href="#model" class="text-link">Explore the model →</a></section></div></div>`;
}
function students(){return heading('YOUR WORKSPACE','Student records','Keep assessments, notes and follow-ups in one place.',`<button class="btn" data-action="template">CSV template</button><button class="btn" data-action="import">↑ Import CSV</button><button class="btn" data-action="export">↓ Export</button><a class="btn primary" href="#assessment">＋ Add student</a>`)+stats()+`<section class="panel"><div class="toolbar"><label class="search"><span class="visually-hidden">Search students</span><input id="search" placeholder="Search by name, student ID or program…"></label><select id="risk-filter" aria-label="Filter priority"><option value="">All priorities</option><option>High</option><option>Review</option><option>Low</option></select><select id="status-filter" aria-label="Filter follow-up"><option value="">All follow-ups</option><option>Pending</option><option>Contacted</option><option>Support arranged</option><option>Closed</option></select><button class="btn small" data-action="demo">Load demo data</button></div><div id="student-table">${studentTable(state.records)}</div><p class="note">Demo records are anonymous held-out UCI examples. Imported records must use the source dataset's score scales.</p></section>`;}
const fieldHints={admission:'Source scale: 0–200. Do not enter a CGPA directly.',previous:'Previous qualification on the UCI 0–200 scale.',enrolled:'Number of first-semester curricular units.',approved:'Units successfully completed in semester one.',grade:'Average across passed units: 10–20; use 0 if none passed.',evaluations:'Total assessment attempts, including repeat attempts.',missed:'Enrolled units with no assessment attempt.'};
function assessment(){return heading('EARLY SUPPORT','A better-informed check-in.','Assess a student using information available at the end of semester one.')+`<div class="form-columns"><section class="panel"><form id="assessment-form"><div id="form-error" role="alert"></div><div class="form-section"><div class="section-number">01 / STUDENT DETAILS</div><h2>Who are we supporting?</h2><p class="note">Use a demo or pseudonymous ID for your university presentation.</p><div class="form-grid"><div class="field"><label for="name">Student name</label><input id="name" name="name" maxlength="100" required placeholder="e.g. Demo Student"></div><div class="field"><label for="student_id">Student ID</label><input id="student_id" name="student_id" maxlength="50" required placeholder="e.g. STU-001"></div><div class="field"><label for="program">Program / department</label><input id="program" name="program" maxlength="100" placeholder="e.g. Computer Science"></div></div></div><div class="section-number">02 / ACADEMIC SIGNALS</div><h2>First-semester snapshot</h2><p class="note">All seven fields are required. These are academic measurements, not personality judgments.</p><div class="form-grid">${state.model.fields.map(f=>`<div class="field"><label for="${f.key}">${f.label}</label><input type="number" id="${f.key}" name="${f.key}" min="${f.min}" max="${f.max}" step="any" ${f.step===1?'inputmode="numeric"':''} required><small>${fieldHints[f.key]}</small></div>`).join('')}</div><div class="button-row spaced"><button class="btn primary" type="submit">Calculate assessment →</button><button class="btn" type="button" data-action="fill-example">Use a UCI example</button><button class="btn" type="reset" id="reset-form">Reset</button></div></form></section><aside><section class="panel" id="assessment-result"><span class="model-label">EXPLAINABLE MODEL</span><h2 class="spaced">A little context matters.</h2><p class="note">Your result will include three outcome probabilities, the strongest model contributions and suggested next steps.</p><div class="hint">This model was trained on a Portuguese institution. It needs local validation before it can support decisions at an Indian university.</div><p class="note">No paid AI service or API key is needed. Recommendations are transparent rules grounded in the entered academic data.</p></section></aside></div>`;}
function resultHtml(result,canSave=false){return `<div class="panel-header"><h2>Assessment result</h2>${badge(result.tier)}</div><div class="result-prob">${(result.risk*100).toFixed(1)}<small>%</small></div><p class="subtitle">Estimated probability of dropout</p><div class="spaced">${Object.entries(result.probabilities).map(([name,p])=>`<div class="prob-row"><span>${name}</span><div class="risk-bar"><i style="width:${p*100}%"></i></div><b>${percent(p)}</b></div>`).join('')}</div><p class="note">Most likely class: <strong>${result.predicted_class}</strong>. Review priority uses a separate support threshold.</p><h3 class="spaced">Suggested next steps</h3><ul class="action-list">${result.actions.map(a=>`<li>${escapeHtml(a)}</li>`).join('')}</ul><p class="note">These suggestions are rule-based; the model does not prove which intervention will work.</p>${canSave?'<button class="btn primary" data-action="save-assessment">Save to student records</button>':''}`;}
function modelPage(){const r=state.metrics;const chosen=r.models[1];return heading('OPEN TO INSPECTION','Behind every estimate.','The dataset, evaluation and limitations — all in one place.',`<button class="btn" data-action="download-metrics">↓ Download results</button>`)+`<div class="hint warning">Dataset correction: the assignment names UCI Student Performance. This project uses UCI dataset 697, which contains actual dropout labels. Confirm the substitution with your faculty.</div><div class="stats spaced">${[['Source records',r.records],['Training records',r.split.train],['Validation records',r.split.validation],['Held-out test',r.split.test]].map(([label,n])=>`<div class="stat"><div class="stat-head">${label}</div><div class="stat-value">${n.toLocaleString()}</div><div class="stat-note">Stratified split · seed 42</div></div>`).join('')}</div><section class="panel"><div class="panel-header"><div><h2>Model comparison</h2><p>Same feature set, same untouched test set. No invented performance targets.</p></div><span class="model-label">3 OUTCOME CLASSES</span></div><div class="table-wrap"><table><thead><tr><th>Model</th><th>Accuracy</th><th>Macro-F1</th><th>Dropout recall¹</th><th>ROC-AUC²</th><th>Brier² ↓</th></tr></thead><tbody>${r.models.map(m=>`<tr><td>${m.name}</td><td>${percent(m.accuracy)}</td><td>${m.macro_f1.toFixed(3)}</td><td>${percent(m.dropout_recall)}</td><td>${m.roc_auc.toFixed(3)}</td><td>${m.brier.toFixed(3)}</td></tr>`).join('')}</tbody></table></div><p class="note">¹ Recall from the most likely three-class prediction. ² Dropout versus the other two outcomes. Brier score measures probability error; lower is better.</p><p class="note">Logistic regression is deployed for exact additive explanations and lightweight, reproducible inference. The benchmark models perform better on some measures; we report this trade-off openly.</p></section><div class="guide-grid"><section class="panel"><h2>Confusion matrix</h2><p class="note">Rows: actual outcome. Columns: predicted outcome.</p><table class="matrix"><thead><tr><th>Actual ↓ / Predicted →</th>${r.labels.map(l=>`<th>${l}</th>`).join('')}</tr></thead><tbody>${chosen.confusion_matrix.map((row,i)=>`<tr><th>${r.labels[i]}</th>${row.map(v=>`<td>${v}</td>`).join('')}</tr>`).join('')}</tbody></table><p class="note">“Enrolled” means the outcome was still ongoing in the dataset. It is not equivalent to graduation.</p></section><section class="panel"><h2>A separate threshold for support</h2><p class="note">The review threshold (${percent(r.support_threshold)}) maximizes binary dropout F1 on validation data. It is fixed before test evaluation.</p><div class="model-grid"><div class="metric-tile">Support recall<strong>${percent(r.support_recall)}</strong></div><div class="metric-tile">Support precision<strong>${percent(r.support_precision)}</strong></div><div class="metric-tile">High priority<strong>≥ ${percent(state.model.high_threshold)}</strong></div></div><p class="note">The high-priority boundary is a workflow convention, not a validated intervention cutoff.</p></section></div><section class="panel"><h2>Methodology & limits</h2><ol class="method-list"><li>Use seven academic features available by the end of semester one. Exclude all second-semester features and final outcomes from inputs.</li><li>Split records 60/20/20 with stratification. Fit the scaler and models on training records only.</li><li>Choose logistic regression regularization using validation macro-F1. Choose the support threshold on validation data.</li><li>Evaluate once on the held-out test set. Preserve all three outcome labels.</li><li>Explain the dropout-versus-graduate log-odds using exact standardized feature contributions. These are associations, not causes.</li></ol><ul class="action-list">${r.limitations.map(l=>`<li>${escapeHtml(l)}</li>`).join('')}</ul><p class="note">Source: <a href="https://archive.ics.uci.edu/dataset/697/predict+students+dropout+and+academic+success" target="_blank" rel="noreferrer">UCI dataset 697</a> · DOI: ${r.doi} · CC BY 4.0. Dataset and author attribution are included in the project documentation.</p></section>`;}
function guide(){return heading('BUILD WITH UNDERSTANDING','Your project, explained.','A complete research workflow you can run, inspect and present.')+`<div class="guide-grid"><section class="panel"><h2>Run the complete app</h2><p class="note">Extract the project ZIP and open a terminal in its folder. Python 3.10 or newer is required. No packages are needed to run the included model.</p><code class="code">python3 server.py\n\n# Then open:\nhttp://127.0.0.1:8000</code><p class="note">On Windows, use <code>py server.py</code>. Your records are saved in a local SQLite database. Stop the server with Ctrl+C.</p></section><section class="panel"><h2>Hosted workspace vs local app</h2><p class="note">This workspace is currently using <strong>${state.local?'the Python backend and SQLite':'your private cloud account and D1 storage'}</strong>.</p><p class="note">The hosted version uses ChatGPT sign-in and saves your records to your Avela account. The downloadable Python app has separate email/password accounts and stores records in local SQLite. These two installations do not automatically sync.</p><p class="note">Your assessments and notes belong to your account. The local server binds only to your laptop. This is a university research prototype; institutional use requires local model validation and appropriate student-data procedures.</p></section><section class="panel"><h2>Retrain from the source dataset</h2><code class="code">python3 -m venv .venv\nsource .venv/bin/activate\npip install -r requirements-train.txt\npython ml/train.py\npython -m unittest discover -s tests -v</code><p class="note">The download includes the source CSV, fixed split indices, training script, model parameters, evaluation results and ten held-out examples. Retraining overwrites the model and results; restart the server afterward.</p></section><section class="panel"><h2>Prepare your university demo</h2><ol class="method-list"><li>Show the problem and confirm the dataset substitution.</li><li>Load ten UCI demo students.</li><li>Open a high-priority case and explain the result.</li><li>Record a follow-up note and update its status.</li><li>Export records and show the model comparison.</li><li>Explain limitations, especially the ongoing “Enrolled” class and geographic transfer.</li></ol></section></div><section class="panel"><h2>Input and output contract</h2><p class="note">Input scores follow the source data: admission and previous qualification are out of 200; semester grades are out of 20 and average passed units. A direct conversion from CGPA is not a validated mapping.</p><p class="note">CSV columns: <code>name,student_id,program,admission,previous,enrolled,approved,grade,evaluations,missed</code>. Download the template in Student records. Imports validate each row and report errors.</p><p class="note">The model estimates probabilities for Dropout, Enrolled and Graduate. Counseling notes are generated from clear academic support rules, without an LLM or external API.</p></section>`;}
function render(){if(!state.account?.profile)return renderAuth();updateIdentity();state.page=pages[location.hash.slice(1)]?location.hash.slice(1):'dashboard';$('#breadcrumb').innerHTML=`Workspace <span class="slash">/</span> ${pages[state.page]}`;document.querySelectorAll('[data-page]').forEach(a=>a.classList.toggle('active',a.dataset.page===state.page));$('#nav-count').textContent=state.records.length;$('#content').innerHTML=({dashboard,students,assessment,model:modelPage,guide,account:accountPage}[state.page])();if(state.page==='assessment') wireForm();if(state.page==='students'){['#search','#risk-filter','#status-filter'].forEach(s=>$(s).addEventListener('input',filterStudents));}}
function filterStudents(){const query=$('#search').value.toLowerCase(),risk=$('#risk-filter').value,status=$('#status-filter').value;$('#student-table').innerHTML=studentTable(state.records.filter(r=>`${r.name} ${r.student_id} ${r.program}`.toLowerCase().includes(query)&&(!risk||r.prediction.tier===risk)&&(!status||r.status===status)));}
function wireForm(){state.result=null;state.draft=null;$('#assessment-form').addEventListener('input',()=>{if(state.result){state.result=null;state.draft=null;$('#assessment-result').innerHTML='<h2>Inputs changed</h2><p class="note">Calculate again before saving this assessment.</p>';}});$('#assessment-form').addEventListener('reset',()=>{state.result=null;state.draft=null;$('#form-error').innerHTML='';$('#assessment-result').innerHTML='<h2>Ready when you are</h2><p class="note">Complete the fields to calculate an assessment.</p>';});$('#assessment-form').addEventListener('submit',async e=>{e.preventDefault();const submit=e.submitter;submit.disabled=true;try{const form=new FormData(e.target),features={};state.model.fields.forEach(f=>features[f.key]=Number(form.get(f.key)));validate(features);const draft={name:form.get('name').trim(),student_id:form.get('student_id').trim(),program:form.get('program').trim(),features};if(!draft.name||!draft.student_id)throw new Error('Name and student ID are required.');const result=await api('/api/predict','POST',{features});state.result=result;state.draft=draft;$('#form-error').innerHTML='';$('#assessment-result').innerHTML=resultHtml(result,true);}catch(error){$('#form-error').innerHTML=`<div class="error-box">${escapeHtml(error.message)}</div>`;}finally{submit.disabled=false;}});}
function openDetails(id){const r=state.records.find(x=>x.id===id);if(!r)return;$('#detail-content').innerHTML=`<div class="print-title">Avela · First-semester assessment</div><div class="detail-heading"><div><p class="eyebrow">STUDENT SUPPORT RECORD</p><h2>${escapeHtml(r.name)}</h2><p class="note">${escapeHtml(r.student_id)} · ${escapeHtml(r.program)}${r.is_demo?' · UCI demo record':''}</p></div><button class="close-btn" data-action="close" aria-label="Close details">×</button></div><div class="detail-grid"><section>${resultHtml(r.prediction)}</section><section><h3>What influenced the model?</h3><p class="note">Contributions to dropout versus graduate log-odds, relative to the training mean. Positive values increase these odds.</p>${r.prediction.contributions.map(c=>`<div class="contribution"><span>${escapeHtml(c.label)} (${c.value})</span><b class="${c.contribution>0?'risk-up':''}">${c.contribution>0?'+':''}${c.contribution.toFixed(2)}</b></div>`).join('')}<p class="note">These values are not percentage-point changes or causal effects.</p></section></div><h3>Draft counseling note</h3><p class="hint">${escapeHtml(r.prediction.counseling_note)}</p><form id="followup-form"><div class="field"><label for="follow-status">Follow-up status</label><select id="follow-status">${['Pending','Contacted','Support arranged','Closed'].map(s=>`<option ${r.status===s?'selected':''}>${s}</option>`).join('')}</select></div><div class="field spaced"><label for="follow-notes">Counselor notes</label><textarea id="follow-notes" maxlength="5000" placeholder="Record agreed next steps. Avoid unnecessary sensitive details.">${escapeHtml(r.notes)}</textarea></div><div class="button-row spaced"><button class="btn primary" type="submit">Save follow-up</button><button class="btn" type="button" data-action="print">Print report</button><button class="btn danger" type="button" data-delete="${r.id}">Delete assessment</button></div></form>`;$('#followup-form').addEventListener('submit',async e=>{e.preventDefault();try{await updateRecord(id,{status:$('#follow-status').value,notes:$('#follow-notes').value});toast('Follow-up saved.');render();}catch(err){toast(err.message,true);}});if(!$('#details').open)$('#details').showModal();}
function download(name,content,type='text/csv'){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function csvCell(value){let s=String(value??'');if(/^[=+@\-\t\r]/.test(s))s="'"+s;return `"${s.replace(/"/g,'""')}"`;}
const csvColumns=['name','student_id','program','admission','previous','enrolled','approved','grade','evaluations','missed'];
function exportRecords(){if(!state.records.length)return toast('Add an assessment before exporting.');const cols=[...csvColumns,'dropout_probability','enrolled_probability','graduate_probability','priority','status','counselor_notes','counseling_note','created_at','model_version','is_demo'];const rows=state.records.map(r=>[r.name,r.student_id,r.program,...state.model.fields.map(f=>r.features[f.key]),r.prediction.risk,r.prediction.probabilities.Enrolled,r.prediction.probabilities.Graduate,r.prediction.tier,r.status,r.notes,r.prediction.counseling_note,r.created_at,r.prediction.model_version,!!r.is_demo]);download('avela-assessments.csv',[cols,...rows].map(row=>row.map(csvCell).join(',')).join('\r\n'));}
function parseCSV(text){const rows=[];let row=[],cell='',quoted=false;for(let i=0;i<text.length;i++){const ch=text[i];if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(ch===','&&!quoted){row.push(cell);cell='';}else if((ch==='\n'||ch==='\r')&&!quoted){if(ch==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(v=>v.trim()))rows.push(row);row=[];cell='';}else cell+=ch;}if(quoted)throw new Error('CSV has an unclosed quoted field.');row.push(cell);if(row.some(v=>v.trim()))rows.push(row);return rows;}
async function importCSV(file){if(!file)return;if(file.size>1_000_000)return toast('Use a CSV smaller than 1 MB.',true);try{const rows=parseCSV((await file.text()).replace(/^\uFEFF/,''));const headers=rows.shift()?.map(h=>h.trim());if(!headers||!csvColumns.every(c=>headers.includes(c)))throw new Error('Required columns are missing. Download the CSV template first.');if(rows.length>500)throw new Error('Import at most 500 students at a time.');let saved=0;const errors=[];for(let i=0;i<rows.length;i++){try{const row=Object.fromEntries(headers.map((h,j)=>[h,rows[i][j]]));if(!row.name?.trim()||!row.student_id?.trim())throw new Error('Name and student ID are required.');if(row.name.length>100||row.student_id.length>50||(row.program||'').length>100)throw new Error('Student details are too long.');const features={};for(const f of state.model.fields){if(row[f.key]===undefined||row[f.key].trim()==='')throw new Error(`${f.label} is missing.`);features[f.key]=Number(row[f.key]);}validate(features);await saveRecord({name:row.name.trim(),student_id:row.student_id.trim(),program:(row.program||'').trim(),features,is_demo:false});saved++;}catch(e){errors.push({row:i+2,error:e.message});}}render();toast(`${saved} imported; ${errors.length} rejected.`,!!errors.length);if(errors.length)download('avela-import-errors.json',JSON.stringify(errors,null,2),'application/json');}catch(e){toast(e.message,true);}}
document.addEventListener('click',async e=>{const open=e.target.closest('[data-open]');if(open)return openDetails(open.dataset.open);const del=e.target.closest('[data-delete]');if(del){if(!confirm('Delete this assessment and its counselor notes?'))return;try{await api(`/api/records/${del.dataset.delete}`,'DELETE');state.records=state.records.filter(r=>r.id!==del.dataset.delete);$('#details').close();render();toast('Assessment deleted.');}catch(err){toast(err.message,true);}return;}const button=e.target.closest('[data-action]');if(!button)return;const action=button.dataset.action;try{if(action==='theme'){setTheme(document.documentElement.dataset.theme==='dark'?'light':'dark');return;}if(action==='auth-switch'){state.authMode=state.authMode==='signin'?'signup':'signin';renderAuth();return;}if(action==='logout'){await api('/api/auth/logout','POST',{});state.account.profile=null;state.avatarDraft=undefined;state.records=[];render();return;}if(action==='migrate-browser'){await migrateBrowser();return;}if(action==='close')$('#details').close();if(action==='print')window.print();if(action==='export')exportRecords();if(action==='import')$('#csv-file').click();if(action==='template')download('avela-import-template.csv',csvColumns.join(',')+'\nExample Student,STU-001,Computer Science,130,125,6,4,12,8,1\n');if(action==='download-metrics')download('avela-model-results.json',JSON.stringify(state.metrics,null,2),'application/json');if(action==='fill-example'){const example=state.examples[0];$('#name').value='Example assessment';$('#student_id').value=`STU-${Date.now().toString().slice(-6)}`;$('#program').value='UCI example';state.model.fields.forEach(f=>$(`#${f.key}`).value=example.features[f.key]);state.result=null;state.draft=null;$('#assessment-result').innerHTML='<h2>Example loaded</h2><p class="note">Calculate the assessment to see the trained model’s output.</p>';}if(action==='save-assessment'){if(!state.draft||!state.result)throw new Error('Calculate the assessment first.');button.disabled=true;try{await saveRecord(state.draft);state.result=null;state.draft=null;location.hash='students';toast('Assessment saved.');}finally{button.disabled=false;}}if(action==='demo'){button.disabled=true;let added=0;try{for(const example of state.examples){if(state.records.some(r=>r.student_id===example.student_id))continue;await saveRecord({...example,is_demo:true});added++;}render();toast(added?`${added} UCI demo students added.`:'Demo students are already loaded.');}finally{button.disabled=false;}}}catch(error){toast(error.message,true);}});
$('#csv-file').addEventListener('change',async e=>{await importCSV(e.target.files[0]);e.target.value='';});
window.addEventListener('hashchange',()=>{state.avatarDraft=undefined;if(state.model)render();});
async function refreshAccount(){
  state.avatarDraft=undefined;
  state.account=await api('/api/account');state.local=state.account.mode==='local';
  state.records=state.account.profile?await api('/api/records'):[];
  render();
}
async function init(){try{
  [state.model,state.metrics,state.examples]=await Promise.all(['model.json','metrics.json','examples.json'].map(async name=>{const r=await fetch(name);if(!r.ok)throw new Error(`Could not load ${name}`);return r.json();}));
  await refreshAccount();
}catch(error){$('#content').innerHTML=`<div class="error-box">${escapeHtml(error.message)}</div><p class="note">Please reload or start the local app with python3 server.py.</p>`;}}
init();

function setTheme(theme){
  document.documentElement.dataset.theme=theme;
  try{localStorage.setItem('avela-theme',theme);}catch{}
  const button=$('[data-action="theme"]');
  button.textContent=theme==='dark'?'☀ Light mode':'☾ Dark mode';
  button.setAttribute('aria-pressed',String(theme==='dark'));
}
function updateIdentity(){
  const p=state.account?.profile;
  $('#profile-name').textContent=p?.name||'Your Avela account';
  $('#profile-institution').textContent=p?.institution||'Room to grow';
  const hasPhoto=Boolean(safeAvatar(p?.avatar));
  document.querySelectorAll('.profile .avatar,.top-avatar').forEach(el=>{
    el.innerHTML=avatarMarkup(p,'A',p?`${p.name} profile picture`:'');
    el.classList.toggle('has-photo',hasPhoto);
  });
  $('#storage-status').textContent=p?(state.local?'Account saved · SQLite':'Account saved · Cloud'):'Your private workspace';
  setTheme(document.documentElement.dataset.theme||'dark');
}
function renderAuth(){
  updateIdentity();
  const cloud=state.account?.mode==='cloud';
  const needsProfile=cloud&&state.account.authenticated;
  const signup=state.authMode==='signup'||needsProfile;
  $('#content').innerHTML=`<div class="auth-shell"><section class="auth-story"><img src="favicon.svg" alt="Avela" width="64" height="64"><p class="eyebrow">AVELA · ROOM TO GROW</p><h1>Every next chapter<br>starts with care.</h1><p>A calmer space for meaningful student support. Keep your assessments, notes and next steps together.</p><div class="auth-promise">Thoughtful insights.<br>Personal follow-ups.<br>A little more room to grow.</div></section><section class="auth-form"><p class="eyebrow">WELCOME ${signup?'TO AVELA':'BACK'}</p><h2>${signup?'Make yourself at home.':'Your space to make a difference.'}</h2><p class="note">${needsProfile?'Add a few details to create your private Avela workspace.':cloud?'Sign in with ChatGPT, then create your Avela profile.':'Sign in or create an account to save your student records.'}</p>${cloud&&!needsProfile?`<a class="btn primary" href="${escapeHtml(state.account.signin)}" target="_top">Continue with ChatGPT →</a>`:`<form id="account-auth"><div id="auth-error" role="alert"></div>${signup?`<div class="field"><label for="account-name">Your name</label><input id="account-name" name="name" required maxlength="100" autocomplete="name" value="${escapeHtml(state.account?.identity?.name||'')}"></div><div class="field"><label for="account-institution">University / institution <span class="note">(optional)</span></label><input id="account-institution" name="institution" maxlength="150" autocomplete="organization"></div>`:''}${!cloud?`<div class="field"><label for="account-email">Email</label><input id="account-email" name="email" type="email" maxlength="254" required autocomplete="email"></div><div class="field"><label for="account-password">Password</label><input id="account-password" name="password" type="password" ${signup?'minlength="12"':''} maxlength="128" required autocomplete="${signup?'new-password':'current-password'}">${signup?'<small>At least 12 characters. Email recovery is not configured for local accounts.</small>':''}</div>`:''}<button class="btn primary" type="submit">${signup?'Create my workspace':'Sign in'} →</button></form>${!cloud?`<p class="note">${signup?'Already have an account?':'New here?'} <button class="text-link" data-action="auth-switch">${signup?'Sign in':'Create an account'}</button></p>`:''}`}<p class="auth-footnote">Your records are saved to your account. Theme preferences stay on this device.</p></section></div>`;
  $('#account-auth')?.addEventListener('submit',async e=>{
    e.preventDefault();const button=e.submitter;button.disabled=true;
    try{const data=Object.fromEntries(new FormData(e.target));await api(cloud?'/api/account':`/api/auth/${signup?'signup':'login'}`,'POST',data);await refreshAccount();toast(signup?'Welcome to Avela. Your workspace is ready.':'Welcome back.');}
    catch(err){$('#auth-error').textContent=err.message;}finally{button.disabled=false;}
  });
}
function legacyRecords(){try{const value=JSON.parse(localStorage.getItem(storeKey)||'[]');return Array.isArray(value)?value:[];}catch{return [];}}
function readAvatarFile(file){
  return new Promise((resolve,reject)=>{
    if(!file)return reject(new Error('Choose an image file.'));
    if(file.type==='image/svg+xml')return reject(new Error('Use a raster image such as PNG, JPEG, WebP, or GIF.'));
    if(file.type&&!file.type.startsWith('image/'))return reject(new Error('Choose an image file (PNG, JPEG, WebP, or GIF).'));
    if(file.size>10_000_000)return reject(new Error('Choose an image smaller than 10 MB.'));
    const reader=new FileReader();
    reader.onload=()=>{
      const img=new Image();
      img.onload=()=>{
        try{
          const crop=Math.min(img.naturalWidth,img.naturalHeight);
          if(!crop)throw new Error('Could not read image dimensions.');
          const size=Math.min(256,crop);
          const sx=(img.naturalWidth-crop)/2,sy=(img.naturalHeight-crop)/2;
          const canvas=document.createElement('canvas');
          canvas.width=size;canvas.height=size;
          const ctx=canvas.getContext('2d');
          ctx.drawImage(img,sx,sy,crop,crop,0,0,size,size);
          let dataUrl=canvas.toDataURL('image/webp',0.86);
          if(!dataUrl.startsWith('data:image/webp')&&dataUrl.length>120_000) dataUrl=canvas.toDataURL('image/jpeg',0.85);
          if(dataUrl.length>250_000) dataUrl=canvas.toDataURL('image/jpeg',0.72);
          if(dataUrl.length>250_000||!SAFE_AVATAR_URL.test(dataUrl)) throw new Error('Image is too large after compression. Try a simpler picture.');
          resolve(dataUrl);
        }catch(err){reject(err);}
      };
      img.onerror=()=>reject(new Error('This image format is not supported by your browser. Try PNG or JPEG.'));
      img.src=String(reader.result||'');
    };
    reader.onerror=()=>reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}
function accountPage(){
  const p=state.account.profile;
  const savedAvatar=safeAvatar(p.avatar);
  const currentAvatar=state.avatarDraft!==undefined?state.avatarDraft:savedAvatar;
  const avatarChanged=state.avatarDraft!==undefined&&state.avatarDraft!==savedAvatar;
  queueMicrotask(()=>{
    const updatePreview=()=>{
      const preview=$('#avatar-preview');
      const status=$('#avatar-status');
      const removeBtn=$('[data-action="remove-avatar"]');
      const chooseBtn=$('[data-action="choose-avatar"]');
      if(!preview)return;
      const shown=state.avatarDraft!==undefined?state.avatarDraft:safeAvatar(p.avatar);
      preview.innerHTML=avatarMarkup({...p,avatar:shown},'A',`${p.name} profile picture`);
      preview.classList.toggle('has-photo',Boolean(shown));
      if(chooseBtn)chooseBtn.textContent=shown?'Change picture':'Upload picture';
      if(removeBtn)removeBtn.hidden=!shown;
      if(status){
        if(state.avatarDraft!==undefined&&state.avatarDraft!==safeAvatar(p.avatar)){
          status.textContent=shown?'Preview ready — click Save profile to apply.':'Picture will be removed when you click Save profile.';
          status.hidden=false;
        }else{
          status.textContent='';
          status.hidden=true;
        }
      }
    };
    $('[data-action="choose-avatar"]')?.addEventListener('click',()=>$('#avatar-file')?.click());
    $('[data-action="remove-avatar"]')?.addEventListener('click',()=>{state.avatarDraft='';updatePreview();});
    $('#avatar-file')?.addEventListener('change',async e=>{
      const file=e.target.files?.[0];e.target.value='';
      if(!file)return;
      try{state.avatarDraft=await readAvatarFile(file);updatePreview();}catch(err){toast(err.message,true);}
    });
    $('#profile-form')?.addEventListener('submit',async e=>{
      e.preventDefault();const button=e.submitter;button.disabled=true;
      try{
        const formData=Object.fromEntries(new FormData(e.target));
        if(state.avatarDraft!==undefined)formData.avatar=state.avatarDraft;
        state.account.profile=await api('/api/account','PATCH',formData);
        state.avatarDraft=undefined;
        render();toast('Profile updated.');
      }catch(err){toast(err.message,true);}finally{button.disabled=false;}
    });
  });
  return heading('A SPACE OF YOUR OWN','My account','Your profile, preferences and saved student support records.')+`<div class="guide-grid"><section class="panel"><h2>Your profile</h2><p class="note">${escapeHtml(p.email)}</p><form id="profile-form"><div class="profile-avatar-editor"><div id="avatar-preview" class="profile-avatar-preview${currentAvatar?' has-photo':''}">${avatarMarkup({...p,avatar:currentAvatar},'A',`${p.name} profile picture`)}</div><div class="profile-avatar-controls"><strong>Profile picture</strong><p class="note">PNG, JPEG, WebP, or GIF. Automatically cropped and resized.</p><div class="button-row"><button class="btn small" type="button" data-action="choose-avatar">${currentAvatar?'Change picture':'Upload picture'}</button><button class="btn small" type="button" data-action="remove-avatar"${currentAvatar?'':' hidden'}>Remove</button></div><input id="avatar-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif,image/avif" hidden><small id="avatar-status" class="avatar-status"${avatarChanged?'':' hidden'}>${avatarChanged?(currentAvatar?'Preview ready — click Save profile to apply.':'Picture will be removed when you click Save profile.'):''}</small></div></div><div class="field"><label for="profile-edit-name">Name</label><input id="profile-edit-name" name="name" value="${escapeHtml(p.name)}" required maxlength="100"></div><div class="field spaced"><label for="profile-edit-institution">Institution</label><input id="profile-edit-institution" name="institution" value="${escapeHtml(p.institution)}" maxlength="150"></div><button class="btn primary spaced" type="submit">Save profile</button></form></section><section class="panel"><h2>Your saved workspace</h2><div class="big-score">${state.records.length}</div><p class="note">Assessments saved in ${state.local?'your local SQLite database':'your private cloud account'}. Only this account can access its records.</p><button class="btn" data-action="export">↓ Export my records</button>${legacyRecords().length?`<div class="hint spaced">Found ${legacyRecords().length} records from the old browser workspace.<p><button class="text-link" data-action="migrate-browser">Copy into this account →</button></p></div>`:''}<h3 class="spaced">Sign-in</h3><p class="note">${state.local?'This local account is separate from the hosted Avela account. Password recovery by email is not configured.':'Your identity is managed by ChatGPT. The site’s existing access permissions still apply.'}</p>${state.local?'<button class="btn" data-action="logout">Sign out</button>':`<a class="btn" target="_top" href="${escapeHtml(state.account.signout)}">Sign out</a>`}</section></div>`;
}
async function migrateBrowser(){
  if(!confirm('Copy old browser assessments into this account? The originals will remain on this device.'))return;
  let added=0,failed=0;
  for(const old of legacyRecords()){
    if(state.records.some(r=>r.student_id?.toLowerCase()===old.student_id?.toLowerCase()))continue;
    try{const r=await saveRecord(old);if(old.notes||old.status)await updateRecord(r.id,{notes:old.notes||'',status:old.status||'Pending'});added++;}catch{failed++;}
  }
  render();toast(`${added} records copied; ${failed} could not be copied.`,!!failed);
}
