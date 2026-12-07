// Navigation coordinates use the original 4096-pixel, CRS.Simple map plane.
export const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
function cross(a,b,c){return (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x)}
function on(a,b,p){return Math.abs(cross(a,b,p))<1e-7&&p.x>=Math.min(a.x,b.x)&&p.x<=Math.max(a.x,b.x)&&p.y>=Math.min(a.y,b.y)&&p.y<=Math.max(a.y,b.y)}
export function intersects(a,b,c,d){const x=cross(a,b,c),y=cross(a,b,d),z=cross(c,d,a),w=cross(c,d,b);return (x*y<0&&z*w<0)||on(a,b,c)||on(a,b,d)||on(c,d,a)||on(c,d,b)}
export function inside(p,poly){let hit=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if(on(a,b,p))return true;if((a.y>p.y)!==(b.y>p.y)&&p.x<(b.x-a.x)*(p.y-a.y)/(b.y-a.y)+a.x)hit=!hit}return hit}
export function blocked(a,b,obstacles){return obstacles.some(o=>{if(o.closed&&(inside(a,o.points)||inside(b,o.points)))return true;return o.points.some((p,i)=>{const q=o.points[i+1]??(o.closed?o.points[0]:null);return q&&intersects(a,b,p,q)})})}
export function validateConfig(v){if(v?.version!==1||!Number.isFinite(v.meters)||v.meters<100||v.meters>20000||!Array.isArray(v.obstacles)||v.obstacles.length>1000)throw Error('配置格式或尺寸无效');for(const o of v.obstacles){if(typeof o.closed!=='boolean'||!Array.isArray(o.points)||o.points.length<(o.closed?3:2)||o.points.length>1000||o.points.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.x>4096||p.y<0||p.y>4096))throw Error('障碍顶点无效')}return v}

const visibilityCache=new WeakMap();
class MinHeap {
  values=[];
  push(key,score){const node={key,score};let i=this.values.length;this.values.push(node);while(i){const p=(i-1)>>1;if(this.values[p].score<=score)break;this.values[i]=this.values[p];i=p}this.values[i]=node}
  pop(){const first=this.values[0],last=this.values.pop();if(this.values.length){let i=0;while(i*2+1<this.values.length){let c=i*2+1;if(c+1<this.values.length&&this.values[c+1].score<this.values[c].score)c++;if(this.values[c].score>=last.score)break;this.values[i]=this.values[c];i=c}this.values[i]=last}return first?.key}
}
export function findPath(start,end,obstacles,step=32){
  if(![start,end].every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.x<=4096&&p.y>=0&&p.y<=4096))return null;
  if(blocked(start,start,obstacles)||blocked(end,end,obstacles))return null;
  if(!blocked(start,end,obstacles))return [{x:start.x,y:start.y},{x:end.x,y:end.y}];
  const n=Math.ceil(4096/step),point=k=>({x:Math.min(4096,(k%n+.5)*step),y:Math.min(4096,(Math.floor(k/n)+.5)*step)});
  const signature=JSON.stringify(obstacles);let entry=visibilityCache.get(obstacles);if(entry?.signature!==signature){entry={signature,cache:new Map()};visibilityCache.set(obstacles,entry)}const cache=entry.cache;
  const clear=(a,b)=>{const key=step+':'+Math.min(a,b)+':'+Math.max(a,b);if(!cache.has(key))cache.set(key,!blocked(point(a),point(b),obstacles));return cache.get(key)};
  const nearest=p=>{let best=null,dist=Infinity;for(let y=Math.max(0,Math.floor(p.y/step)-2);y<Math.min(n,Math.floor(p.y/step)+3);y++)for(let x=Math.max(0,Math.floor(p.x/step)-2);x<Math.min(n,Math.floor(p.x/step)+3);x++){const k=y*n+x,q=point(k),d=distance(p,q);if(d<dist&&!blocked(p,q,obstacles)){best=k;dist=d}}return best};
  const first=nearest(start),last=nearest(end);if(first===null||last===null)return null;
  const open=new MinHeap(),previous=new Map(),cost=new Map([[first,0]]),closed=new Set();open.push(first,distance(point(first),end));
  while(open.values.length){let cur=open.pop();if(closed.has(cur))continue;
    if(cur===last){const path=[{x:end.x,y:end.y}];while(cur!==undefined){path.push(point(cur));cur=previous.get(cur)}path.push({x:start.x,y:start.y});path.reverse();const result=[path[0]];for(let i=0;i<path.length-1;){let j=path.length-1;while(j>i+1&&blocked(path[i],path[j],obstacles))j--;result.push(path[j]);i=j}return result}
    closed.add(cur);const a=point(cur),x=cur%n,y=Math.floor(cur/n);
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){if(!dx&&!dy)continue;const xx=x+dx,yy=y+dy;if(xx<0||yy<0||xx>=n||yy>=n)continue;const k=yy*n+xx;if(closed.has(k)||!clear(cur,k))continue;const b=point(k),g=cost.get(cur)+distance(a,b);if(g<(cost.get(k)??Infinity)){cost.set(k,g);previous.set(k,cur);open.push(k,g+distance(b,point(last)))}}
  }
  return null;
}
