import { predict } from './prediction.js';
export class RequestError extends Error { constructor(message: string, public status = 400) { super(message); } }
export function field(data: any, key: string, max: number, required = false): string {
  const v = data[key] ?? '';
  if (typeof v !== 'string' || v.length > max || (required && !v.trim())) throw new RequestError(`Enter a valid ${key} (up to ${max} characters).`);
  return v.trim();
}
export class AccountStore {
  constructor(private db: D1Database) {}
  async profile(owner: string) { return this.db.prepare('SELECT user_id AS id,name,email,institution FROM profiles WHERE user_id=?').bind(owner).first(); }
  async saveProfile(owner: string, email: string, data: any) {
    await this.db.prepare('INSERT INTO profiles VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET name=excluded.name,email=excluded.email,institution=excluded.institution')
      .bind(owner, field(data,'name',100,true), email, field(data,'institution',150), new Date().toISOString()).run();
    return this.profile(owner);
  }
  async list(owner: string) {
    const result = await this.db.prepare('SELECT payload FROM assessments WHERE owner_id=? ORDER BY created_at DESC').bind(owner).all<{payload:string}>();
    return result.results.map(r => JSON.parse(r.payload));
  }
  async create(owner: string, data: any) {
    let prediction;
    try { prediction = predict(data.features); } catch (e) { throw new RequestError((e as Error).message); }
    const now = new Date().toISOString();
    const record = {id:crypto.randomUUID(),name:field(data,'name',100,true),student_id:field(data,'student_id',50,true),program:field(data,'program',100),features:data.features,prediction,status:'Pending',notes:'',is_demo:data.is_demo === true,created_at:now,updated_at:now};
    try {
      await this.db.prepare('INSERT INTO assessments VALUES (?,?,?,?,?)').bind(record.id,owner,record.student_id.toLowerCase(),JSON.stringify(record),now).run();
    } catch(e) { if(String(e).includes('UNIQUE')) throw new RequestError('This student ID already has an assessment.',409); throw e; }
    return record;
  }
  async update(owner: string, id: string, data: any) {
    const row = await this.db.prepare('SELECT payload FROM assessments WHERE id=? AND owner_id=?').bind(id,owner).first<{payload:string}>();
    if(!row) throw new RequestError('Assessment not found.',404);
    const r = JSON.parse(row.payload);
    if('status' in data) {
      if(!['Pending','Contacted','Support arranged','Closed'].includes(data.status)) throw new RequestError('Unknown follow-up status.');
      r.status=data.status;
    }
    if('notes' in data) r.notes=field(data,'notes',5000);
    r.updated_at=new Date().toISOString();
    await this.db.prepare('UPDATE assessments SET payload=? WHERE id=? AND owner_id=?').bind(JSON.stringify(r),id,owner).run();
    return r;
  }
  async remove(owner: string, id: string) {
    const result=await this.db.prepare('DELETE FROM assessments WHERE id=? AND owner_id=?').bind(id,owner).run();
    if(!result.meta.changes) throw new RequestError('Assessment not found.',404);
    return {deleted:true};
  }
}
