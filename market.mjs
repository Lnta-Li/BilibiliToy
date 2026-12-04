import {createHash} from 'node:crypto';
import {qualityOf} from './public/inventory-model.js';

export const marketInterval=5*60*1000;
const consumables=new Set(['ammunition','medicine','repair','supply']);
const reserved=new Set(['warehouse','expansion']);

export function isTradable(item) {
  return !!item && !reserved.has(item.type);
}

export function marketCatalog(definitions) {
  const listed=[...definitions].filter(isTradable);
  const groups=new Map();
  const grouping=item=>[item.type+':'+qualityOf(item),item.type,'all'];
  for (const item of listed) {
    if (item.value<=0) continue;
    for (const key of grouping(item)) {
      if (!groups.has(key)) groups.set(key,[]);
      groups.get(key).push(item.value);
    }
  }
  const medians=new Map([...groups].map(([key,prices])=>{
    prices.sort((a,b)=>a-b);
    return [key,prices[Math.floor((prices.length-1)/2)]];
  }));
  return listed.map(item=>{
    if (item.value>0) return item;
    const referenceValue=grouping(item).map(key=>medians.get(key)).find(value=>value>0) ?? 1;
    return {...item,referenceValue};
  });
}

function seed(key) {
  return createHash('sha256').update(key).digest().readUInt32LE(0)/0xffffffff;
}

export function marketVersion(item,time) {
  return Math.floor(time/marketInterval)+':'+(item.referenceValue ?? item.value);
}

export function marketQuote(item,time,consumed=0) {
  const period=Math.floor(time/marketInterval);
  const hour=Math.floor(period/12);
  const fraction=period%12/12;
  const pressureAt=window=>seed(item.id+':flow:'+window)*2-1;
  const pressure=pressureAt(hour)*(1-fraction)+pressureAt(hour+1)*fraction;
  const drift=Math.sin(period/30+seed(item.id)*Math.PI*2)*.055;
  const jitter=(seed(item.id+':tick:'+period)-.5)*.024;
  const referenceValue=item.referenceValue ?? item.value;
  const lowest=referenceValue*(.94+pressure*.14+drift+jitter);
  const step=referenceValue*(.022+seed(item.id+':step')*.016);
  const scarcity=Math.pow(10000/Math.max(100,referenceValue),.3);
  const volume=(consumables.has(item.type)?170:62)*scarcity*(1-pressure*.54);
  const shape=[.16,.31,.58,1,.81,.51,.34];
  let remaining=consumed;
  const tiers=[];
  for (const [index,weight] of shape.entries()) {
    const depth=Math.max(1,Math.round(volume*weight*(.65+seed(item.id+':'+period+':'+index)*.7)));
    const filled=Math.min(remaining,depth);
    remaining-=filled;
    const price=Math.max(1,Math.round(lowest+step*index));
    const last=tiers.at(-1);
    if (last?.price===price) last.quantity+=depth-filled;
    else tiers.push({price,quantity:depth-filled});
  }
  const ask=tiers.find(tier=>tier.quantity>0)?.price ?? null;
  return {
    version:marketVersion(item,time),referenceValue,asOf:period*marketInterval,refreshAt:(period+1)*marketInterval,
    tiers,ask,stock:tiers.reduce((sum,tier)=>sum+tier.quantity,0),
    sell:Math.max(1,Math.floor(tiers[0].price*(.82+seed(item.id+':spread')*.07)))
  };
}

export function buyTotal(tiers,quantity) {
  let remaining=quantity;
  let total=0;
  for (const tier of tiers) {
    const take=Math.min(remaining,tier.quantity);
    total+=tier.price*take;
    remaining-=take;
    if (!remaining) return total;
  }
  return null;
}

export const listingLimit=5;

export function priceBounds(reference) {
  return {min:Math.max(1,Math.floor(reference*.6)),max:Math.max(1,Math.ceil(reference*1.5))};
}

function combine(tiers) {
  const levels=new Map();
  for (const {price,quantity} of tiers) {
    if (quantity>0) levels.set(price,(levels.get(price) ?? 0)+quantity);
  }
  return [...levels].sort((a,b)=>a[0]-b[0]).map(([price,quantity])=>({price,quantity}));
}

export function createOrderBook(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS market_books (item TEXT PRIMARY KEY, reference INTEGER NOT NULL, levels TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS market_listings (
      id INTEGER PRIMARY KEY, visitor TEXT NOT NULL, item TEXT NOT NULL, price INTEGER NOT NULL,
      quantity INTEGER NOT NULL, units TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS market_listing_price ON market_listings(item,price,id);
    CREATE INDEX IF NOT EXISTS market_listing_owner ON market_listings(visitor,item,id);`);
  const seedBook=db.prepare('INSERT OR IGNORE INTO market_books VALUES (?,?,?)');
  const saveBook=db.prepare('UPDATE market_books SET reference=?,levels=? WHERE item=?');
  const bookRow=db.prepare('SELECT reference,levels FROM market_books WHERE item=?');
  const books=db.prepare('SELECT item,reference,levels FROM market_books');
  const oldDepth=db.prepare('SELECT version,consumed FROM market_depth WHERE item=?');
  const askRows=db.prepare('SELECT * FROM market_listings WHERE item=? AND price<=? ORDER BY price,id LIMIT ?');
  const playerDepth=db.prepare('SELECT price,SUM(quantity) AS quantity FROM market_listings WHERE item=? GROUP BY price ORDER BY price');
  const competitiveDepth=db.prepare('SELECT COALESCE(SUM(quantity),0) AS stock FROM market_listings WHERE item=? AND price<=?');
  const summaries=db.prepare('SELECT item,MIN(price) AS ask,SUM(quantity) AS stock FROM market_listings GROUP BY item');
  const listedByOwner=db.prepare('SELECT * FROM market_listings WHERE visitor=? AND item=? ORDER BY id');
  const listingGroups=db.prepare('SELECT item,MIN(price) AS min,MAX(price) AS max,SUM(quantity) AS quantity FROM market_listings WHERE visitor=? GROUP BY item ORDER BY MIN(id)');
  const activeItems=db.prepare('SELECT item FROM market_listings WHERE item>? GROUP BY item ORDER BY item LIMIT ?');
  const addOrder=db.prepare('INSERT INTO market_listings(visitor,item,price,quantity,units) VALUES (?,?,?,?,?)');
  const changeOrder=db.prepare('UPDATE market_listings SET quantity=?,units=? WHERE id=?');
  const deleteOrder=db.prepare('DELETE FROM market_listings WHERE id=?');
  const removeGroup=db.prepare('DELETE FROM market_listings WHERE visitor=? AND item=?');
  const referenceOf=item=>item.referenceValue ?? item.value;
  const sorted=(a,b)=>a.price-b.price || (a.id ?? Number.MAX_SAFE_INTEGER)-(b.id ?? Number.MAX_SAFE_INTEGER);
  const encode=levels=>JSON.stringify(levels);

  function sync(instruments,time) {
    const existing=new Set(books.all().map(row=>row.item));
    for (const item of instruments) {
      if (existing.has(item.id)) continue;
      const previous=oldDepth.get(item.id);
      const consumed=previous?.version===marketVersion(item,time) ? previous.consumed : 0;
      seedBook.run(item.id,referenceOf(item),encode(combine(marketQuote(item,time,consumed).tiers)));
    }
  }

  function levelsFor(item,row=bookRow.get(item.id)) {
    const reference=referenceOf(item);
    const levels=JSON.parse(row.levels);
    if (row.reference===reference) return levels;
    return combine(levels.map(tier=>({...tier,price:Math.max(1,Math.round(tier.price*reference/row.reference))})));
  }

  function quote(item,stepPercent) {
    const referenceValue=referenceOf(item);
    const tiers=combine([...levelsFor(item),...playerDepth.all(item.id)]);
    return {
      referenceValue,steps:stepPercent,bounds:priceBounds(referenceValue),tiers,
      ask:tiers[0]?.price ?? null,stock:tiers.reduce((sum,tier)=>sum+tier.quantity,0)
    };
  }

  function catalog(instruments) {
    const system=new Map(books.all().map(row=>[row.item,row]));
    const player=new Map(summaries.all().map(row=>[row.item,row]));
    return Object.fromEntries([...instruments].map(item=>{
      const levels=levelsFor(item,system.get(item.id));
      const depth=player.get(item.id);
      const ask=Math.min(levels[0]?.price ?? Infinity,depth?.ask ?? Infinity);
      return [item.id,{ask:Number.isFinite(ask)?ask:null,stock:levels.reduce((sum,tier)=>sum+tier.quantity,depth?.stock ?? 0)}];
    }));
  }

  function plan(item,quantity,maxPrice=Number.MAX_SAFE_INTEGER) {
    const levels=levelsFor(item);
    const offers=[...levels.filter(level=>level.price<=maxPrice),...askRows.all(item.id,maxPrice,quantity)].sort(sorted);
    let remaining=quantity;
    let total=0;
    const fills=[];
    for (const offer of offers) {
      const count=Math.min(remaining,offer.quantity);
      if (!count) continue;
      remaining-=count;
      total+=offer.price*count;
      const units=offer.id ? JSON.parse(offer.units) : null;
      fills.push({offer,count,units:units?.slice(0,count),left:units?.slice(count)});
      if (!remaining) break;
    }
    return {total,quantity:quantity-remaining,fills,levels};
  }

  function consume(item,result) {
    for (const {offer,count,left} of result.fills) {
      if (offer.id) {
        if (left.length) changeOrder.run(left.length,encode(left),offer.id);
        else deleteOrder.run(offer.id);
      } else {
        offer.quantity-=count;
      }
    }
    saveBook.run(referenceOf(item),encode(combine(result.levels)),item.id);
  }

  function simulate(item,time,random) {
    const reference=referenceOf(item);
    const levels=levelsFor(item);
    const systemStock=levels.reduce((sum,entry)=>sum+(entry.price<=reference*1.16 ? entry.quantity : 0),0);
    const cheapest=Math.min(levels[0]?.price ?? Infinity,askRows.get(item.id,Number.MAX_SAFE_INTEGER,1)?.price ?? Infinity);
    const listedStock=competitiveDepth.get(item.id,Math.round(reference*1.16)).stock;
    const target=Math.max(8,Math.round((consumables.has(item.type)?410:145)*Math.pow(12000/Math.max(100,reference),.28)));
    const gap=Math.max(-1,Math.min(1,1-(systemStock+listedStock)/target));
    const wave=Math.sin(time/180000+reference%97)*.055+Math.sin(time/850000+reference%31)*.04;
    const fair=reference*(1+wave+gap*.09);
    const pressure=Number.isFinite(cheapest) ? Math.max(-.4,Math.min(.4,1-cheapest/fair)) : -.4;
    const lot=Math.max(1,Math.round(Math.sqrt(target)/2));
    const buyChance=Math.max(.12,Math.min(.82,.50+pressure*.95-gap*.22));
    const maxPrice=Math.max(1,Math.round(Math.min(reference*1.30,fair*(.98+random()*.21))));
    if (cheapest<=maxPrice && random()<buyChance) {
      return plan(item,1+Math.floor(random()*lot),maxPrice);
    }
    if (systemStock+listedStock<target*1.35 || !Number.isFinite(cheapest)) {
      const unit=Math.max(1,Math.round(reference*.018));
      const ask=Math.max(1,Math.round(Math.min(reference*1.22,Math.max(reference*.78,fair*(.94+random()*.16)))/unit)*unit);
      const supply=Math.max(1,Math.round(lot*(.4+random()*.8+Math.max(0,gap))));
      saveBook.run(reference,encode(combine([...levels,{price:ask,quantity:supply}])),item.id);
    }
    return null;
  }

  return {
    sync,quote,catalog,plan,consume,simulate,
    listings:visitor=>listingGroups.all(visitor),
    hasListings:item=>!!askRows.get(item,Number.MAX_SAFE_INTEGER,1),
    active:(after,limit)=>activeItems.all(after,limit).map(row=>row.item),
    add(visitor,item,price,units) {addOrder.run(visitor,item,price,units.length,encode(units));},
    unlist(visitor,item) {return listedByOwner.all(visitor,item).flatMap(row=>JSON.parse(row.units));},
    remove(visitor,item) {removeGroup.run(visitor,item);}
  };
}
