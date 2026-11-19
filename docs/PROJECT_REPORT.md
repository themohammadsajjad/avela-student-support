> Version 2 adds the Avela interface and per-account storage. The original dataset, experiments and model results remain unchanged. See AVELA_V2.md for the updated architecture.

# Avela: Explainable Student Dropout Risk and Counseling Support

## Problem

Academic support teams need a manageable way to recognize students who may need help. A risk number alone is insufficient: staff need an understandable reason to reach out and a place to record follow-up. Avela combines a supervised model with a simple case-review workflow.

## Objectives

- Estimate three academic outcome probabilities from first-semester information.
- Compare a transparent classifier against baseline and ensemble methods.
- Explain feature contributions without presenting correlation as causation.
- Generate short, actionable academic-support notes.
- Preserve assessments and follow-up records in a working application.

## Dataset and scope

UCI dataset 697 has 4,424 student records from a Portuguese higher-education institution. Labels are Dropout, Enrolled and Graduate. The project uses seven academic variables. Demographic attributes, national macroeconomic indicators, financial-status fields with uncertain observation timing, second-semester data and final outcomes are excluded from inputs.

The assignment's named Student Performance dataset is unsuitable for directly learning actual dropout labels. Dataset 697 is a documented substitution requiring faculty approval. The README includes the source link, DOI and CC BY 4.0 attribution. Source CSV SHA-256 is recorded in the evaluation JSON.

The problem is explicitly an end-of-first-semester assessment. It cannot be described as a prediction before enrollment. It has not been validated at LPU or on contemporary Indian student records.

## Method

1. Read the real source CSV. Remove exact duplicate full records before splitting (none were removed in this run).
2. Select seven academic inputs and retain all three target classes.
3. Split with stratification into 2,654 training, 885 validation and 885 test records using seed 42.
4. Fit standardization only to training rows. Compare logistic regularization C in 0.01, 0.1, 1 and 10 by validation macro-F1.
5. Compare majority-class baseline, logistic regression, random forest and gradient boosting with the same split and features.
6. Choose a dropout support threshold by binary F1 on the validation set. It is separate from the most-likely-class prediction.
7. Evaluate fixed models on the test set. Export the logistic coefficients and scaler as JSON for matching browser and Python inference.

For standardized features z_j = (x_j - mean_j) / scale_j, class score s_k = b_k + sum_j(w_kj z_j). Class probabilities use softmax(s). The exact contribution of feature j to dropout-versus-graduate log-odds is (w_dropout,j - w_graduate,j) z_j. The intercept difference is the baseline. Contributions sum with that intercept to the log probability ratio; they are not probability-point changes. The Enrolled class remains in the probability normalization.

The model is not claimed to be calibrated merely because it outputs probabilities. Brier score is reported. Further calibration analysis and external validation would be needed before operational use.

## Application workflow

Enter or import academic inputs → validate ranges and relationships → calculate probabilities → assign review priority → display explanations and rule-based academic suggestions → save record → counselor documents contact/support → export or print.

The local backend recomputes predictions from validated features instead of trusting scores submitted by the browser. SQL writes use bound parameters. The frontend escapes record text before rendering. CSV export neutralizes formula prefixes. Names and IDs are not used as model features.

A high-priority threshold of at least 0.65 is a workflow convention, not an empirically optimized intervention policy. The review threshold is selected on validation data; its test precision and recall are shown separately from multiclass metrics.

## Technology

- Python standard library: HTTP server, SQLite, input handling and inference.
- HTML, CSS and JavaScript: responsive interface and optional on-device inference.
- scikit-learn: logistic regression, random forest, gradient boosting and evaluation.
- pandas and NumPy: source-data processing and numeric training.
- SQLite: local student records and lifecycle audit events.

The running Python app needs no third-party packages. Training libraries are optional because the numerical model is exported as JSON. No external chatbot or paid AI API is needed.

## Evaluation and known weaknesses

The generated results below contain the actual measurements from this build. The majority baseline gives useful context for accuracy. Macro-F1 exposes performance across all three classes, including the more difficult Enrolled group. The model is weakest at separating ongoing enrollment from eventual graduation; consult the confusion matrix rather than relying only on accuracy.

Logistic regression is selected for transparent, portable inference rather than winning every metric. Ensemble models perform better on some measures. This project does not claim state-of-the-art or production-grade performance.

The random stratified split measures within-dataset performance. It is not an external, institution-held-out or time-held-out evaluation. Student IDs and cohort timestamps are not available for stronger longitudinal checks. No fairness guarantee is established by excluding demographics: academic features can still carry group disparities. Demographic subgroup assessment and prospective evaluation are future work.

## Testing

Automated tests exercise probability normalization, input errors, split disjointness, feature availability, record creation, duplicates, updates, deletion, unknown routes, cross-origin writes, and record survival across a server restart. A Node test compares JavaScript and Python probabilities on the ten bundled examples to numerical precision. These are functional checks, not independent evidence of clinical or educational effectiveness.

## Viva questions

**Why supervised learning?** The training data includes observed outcome labels.

**Why three classes?** Students still enrolled have not been observed to graduate or drop out; relabeling them would change the meaning of the target.

**Why logistic regression?** It offers compact, deterministic inference and exact contributions to log-odds. Benchmarks expose its accuracy trade-off.

**What prevents leakage?** Only first-semester academic inputs are used, preprocessing is fitted on training rows, and model settings and thresholds are fixed with validation data before test evaluation.

**Is a counseling note AI-generated?** It is generated programmatically from explicit support rules and the prediction. It is not an LLM response or a validated intervention prescription.

**Does this work for our university?** It runs, but local predictive validity is unproven. Institution-specific data, approved handling, validation and counselor oversight would be required.

**Complexity?** For d inputs and K classes, logistic inference takes O(Kd) time and O(K+d) working space, excluding the stored O(Kd) model. Here d=7 and K=3. The interface sorts n records in O(n log n); the prototype's duplicate-ID lookup scans O(n) records. These are suitable for a classroom demo, not a claim of enterprise scalability.

## Future work

Collect approved longitudinal local data, test across cohorts/institutions, analyze subgroup error rates, study probability calibration, evaluate support interventions prospectively, and add authenticated role-based access for any institutional deployment.

## Measured results from the bundled run

| Model | Accuracy | Macro-F1 | Dropout recall (argmax) | Dropout AUC | Brier |
|---|---:|---:|---:|---:|---:|
| Majority baseline | 0.4994 | 0.2221 | 0.0000 | 0.5000 | 0.3209 |
| Logistic regression (deployed) | 0.6960 | 0.5363 | 0.7077 | 0.8640 | 0.1324 |
| Random forest | 0.7051 | 0.5806 | 0.6972 | 0.8588 | 0.1351 |
| Gradient boosting | 0.6994 | 0.5846 | 0.6831 | 0.8621 | 0.1341 |

Support threshold: 0.38. Test support precision: 0.6983. Test support recall: 0.7254.

See `web/metrics.json` for the confusion matrices, split sizes, source checksum and configuration.
