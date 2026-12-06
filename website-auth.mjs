import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive=promisify(scrypt);
const sessionMs=30*24*60*60*1000;
export const sessionSeconds=sessionMs/1000;
const hash=value=>createHash('sha256').update(value).digest('hex');
const dummySalt=randomBytes(16);
const dummyPassword=randomBytes(32);
const passwordKey=(password,salt)=>derive(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});
// 每个 IP 每小时最多新建多少位游客。真人远低于该值，脚本/爬虫/批量预览会被挡在这里。
const guestLimitPerHour=Math.max(1,Number(process.env.GUEST_LIMIT_PER_HOUR ?? 60));

export function createWebsiteAuth(db, accounts) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS website_credentials (
      username TEXT PRIMARY KEY, visitor TEXT NOT NULL UNIQUE REFERENCES player_accounts(visitor),
      salt BLOB NOT NULL, password_key BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS website_sessions (
      token_hash TEXT PRIMARY KEY, visitor TEXT NOT NULL REFERENCES website_credentials(visitor),
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS website_sessions_expiry ON website_sessions(expires_at);
  `);
  const credentials=db.prepare('SELECT * FROM website_credentials WHERE username=?');
  const saveCredentials=db.prepare('INSERT INTO website_credentials VALUES (?,?,?,?) ON CONFLICT(username) DO NOTHING');
  const session=db.prepare('SELECT visitor FROM website_sessions WHERE token_hash=? AND expires_at>?');
  const saveSession=db.prepare('INSERT INTO website_sessions VALUES (?,?,?)');
  const removeSession=db.prepare('DELETE FROM website_sessions WHERE token_hash=?');
  const removeExpired=db.prepare('DELETE FROM website_sessions WHERE expires_at<=?');
  const rates=new Map();
  let activeHashes=0;

  function permit(key,limit,windowMs) {
    const time=Date.now();
    if (rates.size>=4096) {
      for (const [id,rate] of rates) if (rate.until<=time) rates.delete(id);
      if (rates.size>=4096&&!rates.has(key)) return false;
    }
    let rate=rates.get(key);
    if (!rate||rate.until<=time) {
      rate={until:time+windowMs,count:0};
      rates.set(key,rate);
    }
    if (rate.count>=limit) return false;
    rate.count++;
    return true;
  }

  function issue(visitor, previous) {
    const time=Date.now();
    const token=randomBytes(32).toString('hex');
    removeExpired.run(time);
    saveSession.run(hash(token),visitor,time+sessionMs);
    if (previous) removeSession.run(hash(previous));
    return token;
  }

  return {
    visitor(token) {return token ? session.get(hash(token),Date.now())?.visitor : undefined;},
    logout(token) {if (token) removeSession.run(hash(token));},
    permitToy(ip,guest) {return permit((guest ? 'toy-guest:' : 'toy-register:')+ip,guest ? 40 : 10,60*60*1000);},
    permitGuest(ip) {return permit('lobby-guest:'+ip,guestLimitPerHour,60*60*1000);},
    async authenticate(action,input,{visitor,createVisitor,ip,previous}) {
      const name=typeof input?.username==='string' ? input.username.trim().normalize('NFKC') : '';
      const username=name.toLowerCase();
      const password=input?.password;
      const making=action==='register';
      if (!/^[\p{L}\p{N}_.-]{3,24}$/u.test(username)||typeof password!=='string'||password.length>128||!password.length) {
        return {status:400,error:'用户名须为 3–24 个字母、数字或 . _ -，密码不可为空且最多 128 字符。'};
      }
      if (making&&password.length<10) return {status:400,error:'请使用至少 10 个字符的密码。'};
      if (activeHashes>=4
        || !permit(action+':ip:'+ip,making ? 8 : 30,making ? 3600000 : 600000)
        || !permit(action+':name:'+username,10,600000)) {
        return {status:429,error:'尝试次数过多，请稍后重试。'};
      }
      const record=credentials.get(username);
      const salt=making ? randomBytes(16) : record?.salt ?? dummySalt;
      activeHashes++;
      let key;
      try {key=await passwordKey(password,salt);}
      finally {activeHashes--;}
      if (making) {
        if (record||credentials.get(username)) return {status:409,error:'该用户名已被使用。'};
        return accounts.registerWebsite(visitor,name,createVisitor,
          ()=>saveCredentials.run(username,visitor,salt,key).changes===1,()=>issue(visitor,previous));
      }
      const matches=timingSafeEqual(key,record?.password_key ?? dummyPassword);
      if (!matches||!record||credentials.get(username)?.visitor!==record.visitor) return {status:401,error:'用户名或密码不正确。'};
      const ban=accounts.banInfo(record.visitor);
      if (ban) return {status:403,code:'PLAYER_BANNED',ban,error:'该账户已封禁。',token:issue(record.visitor,previous)};
      return {status:200,token:issue(record.visitor,previous)};
    }
  };
}
