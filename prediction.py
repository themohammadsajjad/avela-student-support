"""Portable inference for the exported logistic regression model."""
import json
import math
from pathlib import Path

MODEL = json.loads((Path(__file__).parent / 'web/model.json').read_text())

def validate_features(values):
    if not isinstance(values, dict):
        raise ValueError('Student features must be an object.')
    cleaned = {}
    for field in MODEL['fields']:
        key = field['key']
        value = values.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(f"{field['label']} must be a number.")
        if not field['min'] <= value <= field['max']:
            raise ValueError(f"{field['label']} must be between {field['min']} and {field['max']}.")
        if field['step']==1 and value != int(value):
            raise ValueError(f"{field['label']} must be a whole number.")
        cleaned[key] = value
    if cleaned['approved'] > cleaned['enrolled'] or cleaned['missed'] > cleaned['enrolled']:
        raise ValueError('Passed units and unassessed units cannot exceed enrolled units.')
    if cleaned['approved'] == 0 and cleaned['grade'] != 0:
        raise ValueError('Use a semester average of 0 when no units were passed (UCI convention).')
    if cleaned['approved'] > 0 and cleaned['grade'] < 10:
        raise ValueError('The UCI average for passed units must be at least 10 out of 20.')
    if cleaned['evaluations'] < cleaned['approved']:
        raise ValueError('Assessment attempts cannot be fewer than passed units.')
    return cleaned

def predict(values):
    values = validate_features(values)
    z = [(values[f['key']]-MODEL['mean'][i])/MODEL['scale'][i] for i,f in enumerate(MODEL['fields'])]
    logits = [b+sum(w*v for w,v in zip(weights,z)) for b,weights in zip(MODEL['intercept'],MODEL['weights'])]
    exp = [math.exp(v-max(logits)) for v in logits]
    probabilities = {name:value/sum(exp) for name,value in zip(MODEL['classes'], exp)}
    risk = probabilities['Dropout']
    tier = 'High' if risk >= MODEL['high_threshold'] else 'Review' if risk >= MODEL['support_threshold'] else 'Low'
    d,g = MODEL['classes'].index('Dropout'), MODEL['classes'].index('Graduate')
    contributions = [dict(label=f['label'], value=values[f['key']], contribution=(MODEL['weights'][d][i]-MODEL['weights'][g][i])*z[i]) for i,f in enumerate(MODEL['fields'])]
    contributions.sort(key=lambda v: abs(v['contribution']), reverse=True)
    actions=[]
    if values['enrolled'] and values['approved']/values['enrolled'] < .6:
        actions.append('Discuss unfinished units and agree on a manageable tutoring or resit plan.')
    if values['missed'] > 0:
        actions.append('Ask about missed assessments and check whether timetable or access barriers can be resolved.')
    if 0 < values['grade'] < 12:
        actions.append('Offer subject-specific practice and an academic advisor check-in.')
    if tier!='Low':
        actions.append('Invite the student to a supportive conversation; confirm their circumstances before taking action.')
    if not actions:
        actions.append('Continue normal academic check-ins and offer support if the student requests it.')
    note=f"First-semester assessment: {tier.lower()} review priority; estimated dropout probability {risk:.0%}. {values['approved']:.0f} of {values['enrolled']:.0f} units passed. " + ' '.join(actions) + ' This is a research estimate, not a decision about the student.'
    return dict(probabilities=probabilities, risk=risk, tier=tier, predicted_class=max(probabilities,key=probabilities.get), contributions=contributions, actions=actions, counseling_note=note, model_version=MODEL['version'])
