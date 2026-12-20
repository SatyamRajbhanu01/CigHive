// Runs only against an in-memory PostgreSQL instance. NEVER points at a live DB.
// Install PGlite + pgvector in a separate temporary prefix and set
// CIGHIVE_PGLITE_ROOT to that prefix's node_modules. Build the API first.
const root=process.env.CIGHIVE_PGLITE_ROOT;
if(!root)throw Error('CIGHIVE_PGLITE_ROOT is required');
const {PGlite}=require(root+'/@electric-sql/pglite');
const {vector}=require(root+'/@electric-sql/pglite-pgvector');
const {readdirSync,readFileSync}=require('fs');
const {scryptSync,createHmac,createDecipheriv,createHash}=require('crypto');
const {gunzipSync}=require('zlib');
const assert=require('node:assert/strict');
const reset=require('../apps/api/dist/admin-reset.js');
const {restoreSnapshot}=require('../apps/api/scripts/restore-admin-reset.cjs');

process.env.JWT_SECRET='isolated-reset-test-secret-never-used-in-deployment';
process.env.DATA_RESET_ADMIN_ID='admin-owner';

const owner={id:'admin-owner',role:'ADMIN'};
const password='controlled-test-password';
const hashed='salt:'+scryptSync(password,'salt',64).toString('hex');
let passed=0;
function check(label,value){assert.ok(value,label);console.log('PASS:',label);passed++}

(async()=>{
    const db=new PGlite({extensions:{vector}});
    try{
        const dir='apps/api/prisma/migrations';
        const migrations=readdirSync(dir).filter(x=>x!=='migration_lock.toml').sort();
        await db.exec('CREATE TABLE "_prisma_migrations"(migration_name text,finished_at timestamptz,rolled_back_at timestamptz)');
        for(const migration of migrations){
            await db.exec(readFileSync(dir+'/'+migration+'/migration.sql','utf8'));
            await db.query('INSERT INTO "_prisma_migrations" VALUES($1,now(),NULL)',[migration]);
        }
        check('All 14 migrations applied in memory',migrations.length===14);
        for(const [id,role] of [['admin-owner','ADMIN'],['other-admin','ADMIN'],['seller','USER'],['buyer','USER']]){
            await db.query('INSERT INTO "User"(id,email,name,password,"communityId",role) VALUES($1,$2,$1,$3,\'local\',$4)',[id,id+'@example.test',hashed,role]);
        }
        await db.exec(`
            INSERT INTO community_memberships(community_id,member_id,role)
            SELECT "communityId",id,CASE WHEN role='ADMIN' THEN 'ADMIN' ELSE 'MEMBER' END FROM "User";
            INSERT INTO requests(id,community,owner,description,item,intent,hours)
            VALUES('borrow','local','buyer','QA','Charger','BORROW',1);
            INSERT INTO offers(id,request_id,provider,note,price)
            VALUES('offer','borrow','seller','QA',0);
            INSERT INTO listings(id,community,owner,item,description,price,kind)
            VALUES('sale','local','seller','Mouse','QA',1500,'SALE');
            INSERT INTO requests(id,community,owner,description,item,intent,hours,budget,status,origin)
            VALUES('purchase','local','buyer','QA','Mouse','BUY',1,1250,'MATCHED','MARKETPLACE');
            INSERT INTO exchanges(id,request_id,borrower,provider,intent,price,status,hours,marketplace_listing_id,created_at,preparation_due_at)
            VALUES('exchange','purchase','buyer','seller','BUY',1250,'ACCEPTED',1,'sale',now(),now()+interval '60 minutes');
            INSERT INTO marketplace_negotiations(id,listing_id,community,buyer_id,seller_id,
                exchange_id,listing_revision,listing_price,current_price,agreed_price,last_proposed_by,status,expires_at,accepted_at,closed_at)
            VALUES('neg','sale','local','buyer','seller','exchange',1,1500,1250,1250,'buyer','ACCEPTED',now()+interval '1 day',now(),now());
            INSERT INTO marketplace_negotiation_events(id,negotiation_id,actor_id,action,new_status,revision)
            VALUES('event','neg','buyer','ACCEPTED','ACCEPTED',1);
            INSERT INTO notifications(id,recipient,message) VALUES('note','admin-owner','QA');
            INSERT INTO community_invites(id,community_id,created_by,code_hash,expires_at)
            VALUES('invite','local','admin-owner',repeat('a',64),now()+interval '1 day');
        `);
        check('Fixture purchase reserved inventory',
            (await db.query("SELECT status FROM listings WHERE id='sale'")).rows[0].status==='RESERVED');
        const preview=await reset.previewReset(db,owner);
        check('Preview protects two admins and targets two ordinary users',
            preview.counts.protected_admins===2&&preview.counts.ordinary_users===2);
        await assert.rejects(()=>reset.previewReset(db,{id:'other-admin',role:'ADMIN'}),/Deployment-owner/);
        await assert.rejects(()=>reset.previewReset(db,{id:'admin-owner',role:'USER'}),/Deployment-owner/);
        check('Unconfigured or non-admin identities denied',true);
        const payload={preview_token:preview.preview_token,confirmation:'RESET ALL DATA',password,acknowledge_active:true};
        const transact=body=>db.transaction(tx=>reset.resetAllData(tx,owner,body));
        await assert.rejects(()=>transact({...payload,confirmation:'oops'}),/confirmation/);
        await assert.rejects(()=>transact({...payload,password:'wrong-password'}),/incorrect/);
        check('Wrong confirmation/password rejected',true);
        await db.exec("INSERT INTO notifications(id,recipient,message) VALUES('new','buyer','Changed')");
        await assert.rejects(()=>transact(payload),/Data changed/);
        check('Stale preview rejected',true);
        const fresh=await reset.previewReset(db,owner);
        await db.exec('CREATE TABLE unexpected_table(id text)');
        await assert.rejects(()=>transact({...payload,preview_token:fresh.preview_token}),/tables differ/);
        await db.exec('DROP TABLE unexpected_table');
        check('Unknown schema fails closed',true);
        const done=await transact({...payload,preview_token:fresh.preview_token});
        check('All activity tables and ordinary users cleared',
            done.counts.ordinary_users===0&&reset.ACTIVITY_TABLES.every(t=>done.counts[t]===0));
        check('Two admins retained',done.counts.protected_admins===2);
        check('Administrator memberships survive while ordinary memberships are erased',(await db.query('SELECT count(*)::int n FROM community_memberships')).rows[0].n===2&&done.counts.ordinary_memberships===0&&done.counts.community_invites===0);
        const {rows:admins}=await db.query('SELECT id,password FROM "User" ORDER BY id');
        check('Administrator hashes unchanged',admins.length===2&&admins.every(a=>a.password===hashed));
        const {rows:triggers}=await db.query("SELECT tgname,tgenabled FROM pg_trigger WHERE NOT tgisinternal AND tgrelid='exchanges'::regclass");
        check('Both marketplace triggers remain enabled',triggers.length===2&&triggers.every(t=>t.tgenabled==='O'));
        const {rows:[backup]}=await db.query('SELECT * FROM admin_data_resets WHERE id=$1',[done.id]);
        const key=createHmac('sha256',process.env.JWT_SECRET).update('cighive/admin-reset/backup/v1').digest();
        const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(backup.backup_iv));
        decipher.setAAD(Buffer.from(done.id));decipher.setAuthTag(Buffer.from(backup.backup_tag));
        const raw=gunzipSync(Buffer.concat([decipher.update(Buffer.from(backup.backup_ciphertext)),decipher.final()]));
        check('Encrypted backup decrypts and checksum matches',createHash('sha256').update(raw).digest('hex')===backup.backup_sha256);
        const restored=JSON.parse(raw.toString('utf8'));
        check('Backup contains removed data and no admin credentials',restored.tables.User.length===2&&restored.tables.exchanges.length===1&&restored.tables.User.every(u=>u.role!=='ADMIN'));
        check('Schema and all migrations preserved',(await db.query('SELECT count(*)::int n FROM "_prisma_migrations"')).rows[0].n===14);
        const clean=await reset.previewReset(db,owner);
        await assert.rejects(()=>transact({...payload,preview_token:clean.preview_token}),/no activity/);
        check('Repeat reset cannot create empty backup',true);
        await assert.rejects(()=>db.transaction(tx=>restoreSnapshot(tx,done.id,'wrong-secret')));
        check('Wrong recovery key rolls back without restoring rows',(await reset.previewReset(db,owner)).counts.ordinary_users===0);
        await db.transaction(tx=>restoreSnapshot(tx,done.id,process.env.JWT_SECRET));
        const recovered=await reset.previewReset(db,owner);
        check('Emergency recovery restores all original activity counts',Object.entries(fresh.counts).every(([k,v])=>recovered.counts[k]===v));
        check('Recovery preserves reserved inventory and historical purchase',
            (await db.query("SELECT status FROM listings WHERE id='sale'")).rows[0].status==='RESERVED'&&
            (await db.query("SELECT status FROM exchanges WHERE id='exchange'")).rows[0].status==='ACCEPTED');
        const {rows:afterRestoreTriggers}=await db.query("SELECT tgname,tgenabled FROM pg_trigger WHERE NOT tgisinternal AND tgrelid='exchanges'::regclass");
        check('Recovery restores trigger status',afterRestoreTriggers.length===2&&afterRestoreTriggers.every(t=>t.tgenabled==='O'));
        await assert.rejects(()=>db.transaction(tx=>restoreSnapshot(tx,done.id,process.env.JWT_SECRET)),/requires empty/);
        check('Recovery refuses to overwrite existing activity',true);
        console.log('SUCCESS:',passed,'integration assertions');
    }finally{await db.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
