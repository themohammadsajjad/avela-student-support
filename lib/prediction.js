import model from '../web/model.json';
const state={model};
export function validate(features) {
  if (!features || typeof features !== 'object' || Array.isArray(features)) throw new Error('Expected academic features.');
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
export function predict(features) {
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
