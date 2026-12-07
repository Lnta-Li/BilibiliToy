import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { currencyName, qualityOf } from './public/inventory-model.js';

const welcome = {
  subject:'欢迎加入洲洲：新兵补给已送达',
  body:'欢迎加入洲洲！前往仓库整理装备，到交易行挑选物资，再选一张地图熟悉战区。附件里的哈皮币是你的新兵补给，记得领取。祝你行动顺利！',
  coins:1_000_000
};
const starter = {
  subject:'洲洲首登补给',
  body:'欢迎来到洲洲！附件是一套出勤装备，包括头甲、M7、安全箱、胸挂、背包、240 发 6.8×51 毫米弹药和医疗维修物资。领取后到仓库整理装备，祝你行动顺利！',
  coins:500_000
};
const starterQuantities = new Map([
  ['reference-11010003004',1], ['reference-11050003003',1], ['reference-18010000015',1],
  ['reference-18100000002',1], ['reference-safe-2x2',1], ['reference-11070003004',1],
  ['reference-11080003004',1], ['reference-37100300001',4], ['reference-14020000004',1],
  ['reference-14050000002',1], ['reference-14040000001',1], ['reference-14060000007',1],
  ['reference-14060000008',1], ['reference-14030000002',1]
]);
const defaultTemplates = new Map([
  ['starter-gear',{...starter,items:[...starterQuantities].map(([id,quantity])=>({id,quantity}))}],
  ['welcome',{...welcome,items:[]}]
]);
const dayMs=24*60*60*1000;
const defaultGuestNotice = {
  title:'当前以游客身份游玩',
  body:'你可以先体验洲洲。游客无法访问个人中心，切换设备或清除本地数据后，进度可能无法找回。在当前游戏会话注册新账号时，游客进度会随账号一起保存。登录正式账号后可以使用交易行。'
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
    CREATE TABLE IF NOT EXISTS toy_account_links (
      credential_id TEXT PRIMARY KEY,
      visitor TEXT NOT NULL UNIQUE REFERENCES player_accounts(visitor)
    );
    CREATE TABLE IF NOT EXISTS account_settings (key TEXT PRIMARY KEY,data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mail_broadcasts (id TEXT PRIMARY KEY, recipient_count INTEGER NOT NULL);
    INSERT OR IGNORE INTO player_accounts (visitor,public_id,channel,kind)
      SELECT id,lower(hex(randomblob(16))),CASE WHEN id LIKE 'toy:%' THEN 'toy' ELSE 'website' END,
        CASE WHEN id LIKE 'toy:%' AND id NOT LIKE 'toy:guest:%' THEN 'registered' ELSE 'guest' END
      FROM visitors WHERE NOT EXISTS (SELECT 1 FROM player_accounts WHERE visitor=visitors.id);
  `);
  const present=new Set(db.prepare('PRAGMA table_info(player_accounts)').all().map(column=>column.name));
  for (const [name,type] of [['first_seen','INTEGER'],['guest_code','TEXT'],['avatar','TEXT'],['banned_until','INTEGER']]) {
    if (!present.has(name)) db.exec(`ALTER TABLE player_accounts ADD COLUMN ${name} ${type}`);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS player_accounts_guest_code ON player_accounts(guest_code);
    CREATE INDEX IF NOT EXISTS player_accounts_first_seen ON player_accounts(kind,first_seen DESC,public_id);
    UPDATE player_accounts SET first_seen=COALESCE(registered_at,last_seen)
      WHERE first_seen IS NULL AND (registered_at IS NOT NULL OR last_seen IS NOT NULL);
  `);
  const codeExists=db.prepare('SELECT 1 FROM player_accounts WHERE guest_code=?');
  const setCode=db.prepare('UPDATE player_accounts SET guest_code=? WHERE visitor=?');
  const insertAccount=db.prepare(`INSERT INTO player_accounts
    (visitor,public_id,channel,kind,registered_at,first_seen,guest_code) VALUES (?,?,?,?,?,?,?)`);
  const markArrival=db.prepare('UPDATE player_accounts SET first_seen=? WHERE visitor=? AND first_seen IS NULL');
  const updateToyProfile=db.prepare("UPDATE player_accounts SET name=?,avatar=? WHERE visitor=? AND channel='toy' AND kind='registered'");
  const promoteAccount=db.prepare("UPDATE player_accounts SET kind='registered',name=?,registered_at=? WHERE visitor=? AND kind='guest' AND channel='website'");
  const promoteToy=db.prepare("UPDATE player_accounts SET kind='registered',registered_at=? WHERE visitor=?");
  const accountLink=db.prepare('SELECT visitor FROM toy_account_links WHERE credential_id=?');
  const linkToy=db.prepare('INSERT INTO toy_account_links VALUES (?,?)');
  const getSetting=db.prepare('SELECT data FROM account_settings WHERE key=?');
  const saveSetting=db.prepare('INSERT INTO account_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data');
  const insertMail=db.prepare(`INSERT INTO player_mail
    (id,recipient,sender,subject,body,coins,items,created_at,request_id) VALUES (?,?,?,?,?,?,?,?,?)`);
  const byPublicId=db.prepare('SELECT * FROM player_accounts WHERE public_id=?');
  const byVisitor=db.prepare('SELECT * FROM player_accounts WHERE visitor=?');
  const setPresence=db.prepare('UPDATE player_accounts SET last_seen=?,play_ms=play_ms+? WHERE visitor=?');
  const setBan=db.prepare('UPDATE player_accounts SET banned_at=?,banned_until=?,ban_reason=? WHERE visitor=?');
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
  const tabFilter=`
    WHERE (CASE WHEN kind='guest' THEN 'guests' ELSE channel END)=?
    AND (public_id LIKE ? ESCAPE '!' OR lower(CASE WHEN kind='guest' THEN '游客'||guest_code ELSE name END) LIKE ? ESCAPE '!')
  `;
  const findAccountPage=db.prepare(`SELECT * FROM player_accounts ${tabFilter}
    ORDER BY (CASE WHEN kind='guest' THEN first_seen ELSE registered_at END) DESC,public_id LIMIT 50 OFFSET ?`);
  const countAccountPage=db.prepare('SELECT COUNT(*) AS total FROM player_accounts '+tabFilter);
  const idleGuests=db.prepare(`SELECT a.visitor,a.last_seen,v.state,i.data inventory
    FROM player_accounts a
    LEFT JOIN visitors v ON v.id=a.visitor
    LEFT JOIN player_inventories i ON i.visitor=a.visitor
    WHERE a.kind='guest' AND a.banned_at IS NULL AND a.play_ms=0
      AND (a.last_seen IS NULL OR a.last_seen<?)
      AND NOT EXISTS (SELECT 1 FROM player_mail m WHERE m.recipient=a.visitor
        AND m.request_id<>'starter-gear'
        AND (m.claimed_at IS NOT NULL OR json_array_length(m.claims)>0))
      AND NOT EXISTS (SELECT 1 FROM market_listings l WHERE l.visitor=a.visitor)`);
  const broadcastResult=db.prepare('SELECT recipient_count FROM mail_broadcasts WHERE id=?');
  const saveBroadcast=db.prepare('INSERT INTO mail_broadcasts VALUES (?,?)');
  const broadcastMail=db.prepare(`INSERT INTO player_mail
    (id,recipient,sender,subject,body,coins,items,created_at,request_id)
    SELECT lower(hex(randomblob(16))),visitor,?,?,?,?,?,?,? FROM player_accounts`);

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

  function guestCode() {
    let code;
    do { code=randomInt(36**6).toString(36).toUpperCase().padStart(6,'0'); }
    while (!/[A-Z]/.test(code)||!/[0-9]/.test(code)||codeExists.get(code));
    return code;
  }

  transaction(()=>{
    for (const {visitor} of db.prepare("SELECT visitor FROM player_accounts WHERE kind='guest' AND guest_code IS NULL").all()) {
      setCode.run(guestCode(),visitor);
    }
  });

  function createAccount(visitor,channel,kind) {
    const timestamp=now();
    insertAccount.run(visitor,token(),channel,kind,kind==='registered' ? timestamp : null,timestamp,kind==='guest' ? guestCode() : null);
  }

  function nameOf(row) {
    return row.kind==='guest' ? '游客'+row.guest_code : row.name || 'B 站玩家';
  }

  // 游客没有上传头像，按账户 ID 稳定地分到两张默认头像之一；刷新或切换界面都不会变。
  const guestAvatars = ['media/guest-avatar-1.png','media/guest-avatar-2.png'];
  function guestAvatar(row) {
    return guestAvatars[parseInt(row.public_id.slice(0,2),16)%guestAvatars.length];
  }

  function currentBan(row) {
    if (!row || row.banned_at===null || row.banned_at===undefined) return null;
    if (row.banned_until===null||row.banned_until===undefined) {
      return {reason:row.ban_reason,permanent:true,days:0,remainingDays:null,until:null};
    }
    const remaining=row.banned_until-now();
    if (remaining<=0) return null;
    return {reason:row.ban_reason,permanent:false,days:Math.ceil((row.banned_until-row.banned_at)/dayMs),
      remainingDays:Math.ceil(remaining/dayMs),until:row.banned_until};
  }

  function publicAccount(row, assets) {
    const ban=currentBan(row);
    return {id:row.public_id,channel:row.channel,kind:row.kind,name:nameOf(row),registeredAt:row.registered_at,
      firstSeen:row.first_seen,lastSeen:row.last_seen,playSeconds:Math.floor(row.play_ms/1000),
      bannedAt:ban ? row.banned_at : null,banReason:ban?.reason ?? '',ban,
      balance:assets.balance,totalAssets:assets.totalAssets,itemCount:assets.itemCount};
  }

  // 邮件附件只存了 id/名称/图片，品质要现查物品定义；定义被删的物品没有品质，前端回退默认底色。
  const qualityIndex=()=>new Map(inventory.definitions().map(item=>[item.id,qualityOf(item)]));
  const withQuality=(items,qualities)=>items.map(item=>({...item,quality:qualities.get(item.id) ?? null}));

  function message(row, complete=false, qualities=null) {
    const items=JSON.parse(row.items);
    const header={id:row.id,sender:row.sender,subject:row.subject,createdAt:row.created_at,
      readAt:row.read_at,claimedAt:row.claimed_at,hasAttachments:row.coins>0||items.length>0};
    if (!complete) return header;
    const claims=new Set(JSON.parse(row.claims));
    return {...header,body:row.body,coins:row.coins,coinsClaimed:claims.has('$coins'),
      items:withQuality(items.map(item=>({...item,claimed:claims.has(item.id)})),qualities ?? qualityIndex())};
  }

  function saveMail(visitor,sender,value,items,requestId) {
    const id=randomUUID();
    insertMail.run(id,visitor,sender,value.subject,value.body,value.coins,JSON.stringify(items),now(),requestId);
    return id;
  }

  const setting=(key,fallback)=>JSON.parse(getSetting.get(key)?.data ?? 'null') ?? fallback;
  const template=key=>setting(key,defaultTemplates.get(key));

  function compose(input) {
    const subject=asText(input?.subject);
    const body=asText(input?.body);
    const coins=input?.coins ?? 0;
    const items=input?.items ?? [];
    if (!subject||subject.length>100||!body||body.length>4000
      ||!safeValue(coins,0,Number.MAX_SAFE_INTEGER)||!Array.isArray(items)||items.length>30) {
      return failure(400,'主题、正文或附件参数无效。');
    }
    const defs=items.length ? new Map(inventory.definitions().map(item=>[item.id,item])) : new Map();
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
    return {subject,body,coins,items:[...attachments.values()]};
  }

  function sendTemplate(visitor,key) {
    if (sentMail.get(visitor,key)) return;
    const mail=compose(template(key));
    if (mail.error) throw new Error('Invalid system mail template: '+key);
    saveMail(visitor,'system',mail,mail.items,key);
  }

  const validRequest=input=>typeof input?.requestId==='string'&&/^[a-f0-9-]{36}$/.test(input.requestId)
    && ['system','admin',undefined].includes(input.sender);

  function parseBan(input) {
    const reason=asText(input?.reason);
    const days=input?.days ?? 1;
    if (typeof input?.banned!=='boolean'||reason.length>160||!safeValue(days,0,36500)) {
      return failure(400,'请输入 0–36500 的封禁天数，0 表示永久封禁。');
    }
    return {banned:input.banned,reason,days};
  }

  function applyBan(row, ban) {
    if (!ban.banned) {
      setBan.run(null,null,'',row.visitor);
      return;
    }
    const starts=now();
    setBan.run(starts,ban.days ? starts+ban.days*dayMs : null,ban.reason,row.visitor);
  }

  function sameAsDefaultState(state,defaults) {
    let parsed={};
    try {parsed=JSON.parse(state ?? '{}');}
    catch {return false;}
    for (const key of Object.keys(parsed)) if (!(key in defaults)) return false;
    for (const [key,value] of Object.entries(defaults)) {
      const current=parsed[key]===undefined ? value : parsed[key];
      if (JSON.stringify(current)!==JSON.stringify(value)) return false;
    }
    return true;
  }

  // 游客建号时系统会直接发「首登补给」邮件，几乎人人都会点领取。
  // 这份补给不算真实进度：仓库里只有补给内容、没有其它操作的游客仍算空游客，
  // 否则清理功能会因为人人领过补给而永远清不掉。
  function starterAllowance() {
    let mail;
    try {mail=template('starter-gear');}
    catch {return null;}
    return {items:new Map((mail.items ?? []).map(item=>[item.id,item.quantity])),coins:mail.coins ?? 0};
  }

  function untouched(row,defaults,allowance=starterAllowance()) {
    if (!sameAsDefaultState(row.state,defaults)) return false;
    if (!row.inventory) return true;
    let data;
    try {data=JSON.parse(row.inventory);}
    catch {return false;}
    if (data.trades?.length||Object.keys(data.warehouseUpgrades ?? {}).length) return false;
    if ((data.balance ?? 0) > (allowance?.coins ?? 0)) return false;
    if (!(data.items?.length)) return true;
    if (!allowance) return false;
    const counts=new Map();
    for (const unit of data.items) counts.set(unit.item,(counts.get(unit.item) ?? 0)+1);
    for (const [id,quantity] of counts) if (quantity>(allowance.items.get(id) ?? 0)) return false;
    return true;
  }

  function eraseRows(rows) {
    for (const row of rows) {
      for (const table of ['website_sessions','website_credentials','toy_account_links','market_listings','player_inventories']) {
        db.prepare(`DELETE FROM ${table} WHERE visitor=?`).run(row.visitor);
      }
      db.prepare('DELETE FROM player_mail WHERE recipient=?').run(row.visitor);
      db.prepare('DELETE FROM player_accounts WHERE visitor=?').run(row.visitor);
      db.prepare('DELETE FROM visitors WHERE id=?').run(row.visitor);
    }
  }

  return {
    register(visitor, createVisitor, kind='guest') {
      transaction(()=>{
        createVisitor();
        createAccount(visitor,contactChannel(visitor),kind);
        inventory.seedNewAccount(visitor);
        if (kind==='registered') sendTemplate(visitor,'welcome');
        sendTemplate(visitor,'starter-gear');
      });
    },
    registerWebsite(visitor, name, createVisitor, saveCredentials, issueSession) {
      return transaction(()=>{
        const current=byVisitor.get(visitor);
        if (current && (current.kind!=='guest'||current.channel!=='website'||currentBan(current))) {
          return failure(409,'当前访客会话已变化，请刷新后重试。');
        }
        if (!current) {
          createVisitor();
          createAccount(visitor,'website','guest');
        }
        if (!saveCredentials()) return failure(409,'该用户名已被使用。');
        promoteAccount.run(name,now(),visitor);
        sendTemplate(visitor,'welcome');
        sendTemplate(visitor,'starter-gear');
        return {status:201,token:issueSession()};
      });
    },
    toyVisitor(credentialId) {return accountLink.get(credentialId)?.visitor ?? credentialId;},
    upgradeToyGuest(credentialId, visitor) {
      return transaction(()=>{
        const existing=accountLink.get(credentialId);
        if (existing?.visitor===visitor) return {status:200,ready:true,guestInherited:true};
        if (existing||byVisitor.get(credentialId)) return failure(409,'该哔哩哔哩账号已有游戏存档。');
        const guest=byVisitor.get(visitor);
        if (!guest||guest.channel!=='toy'||guest.kind!=='guest'||currentBan(guest)) {
          return failure(409,'该游客存档不可继承。');
        }
        linkToy.run(credentialId,visitor);
        promoteToy.run(now(),visitor);
        sendTemplate(visitor,'welcome');
        sendTemplate(visitor,'starter-gear');
        return {status:200,ready:true,guestInherited:true};
      });
    },
    needsProfile(visitor) {
      const row=byVisitor.get(visitor);
      return !row?.name||!row.avatar;
    },
    identity(visitor) {
      const row=byVisitor.get(visitor);
      return {kind:row.kind,channel:row.channel,name:nameOf(row),avatar:row.avatar||(row.kind==='guest' ? guestAvatar(row) : null)};
    },
    markArrival(visitor) {markArrival.run(now(),visitor);},
    saveToyProfile(visitor,input) {
      const name=asText(input?.nickname);
      if (!name||name.length>64||typeof input?.avatar!=='string'||input.avatar.length>2048) return failure(400,'用户资料格式无效。');
      let avatar=null;
      if (input.avatar) {
        try {
          const url=new URL(input.avatar);
          if (url.protocol==='https:'&&/(^|\.)(hdslb\.com|biliimg\.com)$/.test(url.hostname)
            &&!url.username&&!url.password) avatar=url.href;
        } catch {}
        if (!avatar) return failure(400,'头像地址无效。');
      }
      if (!updateToyProfile.run(name,avatar,visitor).changes) return failure(403,'请登录正式 Toy 账户。');
      return {status:200,name,avatar};
    },
    guestNotice() {return setting('guest-notice',defaultGuestNotice);},
    saveGuestNotice(input) {
      const title=asText(input?.title);
      const body=asText(input?.body);
      if (!title||title.length>40||!body||body.length>500) return failure(400,'请输入 1–40 字标题和 1–500 字说明。');
      saveSetting.run('guest-notice',JSON.stringify({title,body}));
      return {status:200,guestNotice:{title,body}};
    },
    banInfo(visitor) {return currentBan(byVisitor.get(visitor));},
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
      if (!['website','toy','guests'].includes(channel)||!safeValue(page,1,100_000)||search.length>64) {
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
      const ban=parseBan(input);
      if (ban.error) return ban;
      applyBan(row,ban);
      return {status:200,banned:input.banned};
    },
    remove(id, confirmation) {
      if (confirmation!==id) return failure(400,'请确认要清空的玩家。');
      return transaction(()=>{
        const row=byPublicId.get(id);
        if (!row) return failure(404,'玩家不存在。');
        eraseRows([row]);
        return {status:200,id};
      });
    },
    cleanupGuests(defaults,confirmed,idleMs=10*60*1000) {
      const allowance=starterAllowance();
      const rows=idleGuests.all(now()-idleMs).filter(row=>untouched(row,defaults,allowance));
      if (!confirmed) return {status:200,count:rows.length};
      if (!rows.length) return {status:200,removed:0};
      transaction(()=>eraseRows(rows));
      return {status:200,removed:rows.length};
    },
    batch(input) {
      const action=input?.action;
      const ids=Array.isArray(input?.ids) ? [...new Set(input.ids)] : [];
      if (!['ban','unban','mail','delete'].includes(action)||!ids.length||ids.length>50
        ||!ids.every(id=>typeof id==='string'&&/^[a-f0-9]{32}$/.test(id))) {
        return failure(400,'请选择 1–50 位玩家，并指定批量操作。');
      }
      const rows=[];
      const missing=[];
      for (const id of ids) {
        const row=byPublicId.get(id);
        if (row) rows.push(row);
        else missing.push(id);
      }
      if (!rows.length) return failure(404,'所选玩家不存在。');
      if (action==='delete') {
        if (input?.confirmed!==true) return failure(400,'请确认要清空所选玩家。');
        transaction(()=>eraseRows(rows));
        return {status:200,action,affected:rows.length,missing:missing.length};
      }
      if (action==='mail') {
        if (!validRequest(input)) return failure(400,'发件人或发送凭据无效。');
        const draft=compose(input);
        if (draft.error) return draft;
        const sent=transaction(()=>{
          let count=0;
          for (const row of rows) {
            if (sentMail.get(row.visitor,input.requestId)) continue;
            saveMail(row.visitor,input.sender ?? 'admin',draft,draft.items,input.requestId);
            count++;
          }
          return count;
        });
        return {status:201,action,affected:sent,missing:missing.length};
      }
      const ban=parseBan({...input,banned:action==='ban'});
      if (ban.error) return ban;
      transaction(()=>{for (const row of rows) applyBan(row,ban);});
      return {status:200,action,affected:rows.length,missing:missing.length};
    },
    getMailTemplate(key) {return {status:200,template:{...template(key),sender:'system'}};},
    saveMailTemplate(key,input) {
      const draft=compose(input);
      if (draft.error) return draft;
      saveSetting.run(key,JSON.stringify({subject:draft.subject,body:draft.body,coins:draft.coins,
        items:draft.items.map(({id,quantity})=>({id,quantity}))}));
      return {status:200};
    },
    send(id, input) {
      const row=byPublicId.get(id);
      if (!row) return failure(404,'玩家不存在。');
      if (!validRequest(input)) return failure(400,'发件人或发送凭据无效。');
      const existing=sentMail.get(row.visitor,input.requestId);
      if (existing) return {status:200,id:existing.id};
      const draft=compose(input);
      if (draft.error) return draft;
      const messageId=saveMail(row.visitor,input.sender ?? 'admin',draft,draft.items,input.requestId);
      return {status:201,id:messageId};
    },
    broadcast(input) {
      if (!validRequest(input)) return failure(400,'发件人或发送凭据无效。');
      return transaction(()=>{
        const previous=broadcastResult.get(input.requestId);
        if (previous) return {status:200,recipients:previous.recipient_count};
        const draft=compose(input);
        if (draft.error) return draft;
        const {changes}=broadcastMail.run(input.sender ?? 'admin',draft.subject,draft.body,draft.coins,
          JSON.stringify(draft.items),now(),input.requestId);
        saveBroadcast.run(input.requestId,changes);
        return {status:201,recipients:changes};
      });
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
        const qualities=qualityIndex();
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
            reward={text,balance:result.balance,coins,items:withQuality(received,qualities)};
          }
        }
        return {status:200,message:message(mailRow.get(visitor,id),true,qualities),unread:mailCount.get(visitor).unread,reward,
          colors:inventory.style().colors};
      });
    },
    hasPendingItem(id) {return Boolean(pendingItem.get(id));},
    isTemplateItem(id) {return [...defaultTemplates.keys()].some(key=>template(key).items.some(item=>item.id===id));}
  };
}
