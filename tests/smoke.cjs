// Run only against a disposable development database. Creates three unique accounts.
const {randomBytes}=require('node:crypto');
const assert=require('node:assert/strict');
const base=process.env.API_URL||'http://localhost:4000';
async function request(path,body,token){
    const r=await fetch(base+path,{method:body===undefined?'GET':'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+(token||'')},
        ...(body===undefined?{}:{body:JSON.stringify(body)})});
    return {status:r.status,ok:r.ok,data:await r.json()};
}
async function api(path,body,token){
    const r=await request(path,body,token);
    assert.ok(r.ok,path+': '+r.status+' '+JSON.stringify(r.data));
    return r.data;
}
(async()=>{
    await api('/health');
    const id=randomBytes(5).toString('hex');
    const register=name=>api('/register',{name,email:name+id+'@example.test',password:randomBytes(24).toString('hex')});
    let a=(await register('Borrower')).token,b=(await register('Provider')).token,o=(await register('Outsider')).token;
    assert.equal((await request('/requests',undefined,a)).status,403);
    const first=await api('/communities/create',{name:'QA community '+id},a);a=first.token;
    const invite=await api('/communities/invites',{days:7},a);
    b=(await api('/communities/join',{code:invite.code},b)).token;
    assert.equal((await request('/communities/invites',{days:7},b)).status,403);
    assert.equal((await request('/communities/switch',{community:first.community},o)).status,403);
    const second=await api('/communities/create',{name:'QA private '+id},a);
    assert.equal((await api('/communities/mine',undefined,second.token)).length,2);
    const p=await api('/parse',{description:'I need a calculator for two hours'},a);assert.ok(p.item);
    const r=await api('/requests',{description:'Need calculator',item:'calculator',intent:'BORROW',hours:2,budget:null},a);
    assert.equal((await api('/requests',undefined,second.token)).length,0);
    assert.equal((await api('/requests',undefined,b)).length,1);
    await api('/requests/'+r.id+'/offers',{note:'Available',price:0},b);
    const offers=await api('/requests/'+r.id+'/offers',undefined,a);
    const e=await api('/offers/'+offers[0].id+'/accept',{},a);
    for(const t of [b,a,a,b])await api('/exchanges/'+e.id+'/advance',{},t);
    assert.equal((await api('/exchanges',undefined,a)).find(v=>v.id===e.id).status,'COMPLETED');
    assert.equal((await api('/me',undefined,a)).reliability.points,5);
    assert.equal((await api('/exchanges',undefined,second.token)).length,0);
    assert.equal((await api('/me',undefined,second.token)).reliability.points,0);
    const listing=await api('/listings',{kind:'SALE',item:'QA mouse',description:'Marketplace QA',price:1500,category:'ELECTRONICS',item_condition:'GOOD',negotiable:true,currency:'INR'},a);
    const offer=await api('/marketplace/listings/'+listing.id+'/negotiate',{listing_revision:listing.revision,price:1250,note:'QA offer'},b);
    assert.equal((await request('/marketplace/negotiations/'+offer.id,undefined,second.token)).status,404);
    const purchase=await api('/marketplace/negotiations/'+offer.id+'/accept',{revision:offer.revision},a);
    assert.ok(purchase.exchange_id);
    await api('/exchanges/'+purchase.exchange_id+'/advance',{},a);
    await api('/exchanges/'+purchase.exchange_id+'/advance',{},b);
    assert.equal((await api('/marketplace/purchases/'+purchase.exchange_id,undefined,b)).status,'COMPLETED');
    assert.equal((await request('/marketplace/purchases/'+purchase.exchange_id,undefined,second.token)).status,404);
    await api('/communities/invites/'+invite.id+'/revoke',{},a);
    assert.equal((await request('/communities/join',{code:invite.code},o)).status,404);
    console.log('Community isolation, borrowing and marketplace smoke test passed');
})().catch(e=>{console.error(e);process.exitCode=1});
