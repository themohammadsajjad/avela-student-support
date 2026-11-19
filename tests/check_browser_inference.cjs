// Compare browser inference against the Python implementation on the bundled examples.
const fs = require('node:fs');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const model=JSON.parse(fs.readFileSync('web/model.json','utf8'));
const rows=JSON.parse(fs.readFileSync('web/examples.json','utf8'));
const sandbox={document:{querySelector:()=>({addEventListener(){}}),addEventListener(){}},window:{addEventListener(){}},console,setTimeout,clearTimeout};
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('web/app.js','utf8').replace(/\ninit\(\);/,''),sandbox);
vm.runInContext(`state.model=${JSON.stringify(model)}`,sandbox);
const expected=JSON.parse(execFileSync(process.env.PYTHON||'python3',['-c',"import json; from prediction import predict; print(json.dumps([predict(r['features']) for r in json.load(open('web/examples.json'))]))"],{encoding:'utf8'}));
rows.forEach((row,i)=>{
 const actual=vm.runInContext(`predict(${JSON.stringify(row.features)})`,sandbox);
 for(const name of model.classes)assert.ok(Math.abs(actual.probabilities[name]-expected[i].probabilities[name])<1e-12);
 assert.equal(actual.tier,expected[i].tier);
});
assert.equal(vm.runInContext(`parseCSV('name,notes\\r\\n"A, B","line 1\\nline 2"')[1][0]`,sandbox),'A, B');
console.log('PASS: JavaScript and Python probabilities match on all 10 examples; quoted CSV parsing passed.');
