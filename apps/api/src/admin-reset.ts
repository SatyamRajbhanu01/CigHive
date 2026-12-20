import { createHash, createHmac, createCipheriv, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'crypto';
import { gzipSync } from 'zlib';
import jwt from 'jsonwebtoken';
import type { PoolClient } from 'pg';
import { HttpException } from '@nestjs/common';

// Explicit inventory of all application activity tables in migrations 1–12.
// Never use CASCADE, dynamic user-supplied identifiers, or database/schema drops.
export const ACTIVITY_TABLES = [
    'community_invites',
    'marketplace_negotiation_events',
    'marketplace_negotiations',
    'exchange_events',
    'exchange_reminders',
    'exchange_disputes',
    'exchange_extensions',
    'reliability',
    'availability_reservations',
    'match_notifications',
    'notifications',
    'offers',
    'exchanges',
    'requests',
    'listings'
] as const;

const USER_TABLE = '"User"';
const PRESERVED_TABLES = [
    'organizations', 'communities', 'User',
    '_prisma_migrations', 'admin_data_resets', 'community_memberships'
];
const CONFIRMATION = 'RESET ALL DATA';
const MAX_SNAPSHOT = 64 * 1024 * 1024;
const resetFail = (message:string, status=400):never => {
    throw new HttpException(message,status);
};

export function requireResetOwner(member:{id:string;role:string}){
    const owner=process.env.DATA_RESET_ADMIN_ID?.trim();
    if(member.role!=='ADMIN' || !owner || member.id!==owner)
        resetFail('Deployment-owner administrator access required. Data reset must be explicitly enabled for your administrator ID.',403);
}

const key = (purpose:string)=>{
    const secret=process.env.JWT_SECRET;
    if(!secret)resetFail('Reset security configuration unavailable.',503);
    return createHmac('sha256',secret!).update(purpose).digest();
};

function previewKey(){return key('cighive/admin-reset/preview/v1')}
function backupKey(){return key('cighive/admin-reset/backup/v1')}

export async function resetState(c:PoolClient){
    // The table names below are compile-time constants, not request input.
    const fields = ACTIVITY_TABLES.map(table=>
        `(SELECT count(*)::int FROM public.${table}) AS ${table}`
    );
    const {rows:[counts]}=await c.query(`
        SELECT
            ${fields.join(',')},
            (SELECT count(*)::int FROM public."User"
                WHERE role IS DISTINCT FROM 'ADMIN') AS ordinary_users,
            (SELECT count(*)::int FROM public."User"
                WHERE role='ADMIN') AS protected_admins,
            (SELECT count(*)::int FROM community_memberships m JOIN "User" u ON u.id=m.member_id WHERE u.role IS DISTINCT FROM 'ADMIN') AS ordinary_memberships,
            (SELECT count(*)::int FROM public.exchanges
                WHERE status NOT IN ('COMPLETED','CANCELLED')) AS active_exchanges,
            (SELECT count(*)::int FROM public.availability_reservations
                WHERE status IN ('PENDING','CONFIRMED','ACTIVE')) AS active_reservations
    `);
    return counts as Record<string,number>;
}

function checksum(counts:Record<string,number>){
    return createHash('sha256').update(JSON.stringify(counts)).digest('hex');
}

export function makeResetPreview(actor:string,counts:Record<string,number>){
    return jwt.sign(
        {purpose:'admin-data-reset',checksum:checksum(counts)},
        previewKey(),
        {algorithm:'HS256',subject:actor,audience:'cighive-data-reset',
         issuer:'cighive-admin',expiresIn:300}
    );
}

function validatePreview(value:unknown,actor:string,counts:Record<string,number>){
    let claims:jwt.JwtPayload;
    try{
        if(typeof value!=='string'||value.length>4096)
            throw Error('Invalid preview');
        claims=jwt.verify(value,previewKey(),{
            algorithms:['HS256'],
            audience:'cighive-data-reset',
            issuer:'cighive-admin',
            subject:actor
        }) as jwt.JwtPayload;
    }catch{
        return resetFail('Reset preview expired or invalid. Load a fresh preview.',409);
    }
    if(claims.purpose!=='admin-data-reset'||claims.checksum!==checksum(counts))
        resetFail('Data changed since the preview. Check the latest counts before resetting.',409);
}

async function validateSchema(c:PoolClient){
    const {rows}=await c.query(`
        SELECT tablename FROM pg_tables
        WHERE schemaname='public'
    `);
    const expected=new Set<string>([...ACTIVITY_TABLES,...PRESERVED_TABLES]);
    const unknown=rows.filter(row=>!expected.has(row.tablename));
    const actual=new Set(rows.map(row=>row.tablename));
    if(unknown.length||[...expected].some(table=>!actual.has(table)))
        resetFail('Database tables differ from the supported reset schema. No data was deleted.',409);
}

export async function previewReset(c:PoolClient,member:{id:string;role:string}){
    requireResetOwner(member);
    await validateSchema(c);
    const counts=await resetState(c);
    const {rows:history}=await c.query(`
        SELECT id,created_at,counts,backup_sha256
        FROM admin_data_resets ORDER BY created_at DESC LIMIT 10
    `);
    return {
        counts,preview_token:makeResetPreview(member.id,counts),
        expires_in:300,confirmation:CONFIRMATION,history
    };
}

export async function resetAllData(
    c:PoolClient,
    member:{id:string;role:string},
    body:unknown
){
    requireResetOwner(member);
    if(!body||typeof body!=='object'||Array.isArray(body))
        return resetFail('Invalid reset request.');
    const b=body as Record<string,unknown>;
    if(Object.keys(b).some(k=>!['preview_token','confirmation','password','acknowledge_active'].includes(k)))
        return resetFail('Unsupported reset field.');
    if(b.confirmation!==CONFIRMATION||b.acknowledge_active!==true)
        return resetFail('Explicit reset confirmation and acknowledgement required.');
    if(typeof b.password!=='string'||!b.password.trim()||b.password.length>128)
        return resetFail('Administrator password required.');

    // Lock every affected table and users before reading the snapshot. The
    // transaction either writes a complete encrypted backup and resets all
    // data, or rolls back both. A busy database fails safely.
    await c.query("SET LOCAL lock_timeout='4000ms'");
    await c.query("SET LOCAL statement_timeout='50s'");
    await c.query(`LOCK TABLE public.${USER_TABLE}, public.community_memberships, ${ACTIVITY_TABLES.map(t=>'public.'+t).join(', ')} IN ACCESS EXCLUSIVE MODE`);

    await validateSchema(c);
    const {rows:[actor]}=await c.query(
        'SELECT id,role,password FROM public."User" WHERE id=$1 FOR UPDATE',
        [member.id]
    );
    if(!actor)return resetFail('Unauthorized',401);
    requireResetOwner(actor);
    const [salt,hash]=String(actor.password).split(':');
    if(!salt||!hash||!/^[0-9a-f]{128}$/i.test(hash))
        return resetFail('Administrator credentials require attention.',403);
    const supplied=scryptSync(b.password.trim(),salt,64);
    if(!timingSafeEqual(Buffer.from(hash,'hex'),supplied))
        return resetFail('Administrator password incorrect.',403);

    const counts=await resetState(c);
    validatePreview(b.preview_token,member.id,counts);
    if(counts.protected_admins<1)
        return resetFail('No administrator would remain.',409);

    const activity=ACTIVITY_TABLES.reduce((total,table)=>total+counts[table],0);
    if(activity+counts.ordinary_users===0)
        return resetFail('There is no activity or ordinary user data to reset.',409);

    const {rows:[{migrations}]}=await c.query(`
        SELECT coalesce(jsonb_agg(migration_name ORDER BY migration_name),'[]'::jsonb) AS migrations
        FROM "_prisma_migrations"
        WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
    `);
    const parts:string[]=[];
    let size=0;
    for(const table of [...ACTIVITY_TABLES,'User','community_memberships'] as const){
        const ident=table==='User'?USER_TABLE:table;
        const filter=table==='User'?" WHERE role IS DISTINCT FROM 'ADMIN'":
            table==='community_memberships'?" WHERE EXISTS (SELECT 1 FROM public.\"User\" u WHERE u.id=t.member_id AND u.role IS DISTINCT FROM 'ADMIN')":'';
        // Keep PostgreSQL's JSON representation intact, including vectors,
        // timestamps and numeric values. No snapshot is exposed over HTTP.
        const {rows:[row]}=await c.query(`
            SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]'::jsonb)::text AS data
            FROM public.${ident} t${filter}
        `);
        const part=JSON.stringify(table)+':'+row.data;
        size+=Buffer.byteLength(part,'utf8');
        if(size>MAX_SNAPSHOT)
            return resetFail('Backup exceeds the in-application snapshot limit. Use an operator-maintained backup/reset procedure.',413);
        parts.push(part);
    }

    const id=randomUUID();
    const snapshot=Buffer.from(
        '{"version":1,"migrations":'+JSON.stringify(migrations)+',"tables":{'+parts.join(',')+'}}',
        'utf8'
    );
    const sha=createHash('sha256').update(snapshot).digest('hex');
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',backupKey(),iv);
    cipher.setAAD(Buffer.from(id,'utf8'));
    const ciphertext=Buffer.concat([cipher.update(gzipSync(snapshot)),cipher.final()]);
    await c.query(`
        INSERT INTO admin_data_resets(
            id,actor_id,counts,backup_iv,backup_tag,backup_ciphertext,backup_sha256
        ) VALUES($1,$2,$3::jsonb,$4,$5,$6,$7)
    `,[id,member.id,JSON.stringify(counts),iv,cipher.getAuthTag(),ciphertext,sha]);

    // Truncating ALL dependent activity tables together is deliberate. It
    // leaves all FK constraints, triggers, migrations and schema installed.
    // No CASCADE: unexpected referencing tables abort the transaction.
    await c.query(`TRUNCATE TABLE ${ACTIVITY_TABLES.map(t=>'public.'+t).join(', ')}`);
    await c.query('DELETE FROM public."User" WHERE role IS DISTINCT FROM \'ADMIN\'');
    const after=await resetState(c);
    if(ACTIVITY_TABLES.some(table=>after[table]!==0)||
        after.ordinary_users!==0||after.ordinary_memberships!==0||after.protected_admins!==counts.protected_admins)
        return resetFail('Post-reset integrity verification failed. Changes rolled back.',409);

    const {rows:communities}=await c.query('SELECT id FROM public.communities');
    return {id,counts:after,backup_sha256:sha,communities:communities.map(row=>row.id as string)};
}
