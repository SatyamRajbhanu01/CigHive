const {randomBytes}=require('node:crypto');

if (!process.env.COMMUNITY_JOIN_CODE) {
    console.error('COMMUNITY_JOIN_CODE must be configured');
    process.exit(1);
}

// Run only against a disposable development database. Creates two unique accounts.
const assert=require('node:assert/strict');const base=process.env.API_URL||'http://localhost:4000';
async function api(path,body,token){const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+(token||'')},...(body===undefined?{}:{body:JSON.stringify(body)})});const x=await r.json();assert.ok(r.ok,`${path}: ${r.status} ${JSON.stringify(x)}`);return x}
(async()=>{await api('/health');const id=Date.now();const register=name=>api('/register',{name,email:`${name}${id}@example.test`,password:randomBytes(24).toString('hex'),code:process.env.COMMUNITY_JOIN_CODE});const a=(await register('Borrower')).token,b=(await register('Provider')).token;const p=await api('/parse',{description:'I need a calculator for two hours'},a);assert.ok(p.item);const r=await api('/requests',{description:'Need calculator',item:'calculator',intent:'BORROW',hours:2,budget:null},a);await api(`/requests/${r.id}/offers`,{note:'Available',price:0},b);const offers=await api(`/requests/${r.id}/offers`,undefined,a);const e=await api(`/offers/${offers[0].id}/accept`,{},a);for(const t of [b,a,a,b])await api(`/exchanges/${e.id}/advance`,{},t);const x=await api('/exchanges',undefined,a);assert.equal(x.find(v=>v.id===e.id).status,'COMPLETED');assert.equal((await api('/me',undefined,a)).reliability.points,5);console.log('Borrowing smoke test passed')})().catch(e=>{console.error(e);process.exitCode=1});
