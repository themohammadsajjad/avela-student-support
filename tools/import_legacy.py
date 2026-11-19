"""Explicitly copy v1 local records to an existing Avela account. Back up first."""
import argparse
import json
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from server import connect, init_db
parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--email',required=True)
args=parser.parse_args()
init_db()
with connect() as db:
    owner=db.execute('SELECT id FROM accounts WHERE email=?',(args.email.strip().lower(),)).fetchone()
    if not owner: raise SystemExit('Create the target account before importing.')
    copied=0
    for row in db.execute('SELECT id,payload FROM records').fetchall():
        record=json.loads(row['payload'])
        result=db.execute('INSERT OR IGNORE INTO account_records VALUES (?,?,?,?)',(row['id'],owner['id'],record['student_id'].casefold(),row['payload']))
        copied+=result.rowcount
print(f'Copied {copied} records. Original records were kept.')
