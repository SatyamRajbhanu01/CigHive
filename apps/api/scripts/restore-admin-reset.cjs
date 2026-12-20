// Owner-only emergency recovery. It does not merge or erase new data.
const {Pool}=require('pg');
const {createHmac,createHash,createDecipheriv}=require('crypto');
const {gunzipSync}=require('zlib');
const assert=require('node:assert/strict');

const order=[
    'User','community_memberships','community_invites','requests','listings','offers','exchanges',
    'marketplace_negotiations','marketplace_negotiation_events',
    'exchange_events','exchange_reminders','exchange_disputes',
    'exchange_extensions','reliability','availability_reservations',
    'match_notifications','notifications'
];
const triggers=['marketplace_inventory_sync','marketplace_deadline_transition_guard'];
const ident=t=>t==='User'?'public."User"':'public.'+t;

// Caller owns the transaction and must roll it back on error.
async function restoreSnapshot(c,id,secret){
        assert.ok(secret,'Original JWT_SECRET is required for recovery');
        await c.query("SET LOCAL lock_timeout='4000ms'");
        await c.query('LOCK TABLE '+order.map(ident).join(', ')+' IN ACCESS EXCLUSIVE MODE');
        for(const table of order){
            const filter=table==='User'?" WHERE role IS DISTINCT FROM 'ADMIN'":table==='community_memberships'?" WHERE member_id IN (SELECT id FROM public.\"User\" WHERE role IS DISTINCT FROM 'ADMIN')":'';
            const {rows:[r]}=await c.query('SELECT count(*)::int AS n FROM '+ident(table)+filter);
            assert.equal(r.n,0,'Restore requires empty activity and no ordinary accounts: '+table);
        }
        const {rows:[backup]}=await c.query('SELECT * FROM admin_data_resets WHERE id=$1',[id]);
        assert.ok(backup,'Snapshot not found');
        const key=createHmac('sha256',secret).update('cighive/admin-reset/backup/v1').digest();
        const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(backup.backup_iv));
        decipher.setAAD(Buffer.from(id,'utf8'));
        decipher.setAuthTag(Buffer.from(backup.backup_tag));
        const raw=gunzipSync(Buffer.concat([
            decipher.update(Buffer.from(backup.backup_ciphertext)),decipher.final()
        ]),{maxOutputLength:70*1024*1024});
        assert.equal(createHash('sha256').update(raw).digest('hex'),backup.backup_sha256);
        const snapshot=JSON.parse(raw.toString('utf8'));
        assert.equal(snapshot.version,1);
        assert.deepEqual(Object.keys(snapshot.tables).sort(),[...order].sort());
        const {rows:[{migrations}]}=await c.query(`
            SELECT coalesce(jsonb_agg(migration_name ORDER BY migration_name),'[]'::jsonb) AS migrations
            FROM "_prisma_migrations"
            WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
        `);
        assert.deepEqual(migrations,snapshot.migrations,'Migration set differs; restore on matching schema only');
        // Stored exchanges can already be COMPLETED/CANCELLED. Replay their
        // historical rows without the live INSERT transition checks, while
        // retaining FK/check constraints. DDL is transactional; rollback
        // restores trigger status. Never disable internal FK triggers.
        const {rows:current}=await c.query(`
            SELECT tgname,tgenabled FROM pg_trigger
            WHERE tgrelid='public.exchanges'::regclass AND tgname=ANY($1::text[])
        `,[triggers]);
        assert.equal(current.length,triggers.length);
        assert.ok(current.every(t=>t.tgenabled==='O'),'Unexpected trigger state');
        for(const trigger of triggers)
            await c.query('ALTER TABLE public.exchanges DISABLE TRIGGER '+trigger);
        for(const table of order){
            const result=await c.query(
                'INSERT INTO '+ident(table)+' SELECT * FROM jsonb_populate_recordset(NULL::'+ident(table)+',($1::jsonb->\'tables\'-> ($2::text)))',
                [raw.toString('utf8'),table]
            );
            const expected=table==='User'?backup.counts.ordinary_users:table==='community_memberships'?backup.counts.ordinary_memberships:backup.counts[table];
            assert.equal((result.rowCount??result.affectedRows),expected,'Unexpected restored row count: '+table);
        }
        for(const trigger of triggers)
            await c.query('ALTER TABLE public.exchanges ENABLE TRIGGER '+trigger);
        return backup.counts;
}
module.exports={restoreSnapshot};

if(require.main===module){
    const id=process.argv[2];
    if(!/^[0-9a-f-]{36}$/i.test(id||'')||process.argv[3]!=='--confirm-empty-restore'){
        console.error('Usage: node scripts/restore-admin-reset.cjs BACKUP_ID --confirm-empty-restore');
        process.exit(1);
    }
    const db=new Pool({connectionString:process.env.DATABASE_URL});
    (async()=>{
        const c=await db.connect();
        try{
            await c.query('BEGIN');
            await restoreSnapshot(c,id,process.env.JWT_SECRET);
            await c.query('COMMIT');
            console.log('Restored encrypted reset snapshot '+id+'. Administrator accounts remain unchanged.');
        }catch(error){
            await c.query('ROLLBACK');
            throw error;
        }finally{c.release();await db.end()}
    })().catch(error=>{
        console.error('Restore failed; no partial restore committed:',error.message);
        process.exitCode=1;
    });
}
