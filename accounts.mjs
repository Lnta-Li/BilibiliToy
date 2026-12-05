import { randomBytes, randomUUID } from 'node:crypto';
import { currencyName } from './public/inventory-model.js';

const welcome = {
  subject:'欢迎来到前哨：新兵补给已送达',
  body:'欢迎加入前哨！前往仓库整理装备，到交易行挑选物资，再选一张地图熟悉战区。附件里的哈皮币是你的新兵补给，记得领取。祝你行动顺利！',
  coins:10_000_000
};
const defaultGuestNotice = {
  title:'当前以游客身份游玩',
  body:'你可以先体验前哨。游客无法访问个人中心，切换设备、清除浏览器数据或结束试玩后，进度可能无法找回。登录后可以保存正式账户的进度，并使用交易行。'
};
const token = () => randomBytes(16).toString('hex');
const failure = (status,error) => ({status,error});
const safeValue = (value,min,max) => Number.isSafeInteger(value)&&value>=min&&value<=max;
const contactChannel = id => id.startsWith('toy:') ? 'toy' : 'website';
const asText = value => typeof value === 'string' ? value.trim() : '';

export function createAccounts(db, inventory, now=Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS player_accounts (
      visitor TEXT PRIMARY KEY REFERENCES visitors(id),
      public_id TEXT NOT NULL UNIQUE,
      channel TEXT NOT NULL CHECK(channel IN ('website','toy')),
      kind TEXT NOT NULL CHECK(kind IN ('guest','registered')),
      name TEXT NOT NULL DEFAULT '',
      registered_at INTEGER,
      last_seen INTEGER,
      play_ms INTEGER NOT NULL DEFAULT 0,
      banned_at INTEGER,
      ban_reason TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS player_accounts_channel ON player_accounts(channel,registered_at DESC,public_id);
    CREATE TABLE IF NOT EXISTS player_mail (
      id TEXT PRIMARY KEY,
      recipient TEXT NOT NULL REFERENCES player_accounts(visitor),
      sender TEXT NOT NULL CHECK(sender IN ('system','admin')),
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      coins INTEGER NOT NULL,
      items TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      read_at INTEGER,
      claimed_at INTEGER,
      claims TEXT NOT NULL DEFAULT '[]',
      request_id TEXT NOT NULL,
      UNIQUE(recipient,request_id)
    );
    CREATE INDEX IF NOT EXISTS player_mail_recipient ON player_mail(recipient,created_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS account_settings (key TEXT PRIMARY KEY,data TEXT NOT NULL);
    INSERT OR IGNORE INTO player_accounts (visitor,public_id,channel,kind)
      SELECT id,lower(hex(randomblob(16))),CASE WHEN id LIKE 'toy:%' THEN 'toy' ELSE 'website' END,
        CASE WHEN id LIKE 'toy:%' AND id NOT LIKE 'toy:guest:%' THEN 'registered' ELSE 'guest' END
      FROM visitors WHERE NOT EXISTS (SELECT 1 FROM player_accounts WHERE visitor=visitors.id);
  `);
  const insertAccount=db.prepare('INSERT INTO player_accounts (visitor,public_id,channel,kind,registered_at) VALUES (?,?,?,?,?)');
  const promoteAccount=db.prepare("UPDATE player_accounts SET kind='registered',name=?,registered_at=? WHERE visitor=? AND kind='guest' AND channel='website'");
  const getNotice=db.prepare("SELECT data FROM account_settings WHERE key='guest-notice'");
  const saveNotice=db.prepare("INSERT INTO account_settings VALUES ('guest-notice',?) ON CONFLICT(key) DO UPDATE SET data=excluded.data");
  const insertMail=db.prepare(`INSERT INTO player_mail
    (id,recipient,sender,subject,body,coins,items,created_at,request_id) VALUES (?,?,?,?,?,?,?,?,?)`);
  const byPublicId=db.prepare('SELECT * FROM player_accounts WHERE public_id=?');
  const byVisitor=db.prepare('SELECT * FROM player_accounts WHERE visitor=?');
  const setPresence=db.prepare('UPDATE player_accounts SET last_seen=?,play_ms=play_ms+? WHERE visitor=?');
  const setBan=db.prepare('UPDATE player_accounts SET banned_at=?,ban_reason=? WHERE visitor=?');
  const mailRow=db.prepare('SELECT * FROM player_mail WHERE recipient=? AND id=?');
  const sentMail=db.prepare('SELECT id FROM player_mail WHERE recipient=? AND request_id=?');
  const mailCount=db.prepare('SELECT COUNT(*) AS total,COUNT(*) FILTER (WHERE read_at IS NULL) AS unread FROM player_mail WHERE recipient=?');
  const listMail=db.prepare('SELECT * FROM player_mail WHERE recipient=? ORDER BY created_at DESC,id DESC LIMIT 31 OFFSET ?');
  const markRead=db.prepare('UPDATE player_mail SET read_at=COALESCE(read_at,?) WHERE recipient=? AND id=?');
  const markClaimed=db.prepare('UPDATE player_mail SET claims=?,claimed_at=?,read_at=COALESCE(read_at,?) WHERE recipient=? AND id=?');
  const pendingItem=db.prepare(`SELECT 1 FROM player_mail,json_each(player_mail.items) attachment
    WHERE claimed_at IS NULL AND json_extract(attachment.value,'$.id')=?
    AND NOT EXISTS (SELECT 1 FROM json_each(player_mail.claims) WHERE value=json_extract(attachment.value,'$.id'))
    LIMIT 1`);
  const findAccountPage=db.prepare(`SELECT * FROM player_accounts WHERE channel=? AND (public_id LIKE ? ESCAPE '!' OR lower(name) LIKE ? ESCAPE '!')
    ORDER BY registered_at DESC,public_id LIMIT 50 OFFSET ?`);
  const countAccountPage=db.prepare("SELECT COUNT(*) AS total FROM player_accounts WHERE channel=? AND (public_id LIKE ? ESCAPE '!' OR lower(name) LIKE ? ESCAPE '!')");

  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function publicAccount(row, assets) {
    return {id:row.public_id,channel:row.channel,kind:row.kind,name:row.name,registeredAt:row.registered_at,lastSeen:row.last_seen,
      playSeconds:Math.floor(row.play_ms/1000),bannedAt:row.banned_at,banReason:row.ban_reason,
      balance:assets.balance,totalAssets:assets.totalAssets,itemCount:assets.itemCount};
  }

  function message(row, complete=false) {
    const items=JSON.parse(row.items);
    const header={id:row.id,sender:row.sender,subject:row.subject,createdAt:row.created_at,
      readAt:row.read_at,claimedAt:row.claimed_at,hasAttachments:row.coins>0||items.length>0};
    if (!complete) return header;
    const claims=new Set(JSON.parse(row.claims));
    return {...header,body:row.body,coins:row.coins,coinsClaimed:claims.has('$coins'),
      items:items.map(item=>({...item,claimed:claims.has(item.id)}))};
  }

  function saveMail(visitor,sender,value,items,requestId) {
    const id=randomUUID();
    insertMail.run(id,visitor,sender,value.subject,value.body,value.coins,JSON.stringify(items),now(),requestId);
    return id;
  }

  return {
    register(visitor, createVisitor, kind='guest') {
      transaction(()=>{
        createVisitor();
        insertAccount.run(visitor,token(),contactChannel(visitor),kind,kind==='registered' ? now() : null);
        if (kind==='registered') saveMail(visitor,'system',welcome,[],'welcome');
      });
    },
    registerWebsite(visitor, name, createVisitor, saveCredentials, issueSession) {
      return transaction(()=>{
        const current=byVisitor.get(visitor);
        if (current && (current.kind!=='guest'||current.channel!=='website'||current.banned_at!==null)) {
          return failure(409,'当前访客会话已变化，请刷新后重试。');
        }
        if (!current) {
          createVisitor();
          insertAccount.run(visitor,token(),'website','guest',null);
        }
        if (!saveCredentials()) return failure(409,'该用户名已被使用。');
        promoteAccount.run(name,now(),visitor);
        saveMail(visitor,'system',welcome,[],'welcome');
        return {status:201,token:issueSession()};
      });
    },
    identity(visitor) {
      const row=byVisitor.get(visitor);
      return {kind:row.kind,channel:row.channel,
        name:row.name || (row.kind==='guest' ? '游客' : 'B 站玩家')};
    },
    guestNotice() {return JSON.parse(getNotice.get()?.data ?? 'null') ?? defaultGuestNotice;},
    saveGuestNotice(input) {
      const title=asText(input?.title);
      const body=asText(input?.body);
      if (!title||title.length>40||!body||body.length>500) return failure(400,'请输入 1–40 字标题和 1–500 字说明。');
      saveNotice.run(JSON.stringify({title,body}));
      return {status:200,guestNotice:{title,body}};
    },
    blocked(visitor) {return byVisitor.get(visitor)?.banned_at != null;},
    activity(visitor) {
      const timestamp=now();
      const previous=byVisitor.get(visitor)?.last_seen;
      const elapsed=previous===null||previous===undefined ? 0 : timestamp-previous;
      if (previous===null||previous===undefined||elapsed>=1000) {
        setPresence.run(timestamp,elapsed<=45_000 ? elapsed : 0,visitor);
      }
      return {status:200,unread:mailCount.get(visitor).unread};
    },
    list(channel, page, search) {
      if (!['website','toy'].includes(channel)||!safeValue(page,1,100_000)||search.length>32) {
        return failure(400,'渠道、页码或玩家编号无效。');
      }
      const pattern=search.replace(/[!%_]/g,'!$&')+'%';
      const defs=new Map(inventory.definitions().map(item=>[item.id,item]));
      const users=findAccountPage.all(channel,pattern,pattern,(page-1)*50)
        .map(row=>publicAccount(row,inventory.accountAssets(row.visitor,defs)));
      return {status:200,users,total:countAccountPage.get(channel,pattern,pattern).total,pageSize:50};
    },
    detail(id, getLobbyState) {
      const row=byPublicId.get(id);
      if (!row) return failure(404,'玩家不存在。');
      const defs=new Map(inventory.definitions().map(item=>[item.id,item]));
      const assets=inventory.accountAssets(row.visitor,defs);
      return {status:200,user:publicAccount(row,assets),assets,lobby:getLobbyState(row.visitor),mail:mailCount.get(row.visitor)};
    },
    ban(id, input) {
      const row=byPublicId.get(id);
      if (!row) return failure(404,'玩家不存在。');
      const reason=asText(input?.reason);
      if (typeof input?.banned!=='boolean'||reason.length>160) return failure(400,'封禁参数无效。');
      setBan.run(input.banned ? row.banned_at ?? now() : null,input.banned ? reason : '',row.visitor);
      return {status:200,banned:input.banned};
    },
    send(id, input) {
      const row=byPublicId.get(id);
      if (!row) return failure(404,'玩家不存在。');
      const subject=asText(input?.subject);
      const body=asText(input?.body);
      const requestId=asText(input?.requestId);
      const coins=input?.coins ?? 0;
      const items=input?.items ?? [];
      if (!subject||subject.length>100||!body||body.length>4000||!/^[a-f0-9-]{36}$/.test(requestId)
        ||!safeValue(coins,0,Number.MAX_SAFE_INTEGER)||!Array.isArray(items)||items.length>30) {
        return failure(400,'主题、正文或附件参数无效。');
      }
      const existing=sentMail.get(row.visitor,requestId);
      if (existing) return {status:200,id:existing.id};
      const defs=new Map(inventory.definitions().map(item=>[item.id,item]));
      const attachments=new Map();
      let units=0;
      for (const item of items) {
        const def=defs.get(item?.id);
        if (!def||!safeValue(item.quantity,1,100)||(units+=item.quantity)>100) {
          return failure(400,'道具不存在，或每封邮件的道具总数超过 100。');
        }
        const quantity=(attachments.get(def.id)?.quantity ?? 0)+item.quantity;
        attachments.set(def.id,{id:def.id,name:def.name,image:def.image,quantity});
      }
      const messageId=saveMail(row.visitor,'admin',{subject,body,coins},[...attachments.values()],requestId);
      return {status:201,id:messageId};
    },
    inbox(visitor,page) {
      if (!safeValue(page,1,100_000)) return failure(400,'邮件页码无效。');
      const rows=listMail.all(visitor,(page-1)*30);
      return {status:200,messages:rows.slice(0,30).map(row=>message(row)),more:rows.length>30,unread:mailCount.get(visitor).unread};
    },
    mailAction(visitor, input) {
      if (typeof input?.id!=='string'||!['read','claim'].includes(input?.kind)) return failure(400,'邮件操作无效。');
      const id=input.id;
      return transaction(()=>{
        const row=mailRow.get(visitor,id);
        if (!row) return failure(404,'邮件不存在。');
        const time=now();
        let reward;
        if (input.kind==='read') markRead.run(time,visitor,id);
        else {
          const items=JSON.parse(row.items);
          const allIds=items.map(item=>item.id);
          if (row.coins) allIds.push('$coins');
          const chosen=input.attachment;
          if (!allIds.length || (chosen!==undefined&&!allIds.includes(chosen))) return failure(409,'附件不存在。');
          const claims=new Set(JSON.parse(row.claims));
          const pending=allIds.filter(key=>!claims.has(key)&&(chosen===undefined||chosen===key));
          if (pending.length) {
            const coins=pending.includes('$coins') ? row.coins : 0;
            const received=items.filter(item=>pending.includes(item.id));
            const result=inventory.grantMailAttachment(visitor,coins,received);
            if (result.error) return failure(409,result.error);
            for (const key of pending) claims.add(key);
            markClaimed.run(JSON.stringify([...claims]),claims.size===allIds.length ? time : null,time,visitor,id);
            const text=[received.length ? '道具已放入仓库。' : '',coins ? currencyName+'已计入余额。' : ''].join('');
            reward={text,balance:result.balance,coins,items:received};
          }
        }
        return {status:200,message:message(mailRow.get(visitor,id),true),unread:mailCount.get(visitor).unread,reward};
      });
    },
    hasPendingItem(id) {return Boolean(pendingItem.get(id));}
  };
}
