// In-memory PostgreSQL/pgvector integration tests; no local Docker database is touched.
const root=process.env.CIGHIVE_PGLITE_ROOT;
if(!root)throw Error('CIGHIVE_PGLITE_ROOT is required');
const {PGlite}=require(root+'/@electric-sql/pglite');
const {vector}=require(root+'/@electric-sql/pglite-pgvector');
const {readdirSync,readFileSync}=require('fs');
const assert=require('node:assert/strict');
const community=require('../apps/api/dist/communities.js');
let passed=0;
function check(label,value){assert.ok(value,label);console.log('PASS:',label);passed++}
(async()=>{
    const db=new PGlite({extensions:{vector}});
    const run=f=>db.transaction(f);
    try{
        const dir='apps/api/prisma/migrations';
        const migrations=readdirSync(dir).filter(x=>x!=='migration_lock.toml').sort();
        for(const migration of migrations.slice(0,-1))await db.exec(readFileSync(dir+'/'+migration+'/migration.sql','utf8'));
        await db.exec(`
            INSERT INTO "User"(id,email,name,password,"communityId",role)
            VALUES('admin','admin@test','Admin','hash','local','ADMIN'),
                  ('legacy','legacy@test','Legacy','hash','local','USER');
        `);
        await db.exec(readFileSync(dir+'/'+migrations.at(-1)+'/migration.sql','utf8'));
        check('Migration preserves existing administrator membership',(await community.membership(db,'admin','local')).role==='ADMIN');
        check('Migration preserves existing member workspace',(await community.membership(db,'legacy','local')).role==='MEMBER');
        for(const id of ['owner','friend','outsider']){
            await db.query('INSERT INTO "User"(id,email,name,password,"communityId") VALUES($1,$2,$1,$3,$4)',[id,id+'@test','hash',community.ONBOARDING]);
        }
        check('New registration workspace without membership',(await community.memberships(db,'owner')).length===0);
        const a=await run(c=>community.createCommunity(c,'owner','Campus society'));
        const b=await run(c=>community.createCommunity(c,'owner','Apartment society'));
        check('Owner can create multiple independent communities',a!==b&&(await community.memberships(db,'owner')).length===2);
        check('Owner membership does not grant platform administrator role',(await db.query("SELECT role FROM \"User\" WHERE id='owner'")).rows[0].role==='USER');
        const invite=await run(c=>community.createInvite(c,'owner',a,7));
        const [stored]=(await db.query('SELECT code_hash,uses FROM community_invites WHERE id=$1',[invite.id])).rows;
        check('Invitation is generated securely and stored as a hash',/^CH-[A-F0-9]{24}$/.test(invite.code)&&stored.code_hash===community.inviteHash(invite.code)&&stored.code_hash!==invite.code);
        check('Invitation list does not expose secrets',!(await community.listInvites(db,'owner',a))[0].code_hash);
        const joined=await run(c=>community.joinCommunity(c,'friend',invite.code));
        check('Valid invitation creates membership',joined===a&&(await community.membership(db,'friend',a)).role==='MEMBER');
        await run(c=>community.joinCommunity(c,'friend',invite.code));
        check('Repeated joins reuse membership and count only once',(await community.listInvites(db,'owner',a))[0].uses===1);
        await assert.rejects(()=>run(c=>community.createInvite(c,'friend',a,7)),/Only community/);
        await assert.rejects(()=>community.listInvites(db,'outsider',a),/Only community/);
        check('Ordinary member and outsider cannot manage invitations',true);
        check('Other community membership is private',await community.membership(db,'friend',b)===null);
        await assert.rejects(()=>run(c=>community.revokeInvite(c,'owner',b,invite.id)),/not found/);
        check('Managers cannot revoke invitations in a different selected community',true);
        await run(c=>community.revokeInvite(c,'owner',a,invite.id));
        await assert.rejects(()=>run(c=>community.joinCommunity(c,'outsider',invite.code)),/Invalid or expired/);
        check('Revoked code does not admit new members',true);
        check('Revocation does not remove existing members',Boolean(await community.membership(db,'friend',a)));
        const invite2=await run(c=>community.createInvite(c,'owner',b,1));
        await db.query("UPDATE community_invites SET created_at=now()-interval '2 days',expires_at=now()-interval '1 day' WHERE id=$1",[invite2.id]);
        await assert.rejects(()=>run(c=>community.joinCommunity(c,'friend',invite2.code)),/Invalid or expired/);
        check('Expired code is rejected',true);
        const newer=await run(c=>community.createInvite(c,'owner',b,7));
        await run(c=>community.joinCommunity(c,'friend',newer.code));
        check('Friend can join a second community',(await community.memberships(db,'friend')).length===2);
        // Defaults are B, but the marketplace purchase in A must still succeed.
        await db.query("INSERT INTO listings(id,community,owner,item,description,price,kind) VALUES('sale',$1,'owner','Mouse','QA',1500,'SALE')",[a]);
        await db.query("INSERT INTO requests(id,community,owner,description,item,intent,hours,budget,status,origin) VALUES('purchase',$1,'friend','QA','Mouse','BUY',1,1250,'MATCHED','MARKETPLACE')",[a]);
        await db.exec("INSERT INTO exchanges(id,request_id,borrower,provider,intent,price,status,hours,marketplace_listing_id,created_at,preparation_due_at) VALUES('exchange','purchase','friend','owner','BUY',1250,'ACCEPTED',1,'sale',now(),now()+interval '60 minutes')");
        check('Transaction trigger uses membership, not selected default',(await db.query("SELECT status FROM listings WHERE id='sale'")).rows[0].status==='RESERVED');
        await db.exec("UPDATE \"User\" SET role='USER' WHERE id='admin'");
        check('Platform admin demotion invalidates inherited administrative role',(await community.membership(db,'admin','local')).role==='MEMBER');
        console.log('SUCCESS:',passed,'community integration assertions');
    }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
