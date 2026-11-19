"""Rebuild the model and its report from the original UCI data."""
from pathlib import Path
import hashlib
import json
import urllib.request
import zipfile
import numpy as np
import pandas as pd
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import RandomForestClassifier, GradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import accuracy_score, f1_score, precision_score, recall_score, confusion_matrix, roc_auc_score, brier_score_loss
from sklearn.model_selection import train_test_split
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parents[1]
SOURCE = 'https://archive.ics.uci.edu/static/public/697/predict+students+dropout+and+academic+success.zip'
FIELDS = [
    ('admission', 'Admission grade', 'Admission score', 0, 200, 0.1),
    ('previous', 'Previous qualification (grade)', 'Previous qualification score', 0, 200, 0.1),
    ('enrolled', 'Curricular units 1st sem (enrolled)', 'Units enrolled', 0, 26, 1),
    ('approved', 'Curricular units 1st sem (approved)', 'Units passed', 0, 26, 1),
    ('grade', 'Curricular units 1st sem (grade)', 'Semester average', 0, 20, 0.1),
    ('evaluations', 'Curricular units 1st sem (evaluations)', 'Assessment attempts', 0, 45, 1),
    ('missed', 'Curricular units 1st sem (without evaluations)', 'Units without assessments', 0, 26, 1),
]

def main():
    raw = ROOT / 'data/data.csv'
    if not raw.exists():
        raw.parent.mkdir(exist_ok=True)
        archive = raw.parent / 'uci697.zip'
        urllib.request.urlretrieve(SOURCE, archive)
        with zipfile.ZipFile(archive) as z:
            raw.write_bytes(z.read('data.csv'))
    frame = pd.read_csv(raw, sep=';')
    # Keep exact duplicate records together by removing duplicates before splitting.
    frame = frame.drop_duplicates().reset_index(drop=True)
    x = frame[[field[1] for field in FIELDS]].to_numpy(dtype=float)
    y = frame.Target.to_numpy()
    indices = np.arange(len(frame))
    train, rest = train_test_split(indices, test_size=.4, stratify=y, random_state=42)
    valid, test = train_test_split(rest, test_size=.5, stratify=y[rest], random_state=42)
    candidates = []
    for c in [.01, .1, 1, 10]:
        pipe = make_pipeline(StandardScaler(), LogisticRegression(C=c, max_iter=2000, random_state=42))
        pipe.fit(x[train], y[train])
        candidates.append((f1_score(y[valid], pipe.predict(x[valid]), average='macro'), c, pipe))
    _, chosen_c, deployed = max(candidates, key=lambda item: item[0])
    models = {
        'Majority baseline': DummyClassifier(strategy='most_frequent'),
        'Logistic regression (deployed)': deployed,
        'Random forest': RandomForestClassifier(n_estimators=200, min_samples_leaf=5, random_state=42, n_jobs=-1),
        'Gradient boosting': GradientBoostingClassifier(n_estimators=100, max_depth=2, random_state=42),
    }
    dropout_col = list(deployed.classes_).index('Dropout')
    probs = deployed.predict_proba(x[valid])[:, dropout_col]
    thresholds = np.arange(.15, .66, .01)
    # Choose the support threshold on validation data, never on the final test set.
    threshold = float(max(thresholds, key=lambda t: f1_score(y[valid]=='Dropout', probs>=t)))
    results = []
    for name, model in models.items():
        if model is not deployed:
            model.fit(x[train], y[train])
        pred = model.predict(x[test])
        prob = model.predict_proba(x[test])[:, list(model.classes_).index('Dropout')]
        results.append(dict(name=name, accuracy=accuracy_score(y[test], pred), macro_f1=f1_score(y[test], pred, average='macro'), dropout_recall=recall_score(y[test]=='Dropout', pred=='Dropout'), dropout_precision=precision_score(y[test]=='Dropout', pred=='Dropout', zero_division=0), roc_auc=roc_auc_score(y[test]=='Dropout', prob), brier=brier_score_loss(y[test]=='Dropout',prob), confusion_matrix=confusion_matrix(y[test],pred,labels=deployed.classes_).tolist()))
    scaler, estimator = deployed.steps[0][1], deployed.steps[1][1]
    bundle = dict(version='1.0.0', horizon='End of first semester', classes=estimator.classes_.tolist(), fields=[dict(key=k, source=src, label=label, min=low, max=high, step=step) for k,src,label,low,high,step in FIELDS], mean=scaler.mean_.tolist(), scale=scaler.scale_.tolist(), weights=estimator.coef_.tolist(), intercept=estimator.intercept_.tolist(), support_threshold=round(threshold,2), high_threshold=max(.65,round(threshold+.2,2)), training_medians=np.median(x[train],axis=0).tolist())
    report = dict(dataset='UCI Predict Students’ Dropout and Academic Success (697)', source=SOURCE, doi='10.24432/C5MC89', sha256=hashlib.sha256(raw.read_bytes()).hexdigest(), seed=42, records=len(frame), split=dict(train=len(train),validation=len(valid),test=len(test)), class_counts=frame.Target.value_counts().to_dict(), features=[f[1] for f in FIELDS], labels=estimator.classes_.tolist(), selected_C=chosen_c, models=results, support_threshold=round(threshold,2), support_precision=precision_score(y[test]=='Dropout', deployed.predict_proba(x[test])[:,dropout_col]>=threshold), support_recall=recall_score(y[test]=='Dropout', deployed.predict_proba(x[test])[:,dropout_col]>=threshold), selection='Logistic regression selected for exact additive explanations and portable inference. C chosen by validation macro-F1. Other models are benchmarks, not selected on test results.', limitations=['One Portuguese institution; not validated for Indian universities.', 'End-of-first-semester assessment, not enrollment-time prediction.', 'Enrolled is a separate outcome, not treated as graduate.', 'Probabilities are estimates; calibration is measured with Brier score, not guaranteed.', 'Suggested support actions are rules, not proven causal interventions.'])
    (ROOT/'web/model.json').write_text(json.dumps(bundle,indent=2))
    (ROOT/'web/metrics.json').write_text(json.dumps(report,indent=2))
    (ROOT/'data/splits.json').write_text(json.dumps(dict(train=train.tolist(),validation=valid.tolist(),test=test.tolist())))
    # Anonymous held-out rows are examples, not enrolled university students.
    examples=[]
    for i, row in enumerate(test[:10]):
        examples.append(dict(name=f'Demo Student {i+1:02}', student_id=f'DEMO-{i+1:03}', program='UCI example', features=dict(zip([f[0] for f in FIELDS],x[row].tolist())), actual_outcome=y[row]))
    (ROOT/'web/examples.json').write_text(json.dumps(examples,indent=2))
    print(json.dumps(report,indent=2))

if __name__=='__main__':
    main()
