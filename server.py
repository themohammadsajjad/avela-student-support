"""Local Avela server. Run with: python3 server.py"""
import hashlib
import hmac
import secrets
import time
from http.cookies import SimpleCookie
import argparse
import base64
import json
import os
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from prediction import predict, validate_features

ROOT = Path(__file__).parent
DB = Path(os.environ.get('DROPGUARD_DB', ROOT/'data/dropguard.sqlite3'))

def connect():
    connection = sqlite3.connect(DB, timeout=10)
    connection.row_factory = sqlite3.Row
    return connection

def init_db():
    DB.parent.mkdir(parents=True,exist_ok=True)
    with connect() as db:
        db.execute('CREATE TABLE IF NOT EXISTS records (id TEXT PRIMARY KEY, payload TEXT NOT NULL)')
        db.execute("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,institution TEXT NOT NULL,password_hash TEXT NOT NULL,salt TEXT NOT NULL,avatar TEXT NOT NULL DEFAULT '')")
        cols={r['name'] for r in db.execute('PRAGMA table_info(accounts)').fetchall()}
        if 'avatar' not in cols:
            db.execute("ALTER TABLE accounts ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")
        db.execute('CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY,owner_id TEXT NOT NULL,expires REAL NOT NULL)')
        db.execute('CREATE TABLE IF NOT EXISTS account_records (id TEXT PRIMARY KEY,owner_id TEXT NOT NULL,student_key TEXT NOT NULL,payload TEXT NOT NULL,UNIQUE(owner_id,student_key))')
        db.execute('CREATE TABLE IF NOT EXISTS account_audit (id INTEGER PRIMARY KEY,owner_id TEXT,record_id TEXT,action TEXT,at TEXT)')
        db.execute('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY,attempts INTEGER,since REAL)')

def now():
    return datetime.now(timezone.utc).isoformat()

def text_field(data,key,maximum,required=False):
    value=data.get(key,'')
    if not isinstance(value,str) or len(value)>maximum or (required and not value.strip()):
        raise ValueError(f'{key} must be text, at most {maximum} characters'+(' and not empty.' if required else '.'))
    return value.strip()

AVATAR_DATA_URL=re.compile(r'^data:image/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/]+={0,2})$',re.IGNORECASE)

def avatar_field(data):
    value=data.get('avatar','')
    if not isinstance(value,str):
        raise ValueError('Profile picture must be a valid image.')
    if value=='':
        return ''
    if len(value)>250_000:
        raise ValueError('Profile picture must be smaller than 250 KB.')
    match=AVATAR_DATA_URL.match(value)
    if not match:
        raise ValueError('Profile picture must be a PNG, JPEG, WebP, or GIF image.')
    try:
        base64.b64decode(match.group(2),validate=True)
    except Exception:
        raise ValueError('Profile picture contains invalid image encoding.')
    return value

class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,directory=str(ROOT/'web'),**kwargs)

    def end_headers(self):
        if getattr(self,'session_cookie',None): self.send_header('Set-Cookie',self.session_cookie)
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
        super().end_headers()

    def reply(self,data,status=200):
        raw=json.dumps(data,allow_nan=False).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json')
        self.send_header('Content-Length',str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def body(self):
        if urlparse('http://'+self.headers.get('Host','')).hostname not in ['localhost','127.0.0.1','::1']: raise ValueError('Localhost requests only.')
        origin=self.headers.get('Origin')
        if origin and urlparse(origin).netloc!=self.headers.get('Host'):
            raise ValueError('Cross-origin writes are not accepted.')
        length=int(self.headers.get('Content-Length','0'))
        if length<=0 or length>1_000_000:
            raise ValueError('Request must contain between 1 byte and 1 MB.')
        data=json.loads(self.rfile.read(length))
        if not isinstance(data,dict):
            raise ValueError('Expected a JSON object.')
        return data

    def current_user(self):
        cookie=SimpleCookie()
        try: cookie.load(self.headers.get('Cookie',''))
        except Exception: return None
        token=cookie.get('avela_session')
        if not token: return None
        digest=hashlib.sha256(token.value.encode()).hexdigest()
        with connect() as db:
            row=db.execute('SELECT a.id,a.email,a.name,a.institution,a.avatar FROM accounts a JOIN sessions s ON a.id=s.owner_id WHERE s.token_hash=? AND s.expires>?',(digest,time.time())).fetchone()
        return dict(row) if row else None

    def require_user(self):
        self.user=self.current_user()
        if not self.user:
            self.reply({'error':'Sign in to continue.'},401)
            return False
        return True

    def auth(self,data):
        email=text_field(data,'email',254,True).lower()
        password=data.get('password','')
        if not isinstance(password,str) or len(password)>128: raise ValueError('Password must be at most 128 characters.')
        key=self.client_address[0]+':'+email
        with connect() as db:
            attempt=db.execute('SELECT * FROM login_attempts WHERE key=?',(key,)).fetchone()
            if attempt and attempt['since']>time.time()-900 and attempt['attempts']>=10:
                return self.reply({'error':'Too many attempts. Try again in 15 minutes.'},429)
            if self.path=='/api/auth/signup':
                if len(password)<12: raise ValueError('Use a password with at least 12 characters.')
                if '@' not in email or '.' not in email.rsplit('@',1)[1]: raise ValueError('Enter a valid email address.')
                salt=secrets.token_hex(16)
                hashed=hashlib.pbkdf2_hmac('sha256',password.encode(),salt.encode(),600000).hex()
                uid=str(uuid.uuid4())
                try:
                    db.execute('INSERT INTO accounts(id,email,name,institution,password_hash,salt,avatar) VALUES (?,?,?,?,?,?,?)',(uid,email,text_field(data,'name',100,True),text_field(data,'institution',150),hashed,salt,avatar_field(data)))
                except sqlite3.IntegrityError:
                    return self.reply({'error':'An account with this email already exists. Sign in instead.'},409)
            else:
                account=db.execute('SELECT * FROM accounts WHERE email=?',(email,)).fetchone()
                hashed=hashlib.pbkdf2_hmac('sha256',password.encode(),(account['salt'] if account else 'missing-account-salt').encode(),600000).hex()
                if not account or not hmac.compare_digest(hashed,account['password_hash']):
                    count=attempt['attempts']+1 if attempt and attempt['since']>time.time()-900 else 1
                    since=attempt['since'] if count>1 else time.time()
                    db.execute('INSERT OR REPLACE INTO login_attempts VALUES (?,?,?)',(key,count,since))
                    return self.reply({'error':'Email or password is incorrect.'},401)
                uid=account['id']
            db.execute('DELETE FROM login_attempts WHERE key=?',(key,))
            token=secrets.token_urlsafe(32)
            db.execute('DELETE FROM sessions WHERE expires<?',(time.time(),))
            db.execute('INSERT INTO sessions VALUES (?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),uid,time.time()+604800))
        self.session_cookie=f'avela_session={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800'
        return self.reply({'ok':True},201 if self.path.endswith('signup') else 200)

    def do_GET(self):
        if urlparse('http://'+self.headers.get('Host','')).hostname not in ['localhost','127.0.0.1','::1']:
            return self.reply({'error':'Localhost requests only.'},403)
        path=urlparse(self.path).path
        if path=='/api/health':
            return self.reply(dict(status='ok',storage='SQLite',mode='local'))
        if path=='/api/account':
            user=self.current_user()
            return self.reply(dict(mode='local',authenticated=bool(user),profile=user))
        if path.startswith('/api/') and not self.require_user(): return
        if path=='/api/records':
            with connect() as db:
                rows=db.execute('SELECT payload FROM account_records WHERE owner_id=? ORDER BY rowid DESC',(self.user['id'],)).fetchall()
            return self.reply([json.loads(r['payload']) for r in rows])
        if path=='/api/audit':
            with connect() as db:
                rows=db.execute('SELECT record_id,action,at FROM account_audit WHERE owner_id=? ORDER BY id DESC LIMIT 200',(self.user['id'],)).fetchall()
            return self.reply([dict(r) for r in rows])
        if path not in ['/', '/index.html','/style.css','/app.js','/model.json','/metrics.json','/examples.json','/favicon.svg','/theme.js']:
            return self.reply({'error':'Not found'},404)
        return super().do_GET()

    def do_POST(self):
        try:
            data=self.body()
            if self.path in ['/api/auth/signup','/api/auth/login']: return self.auth(data)
            if not self.require_user(): return
            if self.path=='/api/auth/logout':
                cookie=SimpleCookie(self.headers.get('Cookie',''))
                with connect() as db: db.execute('DELETE FROM sessions WHERE token_hash=?',(hashlib.sha256(cookie['avela_session'].value.encode()).hexdigest(),))
                self.session_cookie='avela_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
                return self.reply({'ok':True})
            if self.path=='/api/predict':
                return self.reply(predict(data.get('features')))
            if self.path!='/api/records':
                return self.reply({'error':'Not found'},404)
            features=validate_features(data.get('features'))
            record=dict(id=str(uuid.uuid4()),name=text_field(data,'name',100,True),student_id=text_field(data,'student_id',50,True),program=text_field(data,'program',100),features=features,prediction=predict(features),status='Pending',notes='',created_at=now(),updated_at=now(),is_demo=bool(data.get('is_demo',False)))
            with connect() as db:
                existing=[json.loads(r[0])['student_id'] for r in db.execute('SELECT payload FROM account_records WHERE owner_id=?',(self.user['id'],))]
                if record['student_id'].casefold() in [v.casefold() for v in existing]:
                    return self.reply({'error':'This student ID already has an assessment. Delete it before replacing it.'},409)
                db.execute('INSERT INTO account_records VALUES (?,?,?,?)',(record['id'],self.user['id'],record['student_id'].casefold(),json.dumps(record)))
                db.execute('INSERT INTO account_audit(owner_id,record_id,action,at) VALUES (?,?,?,?)',(self.user['id'],record['id'],'Assessment created',now()))
            return self.reply(record,201)
        except (ValueError,TypeError,KeyError) as error:
            return self.reply({'error':str(error)},400)

    def do_PATCH(self):
        try:
            data=self.body()
            if not self.require_user(): return
            if self.path=='/api/account':
                name=text_field(data,'name',100,True)
                institution=text_field(data,'institution',150)
                with connect() as db:
                    if 'avatar' in data:
                        db.execute('UPDATE accounts SET name=?,institution=?,avatar=? WHERE id=?',(name,institution,avatar_field(data),self.user['id']))
                    else:
                        db.execute('UPDATE accounts SET name=?,institution=? WHERE id=?',(name,institution,self.user['id']))
                return self.reply(self.current_user())
            if not self.path.startswith('/api/records/'):
                return self.reply({'error':'Not found'},404)
            record_id=self.path.split('/')[-1]
            with connect() as db:
                row=db.execute('SELECT payload FROM account_records WHERE id=? AND owner_id=?',(record_id,self.user['id'])).fetchone()
                if not row:
                    return self.reply({'error':'Assessment not found'},404)
                record=json.loads(row[0])
                if 'status' in data:
                    if data['status'] not in ['Pending','Contacted','Support arranged','Closed']:
                        raise ValueError('Unknown follow-up status.')
                    record['status']=data['status']
                if 'notes' in data:
                    record['notes']=text_field(data,'notes',5000)
                record['updated_at']=now()
                db.execute('UPDATE account_records SET payload=? WHERE id=? AND owner_id=?',(json.dumps(record),record_id,self.user['id']))
                db.execute('INSERT INTO account_audit(owner_id,record_id,action,at) VALUES (?,?,?,?)',(self.user['id'],record_id,'Follow-up updated',now()))
            return self.reply(record)
        except (ValueError,TypeError) as error:
            return self.reply({'error':str(error)},400)

    def do_DELETE(self):
        if urlparse('http://'+self.headers.get('Host','')).hostname not in ['localhost','127.0.0.1','::1']:
            return self.reply({'error':'Localhost requests only.'},403)
        if not self.require_user(): return
        origin=self.headers.get('Origin')
        if origin and urlparse(origin).netloc!=self.headers.get('Host'):
            return self.reply({'error':'Cross-origin writes are not accepted.'},403)
        if not self.path.startswith('/api/records/'):
            return self.reply({'error':'Not found'},404)
        record_id=self.path.split('/')[-1]
        with connect() as db:
            result=db.execute('DELETE FROM account_records WHERE id=? AND owner_id=?',(record_id,self.user['id']))
            if result.rowcount==0:
                return self.reply({'error':'Assessment not found'},404)
            db.execute('INSERT INTO account_audit(owner_id,record_id,action,at) VALUES (?,?,?,?)',(self.user['id'],record_id,'Assessment deleted',now()))
        return self.reply({'deleted':True})

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=8000)
    args=parser.parse_args()
    init_db()
    print(f'Avela is running at http://127.0.0.1:{args.port}',flush=True)
    print('Local research app. Press Ctrl+C to stop.',flush=True)
    try:
        ThreadingHTTPServer(('127.0.0.1',args.port),Handler).serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')
