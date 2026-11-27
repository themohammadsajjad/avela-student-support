import http.cookiejar
import uuid
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request
import urllib.error

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from prediction import predict, validate_features

class PredictionTests(unittest.TestCase):
    def setUp(self):
        self.example=json.loads((ROOT/'web/examples.json').read_text())[0]['features']

    def test_probabilities_and_examples(self):
        for row in json.loads((ROOT/'web/examples.json').read_text()):
            result=predict(row['features'])
            self.assertAlmostEqual(sum(result['probabilities'].values()),1)
            self.assertTrue(0<=result['risk']<=1)
            self.assertTrue(result['counseling_note'])

    def test_rejects_bad_inputs(self):
        for key,value in [('grade',float('nan')),('enrolled',-1),('enrolled',4.5),('admission',True),('approved',27)]:
            with self.assertRaises(ValueError):
                validate_features({**self.example,key:value})
        with self.assertRaises(ValueError):validate_features({})
        with self.assertRaises(ValueError):validate_features({**self.example,'approved':6,'enrolled':4})

    def test_split_integrity(self):
        splits=json.loads((ROOT/'data/splits.json').read_text())
        a,b,c=[set(splits[k]) for k in ['train','validation','test']]
        self.assertFalse(a&b or a&c or b&c)
        self.assertEqual(len(a|b|c),4424)
        model=json.loads((ROOT/'web/model.json').read_text())
        self.assertFalse(any('2nd' in f['source'] or f['source']=='Target' for f in model['fields']))

class ServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory()
        with socket.socket() as s:
            s.bind(('127.0.0.1',0));cls.port=s.getsockname()[1]
        cls.base=f'http://127.0.0.1:{cls.port}'
        cls.env={**os.environ,'DROPGUARD_DB':str(Path(cls.temp.name)/'test.db')}
        cls.start_server()

    @classmethod
    def start_server(cls):
        cls.proc=subprocess.Popen([sys.executable,'server.py','--port',str(cls.port)],cwd=ROOT,env=cls.env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        for _ in range(50):
            try: urllib.request.urlopen(cls.base+'/api/health',timeout=1);return
            except (OSError,urllib.error.URLError):time.sleep(.1)
        raise RuntimeError('Test server did not start')

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate();cls.proc.wait();cls.temp.cleanup()

    def setUp(self):
        self.client=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.email=str(uuid.uuid4())+'@example.test'
        code,_=self.request('/api/auth/signup','POST',{'name':'Test Counselor','email':self.email,'institution':'Test University','password':'testing-password-123'})
        self.assertEqual(code,201)

    def test_account_isolation_and_login(self):
        example=json.loads((ROOT/'web/examples.json').read_text())[0]
        _,record=self.request('/api/records','POST',example)
        first=self.client
        self.client=urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.assertEqual(self.request('/api/records')[0],401)
        code,_=self.request('/api/auth/signup','POST',{'name':'Second Counselor','email':str(uuid.uuid4())+'@example.test','password':'another-password-123'})
        self.assertEqual(code,201)
        self.assertEqual(self.request('/api/records')[1],[])
        self.assertEqual(self.request('/api/records/'+record['id'],'PATCH',{'status':'Closed'})[0],404)
        self.assertEqual(self.request('/api/records/'+record['id'],'DELETE')[0],404)
        self.assertEqual(self.request('/api/records','POST',example)[0],201)
        self.assertEqual(self.request('/api/auth/logout','POST',{})[0],200)
        self.assertEqual(self.request('/api/records')[0],401)
        self.assertEqual(self.request('/api/auth/login','POST',{'email':self.email,'password':'incorrect-password'})[0],401)
        self.assertEqual(self.request('/api/auth/login','POST',{'email':self.email,'password':'testing-password-123'})[0],200)
        self.assertEqual(self.request('/api/records')[1][0]['id'],record['id'])

    def request(self,path,method='GET',body=None,headers=None):
        req=urllib.request.Request(self.base+path,data=json.dumps(body).encode() if body is not None else None,method=method,headers={'Content-Type':'application/json',**(headers or {})})
        try:
            with self.client.open(req) as r:return r.status,json.load(r)
        except urllib.error.HTTPError as e:return e.code,json.load(e)

    def test_record_lifecycle_and_restart(self):
        example=json.loads((ROOT/'web/examples.json').read_text())[0]
        code,record=self.request('/api/records','POST',example);self.assertEqual(code,201)
        self.assertEqual(self.request('/api/records','POST',example)[0],409)
        code,changed=self.request('/api/records/'+record['id'],'PATCH',{'status':'Contacted','notes':'Agreed on a check-in next week.'})
        self.assertEqual(code,200);self.assertEqual(changed['status'],'Contacted')
        self.proc.terminate();self.proc.wait();type(self).start_server()
        rows=self.request('/api/records')[1];self.assertEqual(rows[0]['notes'],'Agreed on a check-in next week.')
        self.assertGreaterEqual(len(self.request('/api/audit')[1]),2)
        self.assertEqual(self.request('/api/records/'+record['id'],'DELETE')[0],200)
        self.assertEqual(self.request('/api/records')[1],[])

    def test_validation_and_origin(self):
        self.assertEqual(self.request('/api/predict','POST',{'features':{}})[0],400)
        ex=json.loads((ROOT/'web/examples.json').read_text())[0]
        self.assertEqual(self.request('/api/records','POST',ex,{'Origin':'https://untrusted.example'})[0],400)
        self.assertEqual(self.request('/api/records/missing','PATCH',{'status':'Closed'})[0],404)
        self.assertEqual(self.request('/data/data.csv')[0],404)
        self.assertEqual(self.request('/../server.py')[0],404)

    def test_profile_picture_lifecycle(self):
        tiny_png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
        self.assertEqual(self.request('/api/account','PATCH',{'name':'Test Counselor','institution':'Test University','avatar':'data:image/svg+xml;base64,PHN2Zz4='})[0],400)
        code,updated=self.request('/api/account','PATCH',{'name':'Test Counselor','institution':'Test University','avatar':tiny_png})
        self.assertEqual(code,200);self.assertEqual(updated['avatar'],tiny_png)
        code,kept=self.request('/api/account','PATCH',{'name':'Updated Counselor','institution':'Test University'})
        self.assertEqual(code,200);self.assertEqual(kept['avatar'],tiny_png)
        self.proc.terminate();self.proc.wait();type(self).start_server()
        code,account=self.request('/api/account')
        self.assertEqual(code,200);self.assertEqual(account['profile']['avatar'],tiny_png)
        code,cleared=self.request('/api/account','PATCH',{'name':'Updated Counselor','institution':'Test University','avatar':''})
        self.assertEqual(code,200);self.assertEqual(cleared['avatar'],'')

if __name__=='__main__':unittest.main()
