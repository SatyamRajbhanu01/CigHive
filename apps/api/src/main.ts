import 'reflect-metadata';
import { Controller, Get, Post, Patch, Body, Param, Headers, Module, HttpException, Query} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { Pool, PoolClient } from 'pg';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { Redis } from 'ioredis';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { previewReset, resetAllData, requireResetOwner } from './admin-reset';
import { ONBOARDING, membership, memberships, createCommunity, joinCommunity, listInvites, createInvite, revokeInvite } from './communities';
const db=new Pool({connectionString:process.env.DATABASE_URL}); const secret=process.env.JWT_SECRET!; const redis=new Redis({host:process.env.REDIS_HOST||'redis'}); let io:Server;
const fail=(message:string,status=400):never=>{throw new HttpException(message,status)};
const str=(x:unknown,max=500):string=>typeof x==='string'&&x.trim()&&x.length<=max?x.trim():fail('Invalid text');
const num=(x:unknown,min=0,max=10000000):number=>typeof x==='number'&&Number.isInteger(x)&&x>=min&&x<=max?x:fail('Invalid number');
const q=async(sql:string,args:any[]=[],c:Pool|PoolClient=db)=>(await c.query(sql,args)).rows;
type RefreshScope = 'MEMBER' | 'COMMUNITY' | 'ADMIN';

type RefreshEvent = {
    version: 1;
    scope: RefreshScope;
    target: string;
};

const REFRESH_CHANNEL = 'cighive:refresh:v2';

const transactionRecipients =
    new WeakMap<PoolClient, Set<string>>();

function validRefreshTarget(value: unknown): value is string {
    return typeof value === 'string'
        && value.length > 0
        && value.length <= 200
        && /^[a-zA-Z0-9_-]+$/.test(value);
}

async function publishRefresh(
    scope: RefreshScope,
    target: string
){
    if(!validRefreshTarget(target))return;

    const event: RefreshEvent = {
        version: 1,
        scope,
        target
    };

    try{
        await redis.publish(
            REFRESH_CHANNEL,
            JSON.stringify(event)
        );
    }catch{
        console.warn('Scoped refresh publication failed');
    }
}

async function refreshMembers(
    ...members: string[]
){
    await Promise.all(
        [...new Set(members)].map(
            member=>publishRefresh('MEMBER',member)
        )
    );
}

async function refreshCommunity(community:string){
    await publishRefresh('COMMUNITY',community);
}

async function refreshAdmins(community:string){
    await publishRefresh('ADMIN',community);
}

async function tx<T>(
    f:(c:PoolClient)=>Promise<T>
){
    const c=await db.connect();
    const recipients=new Set<string>();

    transactionRecipients.set(c,recipients);

    let result:T;

    try{
        await c.query('BEGIN');

        result=await f(c);

        await c.query('COMMIT');

    }catch(error){
        await c.query('ROLLBACK');
        throw error;

    }finally{
        transactionRecipients.delete(c);
        c.release();
    }

    // Publish only after a successful commit.
    await refreshMembers(...recipients);

    return result;
}
async function user(h:string,allowOnboarding=false){
    let claims:jwt.JwtPayload;
    try{claims=jwt.verify(h?.replace(/^Bearer /,''),secret,{algorithms:['HS256']}) as jwt.JwtPayload}
    catch{return fail('Unauthorized',401)}
    const [account]=await q('SELECT id,name,"communityId" AS default_community,role AS account_role FROM "User" WHERE id=$1',[claims.sub]);
    if(!account)return fail('Unauthorized',401);
    // A token binds a workspace. Switching issues a new token instead of
    // changing the permissions of requests already in flight in another tab.
    if(typeof claims.community!=='string')return fail('Please sign in again to select a community.',401);
    const community=claims.community;
    if(community===ONBOARDING){
        if(!allowOnboarding)return fail('Create or join a community first.',403);
        return {...account,community,role:'USER',community_name:'Community setup',membership_role:null,can_reset_data:false};
    }
    const m=await membership(db,account.id,community);
    if(!m)return fail('Community access no longer authorized',401);
    const role=['OWNER','ADMIN'].includes(m.role)?'ADMIN':'USER';
    return {...account,community,role,community_name:m.name,membership_role:m.role,
        can_reset_data:account.account_role==='ADMIN'&&account.id===process.env.DATA_RESET_ADMIN_ID};
}

async function disputeAdmin(h:string){
    const u=await user(h);

    if(u.role!=='ADMIN')
        fail('Administrator access required',403);

    return u;
}

async function notify(
    c:Pool|PoolClient,
    id:string,
    message:string
){
    await q(
        'INSERT INTO notifications(id,recipient,message) VALUES($1,$2,$3)',
        [randomUUID(),id,message],
        c
    );

    const recipients=
        transactionRecipients.get(c as PoolClient);

    if(recipients){
        recipients.add(id);
    }else if(c===db){
        await refreshMembers(id);
    }
}

function token(id:string,community:string){return jwt.sign({community},secret,{subject:id,expiresIn:'2h',algorithm:'HS256'})}


async function changeDisputeStatus(
    h:string,
    id:string,
    action:'REVIEW'|'RESOLVE'|'DISMISS',
    body:any
){
    const u=await disputeAdmin(h);

    const resolution=action==='REVIEW'
        ?null
        :str(body?.resolution,2000);

    if(resolution!==null && resolution.length<10)
        fail(
            'Resolution must contain at least 10 characters',
            400
        );

    const next=action==='REVIEW'
        ?'UNDER_REVIEW'
        :action==='RESOLVE'
            ?'RESOLVED'
            :'DISMISSED';

    await tx(async c=>{

        const [ref]=await q(`
            SELECT d.exchange_id
            FROM exchange_disputes d
            JOIN exchanges e
                ON e.id=d.exchange_id
            JOIN requests r
                ON r.id=e.request_id
            WHERE d.id=$1
            AND r.community=$2
        `,[id,u.community],c);

        if(!ref)
            fail('Dispute not found',404);

        const [e]=await q(`
            SELECT e.*,r.item
            FROM exchanges e
            JOIN requests r
                ON r.id=e.request_id
            WHERE e.id=$1
            AND r.community=$2
            FOR UPDATE OF e
        `,[ref.exchange_id,u.community],c);

        if(!e)
            fail('Exchange not found',404);

        if(u.id===e.borrower || u.id===e.provider)
            fail(
                'Administrators cannot adjudicate their own exchanges',
                403
            );

        const [d]=await q(`
            SELECT *
            FROM exchange_disputes
            WHERE id=$1
            AND exchange_id=$2
            FOR UPDATE
        `,[id,e.id],c);

        if(!d)
            fail('Dispute not found',404);

        if(action==='REVIEW' && d.status!=='OPEN')
            fail('Only open disputes can enter review',409);

        if(action!=='REVIEW' &&
           d.status!=='UNDER_REVIEW')
            fail(
                'Dispute must be under review before a final decision',
                409
            );

        if(action==='REVIEW'){
            await q(`
                UPDATE exchange_disputes
                SET status='UNDER_REVIEW',
                    updated_at=now()
                WHERE id=$1
            `,[id],c);
        }else{
            await q(`
                UPDATE exchange_disputes
                SET status=$2,
                    resolution=$3,
                    resolved_by=$4,
                    resolved_at=now(),
                    updated_at=now()
                WHERE id=$1
            `,[id,next,resolution,u.id],c);
        }

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,details
            )
            VALUES($1,$2,$3,$4,$5::jsonb)
        `,[
            randomUUID(),
            e.id,
            u.id,
            'DISPUTE_'+next,
            JSON.stringify({
                dispute_id:id,
                previous_dispute_status:d.status,
                new_dispute_status:next,
                resolution
            })
        ],c);

        const message=
            'Dispute '+next.toLowerCase()
                .replace('_',' ')+
            ' for '+e.item;

        await notify(c,e.borrower,message);
        await notify(c,e.provider,message);
    });

    await refreshAdmins(u.community);

    return {
        ok:true,
        id,
        status:next
    };
}


async function buildExchangeTimeline(
    h:string,
    id:string,
    admin:boolean,
    pageValue:any,
    limitValue:any
){
    const u=admin
        ?await disputeAdmin(h)
        :await user(h);

    const page=Number(pageValue ?? 1);
    const limit=Number(limitValue ?? 50);

    if(!Number.isInteger(page) ||
       page<1 || page>100000 ||
       !Number.isInteger(limit) ||
       limit<1 || limit>100){
        fail('Invalid timeline pagination',400);
    }

    const offset=(page-1)*limit;

    const [e]=await q(`
        SELECT
            e.id,e.status,e.intent,
            e.borrower,e.provider,
            e.created_at,e.handover_at,
            e.returned_at,e.completed_at,
            e.cancelled_at,e.due_at,
            e.original_due_at,
            r.item,
            borrower.name AS borrower_name,
            provider.name AS provider_name
        FROM exchanges e
        JOIN requests r
            ON r.id=e.request_id
        JOIN "User" borrower
            ON borrower.id=e.borrower
        JOIN "User" provider
            ON provider.id=e.provider
        WHERE e.id=$1
        AND r.community=$2
        AND (
            $4::boolean
            OR e.borrower=$3
            OR e.provider=$3
        )
    `,[id,u.community,u.id,admin]);

    if(!e)
        fail('Exchange not found',404);

    const timelineSQL=`
        WITH target AS (
            SELECT *
            FROM exchanges
            WHERE id=$1
        ),
        timeline AS (

            -- Persisted activity events

            SELECT
                ev.id,
                ev.event_type,
                ev.actor_id,
                COALESCE(a.name,'System') AS actor_name,
                ev.previous_status,
                ev.new_status,
                ev.details,
                ev.created_at,
                'RECORDED'::text AS source,
                false AS reconstructed,
                10 AS sort_priority
            FROM exchange_events ev
            LEFT JOIN "User" a
                ON a.id=ev.actor_id
            WHERE ev.exchange_id=$1

            UNION ALL

            -- Historical acceptance milestone

            SELECT
                'accepted:'||e.id,
                'EXCHANGE_ACCEPTED',
                NULL::text,
                'Unknown',
                NULL::text,
                'ACCEPTED',
                jsonb_build_object(
                    'basis','exchange.created_at'
                ),
                e.created_at,
                'RECONSTRUCTED',
                true,
                0
            FROM target e
            WHERE NOT EXISTS (
                SELECT 1
                FROM exchange_events ev
                WHERE ev.exchange_id=e.id
                AND ev.event_type='EXCHANGE_ACCEPTED'
            )

            UNION ALL

            -- Historical handover milestone

            SELECT
                'handover:'||e.id,
                'HANDOVER_CONFIRMED',
                NULL::text,
                'Unknown',
                NULL::text,
                CASE
                    WHEN e.intent='BUY'
                    THEN 'COMPLETED'
                    ELSE 'BORROWED'
                END,
                jsonb_build_object(
                    'basis','exchange.handover_at'
                ),
                e.handover_at,
                'RECONSTRUCTED',
                true,
                5
            FROM target e
            WHERE e.handover_at IS NOT NULL
            AND NOT EXISTS (
                SELECT 1
                FROM exchange_events ev
                WHERE ev.exchange_id=e.id
                AND ev.event_type='STATUS_CHANGED'
                AND ev.previous_status='HANDOVER_PENDING'
                AND ev.new_status IN (
                    'BORROWED','COMPLETED'
                )
            )

            UNION ALL

            -- Historical return milestone

            SELECT
                'returned:'||e.id,
                'RESOURCE_RETURNED',
                NULL::text,
                'Unknown',
                NULL::text,
                'RETURNED',
                jsonb_build_object(
                    'basis','exchange.returned_at'
                ),
                e.returned_at,
                'RECONSTRUCTED',
                true,
                5
            FROM target e
            WHERE e.returned_at IS NOT NULL
            AND NOT EXISTS (
                SELECT 1
                FROM exchange_events ev
                WHERE ev.exchange_id=e.id
                AND ev.new_status='RETURNED'
            )

            UNION ALL

            -- Historical completion milestone

            SELECT
                'completed:'||e.id,
                'EXCHANGE_COMPLETED',
                NULL::text,
                'Unknown',
                NULL::text,
                'COMPLETED',
                jsonb_build_object(
                    'basis','exchange.completed_at'
                ),
                e.completed_at,
                'RECONSTRUCTED',
                true,
                20
            FROM target e
            WHERE e.completed_at IS NOT NULL
            AND NOT EXISTS (
                SELECT 1
                FROM exchange_events ev
                WHERE ev.exchange_id=e.id
                AND ev.new_status='COMPLETED'
            )

            UNION ALL

            -- Historical cancellation milestone

            SELECT
                'cancelled:'||e.id,
                'EXCHANGE_CANCELLED',
                NULL::text,
                'Unknown',
                NULL::text,
                'CANCELLED',
                jsonb_build_object(
                    'basis','exchange.cancelled_at',
                    'reason',e.cancellation_reason
                ),
                e.cancelled_at,
                'RECONSTRUCTED',
                true,
                20
            FROM target e
            WHERE e.cancelled_at IS NOT NULL
            AND NOT EXISTS (
                SELECT 1
                FROM exchange_events ev
                WHERE ev.exchange_id=e.id
                AND ev.new_status='CANCELLED'
            )

            UNION ALL

            -- Persisted reminder history

            SELECT
                'reminder:'||m.id,
                'REMINDER_SENT',
                NULL::text,
                'System',
                NULL::text,
                NULL::text,
                jsonb_build_object(
                    'reminder_type',m.reminder_type,
                    'deadline_at',m.deadline_at,
                    'escalation_level',m.escalation_level,
                    'recipient',m.recipient
                ),
                m.created_at,
                'REMINDER',
                false,
                30
            FROM exchange_reminders m
            WHERE m.exchange_id=$1
            AND (
                $3::boolean
                OR m.recipient=$2
            )

            UNION ALL

            -- Reliability outcome

            SELECT
                'reliability:'||rel.id,
                'RELIABILITY_UPDATED',
                NULL::text,
                'System',
                NULL::text,
                NULL::text,
                jsonb_build_object(
                    'member',rel.member,
                    'points',rel.points,
                    'reason',rel.reason,
                    'basis','exchange.completed_at'
                ),
                e.completed_at,
                'RELIABILITY',
                true,
                40
            FROM reliability rel
            JOIN target e
                ON e.id=rel.exchange_id
            WHERE e.completed_at IS NOT NULL
        )
    `;

    const rows=await q(
        timelineSQL+`
            SELECT
                id,event_type,
                actor_id,actor_name,
                previous_status,new_status,
                details,created_at,
                source,reconstructed,
                count(*) OVER()::integer
                    AS total_count
            FROM timeline
            ORDER BY
                created_at ASC,
                sort_priority ASC,
                id ASC
            LIMIT $4 OFFSET $5
        `,
        [id,u.id,admin,limit,offset]
    );

    let total=rows.length
        ?Number(rows[0].total_count)
        :0;

    if(!rows.length && offset>0){
        const [count]=await q(
            timelineSQL+`
                SELECT count(*)::integer AS total
                FROM timeline
            `,
            [id,u.id,admin]
        );

        total=Number(count.total);
    }

    const events=rows.map((row:any)=>{
        const {total_count,...event}=row;
        return event;
    });

    const [extensionSummary]=await q(`
        SELECT
            count(*)::integer AS total,
            count(*) FILTER (
                WHERE status='PENDING'
            )::integer AS pending,
            count(*) FILTER (
                WHERE status='APPROVED'
            )::integer AS approved
        FROM exchange_extensions
        WHERE exchange_id=$1
    `,[id]);

    const [disputeSummary]=await q(`
        SELECT
            count(*)::integer AS total,
            count(*) FILTER (
                WHERE status IN (
                    'OPEN','UNDER_REVIEW'
                )
            )::integer AS active
        FROM exchange_disputes
        WHERE exchange_id=$1
    `,[id]);

    const reliability=await q(`
        SELECT member,points,reason
        FROM reliability
        WHERE exchange_id=$1
    `,[id]);

    return {
        exchange:e,
        summary:{
            extensions:extensionSummary,
            disputes:disputeSummary,
            reliability
        },
        pagination:{
            page,
            limit,
            total,
            total_pages:Math.ceil(total/limit),
            has_more:offset+events.length<total
        },
        events
    };
}

const EMBEDDING_MODEL = 'nomic-embed-text';

async function generateEmbedding(
    text: string,
    kind: 'query' | 'document'
): Promise<string | null> {
    try {
        const prefix = kind === 'query'
            ? 'search_query: '
            : 'search_document: ';

        const response = await fetch(
            process.env.AI_URL + '/embed',
            {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    texts: [prefix + text.slice(0, 900)]
                }),
                signal: AbortSignal.timeout(50000)
            }
        );

        if (!response.ok) return null;

        const data: any = await response.json();
        const vector = data.embeddings?.[0];

        if (
            data.model !== EMBEDDING_MODEL ||
            !Array.isArray(vector) ||
            vector.length !== 768 ||
            !vector.every(
                (v: unknown) =>
                    typeof v === 'number' &&
                    Number.isFinite(v)
            )
        ) return null;

        return JSON.stringify(vector);

    } catch {
        return null;
    }
}

async function saveEmbedding(
    table: 'requests' | 'listings',
    id: string,
    text: string,
    revision?: number
) {
    if (table === 'listings' &&
        (!Number.isInteger(revision) || revision! < 1))
        return null;

    const vector = await generateEmbedding(
        text,
        table === 'requests' ? 'query' : 'document'
    );

    if (!vector) return null;

    const args = table === 'listings'
        ? [id, vector, EMBEDDING_MODEL, revision]
        : [id, vector, EMBEDDING_MODEL];

    const rows = await q(
        `UPDATE ${table}
         SET embedding=$2::vector,
             embedding_model=$3
         WHERE id=$1
           AND status='OPEN'
           ${table === 'listings' ? 'AND revision=$4' : ''}
         RETURNING id`,
        args
    );

    return rows.length ? vector : null;
}

function normalizedWords(text: string) {
    return new Set(
        text.toLowerCase()
            .replace(/usb[ -]?c|type[ -]?c/g, 'usbc')
            .replace(/charging/g, 'charger')
            .match(/[a-z0-9]+/g) || []
    );
}

@Controller()
class Api {
@Get('health') async health(){await q('SELECT 1');await redis.ping();return {status:'ok'}}
@Post('register') async register(@Body() b:any){
    const email=str(b.email,254).toLowerCase(),name=str(b.name,80),password=str(b.password,128);
    if(!/^\S+@\S+\.\S+$/.test(email)||password.length<10)
        fail('Valid email and password of at least 10 characters required');
    const salt=randomBytes(16).toString('hex');
    const hash=salt+':'+scryptSync(password,salt,64).toString('hex');
    const id=randomUUID();
    const rows=await q('INSERT INTO "User"(id,email,name,password,"communityId") VALUES($1,$2,$3,$4,$5) ON CONFLICT(email) DO NOTHING RETURNING id',[id,email,name,hash,ONBOARDING]);
    if(!rows.length)fail('Email already registered',409);
    return {token:token(id,ONBOARDING)};
}
@Post('login') async login(@Body() b:any){
    const [u]=await q('SELECT * FROM "User" WHERE email=$1',[str(b.email,254).toLowerCase()]);
    if(!u)fail('Invalid credentials',401);
    const [salt,hash]=u.password.split(':');
    if(!timingSafeEqual(Buffer.from(hash,'hex'),scryptSync(str(b.password,128),salt,64)))fail('Invalid credentials',401);
    const chosen=await membership(db,u.id,u.communityId)?u.communityId:(await memberships(db,u.id))[0]?.id||ONBOARDING;
    return {token:token(u.id,chosen)};
}
@Get('me') async me(@Headers('authorization') h:string){
    const u=await user(h,true);
    const [r]=await q('SELECT COALESCE(sum(rel.points),0)::int AS points,count(*)::int AS events FROM reliability rel JOIN exchanges e ON e.id=rel.exchange_id JOIN requests req ON req.id=e.request_id WHERE rel.member=$1 AND req.community=$2',[u.id,u.community]);
    return {...u,reliability:r};
}
@Get('communities/mine') async myCommunities(@Headers('authorization') h:string){
    const u=await user(h,true);
    return memberships(db,u.id);
}
@Post('communities/create') async newCommunity(@Headers('authorization') h:string,@Body() b:any){
    const u=await user(h,true);
    const community=await tx(c=>createCommunity(c,u.id,b?.name));
    return {community,token:token(u.id,community)};
}
@Post('communities/join') async redeemInvite(@Headers('authorization') h:string,@Body() b:any){
    const u=await user(h,true);
    const community=await tx(c=>joinCommunity(c,u.id,b?.code));
    await refreshCommunity(community);
    return {community,token:token(u.id,community)};
}
@Post('communities/switch') async switchCommunity(@Headers('authorization') h:string,@Body() b:any){
    const u=await user(h,true);
    const community=str(b?.community,200);
    if(!await membership(db,u.id,community))fail('Community access denied',403);
    await q('UPDATE "User" SET "communityId"=$1 WHERE id=$2',[community,u.id]);
    return {community,token:token(u.id,community)};
}
@Get('communities/members') async communityMembers(@Headers('authorization') h:string){
    const u=await user(h);
    return q('SELECT u.id,u.name,CASE WHEN m.role=\'ADMIN\' AND u.role<>\'ADMIN\' THEN \'MEMBER\' ELSE m.role END AS role,m.joined_at FROM community_memberships m JOIN "User" u ON u.id=m.member_id WHERE m.community_id=$1 ORDER BY m.joined_at LIMIT 200',[u.community]);
}
@Get('communities/invites') async communityInvites(@Headers('authorization') h:string){
    const u=await user(h);
    return listInvites(db,u.id,u.community);
}
@Post('communities/invites') async generateCommunityInvite(@Headers('authorization') h:string,@Body() b:any){
    const u=await user(h);
    return tx(c=>createInvite(c,u.id,u.community,b?.days));
}
@Post('communities/invites/:id/revoke') async revokeCommunityInvite(@Headers('authorization') h:string,@Param('id') id:string){
    const u=await user(h);
    return tx(c=>revokeInvite(c,u.id,u.community,id));
}
@Post('parse') async parse(@Headers('authorization') h:string,@Body() b:any){await user(h);const description=str(b.description);try{const r=await fetch(process.env.AI_URL+'/parse',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({description}),signal:AbortSignal.timeout(12000)});if(r.ok){const x:any=await r.json();return {item:str(x.item,100),intent:x.intent==='BUY'?'BUY':'BORROW',hours:num(x.hours,1,720),budget:x.budget===null?null:num(x.budget),source:x.source}}}catch{}return {item:description.slice(0,100),intent:/buy|purchase|under ₹/i.test(description)?'BUY':'BORROW',hours:2,budget:null,source:'manual fallback'}}
@Get('requests') async requests(@Headers('authorization') h:string){const u=await user(h);return q('SELECT r.id,r.community,r.owner,r.description,r.item,r.intent,r.budget,r.hours,r.status,r.created_at,u.name AS owner_name FROM requests r JOIN "User" u ON u.id=r.owner WHERE community=$1 AND r.origin=\'COMMUNITY\' ORDER BY created_at DESC LIMIT 100',[u.community])}
@Post('requests') async create(@Headers('authorization') h:string,@Body() b:any){const u=await user(h);if(!['BORROW','BUY'].includes(b.intent))fail('Invalid intent');const id=randomUUID();await q('INSERT INTO requests(id,community,owner,description,item,intent,budget,hours) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,u.community,u.id,str(b.description),str(b.item,100),b.intent,b.budget==null?null:num(b.budget),num(b.hours,1,720)]);await refreshCommunity(u.community);return {id}}
@Get('requests/:id/offers') async offers(@Headers('authorization') h:string,@Param('id') id:string){const u=await user(h);return q('SELECT o.*,p.name AS provider_name FROM offers o JOIN requests r ON r.id=o.request_id JOIN "User" p ON p.id=o.provider WHERE r.id=$1 AND r.community=$2 AND r.origin=\'COMMUNITY\' AND (r.owner=$3 OR o.provider=$3)',[id,u.community,u.id])}
@Post('requests/:id/offers') async offer(@Headers('authorization') h:string,@Param('id') id:string,@Body() b:any){const u=await user(h);await tx(async c=>{const [r]=await q('SELECT * FROM requests WHERE id=$1 AND community=$2 AND origin=\'COMMUNITY\' FOR UPDATE',[id,u.community],c);if(!r||r.owner===u.id||r.status!=='OPEN')fail('Request unavailable',409);const rows=await q('INSERT INTO offers(id,request_id,provider,note,price) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id',[randomUUID(),id,u.id,str(b.note),num(b.price)],c);if(!rows.length)fail('Already offered',409);await notify(c,r.owner,'New offer for '+r.item)});await refreshMembers(u.id);return {ok:true}}
@Post('offers/:id/accept') async accept(@Headers('authorization') h:string,@Param('id') id:string){const u=await user(h);const eid=randomUUID();await tx(async c=>{const [r]=await q('SELECT r.*,o.provider,o.price,o.status AS offer_status FROM requests r JOIN offers o ON o.request_id=r.id WHERE o.id=$1 AND r.owner=$2 AND r.community=$3 AND r.origin=\'COMMUNITY\' FOR UPDATE OF r',[id,u.id,u.community],c);if(!r||r.status!=='OPEN'||r.offer_status!=='OPEN')fail('Offer unavailable',409);
const reserved=await q(`
    SELECT id FROM availability_reservations
    WHERE request_id=$1
    AND status IN ('PENDING','CONFIRMED','ACTIVE')
`,[r.id],c);
if(reserved.length)
    fail('Resolve existing reservation first',409);
await q('INSERT INTO exchanges(id,request_id,borrower,provider,intent,price,hours) VALUES($1,$2,$3,$4,$5,$6,$7)',[eid,r.id,u.id,r.provider,r.intent,r.price,r.hours],c);

await q(`
    INSERT INTO exchange_events(
        id,exchange_id,actor_id,
        event_type,new_status,details
    )
    VALUES(
        $1,$2,$3,
        'EXCHANGE_ACCEPTED',
        'ACCEPTED',$4::jsonb
    )
`,[
    randomUUID(),eid,u.id,
    JSON.stringify({
        source:'OFFER',
        offer_id:id
    })
],c);

await q("UPDATE requests SET status='MATCHED' WHERE id=$1",[r.id],c);await q("UPDATE offers SET status=CASE WHEN id=$1 THEN 'ACCEPTED' ELSE 'REJECTED' END WHERE request_id=$2",[id,r.id],c);await notify(c,r.provider,'Your offer was accepted')});await refreshCommunity(u.community);return {id:eid}}
@Get('exchanges') async exchanges(@Headers('authorization') h:string){const u=await user(h);return q('SELECT e.*,r.item FROM exchanges e JOIN requests r ON r.id=e.request_id WHERE (borrower=$1 OR provider=$1) AND r.community=$2 ORDER BY e.created_at DESC',[u.id,u.community])}
@Post('exchanges/:id/advance') async advance(@Headers('authorization') h:string,@Param('id') id:string){const u=await user(h);
let publicChanged=false;
let adminChanged=false;
await tx(async c=>{const [e]=await q('SELECT e.* FROM exchanges e JOIN requests r ON r.id=e.request_id WHERE e.id=$1 AND r.community=$2 AND (borrower=$3 OR provider=$3) FOR UPDATE OF e',[id,u.community,u.id],c);if(!e)fail('Not found',404);let next='';if(e.status==='ACCEPTED'&&u.id===e.provider)next='HANDOVER_PENDING';if(e.status==='HANDOVER_PENDING'&&u.id===e.borrower)next=e.intent==='BUY'?'COMPLETED':'BORROWED';if(['BORROWED','DUE_SOON','OVERDUE'].includes(e.status)&&u.id===e.borrower)next='RETURNED';if(e.status==='RETURNED'&&u.id===e.provider)next='COMPLETED';if(!next)fail('Invalid transition or actor',409);

if(e.status==='ACCEPTED'){
    const [deadline]=await q(`
        SELECT clock_timestamp() >=
            COALESCE(
                preparation_due_at,
                created_at+interval '60 minutes'
            ) AS expired
        FROM exchanges
        WHERE id=$1
    `,[id],c);

    if(deadline.expired)
        fail('Handover deadline exceeded',409);
}

publicChanged=next==='COMPLETED';

if(
    e.marketplace_listing_id &&
    next==='COMPLETED'
){
    adminChanged=true;
}

if(next==='RETURNED'){
    const [activeAdminDispute]=await q(`
        SELECT id
        FROM exchange_disputes
        WHERE exchange_id=$1
        AND status IN ('OPEN','UNDER_REVIEW')
    `,[id],c);

    if(activeAdminDispute)
        adminChanged=true;
}



if(
    e.marketplace_listing_id &&
    next==='HANDOVER_PENDING'
){
    const [inventory]=await q(`
        SELECT id
        FROM listings
        WHERE id=$1
        AND owner=$2
        AND community=$3
        AND kind='SALE'
        AND status='RESERVED'
        FOR UPDATE
    `,[
        e.marketplace_listing_id,
        e.provider,
        u.community
    ],c);

    if(!inventory)
        fail('Reserved marketplace inventory not found',409);
}

if(next==='BORROWED'){
    const [activeDispute]=await q(`
        SELECT id
        FROM exchange_disputes
        WHERE exchange_id=$1
        AND status IN ('OPEN','UNDER_REVIEW')
    `,[id],c);

    if(activeDispute)
        fail(
            'Resolve the active dispute before confirming handover',
            409
        );

    const [reservation]=await q(`
        SELECT a.id,l.expires_at
        FROM availability_reservations a
        JOIN listings l ON l.id=a.listing_id
        WHERE a.request_id=$1
        AND a.status='CONFIRMED'
        FOR UPDATE OF l,a
    `,[e.request_id],c);

    if(reservation){
        const until=new Date(
            Date.now()+e.hours*3600000
        );

        if(new Date(reservation.expires_at)<until)
            fail('Provider must extend availability before handover',409);

        await q(`
            UPDATE availability_reservations
            SET status='ACTIVE',
                reserved_from=now(),
                reserved_until=$2,
                updated_at=now()
            WHERE id=$1
        `,[reservation.id,until],c);
    }
}

if(next==='COMPLETED'){
    const [activeDispute]=await q(`
        SELECT id
        FROM exchange_disputes
        WHERE exchange_id=$1
        AND status IN ('OPEN','UNDER_REVIEW')
    `,[id],c);

    if(activeDispute)
        fail(
            'Resolve the active dispute before completing this exchange',
            409
        );

    await q(`
        UPDATE availability_reservations
        SET status='COMPLETED',updated_at=now()
        WHERE request_id=$1 AND status='ACTIVE'
    `,[e.request_id],c);
}


const [transitioned]=await q(`
    UPDATE exchanges
    SET status=$2,
        updated_at=statement_timestamp(),
        handover_prepared_at=CASE
            WHEN marketplace_listing_id IS NOT NULL
            AND $2='HANDOVER_PENDING'
            THEN statement_timestamp()
            ELSE handover_prepared_at
        END,
        receipt_due_at=CASE
            WHEN marketplace_listing_id IS NOT NULL
            AND $2='HANDOVER_PENDING'
            THEN statement_timestamp()+interval '24 hours'
            ELSE receipt_due_at
        END,
        due_at=CASE
            WHEN $2='BORROWED'
            THEN statement_timestamp()+hours*interval '1 hour'
            ELSE due_at
        END,
        original_due_at=CASE
            WHEN $2='BORROWED'
            THEN COALESCE(
                original_due_at,
                statement_timestamp()+hours*interval '1 hour'
            )
            ELSE original_due_at
        END,
        handover_at=CASE
            WHEN $2='BORROWED'
            OR ($2='COMPLETED' AND intent='BUY')
            THEN COALESCE(handover_at,statement_timestamp())
            ELSE handover_at
        END,
        returned_at=CASE
            WHEN $2='RETURNED'
            THEN statement_timestamp()
            ELSE returned_at
        END,
        completed_at=CASE
            WHEN $2='COMPLETED'
            THEN statement_timestamp()
            ELSE completed_at
        END,
        overdue_minutes=CASE
            WHEN $2='BORROWED' THEN 0
            WHEN $2='RETURNED' AND due_at IS NOT NULL
            THEN GREATEST(
                0,
                FLOOR(
                    EXTRACT(EPOCH FROM (statement_timestamp()-due_at))/60
                )::integer
            )
            ELSE overdue_minutes
        END,
        overdue_since=CASE
            WHEN $2='BORROWED' THEN NULL
            WHEN $2='RETURNED'
            THEN CASE
                WHEN due_at<statement_timestamp() THEN due_at
                ELSE NULL
            END
            ELSE overdue_since
        END,
        escalation_level=CASE
            WHEN $2='BORROWED' THEN 0
            WHEN $2='RETURNED' THEN CASE
                WHEN due_at<=statement_timestamp()-interval '48 hours' THEN 4
                WHEN due_at<=statement_timestamp()-interval '24 hours' THEN 3
                WHEN due_at<=statement_timestamp()-interval '6 hours' THEN 2
                WHEN due_at<=statement_timestamp()-interval '1 hour' THEN 1
                ELSE 0
            END
            ELSE escalation_level
        END
    WHERE id=$1
    AND (
        status<>'ACCEPTED'
        OR COALESCE(
            preparation_due_at,
            created_at+interval '60 minutes'
        )>clock_timestamp()
    )
    RETURNING
        id,
        updated_at::text AS updated_at
`,[id,next],c).catch((error:any)=>{
    if(
        error?.code==='23514' &&
        error?.message==='Marketplace preparation deadline exceeded'
    ){
        fail('Handover deadline exceeded',409);
    }

    throw error;
});

if(!transitioned)
    fail('Handover deadline exceeded',409);

await q(`
    INSERT INTO exchange_events(
        id,exchange_id,actor_id,
        event_type,previous_status,new_status,
        created_at
    )
    VALUES($1,$2,$3,'STATUS_CHANGED',$4,$5,$6)
`,[
    randomUUID(),id,u.id,e.status,next,
    transitioned.updated_at
],c);

if(['RETURNED','COMPLETED'].includes(next)){
    const cancelled=await q(`
        UPDATE exchange_extensions
        SET status='CANCELLED',
            updated_at=now()
        WHERE exchange_id=$1
        AND status='PENDING'
        RETURNING id
    `,[id],c);

    for(const x of cancelled){
        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,details
            )
            VALUES(
                $1,$2,$3,
                'EXTENSION_CANCELLED',$4::jsonb
            )
        `,[
            randomUUID(),id,u.id,
            JSON.stringify({
                extension_id:x.id,
                reason:'Resource returned'
            })
        ],c);
    }
}
if(next==='COMPLETED'){await q("UPDATE requests SET status='COMPLETED' WHERE id=$1",[e.request_id],c);if(e.intent==='BORROW'){const late=new Date(e.returned_at)>new Date(e.due_at);await q('INSERT INTO reliability VALUES($1,$2,$3,$4,$5)',[randomUUID(),id,e.borrower,late?-2:5,late?'Late return':'On-time return'],c)}}await notify(c,u.id===e.borrower?e.provider:e.borrower,'Exchange updated: '+next)});
await refreshMembers(u.id);
if(publicChanged)
    await refreshCommunity(u.community);

if(adminChanged)
    await refreshAdmins(u.community);

return {ok:true}}



@Post('exchanges/:id/cancel')
async cancelExchange(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u=await user(h);
    const reason=str(b.reason,500);

    await tx(async c=>{
        const [e]=await q(`
            SELECT e.*
            FROM exchanges e
            JOIN requests r ON r.id=e.request_id
            WHERE e.id=$1
            AND r.community=$2
            AND (e.borrower=$3 OR e.provider=$3)
            FOR UPDATE OF e
        `,[id,u.community,u.id],c);

        if(!e)
            fail('Exchange not found',404);

        if(e.status!=='ACCEPTED')
            fail('Cancellation is only allowed before handover starts',409);

        await q(`
            UPDATE exchanges
            SET status='CANCELLED',
                cancelled_at=statement_timestamp(),
                cancellation_reason=$2,
                updated_at=statement_timestamp()
            WHERE id=$1
        `,[id,reason],c);

        await q(`
            UPDATE availability_reservations
            SET status='CANCELLED',
                updated_at=now()
            WHERE request_id=$1
            AND status IN ('PENDING','CONFIRMED')
        `,[e.request_id],c);

        await q(`
            UPDATE requests
            SET status='CANCELLED'
            WHERE id=$1
        `,[e.request_id],c);

        await q(`
            UPDATE exchange_extensions
            SET status='CANCELLED',
                updated_at=now()
            WHERE exchange_id=$1
            AND status='PENDING'
        `,[id],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,previous_status,
                new_status,details,created_at
            )
            VALUES(
                $1,$2,$3,
                'EXCHANGE_CANCELLED',
                $4,'CANCELLED',$5::jsonb,
                (SELECT cancelled_at FROM exchanges WHERE id=$2)
            )
        `,[
            randomUUID(),id,u.id,e.status,
            JSON.stringify({reason})
        ],c);

        await notify(
            c,
            u.id===e.borrower?e.provider:e.borrower,
            'Exchange cancelled: '+reason
        );
    });

    await refreshCommunity(u.community);

    return {
        ok:true,
        status:'CANCELLED'
    };
}



@Post('exchanges/:id/disputes')
async raiseDispute(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
){
    const u=await user(h);

    const category=str(b.category,40);
    const description=str(b.description,2000);

    const categories=[
        'DAMAGED_ITEM',
        'NOT_RETURNED',
        'HANDOVER_ISSUE',
        'PAYMENT_ISSUE',
        'ITEM_MISMATCH',
        'OTHER'
    ];

    if(!categories.includes(category))
        fail('Invalid dispute category',400);

    if(description.length<10)
        fail('Describe the issue in at least 10 characters',400);

    const disputeId=randomUUID();

    await tx(async c=>{
        const [e]=await q(`
            SELECT e.*,r.item
            FROM exchanges e
            JOIN requests r ON r.id=e.request_id
            WHERE e.id=$1
            AND r.community=$2
            AND (
                e.borrower=$3 OR e.provider=$3
            )
            FOR UPDATE OF e
        `,[id,u.community,u.id],c);

        if(!e)
            fail('Exchange not found',404);

        const allowed=[
            'HANDOVER_PENDING',
            'BORROWED',
            'DUE_SOON',
            'OVERDUE',
            'RETURNED',
            'COMPLETED'
        ];

        if(!allowed.includes(e.status))
            fail(
                'Dispute not allowed for this exchange status',
                409
            );

        if(e.status==='COMPLETED'){
            if(!e.completed_at ||
               Date.now()-
               new Date(e.completed_at).getTime()
               >7*24*3600000){
                fail('Dispute reporting window expired',409);
            }
        }

        if(category==='NOT_RETURNED'){
            if(e.intent!=='BORROW' ||
               u.id!==e.provider ||
               !['BORROWED','DUE_SOON','OVERDUE']
                   .includes(e.status) ||
               !e.due_at ||
               new Date(e.due_at).getTime()>Date.now()){
                fail(
                    'Non-return disputes require an overdue borrowing and its provider',
                    409
                );
            }
        }

        const marketplaceDamageReport=
            Boolean(e.marketplace_listing_id) &&
            e.status==='HANDOVER_PENDING' &&
            u.id===e.borrower;

        if(category==='DAMAGED_ITEM' &&
           !marketplaceDamageReport &&
           ![
               'BORROWED','DUE_SOON',
               'OVERDUE','RETURNED','COMPLETED'
           ].includes(e.status)){
            fail(
                'Damage dispute requires a received resource',
                409
            );
        }

        const [active]=await q(`
            SELECT id
            FROM exchange_disputes
            WHERE exchange_id=$1
            AND status IN (
                'OPEN','UNDER_REVIEW'
            )
        `,[id],c);

        if(active)
            fail('An active dispute already exists',409);

        await q(`
            INSERT INTO exchange_disputes(
                id,exchange_id,raised_by,
                category,description,status
            )
            VALUES(
                $1,$2,$3,$4,$5,'OPEN'
            )
        `,[
            disputeId,id,u.id,
            category,description
        ],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,details
            )
            VALUES(
                $1,$2,$3,
                'DISPUTE_OPENED',$4::jsonb
            )
        `,[
            randomUUID(),id,u.id,
            JSON.stringify({
                dispute_id:disputeId,
                category,
                dispute_status:'OPEN',
                transaction_type:
                    e.marketplace_listing_id
                    ? 'MARKETPLACE'
                    : 'COMMUNITY',
                exchange_status:e.status,
                receipt_overdue:
                    Boolean(e.receipt_overdue_at)
            })
        ],c);

        await notify(
            c,u.id,
            'Dispute submitted for '+e.item
        );

        await notify(
            c,
            u.id===e.borrower
                ?e.provider
                :e.borrower,
            'A dispute has been opened for '+e.item
        );
    });

    await refreshAdmins(u.community);

    return {
        id:disputeId,
        exchange_id:id,
        category,
        status:'OPEN'
    };
}


@Get('exchanges/:id/disputes')
async exchangeDisputes(
    @Headers('authorization') h:string,
    @Param('id') id:string
){
    const u=await user(h);

    const [e]=await q(`
        SELECT e.id
        FROM exchanges e
        JOIN requests r ON r.id=e.request_id
        WHERE e.id=$1
        AND r.community=$2
        AND (
            e.borrower=$3 OR e.provider=$3
        )
    `,[id,u.community,u.id]);

    if(!e)
        fail('Exchange not found',404);

    return q(`
        SELECT
            d.*,
            raised.name AS raised_by_name,
            resolver.name AS resolved_by_name
        FROM exchange_disputes d
        JOIN "User" raised
            ON raised.id=d.raised_by
        LEFT JOIN "User" resolver
            ON resolver.id=d.resolved_by
        WHERE d.exchange_id=$1
        ORDER BY d.created_at DESC,d.id DESC
    `,[id]);
}


@Get('disputes/mine')
async myDisputes(
    @Headers('authorization') h:string
){
    const u=await user(h);

    return q(`
        SELECT
            d.*,
            r.item,
            e.intent,
            e.status AS exchange_status,
            e.borrower,
            e.provider,
            raised.name AS raised_by_name,
            resolver.name AS resolved_by_name
        FROM exchange_disputes d
        JOIN exchanges e
            ON e.id=d.exchange_id
        JOIN requests r
            ON r.id=e.request_id
        JOIN "User" raised
            ON raised.id=d.raised_by
        LEFT JOIN "User" resolver
            ON resolver.id=d.resolved_by
        WHERE r.community=$1
        AND (
            e.borrower=$2 OR e.provider=$2
        )
        ORDER BY d.created_at DESC,d.id DESC
        LIMIT 100
    `,[u.community,u.id]);
}


@Get('admin/data-reset/preview')
async adminDataResetPreview(@Headers('authorization') h:string){
    const member=await disputeAdmin(h);
    requireResetOwner(member);
    return tx(c=>previewReset(c,member));
}

@Post('admin/data-reset')
async adminDataReset(@Headers('authorization') h:string,@Body() body:unknown){
    const member=await disputeAdmin(h);
    requireResetOwner(member);
    let result:Awaited<ReturnType<typeof resetAllData>>;
    try{
        result=await tx(c=>resetAllData(c,member,body));
    }catch(error){
        if(['55P03','40P01','57014','40001'].includes((error as any)?.code))
            return fail('The database is busy. No data was reset. Load a new preview and try again.',409);
        throw error;
    }
    // Notify every community only after the reset commits; deleted members
    // are no longer authorized by user() or socket membership checks.
    await Promise.all(result.communities.map(refreshCommunity));
    return {id:result.id,counts:result.counts,backup_sha256:result.backup_sha256};
}

@Get('admin/marketplace/overdue-receipts')
async adminOverdueMarketplaceReceipts(
    @Headers('authorization') h:string
){
    const u=await disputeAdmin(h);

    return q(`
        SELECT
            e.id AS exchange_id,
            e.marketplace_listing_id,
            r.item,
            e.status,
            e.price,
            e.borrower AS buyer_id,
            e.provider AS seller_id,
            buyer.name AS buyer_name,
            seller.name AS seller_name,
            e.handover_prepared_at,
            e.receipt_due_at,
            e.receipt_overdue_at,
            l.status AS inventory_status,
            GREATEST(
                0,
                FLOOR(
                    EXTRACT(
                        EPOCH FROM (
                            clock_timestamp()-e.receipt_due_at
                        )
                    )/60
                )
            )::integer AS receipt_overdue_minutes,
            d.id AS active_dispute_id,
            d.status AS active_dispute_status
        FROM exchanges e
        JOIN requests r
            ON r.id=e.request_id
        JOIN listings l
            ON l.id=e.marketplace_listing_id
        JOIN "User" buyer
            ON buyer.id=e.borrower
        JOIN "User" seller
            ON seller.id=e.provider
        LEFT JOIN exchange_disputes d
            ON d.exchange_id=e.id
            AND d.status IN ('OPEN','UNDER_REVIEW')
        WHERE r.community=$1
        AND e.marketplace_listing_id IS NOT NULL
        AND e.status='HANDOVER_PENDING'
        AND e.receipt_due_at<=clock_timestamp()
        ORDER BY e.receipt_due_at,e.id
        LIMIT 200
    `,[u.community]);
}

@Get('admin/disputes')
async adminDisputes(
    @Headers('authorization') h:string
){
    const u=await disputeAdmin(h);

    return q(`
        SELECT
            d.*,
            r.item,
            e.intent,
            e.status AS exchange_status,
            e.marketplace_listing_id,
            CASE
                WHEN e.marketplace_listing_id IS NOT NULL
                THEN 'MARKETPLACE'
                ELSE 'COMMUNITY'
            END AS transaction_type,
            e.preparation_due_at,
            e.handover_prepared_at,
            e.receipt_due_at,
            e.receipt_overdue_at,
            (
                e.status='HANDOVER_PENDING'
                AND COALESCE(
                    e.receipt_due_at<=clock_timestamp(),
                    false
                )
            ) AS receipt_deadline_passed,
            e.due_at,
            e.overdue_minutes,
            e.escalation_level,
            e.borrower,
            e.provider,
            borrower.name AS borrower_name,
            provider.name AS provider_name,
            raised.name AS raised_by_name,
            resolver.name AS resolved_by_name
        FROM exchange_disputes d
        JOIN exchanges e
            ON e.id=d.exchange_id
        JOIN requests r
            ON r.id=e.request_id
        JOIN "User" borrower
            ON borrower.id=e.borrower
        JOIN "User" provider
            ON provider.id=e.provider
        JOIN "User" raised
            ON raised.id=d.raised_by
        LEFT JOIN "User" resolver
            ON resolver.id=d.resolved_by
        WHERE r.community=$1
        ORDER BY
            CASE d.status
                WHEN 'OPEN' THEN 0
                WHEN 'UNDER_REVIEW' THEN 1
                ELSE 2
            END,
            d.created_at DESC,
            d.id DESC
        LIMIT 200
    `,[u.community]);
}


@Post('disputes/:id/review')
async reviewDispute(
    @Headers('authorization') h:string,
    @Param('id') id:string
){
    return changeDisputeStatus(
        h,id,'REVIEW',{}
    );
}


@Post('disputes/:id/resolve')
async resolveDispute(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
){
    return changeDisputeStatus(
        h,id,'RESOLVE',b
    );
}


@Post('disputes/:id/dismiss')
async dismissDispute(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
){
    return changeDisputeStatus(
        h,id,'DISMISS',b
    );
}


@Post('disputes/:id/recover')
async recoverDisputedExchange(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
){
    const u=await disputeAdmin(h);

    if(b.action!=='CANCEL_FAILED_HANDOVER')
        fail('Invalid recovery action',400);

    if(b.confirm_no_transfer!==true)
        fail(
            'Confirm that no resource was transferred',
            400
        );

    const resolution=str(b.resolution,2000);

    if(resolution.length<10)
        fail(
            'Recovery explanation must contain at least 10 characters',
            400
        );

    await tx(async c=>{

        const [ref]=await q(`
            SELECT d.exchange_id
            FROM exchange_disputes d
            JOIN exchanges e
                ON e.id=d.exchange_id
            JOIN requests r
                ON r.id=e.request_id
            WHERE d.id=$1
            AND r.community=$2
        `,[id,u.community],c);

        if(!ref)
            fail('Dispute not found',404);

        const [e]=await q(`
            SELECT e.*,r.item
            FROM exchanges e
            JOIN requests r
                ON r.id=e.request_id
            WHERE e.id=$1
            AND r.community=$2
            FOR UPDATE OF e
        `,[ref.exchange_id,u.community],c);

        if(!e)
            fail('Exchange not found',404);

        if(u.id===e.borrower || u.id===e.provider)
            fail(
                'Administrators cannot recover their own exchanges',
                403
            );

        const [d]=await q(`
            SELECT *
            FROM exchange_disputes
            WHERE id=$1
            AND exchange_id=$2
            FOR UPDATE
        `,[id,e.id],c);

        if(!d)
            fail('Dispute not found',404);

        if(d.status!=='UNDER_REVIEW')
            fail(
                'Dispute must be under review',
                409
            );

        if(e.status!=='HANDOVER_PENDING' ||
           e.handover_at!==null)
            fail(
                'Recovery is restricted to unconfirmed handovers',
                409
            );

        if(e.marketplace_listing_id){

            const [inventory]=await q(`
                SELECT id
                FROM listings
                WHERE id=$1
                AND owner=$2
                AND community=$3
                AND kind='SALE'
                AND status='RESERVED'
                FOR UPDATE
            `,[
                e.marketplace_listing_id,
                e.provider,
                u.community
            ],c);

            if(!inventory)
                fail(
                    'Reserved marketplace inventory not found',
                    409
                );
        }

        const [activeReservation]=await q(`
            SELECT id
            FROM availability_reservations
            WHERE request_id=$1
            AND status='ACTIVE'
        `,[e.request_id],c);

        if(activeReservation)
            fail(
                'Resource possession must be resolved before cancellation',
                409
            );

        await q(`
            UPDATE exchanges
            SET status='CANCELLED',
                cancelled_at=statement_timestamp(),
                cancellation_reason=$2,
                updated_at=statement_timestamp()
            WHERE id=$1
        `,[e.id,resolution],c);

        await q(`
            UPDATE availability_reservations
            SET status='CANCELLED',
                updated_at=now()
            WHERE request_id=$1
            AND status IN ('PENDING','CONFIRMED')
        `,[e.request_id],c);

        await q(`
            UPDATE requests
            SET status='CANCELLED'
            WHERE id=$1
        `,[e.request_id],c);

        await q(`
            UPDATE exchange_extensions
            SET status='CANCELLED',
                updated_at=now()
            WHERE exchange_id=$1
            AND status='PENDING'
        `,[e.id],c);

        await q(`
            UPDATE exchange_disputes
            SET status='RESOLVED',
                resolution=$2,
                resolved_by=$3,
                resolved_at=now(),
                updated_at=now()
            WHERE id=$1
        `,[id,resolution,u.id],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,previous_status,
                new_status,details,created_at
            )
            VALUES(
                $1,$2,$3,
                'DISPUTED_HANDOVER_CANCELLED',
                $4,'CANCELLED',$5::jsonb,
                (SELECT cancelled_at FROM exchanges WHERE id=$2)
            )
        `,[
            randomUUID(),
            e.id,
            u.id,
            e.status,
            JSON.stringify({
                dispute_id:id,
                action:'CANCEL_FAILED_HANDOVER',
                confirmed_no_transfer:true,
                transaction_type:
                    e.marketplace_listing_id
                    ? 'MARKETPLACE'
                    : 'COMMUNITY',
                marketplace_listing_id:
                    e.marketplace_listing_id || null,
                receipt_was_overdue:
                    Boolean(e.receipt_overdue_at),
                resolution
            })
        ],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,details
            )
            VALUES(
                $1,$2,$3,
                'DISPUTE_RESOLVED',$4::jsonb
            )
        `,[
            randomUUID(),
            e.id,
            u.id,
            JSON.stringify({
                dispute_id:id,
                previous_dispute_status:d.status,
                new_dispute_status:'RESOLVED',
                resolution
            })
        ],c);

        const message=
            'Administrator resolved the disputed handover for '+
            e.item+
            '. Exchange cancelled.';

        await notify(c,e.borrower,message);
        await notify(c,e.provider,message);
    });

    await refreshCommunity(u.community);await refreshAdmins(u.community);

    return {
        ok:true,
        dispute_id:id,
        dispute_status:'RESOLVED',
        exchange_status:'CANCELLED'
    };
}


@Get('exchanges/:id/timeline')
async exchangeTimeline(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Query('page') page:string,
    @Query('limit') limit:string
){
    return buildExchangeTimeline(
        h,id,false,page,limit
    );
}


@Get('admin/exchanges/:id/timeline')
async adminExchangeTimeline(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Query('page') page:string,
    @Query('limit') limit:string
){
    return buildExchangeTimeline(
        h,id,true,page,limit
    );
}

@Get('exchanges/:id/reminders')
async exchangeReminders(
    @Headers('authorization') h:string,
    @Param('id') id:string
){
    const u=await user(h);

    const [e]=await q(`
        SELECT
            e.id,
            e.status,
            e.due_at,
            e.overdue_since,
            e.overdue_minutes,
            e.escalation_level,
            e.last_reminder_at,
            CASE
                WHEN e.status IN (
                    'BORROWED','DUE_SOON','OVERDUE'
                )
                AND e.due_at IS NOT NULL
                THEN GREATEST(
                    0,
                    FLOOR(
                        EXTRACT(
                            EPOCH FROM (now()-e.due_at)
                        )/60
                    )::integer
                )
                ELSE e.overdue_minutes
            END AS current_overdue_minutes
        FROM exchanges e
        JOIN requests r ON r.id=e.request_id
        WHERE e.id=$1
        AND r.community=$2
        AND (
            e.borrower=$3 OR e.provider=$3
        )
    `,[id,u.community,u.id]);

    if(!e)
        fail('Exchange not found',404);

    const reminders=await q(`
        SELECT
            id,
            reminder_type,
            deadline_at,
            escalation_level,
            created_at
        FROM exchange_reminders
        WHERE exchange_id=$1
        AND recipient=$2
        ORDER BY created_at DESC,id DESC
        LIMIT 100
    `,[id,u.id]);

    return {
        exchange_id:e.id,
        status:e.status,
        due_at:e.due_at,
        overdue_since:e.overdue_since,
        overdue_minutes:e.current_overdue_minutes,
        escalation_level:e.escalation_level,
        last_reminder_at:e.last_reminder_at,
        reminders
    };
}

@Get('exchanges/:id/extensions')
async exchangeExtensions(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u=await user(h);

    const [e]=await q(`
        SELECT e.id
        FROM exchanges e
        JOIN requests r ON r.id=e.request_id
        WHERE e.id=$1 AND r.community=$2
        AND (e.borrower=$3 OR e.provider=$3)
    `,[id,u.community,u.id]);

    if(!e)fail('Exchange not found',404);

    return q(`
        SELECT *
        FROM exchange_extensions
        WHERE exchange_id=$1
        ORDER BY created_at DESC
    `,[id]);
}

@Post('exchanges/:id/extensions')
async requestExtension(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u=await user(h);
    const hours=num(b.additional_hours,1,168);
    const reason=str(b.reason,500);
    const extensionId=randomUUID();

    await tx(async c=>{
        const [e]=await q(`
            SELECT e.*
            FROM exchanges e
            JOIN requests r ON r.id=e.request_id
            WHERE e.id=$1 AND r.community=$2
            AND e.borrower=$3
            FOR UPDATE OF e
        `,[id,u.community,u.id],c);

        if(!e)fail('Exchange not found',404);

        const [activeDispute]=await q(`
            SELECT id
            FROM exchange_disputes
            WHERE exchange_id=$1
            AND status IN ('OPEN','UNDER_REVIEW')
        `,[id],c);

        if(activeDispute)
            fail(
                'Extensions are blocked during an active dispute',
                409
            );


        if(e.intent!=='BORROW' ||
           !['BORROWED','DUE_SOON','OVERDUE']
            .includes(e.status) || !e.due_at)
            fail('Exchange cannot be extended',409);

        const pending=await q(`
            SELECT id FROM exchange_extensions
            WHERE exchange_id=$1
            AND status='PENDING'
        `,[id],c);

        if(pending.length)
            fail('Extension already pending',409);

        const proposed=new Date(
            new Date(e.due_at).getTime()
            +hours*3600000
        );

        if(proposed.getTime()<=Date.now())
            fail('Proposed deadline must be in future',409);

        await q(`
            INSERT INTO exchange_extensions(
                id,exchange_id,requested_by,
                additional_hours,reason,
                previous_due_at,proposed_due_at
            )
            VALUES($1,$2,$3,$4,$5,$6,$7)
        `,[
            extensionId,id,u.id,hours,
            reason,e.due_at,proposed
        ],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,details
            )
            VALUES($1,$2,$3,'EXTENSION_REQUESTED',$4::jsonb)
        `,[
            randomUUID(),id,u.id,
            JSON.stringify({
                extension_id:extensionId,
                additional_hours:hours,
                proposed_due_at:proposed
            })
        ],c);

        await notify(
            c,e.provider,
            'Borrower requested '+hours+
            ' additional borrowing hours'
        );
    });

    await refreshMembers(u.id);

    return {
        id:extensionId,
        status:'PENDING'
    };
}

@Post('extensions/:id/decide')
async decideExtension(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u=await user(h);

    if(!['APPROVED','REJECTED'].includes(b.decision))
        fail('Invalid extension decision');

    const decision=b.decision;
    const note=b.note?str(b.note,500):null;

    await tx(async c=>{
        const [ref]=await q(`
            SELECT x.exchange_id
            FROM exchange_extensions x
            JOIN exchanges e ON e.id=x.exchange_id
            JOIN requests r ON r.id=e.request_id
            WHERE x.id=$1 AND e.provider=$2
            AND r.community=$3
        `,[id,u.id,u.community],c);

        if(!ref)fail('Extension not found',404);

        const [e]=await q(`
            SELECT * FROM exchanges
            WHERE id=$1 FOR UPDATE
        `,[ref.exchange_id],c);

        const [x]=await q(`
            SELECT * FROM exchange_extensions
            WHERE id=$1 FOR UPDATE
        `,[id],c);

        if(x.status!=='PENDING')
            fail('Extension already decided',409);

        if(new Date(x.proposed_due_at).getTime()<=Date.now())
            fail('Extension request has expired',409);

        if(!['BORROWED','DUE_SOON','OVERDUE']
            .includes(e.status))
            fail('Exchange no longer active',409);

        let next=e.status;

        if(decision==='APPROVED'){
            const [activeDispute]=await q(`
                SELECT id
                FROM exchange_disputes
                WHERE exchange_id=$1
                AND status IN ('OPEN','UNDER_REVIEW')
            `,[e.id],c);

            if(activeDispute)
                fail(
                    'Extension approval blocked during an active dispute',
                    409
                );

            const due=new Date(x.proposed_due_at);

            if(due.getTime()<=Date.now())
                fail('Proposed deadline has passed',409);

            if(new Date(e.due_at).getTime()!==
               new Date(x.previous_due_at).getTime())
                fail('Borrowing deadline has changed',409);

            const [a]=await q(`
                SELECT a.id,l.expires_at
                FROM availability_reservations a
                JOIN listings l ON l.id=a.listing_id
                WHERE a.request_id=$1
                AND a.status='ACTIVE'
                FOR UPDATE OF l,a
            `,[e.request_id],c);

            if(a){
                if(!a.expires_at ||
                   new Date(a.expires_at)<due)
                    fail(
                        'Extend resource availability first',
                        409
                    );

                await q(`
                    UPDATE availability_reservations
                    SET reserved_until=$2,
                        updated_at=now()
                    WHERE id=$1
                `,[a.id,due],c);
            }

            next=due.getTime()<=Date.now()+1800000
                ?'DUE_SOON'
                :'BORROWED';

            await q(`
                UPDATE exchanges
                SET original_due_at=COALESCE(
                        original_due_at,due_at
                    ),
                    due_at=$2,
                    status=$3,
                    overdue_since=NULL,
                    overdue_minutes=0,
                    escalation_level=0,
                    last_reminder_at=NULL,
                    updated_at=now()
                WHERE id=$1
            `,[e.id,due,next],c);
        }

        await q(`
            UPDATE exchange_extensions
            SET status=$2,
                decided_by=$3,
                decision_note=$4,
                decided_at=now(),
                updated_at=now()
            WHERE id=$1
        `,[id,decision,u.id,note],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,previous_status,
                new_status,details
            )
            VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)
        `,[
            randomUUID(),e.id,u.id,
            'EXTENSION_'+decision,
            e.status,next,
            JSON.stringify({
                extension_id:id,
                additional_hours:x.additional_hours,
                proposed_due_at:x.proposed_due_at
            })
        ],c);

        await notify(
            c,e.borrower,
            'Borrowing extension '+decision.toLowerCase()
        );
    });

    await refreshMembers(u.id);

    return {
        ok:true,
        status:decision
    };
}

@Post('extensions/:id/cancel')
async cancelExtension(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u=await user(h);

    await tx(async c=>{
        const [ref]=await q(`
            SELECT x.exchange_id
            FROM exchange_extensions x
            JOIN exchanges e ON e.id=x.exchange_id
            JOIN requests r ON r.id=e.request_id
            WHERE x.id=$1 AND x.requested_by=$2
            AND r.community=$3
        `,[id,u.id,u.community],c);

        if(!ref)fail('Extension not found',404);

        const [e]=await q(`
            SELECT * FROM exchanges
            WHERE id=$1 FOR UPDATE
        `,[ref.exchange_id],c);

        const rows=await q(`
            UPDATE exchange_extensions
            SET status='CANCELLED',
                updated_at=now()
            WHERE id=$1 AND status='PENDING'
            RETURNING id
        `,[id],c);

        if(!rows.length)
            fail('Extension cannot be cancelled',409);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,details
            )
            VALUES($1,$2,$3,'EXTENSION_CANCELLED',$4::jsonb)
        `,[
            randomUUID(),e.id,u.id,
            JSON.stringify({extension_id:id})
        ],c);

        await notify(
            c,e.provider,
            'Borrower cancelled extension request'
        );
    });

    await refreshMembers(u.id);
    return {ok:true};
}

@Get('listings')
async listings(@Headers('authorization') h:string) {
    const u = await user(h);

    return q(`
        SELECT
               l.category,
               l.item_condition,
               l.negotiable,
               l.currency,
               l.revision,
               l.updated_at,
               l.id,l.community,l.owner,l.item,
               l.description,l.price,l.kind,
               l.available_from,l.expires_at,
               l.status,l.created_at,
               u.name AS owner_name
        FROM listings l
        JOIN "User" u ON u.id=l.owner
        WHERE l.community=$1
          AND l.status='OPEN'
          AND (l.expires_at IS NULL OR l.expires_at>now())
          AND (
              l.kind<>'AVAILABLE'
              OR l.available_from<=now()
          )
          AND NOT EXISTS (
              SELECT 1 FROM availability_reservations a
              WHERE a.listing_id=l.id
              AND a.status IN ('PENDING','CONFIRMED','ACTIVE')
          )
        ORDER BY l.created_at DESC
        LIMIT 100
    `,[u.community]);
}

@Post('listings')
async listing(
    @Headers('authorization') h:string,
    @Body() b:any
) {
    const u = await user(h);

    if (!b || typeof b !== 'object' || Array.isArray(b))
        fail('Invalid listing payload');

    const kinds = ['SALE','AVAILABLE','WANTED'];

    const categories = [
        'ELECTRONICS',
        'BOOKS_STUDY',
        'FURNITURE',
        'CLOTHING',
        'SPORTS',
        'STATIONERY',
        'KITCHEN',
        'TOOLS',
        'PERSONAL_CARE',
        'ACCESSORIES',
        'OTHER'
    ];

    const conditions = [
        'NEW',
        'LIKE_NEW',
        'GOOD',
        'FAIR',
        'POOR',
        'UNSPECIFIED'
    ];

    if (!kinds.includes(b.kind))
        fail('Invalid listing kind');

    const category = b.category === undefined
        ? 'OTHER'
        : b.category;

    const condition = b.item_condition === undefined
        ? 'UNSPECIFIED'
        : b.item_condition;

    const negotiable = b.negotiable === undefined
        ? false
        : b.negotiable;

    const currency = b.currency === undefined
        ? 'INR'
        : b.currency;

    if (!categories.includes(category))
        fail('Invalid marketplace category');

    if (!conditions.includes(condition))
        fail('Invalid item condition');

    if (typeof negotiable !== 'boolean')
        fail('Negotiable must be a boolean');

    if (currency !== 'INR')
        fail('Only INR currency is supported');

    if (typeof b.item !== 'string' ||
        !b.item.trim() ||
        b.item.trim().length > 100)
        fail('Item must contain 1 to 100 characters');

    if (typeof b.description !== 'string' ||
        !b.description.trim() ||
        b.description.trim().length > 500)
        fail('Description must contain 1 to 500 characters');

    if (typeof b.price !== 'number' ||
        !Number.isInteger(b.price) ||
        b.price < 0 ||
        b.price > 10000000)
        fail('Price must be an integer between 0 and 10000000');

    if (b.kind === 'AVAILABLE' && negotiable)
        fail('Negotiation is supported only for marketplace listings');

    if (b.kind === 'WANTED' && condition !== 'UNSPECIFIED')
        fail('Wanted listings must use UNSPECIFIED condition');

    const protectedFields = [
        'id',
        'owner',
        'community',
        'status',
        'revision',
        'embedding',
        'embedding_model',
        'sold_at',
        'archived_at',
        'cancelled_at',
        'expired_at',
        'created_at',
        'updated_at',
        'expires_at'
    ];

    if (protectedFields.some(
        field => Object.prototype.hasOwnProperty.call(b,field)
    ))
        fail('Server-controlled listing fields cannot be supplied');

    const id = randomUUID();

    let from:Date|null = null;
    let until:Date|null = null;

    if (b.kind === 'AVAILABLE') {
        if (b.available_from !== undefined &&
            b.available_from !== null &&
            typeof b.available_from !== 'string')
            fail('Invalid availability start');

        from = b.available_from
            ? new Date(b.available_from)
            : new Date();

        if (!Number.isFinite(from.getTime()))
            fail('Invalid availability start');

        if (from.getTime() < Date.now()-60000)
            fail('Availability cannot start in the past');

        if (from.getTime() > Date.now()+30*86400000)
            fail('Availability must start within 30 days');

        if (typeof b.hours !== 'number' ||
            !Number.isInteger(b.hours) ||
            b.hours < 1 ||
            b.hours > 720)
            fail('Availability hours must be between 1 and 720');

        until = new Date(
            from.getTime()+b.hours*3600000
        );
    } else if (b.available_from) {
        fail('Availability start is only supported for AVAILABLE listings');
    }

    const [created] = await q(`
        INSERT INTO listings(
            id,community,owner,item,description,
            price,kind,available_from,expires_at,
            category,item_condition,negotiable,currency
        )
        VALUES(
            $1,$2,$3,$4,$5,$6,$7,$8,$9,
            $10,$11,$12,$13
        )
        RETURNING
            id,community,owner,item,description,
            price,kind,status,available_from,expires_at,
            category,item_condition,negotiable,currency,
            revision,created_at,updated_at
    `,[
        id,u.community,u.id,
        b.item.trim(),
        b.description.trim(),
        b.price,b.kind,from,until,
        category,condition,negotiable,currency
    ]);

    await refreshCommunity(u.community);

    return created;
}

@Get('marketplace/mine')
async myMarketplace(
    @Headers('authorization') h:string,
    @Query('status') statusValue?:string,
    @Query('kind') kindValue?:string,
    @Query('page') pageValue?:string,
    @Query('limit') limitValue?:string
) {
    const u = await user(h);

    const status = statusValue ?? 'ALL';
    const kind = kindValue ?? 'ALL';

    const statuses = [
        'ALL','OPEN','RESERVED','SOLD',
        'CANCELLED','ARCHIVED','EXPIRED'
    ];

    if (!statuses.includes(status))
        fail('Invalid marketplace status');

    if (!['ALL','SALE','WANTED'].includes(kind))
        fail('Invalid marketplace kind');

    const page = pageValue === undefined
        ? 1 : Number(pageValue);

    const limit = limitValue === undefined
        ? 20 : Number(limitValue);

    if (!Number.isInteger(page) ||
        page < 1 || page > 100000)
        fail('Invalid page');

    if (!Number.isInteger(limit) ||
        limit < 1 || limit > 100)
        fail('Invalid page limit');

    const filters = `
        WHERE l.owner=$1
          AND l.community=$2
          AND l.kind IN ('SALE','WANTED')
          AND ($3='ALL' OR l.status=$3)
          AND ($4='ALL' OR l.kind=$4)
    `;

    const args = [u.id,u.community,status,kind];

    const [count] = await q(`
        SELECT count(*)::int AS total
        FROM listings l
        ${filters}
    `,args);

    const listings = await q(`
        SELECT
            l.id,l.owner,l.community,l.item,
            l.description,l.price,l.kind,l.status,
            l.category,l.item_condition,
            l.negotiable,l.currency,l.revision,
            l.created_at,l.updated_at,
            l.sold_at,l.cancelled_at,l.archived_at,
            l.expired_at,
            u.name AS owner_name
        FROM listings l
        JOIN "User" u ON u.id=l.owner
        ${filters}
        ORDER BY l.updated_at DESC,l.id ASC
        LIMIT $5 OFFSET $6
    `,[...args,limit,(page-1)*limit]);

    const total = Number(count.total);

    return {
        listings,
        pagination:{
            page,
            limit,
            total,
            total_pages:Math.ceil(total/limit),
            has_more:page*limit<total
        },
        filters:{status,kind}
    };
}

@Get('marketplace/mine/summary')
async marketplaceSummary(
    @Headers('authorization') h:string
) {
    const u = await user(h);

    const [summary] = await q(`
        SELECT
            count(*)::int AS total_listings,

            count(*) FILTER (
                WHERE status='OPEN'
            )::int AS active,

            count(*) FILTER (
                WHERE status='RESERVED'
            )::int AS reserved,

            count(*) FILTER (
                WHERE status='SOLD'
            )::int AS sold,

            count(*) FILTER (
                WHERE status='CANCELLED'
            )::int AS cancelled,

            count(*) FILTER (
                WHERE status='ARCHIVED'
            )::int AS archived,

            count(*) FILTER (
                WHERE status='EXPIRED'
            )::int AS expired,

            count(*) FILTER (
                WHERE kind='SALE'
            )::int AS sale_listings,

            count(*) FILTER (
                WHERE kind='WANTED'
            )::int AS wanted_listings,

            COALESCE(sum(price) FILTER (
                WHERE kind='SALE'
                  AND status='OPEN'
            ),0)::text AS active_sale_value,

            COALESCE(sum(price) FILTER (
                WHERE kind='SALE'
                  AND status='SOLD'
            ),0)::text AS sold_listing_value

        FROM listings
        WHERE owner=$1
          AND community=$2
          AND kind IN ('SALE','WANTED')
    `,[u.id,u.community]);

    return {
        ...summary,
        currency:'INR'
    };
}


@Get('marketplace/listings')
async discoverMarketplace(
    @Headers('authorization') h:string,
    @Query() query:Record<string,unknown>
) {
    const u = await user(h);

    const allowed = [
        'q','kind','category','condition',
        'min_price','max_price','negotiable',
        'sort','page','limit'
    ];

    for (const key of Object.keys(query)) {
        if (!allowed.includes(key))
            fail('Unknown marketplace filter: '+key);

        if (typeof query[key] !== 'string')
            fail('Invalid marketplace filter: '+key);
    }

    const categories = [
        'ALL','ELECTRONICS','BOOKS_STUDY',
        'FURNITURE','CLOTHING','SPORTS',
        'STATIONERY','KITCHEN','TOOLS',
        'PERSONAL_CARE','ACCESSORIES','OTHER'
    ];

    const conditions = [
        'ALL','NEW','LIKE_NEW','GOOD',
        'FAIR','POOR','UNSPECIFIED'
    ];

    function choice(
        key:string,
        values:string[],
        fallback:string
    ):string {
        const value = query[key] === undefined
            ? fallback
            : String(query[key]);

        if (!values.includes(value))
            fail('Invalid '+key);

        return value;
    }

    function integer(
        key:string,
        fallback:number|null,
        min:number,
        max:number
    ):number|null {
        if (query[key] === undefined)
            return fallback;

        const raw = String(query[key]);

        if (!/^[0-9]+$/.test(raw))
            fail('Invalid '+key);

        const value = Number(raw);

        if (!Number.isSafeInteger(value) ||
            value<min || value>max)
            fail('Invalid '+key);

        return value;
    }

    const search = query.q === undefined
        ? ''
        : String(query.q).trim();

    if (search.length>100 ||
        search.includes('\u0000'))
        fail('Invalid marketplace search');

    const kind = choice(
        'kind',
        ['ALL','SALE','WANTED'],
        'ALL'
    );

    const category = choice(
        'category',
        categories,
        'ALL'
    );

    const condition = choice(
        'condition',
        conditions,
        'ALL'
    );

    const sort = choice(
        'sort',
        [
            'RELEVANCE','NEWEST','OLDEST',
            'PRICE_ASC','PRICE_DESC',
            'RECENTLY_UPDATED'
        ],
        search ? 'RELEVANCE' : 'NEWEST'
    );

    const minPrice = integer(
        'min_price',null,0,10000000
    );

    const maxPrice = integer(
        'max_price',null,0,10000000
    );

    if (minPrice!==null &&
        maxPrice!==null &&
        minPrice>maxPrice)
        fail('Minimum price cannot exceed maximum price');

    const negotiableValue = choice(
        'negotiable',
        ['ALL','true','false'],
        'ALL'
    );

    const negotiable = negotiableValue==='ALL'
        ? null
        : negotiableValue==='true';

    const page = integer(
        'page',1,1,100000
    )!;

    const limit = integer(
        'limit',20,1,100
    )!;

    const args:any[] = [u.community];

    const filters:string[] = [
        'l.community=$1',
        "l.status='OPEN'",
        "l.kind IN ('SALE','WANTED')",
        '(l.expires_at IS NULL OR l.expires_at>now())'
    ];

    function bind(value:unknown):string {
        args.push(value);
        return '$'+args.length;
    }

    if (kind!=='ALL')
        filters.push('l.kind='+bind(kind));

    if (category!=='ALL')
        filters.push('l.category='+bind(category));

    if (condition!=='ALL')
        filters.push(
            'l.item_condition='+bind(condition)
        );

    if (minPrice!==null)
        filters.push('l.price>='+bind(minPrice));

    if (maxPrice!==null)
        filters.push('l.price<='+bind(maxPrice));

    if (negotiable!==null)
        filters.push(
            'l.negotiable='+bind(negotiable)
        );

    let relevance = '0';

    if (search) {
        const searchParam = bind(search);

        const itemMatch =
            `strpos(lower(l.item),lower(${searchParam}::text))`;

        const descriptionMatch =
            `strpos(lower(l.description),lower(${searchParam}::text))`;

        filters.push(
            `(${itemMatch}>0 OR ${descriptionMatch}>0)`
        );

        relevance = `
            CASE
                WHEN lower(l.item)=lower(${searchParam}::text)
                    THEN 100
                WHEN ${itemMatch}=1
                    THEN 80
                WHEN ${itemMatch}>0
                    THEN 60
                WHEN ${descriptionMatch}>0
                    THEN 30
                ELSE 0
            END
        `;
    }

    const orders:Record<string,string> = {
        RELEVANCE:
            'search_relevance DESC,created_at DESC,id ASC',

        NEWEST:
            'created_at DESC,id ASC',

        OLDEST:
            'created_at ASC,id ASC',

        PRICE_ASC:
            'price ASC,created_at DESC,id ASC',

        PRICE_DESC:
            'price DESC,created_at DESC,id ASC',

        RECENTLY_UPDATED:
            'updated_at DESC,id ASC'
    };

    const where = filters.join(' AND ');

    const limitParam = bind(limit);
    const offsetParam = bind((page-1)*limit);

    const [result] = await q(`
        WITH filtered AS (
            SELECT
                l.id,l.owner,l.community,
                l.item,l.description,l.price,
                l.kind,l.status,l.category,
                l.item_condition,l.negotiable,
                l.currency,l.revision,
                l.created_at,l.updated_at,
                u.name AS owner_name,
                ${relevance} AS search_relevance
            FROM listings l
            JOIN "User" u ON u.id=l.owner
            WHERE ${where}
        ),
        paginated AS (
            SELECT *
            FROM filtered
            ORDER BY ${orders[sort]}
            LIMIT ${limitParam}
            OFFSET ${offsetParam}
        )
        SELECT
            (SELECT count(*)::int FROM filtered)
                AS total,

            COALESCE(
                (
                    SELECT jsonb_agg(
                        to_jsonb(p)
                        ORDER BY ${orders[sort]}
                    )
                    FROM paginated p
                ),
                '[]'::jsonb
            ) AS listings
    `,args);

    const total = Number(result.total);

    return {
        listings:result.listings.map((listing:any)=>({
            ...listing,
            is_owner:listing.owner===u.id
        })),

        pagination:{
            page,
            limit,
            total,
            total_pages:Math.ceil(total/limit),
            has_more:page*limit<total
        },

        filters:{
            q:search,
            kind,
            category,
            condition,
            min_price:minPrice,
            max_price:maxPrice,
            negotiable,
            sort
        }
    };
}


@Post('marketplace/listings/:id/negotiate')
async createMarketplaceNegotiation(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u = await user(h);

    if (!b || typeof b!=='object' || Array.isArray(b))
        fail('Invalid negotiation request');

    const allowed = [
        'listing_revision','price','note'
    ];

    for (const key of Object.keys(b)) {
        if (!allowed.includes(key))
            fail('Unsupported negotiation field: '+key);
    }

    if (!Number.isSafeInteger(b.listing_revision) ||
        b.listing_revision<1 ||
        b.listing_revision>2147483647)
        fail('Valid listing revision required');

    const price = num(b.price,0,10000000);

    let note:string|null = null;

    if (b.note!==undefined && b.note!==null) {
        if (typeof b.note!=='string' ||
            b.note.trim().length>500 ||
            b.note.includes('\u0000'))
            fail('Invalid negotiation note');

        note = b.note.trim() || null;
    }

    const result = await tx(async c => {
        const [listing] = await q(`
            SELECT
                l.id,l.owner,l.community,
                l.item,l.price,l.kind,l.status,
                l.revision,l.negotiable,
                (
                    l.expires_at IS NULL
                    OR l.expires_at>clock_timestamp()
                ) AS available
            FROM listings l
            WHERE l.id=$1
              AND l.community=$2
            FOR UPDATE OF l
        `,[id,u.community],c);

        if (!listing || listing.kind!=='SALE')
            fail('Sale listing not found',404);

        if (listing.owner===u.id)
            fail('Cannot purchase your own listing',403);

        if (listing.status!=='OPEN' ||
            !listing.available)
            fail('Listing is no longer available',409);

        if (listing.revision!==b.listing_revision)
            fail('Listing changed. Refresh before submitting an offer',409);

        const [seller] = await q(`
            SELECT member_id AS id
            FROM community_memberships
            WHERE member_id=$1 AND community_id=$2
        `,[listing.owner,u.community],c);

        if (!seller)
            fail('Seller is unavailable',409);

        if (!listing.negotiable &&
            price!==listing.price)
            fail('This listing has a fixed price');

        const expired = await q(`
            UPDATE marketplace_negotiations
            SET status='EXPIRED',
                closed_at=now(),
                updated_at=now(),
                revision=revision+1
            WHERE listing_id=$1
              AND buyer_id=$2
              AND status IN ('PENDING','COUNTERED')
              AND expires_at<=clock_timestamp()
            RETURNING *
        `,[id,u.id],c);

        for (const n of expired) {
            await q(`
                INSERT INTO marketplace_negotiation_events(
                    id,negotiation_id,actor_id,
                    action,previous_status,new_status,
                    price,note,revision
                )
                VALUES(
                    $1,$2,NULL,
                    'EXPIRED',
                    $3,'EXPIRED',
                    $4,$5,$6
                )
            `,[
                randomUUID(),n.id,
                n.revision===2?'PENDING':'COUNTERED',
                n.current_price,
                'Negotiation deadline exceeded',
                n.revision
            ],c);

            await notify(
                c,n.seller_id,
                'Purchase offer expired for '+listing.item
            );

            await notify(
                c,n.buyer_id,
                'Purchase offer expired for '+listing.item
            );
        }

        const [existing] = await q(`
            SELECT id
            FROM marketplace_negotiations
            WHERE listing_id=$1
              AND buyer_id=$2
              AND status IN ('PENDING','COUNTERED')
        `,[id,u.id],c);

        if (existing)
            fail('You already have an active negotiation for this listing',409);

        const negotiationId = randomUUID();

        const [created] = await q(`
            INSERT INTO marketplace_negotiations(
                id,listing_id,community,
                buyer_id,seller_id,
                listing_revision,listing_price,
                current_price,last_proposed_by,
                expires_at
            )
            VALUES(
                $1,$2,$3,$4,$5,
                $6,$7,$8,$4,
                now()+interval '24 hours'
            )
            RETURNING *
        `,[
            negotiationId,
            listing.id,
            u.community,
            u.id,
            listing.owner,
            listing.revision,
            listing.price,
            price
        ],c);

        await q(`
            INSERT INTO marketplace_negotiation_events(
                id,negotiation_id,actor_id,
                action,previous_status,new_status,
                price,note,revision
            )
            VALUES(
                $1,$2,$3,
                'CREATED',NULL,'PENDING',
                $4,$5,1
            )
        `,[
            randomUUID(),
            negotiationId,
            u.id,
            price,
            note
        ],c);

        await notify(
            c,
            listing.owner,
            'New purchase offer for '+listing.item+
            ': INR '+price
        );

        return created;
    });

    await refreshMembers(u.id);

    return result;
}


@Get('marketplace/negotiations')
async marketplaceNegotiations(
    @Headers('authorization') h:string,
    @Query() query:Record<string,unknown>
) {
    const u = await user(h);

    const allowed = [
        'direction','status','page','limit'
    ];

    for (const key of Object.keys(query)) {
        if (!allowed.includes(key) ||
            typeof query[key]!=='string')
            fail('Invalid negotiation filter: '+key);
    }

    const direction = String(
        query.direction ?? 'ALL'
    );

    const status = String(
        query.status ?? 'ALL'
    );

    if (!['ALL','INCOMING','OUTGOING'].includes(direction))
        fail('Invalid negotiation direction');

    if (![
        'ALL','PENDING','COUNTERED','ACCEPTED',
        'REJECTED','WITHDRAWN','EXPIRED','CANCELLED'
    ].includes(status))
        fail('Invalid negotiation status');

    function positiveInteger(
        key:string,
        fallback:number,
        maximum:number
    ):number {
        if (query[key]===undefined)
            return fallback;

        const raw = String(query[key]);

        if (!/^[0-9]+$/.test(raw))
            fail('Invalid '+key);

        const value = Number(raw);

        if (!Number.isSafeInteger(value) ||
            value<1 || value>maximum)
            fail('Invalid '+key);

        return value;
    }

    const page = positiveInteger(
        'page',1,100000
    );

    const limit = positiveInteger(
        'limit',20,100
    );

    const [result] = await q(`
        WITH visible AS (
            SELECT
                n.*,
                l.item,
                l.status AS listing_status,
                l.price AS current_listing_price,
                l.revision AS current_listing_revision,
                l.negotiable,
                l.currency,
                b.name AS buyer_name,
                s.name AS seller_name,
                e.status AS exchange_status,

                CASE
                    WHEN n.buyer_id=$1
                    THEN 'OUTGOING'
                    ELSE 'INCOMING'
                END AS direction,

                (
                    n.status IN ('PENDING','COUNTERED')
                    AND n.expires_at<=now()
                ) AS deadline_passed,

                (
                    n.listing_revision<>l.revision
                ) AS listing_changed

            FROM marketplace_negotiations n
            JOIN listings l ON l.id=n.listing_id
            JOIN "User" b ON b.id=n.buyer_id
            JOIN "User" s ON s.id=n.seller_id
            LEFT JOIN exchanges e ON e.id=n.exchange_id

            WHERE n.community=$2
              AND l.community=$2
              AND (
                  n.buyer_id=$1
                  OR n.seller_id=$1
              )
              AND (
                  $3='ALL'
                  OR ($3='INCOMING' AND n.seller_id=$1)
                  OR ($3='OUTGOING' AND n.buyer_id=$1)
              )
              AND (
                  $4='ALL'
                  OR n.status=$4
              )
        ),
        paginated AS (
            SELECT *
            FROM visible
            ORDER BY updated_at DESC,id ASC
            LIMIT $5 OFFSET $6
        )
        SELECT
            (SELECT count(*)::int FROM visible)
                AS total,

            COALESCE(
                (
                    SELECT jsonb_agg(
                        to_jsonb(p)
                        ORDER BY updated_at DESC,id ASC
                    )
                    FROM paginated p
                ),
                '[]'::jsonb
            ) AS negotiations
    `,[
        u.id,u.community,
        direction,status,
        limit,(page-1)*limit
    ]);

    const total = Number(result.total);

    return {
        negotiations:result.negotiations,
        pagination:{
            page,
            limit,
            total,
            total_pages:Math.ceil(total/limit),
            has_more:page*limit<total
        },
        filters:{direction,status}
    };
}


@Get('marketplace/negotiations/:id')
async marketplaceNegotiationDetails(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u = await user(h);

    const [negotiation] = await q(`
        SELECT
            n.*,
            l.item,
            l.description,
            l.category,
            l.item_condition,
            l.negotiable,
            l.currency,
            l.status AS listing_status,
            l.price AS current_listing_price,
            l.revision AS current_listing_revision,
            b.name AS buyer_name,
            s.name AS seller_name,
            e.status AS exchange_status,

            CASE
                WHEN n.buyer_id=$2
                THEN 'OUTGOING'
                ELSE 'INCOMING'
            END AS direction,

            (
                n.status IN ('PENDING','COUNTERED')
                AND n.expires_at<=now()
            ) AS deadline_passed,

            (
                n.listing_revision<>l.revision
            ) AS listing_changed

        FROM marketplace_negotiations n
        JOIN listings l ON l.id=n.listing_id
        JOIN "User" b ON b.id=n.buyer_id
        JOIN "User" s ON s.id=n.seller_id
        LEFT JOIN exchanges e ON e.id=n.exchange_id

        WHERE n.id=$1
          AND n.community=$3
          AND l.community=$3
          AND (
              n.buyer_id=$2
              OR n.seller_id=$2
          )
    `,[id,u.id,u.community]);

    if (!negotiation)
        fail('Negotiation not found',404);

    return negotiation;
}



@Post('marketplace/negotiations/:id/counter')
async counterMarketplaceNegotiation(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u = await user(h);

    if (!b || typeof b!=='object' || Array.isArray(b))
        fail('Invalid counteroffer request');

    const allowed = [
        'revision','price','note'
    ];

    for (const key of Object.keys(b)) {
        if (!allowed.includes(key))
            fail('Unsupported counteroffer field: '+key);
    }

    if (!Number.isSafeInteger(b.revision) ||
        b.revision<1 ||
        b.revision>2147483647)
        fail('Valid negotiation revision required');

    const price = num(b.price,0,10000000);

    let note:string|null = null;

    if (b.note!==undefined && b.note!==null) {
        if (typeof b.note!=='string' ||
            b.note.trim().length>500 ||
            b.note.includes('\u0000'))
            fail('Invalid counteroffer note');

        note = b.note.trim() || null;
    }

    const result = await tx(async c => {

        const [reference] = await q(`
            SELECT n.listing_id
            FROM marketplace_negotiations n
            WHERE n.id=$1
              AND n.community=$2
              AND (
                  n.buyer_id=$3
                  OR n.seller_id=$3
              )
        `,[id,u.community,u.id],c);

        if (!reference)
            fail('Negotiation not found',404);

        const [listing] = await q(`
            SELECT
                id,owner,community,item,
                kind,status,price,
                revision,negotiable,
                (
                    expires_at IS NULL
                    OR expires_at>clock_timestamp()
                ) AS available
            FROM listings
            WHERE id=$1
              AND community=$2
            FOR UPDATE
        `,[
            reference.listing_id,
            u.community
        ],c);

        if (!listing)
            fail('Listing not found',404);

        const [n] = await q(`
            SELECT *,
                expires_at<=clock_timestamp()
                    AS deadline_passed
            FROM marketplace_negotiations
            WHERE id=$1
              AND listing_id=$2
              AND community=$3
              AND (
                  buyer_id=$4
                  OR seller_id=$4
              )
            FOR UPDATE
        `,[
            id,listing.id,
            u.community,u.id
        ],c);

        if (!n)
            fail('Negotiation not found',404);

        if (!['PENDING','COUNTERED'].includes(n.status))
            fail('Negotiation is no longer active',409);

        if (n.revision!==b.revision)
            fail('Negotiation changed. Refresh before responding',409);

        if (n.deadline_passed)
            fail('Negotiation deadline exceeded',409);

        if (listing.kind!=='SALE' ||
            listing.status!=='OPEN' ||
            !listing.available)
            fail('Listing is no longer available',409);

        if (listing.owner!==n.seller_id)
            fail('Listing ownership changed',409);

        if (listing.revision!==n.listing_revision)
            fail('Listing changed. A new negotiation is required',409);

        const [participants] = await q(`
            SELECT count(*)::int AS total
            FROM community_memberships
            WHERE member_id IN ($1,$2)
              AND community_id=$3
        `,[
            n.buyer_id,
            n.seller_id,
            u.community
        ],c);

        if (participants.total!==2)
            fail('Negotiation participants are unavailable',409);

        if (!listing.negotiable)
            fail('Fixed-price listings do not support counteroffers',409);

        if (n.last_proposed_by===u.id)
            fail('Wait for the other participant to respond',409);

        if (price===n.current_price)
            fail('Counteroffer must change the proposed price');

        const recipient = u.id===n.buyer_id
            ? n.seller_id
            : n.buyer_id;

        const [updated] = await q(`
            UPDATE marketplace_negotiations
            SET current_price=$2,
                last_proposed_by=$3,
                status='COUNTERED',
                revision=revision+1,
                updated_at=now()
            WHERE id=$1
              AND expires_at>clock_timestamp()
            RETURNING *
        `,[id,price,u.id],c);

        if (!updated)
            fail('Negotiation deadline exceeded',409);

        await q(`
            INSERT INTO marketplace_negotiation_events(
                id,negotiation_id,actor_id,
                action,previous_status,new_status,
                price,note,revision
            )
            VALUES(
                $1,$2,$3,
                'COUNTERED',$4,'COUNTERED',
                $5,$6,$7
            )
        `,[
            randomUUID(),
            id,
            u.id,
            n.status,
            price,
            note,
            updated.revision
        ],c);

        await notify(
            c,
            recipient,
            'New counteroffer for '+listing.item+
            ': INR '+price
        );

        return updated;
    });

    await refreshMembers(u.id);

    return result;
}



private async closeMarketplaceNegotiation(
    h:string,
    id:string,
    b:any,
    target:'REJECTED'|'WITHDRAWN'
) {
    const u = await user(h);

    if (!b || typeof b!=='object' || Array.isArray(b))
        fail('Invalid negotiation decision');

    for (const key of Object.keys(b)) {
        if (!['revision','note'].includes(key))
            fail('Unsupported decision field: '+key);
    }

    if (!Number.isSafeInteger(b.revision) ||
        b.revision<1 ||
        b.revision>2147483647)
        fail('Valid negotiation revision required');

    let note:string|null = null;

    if (b.note!==undefined && b.note!==null) {
        if (typeof b.note!=='string' ||
            b.note.trim().length>500 ||
            b.note.includes('\u0000'))
            fail('Invalid decision note');

        note = b.note.trim() || null;
    }

    const result = await tx(async c => {

        const [reference] = await q(`
            SELECT listing_id
            FROM marketplace_negotiations
            WHERE id=$1
              AND community=$2
              AND (
                  buyer_id=$3
                  OR seller_id=$3
              )
        `,[id,u.community,u.id],c);

        if (!reference)
            fail('Negotiation not found',404);

        const [listing] = await q(`
            SELECT id,item,owner,community
            FROM listings
            WHERE id=$1 AND community=$2
            FOR UPDATE
        `,[reference.listing_id,u.community],c);

        if (!listing)
            fail('Listing not found',404);

        const [n] = await q(`
            SELECT *,
                expires_at<=clock_timestamp()
                    AS deadline_passed
            FROM marketplace_negotiations
            WHERE id=$1
              AND listing_id=$2
              AND community=$3
              AND (
                  buyer_id=$4
                  OR seller_id=$4
              )
            FOR UPDATE
        `,[
            id,listing.id,u.community,u.id
        ],c);

        if (!n)
            fail('Negotiation not found',404);

        if (!['PENDING','COUNTERED'].includes(n.status))
            fail('Negotiation is no longer active',409);

        if (n.revision!==b.revision)
            fail('Negotiation changed. Refresh before responding',409);

        if (n.deadline_passed)
            fail('Negotiation deadline exceeded',409);

        if (target==='REJECTED' &&
            n.last_proposed_by===u.id)
            fail('Only the recipient can reject this offer',403);

        if (target==='WITHDRAWN' &&
            n.last_proposed_by!==u.id)
            fail('Only the proposer can withdraw this offer',403);

        const recipient = u.id===n.buyer_id
            ? n.seller_id
            : n.buyer_id;

        const [updated] = await q(`
            UPDATE marketplace_negotiations
            SET status=$2,
                closed_at=now(),
                updated_at=now(),
                revision=revision+1
            WHERE id=$1
              AND expires_at>clock_timestamp()
            RETURNING *
        `,[id,target],c);

        if (!updated)
            fail('Negotiation deadline exceeded',409);

        await q(`
            INSERT INTO marketplace_negotiation_events(
                id,negotiation_id,actor_id,
                action,previous_status,new_status,
                price,note,revision
            )
            VALUES(
                $1,$2,$3,
                $4,$5,$4,
                $6,$7,$8
            )
        `,[
            randomUUID(),
            id,
            u.id,
            target,
            n.status,
            n.current_price,
            note,
            updated.revision
        ],c);

        await notify(
            c,
            recipient,
            (
                target==='REJECTED'
                ? 'Purchase offer rejected for '
                : 'Purchase offer withdrawn for '
            )+listing.item
        );

        return updated;
    });

    await refreshMembers(u.id);

    return result;
}


@Post('marketplace/negotiations/:id/reject')
async rejectMarketplaceNegotiation(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    return this.closeMarketplaceNegotiation(
        h,id,b,'REJECTED'
    );
}


@Post('marketplace/negotiations/:id/withdraw')
async withdrawMarketplaceNegotiation(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    return this.closeMarketplaceNegotiation(
        h,id,b,'WITHDRAWN'
    );
}



@Post('marketplace/negotiations/:id/accept')
async acceptMarketplaceNegotiation(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u = await user(h);

    if (!b || typeof b!=='object' || Array.isArray(b))
        fail('Invalid purchase acceptance');

    for (const key of Object.keys(b)) {
        if (!['revision','note'].includes(key))
            fail('Unsupported acceptance field: '+key);
    }

    if (!Number.isSafeInteger(b.revision) ||
        b.revision<1 ||
        b.revision>2147483647)
        fail('Valid negotiation revision required');

    let note:string|null = null;

    if (b.note!==undefined && b.note!==null) {
        if (typeof b.note!=='string' ||
            b.note.trim().length>500 ||
            b.note.includes('\u0000'))
            fail('Invalid acceptance note');

        note=b.note.trim() || null;
    }

    const result=await tx(async c=>{

        const [reference]=await q(`
            SELECT listing_id
            FROM marketplace_negotiations
            WHERE id=$1
              AND community=$2
              AND (
                  buyer_id=$3 OR seller_id=$3
              )
        `,[id,u.community,u.id],c);

        if (!reference)
            fail('Negotiation not found',404);

        const [l]=await q(`
            SELECT id,community,owner,item,
                   description,kind,status,price,
                   negotiable,revision,
                   (
                       expires_at IS NULL
                       OR expires_at>clock_timestamp()
                   ) AS listing_valid
            FROM listings
            WHERE id=$1 AND community=$2
            FOR UPDATE
        `,[reference.listing_id,u.community],c);

        if (!l)
            fail('Listing not found',404);

        const [n]=await q(`
            SELECT *,
                expires_at>clock_timestamp()
                    AS negotiation_valid
            FROM marketplace_negotiations
            WHERE id=$1
              AND listing_id=$2
              AND community=$3
              AND (
                  buyer_id=$4 OR seller_id=$4
              )
            FOR UPDATE
        `,[id,l.id,u.community,u.id],c);

        if (!n)
            fail('Negotiation not found',404);

        if (!['PENDING','COUNTERED'].includes(n.status))
            fail('Negotiation is no longer active',409);

        if (n.revision!==b.revision)
            fail('Negotiation changed. Refresh before accepting',409);

        if (!n.negotiation_valid)
            fail('Negotiation deadline exceeded',409);

        if (n.last_proposed_by===u.id)
            fail('Only the recipient can accept this offer',403);

        if (l.kind!=='SALE' ||
            l.status!=='OPEN' ||
            !l.listing_valid)
            fail('Listing is no longer available',409);

        if (l.revision!==n.listing_revision)
            fail('Listing changed. Create a new negotiation',409);

        if (l.owner!==n.seller_id ||
            n.buyer_id===n.seller_id)
            fail('Invalid purchase participants',409);

        if (!l.negotiable && n.current_price!==l.price)
            fail('Fixed-price listing price changed',409);

        const members=await q(`
            SELECT member_id AS id
            FROM community_memberships
            WHERE member_id IN ($1,$2)
              AND community_id=$3
        `,[n.buyer_id,n.seller_id,u.community],c);

        if (members.length!==2)
            fail('Purchase participants are no longer eligible',409);

        const requestId=randomUUID();
        const exchangeId=randomUUID();

        await q(`
            INSERT INTO requests(
                id,community,owner,
                description,item,intent,
                budget,hours,status,origin
            )
            VALUES(
                $1,$2,$3,$4,$5,'BUY',
                $6,1,'MATCHED','MARKETPLACE'
            )
        `,[
            requestId,
            u.community,
            n.buyer_id,
            l.description,
            l.item,
            n.current_price
        ],c);

        await q(`
            INSERT INTO exchanges(
                id,request_id,borrower,
                provider,intent,price,hours,
                marketplace_listing_id,
                preparation_due_at
            )
            VALUES(
                $1,$2,$3,$4,'BUY',$5,1,$6,
                now()+interval '60 minutes'
            )
        `,[
            exchangeId,
            requestId,
            n.buyer_id,
            n.seller_id,
            n.current_price,
            l.id
        ],c);

        // The inventory trigger has reserved the listing.

        const [accepted]=await q(`
            UPDATE marketplace_negotiations
            SET status='ACCEPTED',
                agreed_price=current_price,
                exchange_id=$2,
                accepted_at=now(),
                closed_at=now(),
                updated_at=now(),
                revision=revision+1
            WHERE id=$1
              AND expires_at>clock_timestamp()
            RETURNING *
        `,[id,exchangeId],c);

        if (!accepted)
            fail('Negotiation deadline exceeded',409);

        await q(`
            INSERT INTO marketplace_negotiation_events(
                id,negotiation_id,actor_id,
                action,previous_status,new_status,
                price,note,revision
            )
            VALUES(
                $1,$2,$3,'ACCEPTED',$4,
                'ACCEPTED',$5,$6,$7
            )
        `,[
            randomUUID(),
            id,
            u.id,
            n.status,
            n.current_price,
            note,
            accepted.revision
        ],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,new_status,details
            )
            VALUES(
                $1,$2,$3,
                'EXCHANGE_ACCEPTED',
                'ACCEPTED',$4::jsonb
            )
        `,[
            randomUUID(),
            exchangeId,
            u.id,
            JSON.stringify({
                source:'MARKETPLACE',
                negotiation_id:id,
                listing_id:l.id,
                agreed_price:n.current_price,
                currency:'INR'
            })
        ],c);

        const competitors=await q(`
            SELECT id,buyer_id,status,current_price
            FROM marketplace_negotiations
            WHERE listing_id=$1
              AND id<>$2
              AND status IN ('PENDING','COUNTERED')
            ORDER BY id
            FOR UPDATE
        `,[l.id,id],c);

        for (const competitor of competitors) {

            const [closed]=await q(`
                UPDATE marketplace_negotiations
                SET status='CANCELLED',
                    closed_at=now(),
                    updated_at=now(),
                    revision=revision+1
                WHERE id=$1
                RETURNING revision
            `,[competitor.id],c);

            await q(`
                INSERT INTO marketplace_negotiation_events(
                    id,negotiation_id,actor_id,
                    action,previous_status,new_status,
                    price,note,revision
                )
                VALUES(
                    $1,$2,NULL,'CANCELLED',$3,
                    'CANCELLED',$4,$5,$6
                )
            `,[
                randomUUID(),
                competitor.id,
                competitor.status,
                competitor.current_price,
                'Listing reserved by another purchase',
                closed.revision
            ],c);

            await notify(
                c,
                competitor.buyer_id,
                'Purchase negotiation closed: '
                +l.item+' is no longer available'
            );
        }

        await notify(
            c,
            n.buyer_id,
            'Purchase confirmed for '+l.item+
            ' at INR '+n.current_price
        );

        await notify(
            c,
            n.seller_id,
            'Sale confirmed for '+l.item+
            ' at INR '+n.current_price
        );

        const [inventory]=await q(`
            SELECT id,status,revision
            FROM listings
            WHERE id=$1
        `,[l.id],c);

        if (!inventory || inventory.status!=='RESERVED')
            fail('Purchase inventory reservation failed',409);

        return {
            ...accepted,
            request_id:requestId,
            listing_status:inventory.status,
            current_listing_revision:inventory.revision,
            competing_negotiations_closed:competitors.length
        };
    });

    await refreshCommunity(u.community);

    return result;
}



@Get('marketplace/purchases')
async marketplacePurchases(
    @Headers('authorization') h:string,
    @Query() query:Record<string,unknown>
) {
    const u=await user(h);

    const allowed=[
        'direction','status','sort','page','limit'
    ];

    for(const [key,value] of Object.entries(query)){
        if(!allowed.includes(key))
            fail('Unsupported purchase filter: '+key);

        if(typeof value!=='string')
            fail('Invalid purchase filter: '+key);
    }

    const direction=String(query.direction??'ALL');
    const status=String(query.status??'ALL');
    const sort=String(query.sort??'NEWEST');

    if(!['ALL','BUYING','SELLING'].includes(direction))
        fail('Invalid purchase direction');

    if(![
        'ALL','ACCEPTED','HANDOVER_PENDING',
        'COMPLETED','CANCELLED'
    ].includes(status))
        fail('Invalid purchase status');

    const orders:Record<string,string>={
        NEWEST:'created_at DESC,id ASC',
        OLDEST:'created_at ASC,id ASC',
        PRICE_ASC:'price ASC,id ASC',
        PRICE_DESC:'price DESC,id ASC',
        RECENTLY_UPDATED:'updated_at DESC,id ASC'
    };

    if(!Object.prototype.hasOwnProperty.call(orders,sort))
        fail('Invalid purchase sort');

    const integer=(
        value:unknown,
        fallback:number,
        max:number
    )=>{
        if(value===undefined)
            return fallback;

        if(typeof value!=='string' ||
            !/^[0-9]+$/.test(value))
            fail('Invalid pagination value');

        const parsed=Number(value);

        if(!Number.isSafeInteger(parsed) ||
            parsed<1 || parsed>max)
            fail('Invalid pagination value');

        return parsed;
    };

    const page=integer(query.page,1,100000);
    const limit=integer(query.limit,20,100);

    const params:any[]=[u.community,u.id];

    const filters=[
        'r.community=$1',
        "r.origin='MARKETPLACE'",
        'e.marketplace_listing_id IS NOT NULL',
        '(e.borrower=$2 OR e.provider=$2)'
    ];

    if(direction==='BUYING')
        filters.push('e.borrower=$2');

    if(direction==='SELLING')
        filters.push('e.provider=$2');

    if(status!=='ALL'){
        params.push(status);
        filters.push('e.status=$'+params.length);
    }

    params.push(limit);
    const limitParam='$'+params.length;

    params.push((page-1)*limit);
    const offsetParam='$'+params.length;

    const order=orders[sort];

    const [result]=await q(`
        WITH filtered AS (
            SELECT
                e.id,
                e.request_id,
                e.marketplace_listing_id AS listing_id,
                n.id AS negotiation_id,
                e.borrower AS buyer_id,
                e.provider AS seller_id,
                buyer.name AS buyer_name,
                seller.name AS seller_name,
                r.item,
                r.description,
                e.price,
                l.currency,
                l.category,
                l.item_condition,
                e.status,
                l.status AS listing_status,
                n.status AS negotiation_status,
                n.listing_price AS original_listing_price,
                n.agreed_price,
                e.created_at,
                e.updated_at,
                e.handover_at,
                e.completed_at,
                e.cancelled_at,
                e.cancellation_reason,
                CASE
                    WHEN e.borrower=$2 THEN 'BUYING'
                    ELSE 'SELLING'
                END AS direction,
                EXISTS(
                    SELECT 1
                    FROM exchange_disputes d
                    WHERE d.exchange_id=e.id
                      AND d.status IN (
                          'OPEN','UNDER_REVIEW'
                      )
                ) AS has_active_dispute
            FROM exchanges e
            JOIN requests r ON r.id=e.request_id
            JOIN listings l
              ON l.id=e.marketplace_listing_id
            JOIN marketplace_negotiations n
              ON n.exchange_id=e.id
            JOIN "User" buyer ON buyer.id=e.borrower
            JOIN "User" seller ON seller.id=e.provider
            WHERE ${filters.join(' AND ')}
        ),
        paginated AS (
            SELECT *
            FROM filtered
            ORDER BY ${order}
            LIMIT ${limitParam}
            OFFSET ${offsetParam}
        )
        SELECT
            (SELECT count(*)::int FROM filtered)
                AS total,
            COALESCE(
                (
                    SELECT jsonb_agg(
                        to_jsonb(p)
                        ORDER BY ${order}
                    )
                    FROM paginated p
                ),
                '[]'::jsonb
            ) AS purchases
    `,params);

    const total=Number(result.total);

    return {
        purchases:result.purchases,
        pagination:{
            page,
            limit,
            total,
            total_pages:Math.ceil(total/limit),
            has_more:page*limit<total
        },
        filters:{direction,status,sort}
    };
}


@Get('marketplace/purchases/summary')
async marketplacePurchaseSummary(
    @Headers('authorization') h:string
) {
    const u=await user(h);

    const [summary]=await q(`
        SELECT
            count(*)::int AS total_transactions,

            count(*) FILTER(
                WHERE e.borrower=$2
            )::int AS total_purchases,

            count(*) FILTER(
                WHERE e.provider=$2
            )::int AS total_sales,

            count(*) FILTER(
                WHERE e.status IN (
                    'ACCEPTED','HANDOVER_PENDING'
                )
            )::int AS active_transactions,

            count(*) FILTER(
                WHERE e.status='COMPLETED'
            )::int AS completed_transactions,

            count(*) FILTER(
                WHERE e.status='CANCELLED'
            )::int AS cancelled_transactions,

            count(*) FILTER(
                WHERE e.status='COMPLETED'
                  AND e.borrower=$2
            )::int AS completed_purchases,

            count(*) FILTER(
                WHERE e.status='COMPLETED'
                  AND e.provider=$2
            )::int AS completed_sales,

            COALESCE(
                sum(e.price) FILTER(
                    WHERE e.status='COMPLETED'
                      AND e.borrower=$2
                ),0
            )::text AS completed_purchase_value,

            COALESCE(
                sum(e.price) FILTER(
                    WHERE e.status='COMPLETED'
                      AND e.provider=$2
                ),0
            )::text AS completed_sale_value,

            COALESCE(
                sum(e.price) FILTER(
                    WHERE e.status IN (
                        'ACCEPTED','HANDOVER_PENDING'
                    )
                    AND e.borrower=$2
                ),0
            )::text AS pending_purchase_value,

            COALESCE(
                sum(e.price) FILTER(
                    WHERE e.status IN (
                        'ACCEPTED','HANDOVER_PENDING'
                    )
                    AND e.provider=$2
                ),0
            )::text AS pending_sale_value

        FROM exchanges e
        JOIN requests r ON r.id=e.request_id

        WHERE r.community=$1
          AND r.origin='MARKETPLACE'
          AND e.marketplace_listing_id IS NOT NULL
          AND (
              e.borrower=$2 OR e.provider=$2
          )
    `,[u.community,u.id]);

    return {
        ...summary,
        currency:'INR',
        value_basis:'AGREED_TRANSACTION_PRICE'
    };
}



@Get('marketplace/purchases/:id')
async marketplacePurchaseDetails(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u=await user(h);

    const [purchase]=await q(`
        SELECT
            e.id,
            e.request_id,
            e.marketplace_listing_id AS listing_id,
            n.id AS negotiation_id,

            e.borrower AS buyer_id,
            e.provider AS seller_id,
            buyer.name AS buyer_name,
            seller.name AS seller_name,

            r.item,
            r.description,

            e.price,
            l.currency,

            n.listing_price AS original_listing_price,
            n.agreed_price,
            n.listing_revision AS agreed_listing_revision,
            n.revision AS negotiation_revision,

            n.status AS negotiation_status,
            n.created_at AS negotiation_created_at,
            n.accepted_at AS agreement_accepted_at,

            e.status,
            e.created_at,
            e.updated_at,
            e.handover_at,
            e.preparation_due_at,
            e.handover_prepared_at,
            e.receipt_due_at,
            e.receipt_overdue_at,

            CASE
                WHEN e.status='ACCEPTED'
                THEN COALESCE(
                    e.preparation_due_at,
                    e.created_at+interval '60 minutes'
                )<=clock_timestamp()
                ELSE false
            END AS preparation_deadline_passed,

            CASE
                WHEN e.status='HANDOVER_PENDING'
                THEN COALESCE(
                    e.receipt_due_at<=clock_timestamp(),
                    false
                )
                ELSE false
            END AS receipt_deadline_passed,

            e.completed_at,
            e.cancelled_at,
            e.cancellation_reason,

            l.status AS current_listing_status,
            l.price AS current_listing_price,
            l.revision AS current_listing_revision,
            l.category AS current_listing_category,
            l.item_condition AS current_item_condition,

            CASE
                WHEN e.borrower=$3 THEN 'BUYING'
                ELSE 'SELLING'
            END AS direction,

            EXISTS(
                SELECT 1
                FROM exchange_disputes d
                WHERE d.exchange_id=e.id
                  AND d.status IN (
                      'OPEN','UNDER_REVIEW'
                  )
            ) AS has_active_dispute,

            (
                SELECT count(*)::int
                FROM marketplace_negotiation_events ne
                WHERE ne.negotiation_id=n.id
            ) AS negotiation_event_count,

            (
                SELECT count(*)::int
                FROM exchange_events ev
                WHERE ev.exchange_id=e.id
            ) AS exchange_event_count,

            (
                SELECT count(*)::int
                FROM exchange_disputes d
                WHERE d.exchange_id=e.id
            ) AS dispute_count

        FROM exchanges e

        JOIN requests r
          ON r.id=e.request_id

        JOIN listings l
          ON l.id=e.marketplace_listing_id

        JOIN marketplace_negotiations n
          ON n.exchange_id=e.id

        JOIN "User" buyer
          ON buyer.id=e.borrower

        JOIN "User" seller
          ON seller.id=e.provider

        WHERE e.id=$1
          AND r.community=$2
          AND r.origin='MARKETPLACE'
          AND e.intent='BUY'
          AND (
              e.borrower=$3 OR e.provider=$3
          )
    `,[id,u.community,u.id]);

    if(!purchase)
        fail('Purchase not found',404);

    return {
        ...purchase,
        value_basis:'AGREED_TRANSACTION_PRICE',
        payment_verified:false,
        can_cancel:purchase.status==='ACCEPTED',
        can_prepare_handover:
            purchase.status==='ACCEPTED'
            && purchase.seller_id===u.id
            && !purchase.preparation_deadline_passed
            && purchase.current_listing_status==='RESERVED',
        can_confirm_receipt:
            purchase.status==='HANDOVER_PENDING'
            && purchase.buyer_id===u.id
            && !purchase.has_active_dispute
            && purchase.current_listing_status==='RESERVED'
    };
}


@Get('marketplace/purchases/:id/timeline')
async marketplacePurchaseTimeline(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Query() query:Record<string,unknown>
) {
    const u=await user(h);

    for(const [key,value] of Object.entries(query)){
        if(!['page','limit','source'].includes(key))
            fail('Unsupported timeline filter: '+key);

        if(typeof value!=='string')
            fail('Invalid timeline filter: '+key);
    }

    const integer=(
        value:unknown,
        fallback:number,
        max:number
    )=>{
        if(value===undefined)
            return fallback;

        if(typeof value!=='string'
            || !/^[0-9]+$/.test(value))
            fail('Invalid pagination value');

        const parsed=Number(value);

        if(!Number.isSafeInteger(parsed)
            || parsed<1 || parsed>max)
            fail('Invalid pagination value');

        return parsed;
    };

    const page=integer(query.page,1,100000);
    const limit=integer(query.limit,50,100);
    const source=String(query.source??'ALL');

    if(!['ALL','NEGOTIATION','EXCHANGE'].includes(source))
        fail('Invalid timeline source');

    const [purchase]=await q(`
        SELECT
            e.id,
            e.status,
            e.price,
            e.marketplace_listing_id AS listing_id,
            n.id AS negotiation_id,
            n.status AS negotiation_status,
            r.item,
            e.borrower AS buyer_id,
            e.provider AS seller_id,
            l.currency
        FROM exchanges e
        JOIN requests r ON r.id=e.request_id
        JOIN listings l ON l.id=e.marketplace_listing_id
        JOIN marketplace_negotiations n
          ON n.exchange_id=e.id
        WHERE e.id=$1
          AND r.community=$2
          AND r.origin='MARKETPLACE'
          AND e.intent='BUY'
          AND (
              e.borrower=$3 OR e.provider=$3
          )
    `,[id,u.community,u.id]);

    if(!purchase)
        fail('Purchase not found',404);

    const [result]=await q(`
        WITH events AS (

            SELECT
                ne.id,
                'NEGOTIATION'::text AS source,
                ne.action AS event_type,
                ne.actor_id,
                COALESCE(a.name,'System') AS actor_name,
                ne.previous_status,
                ne.new_status,
                ne.price,
                ne.note,
                ne.revision,
                ne.created_at,

                jsonb_build_object(
                    'negotiation_id',ne.negotiation_id
                ) AS details,

                0 AS source_priority,

                ne.revision AS event_order

            FROM marketplace_negotiation_events ne

            LEFT JOIN "User" a
              ON a.id=ne.actor_id

            WHERE ne.negotiation_id=$1

            UNION ALL

            SELECT
                ev.id,
                'EXCHANGE'::text AS source,
                ev.event_type,
                ev.actor_id,
                COALESCE(a.name,'System') AS actor_name,
                ev.previous_status,
                ev.new_status,
                NULL::integer AS price,
                NULL::text AS note,
                NULL::integer AS revision,
                ev.created_at,
                ev.details,
                1 AS source_priority,
                CASE
                    WHEN ev.event_type='EXCHANGE_ACCEPTED'
                    THEN 0
                    ELSE 1
                END AS event_order

            FROM exchange_events ev

            LEFT JOIN "User" a
              ON a.id=ev.actor_id

            WHERE ev.exchange_id=$2

        ),

        filtered AS (
            SELECT *
            FROM events
            WHERE $3='ALL' OR source=$3
        ),

        paginated AS (
            SELECT *
            FROM filtered
            ORDER BY
                created_at ASC,
                source_priority ASC,
                event_order ASC,
                id ASC
            LIMIT $4 OFFSET $5
        )

        SELECT
            (SELECT count(*)::int FROM filtered)
                AS total,

            COALESCE(
                (
                    SELECT jsonb_agg(
                        to_jsonb(p)
                        -'source_priority'
                        -'event_order'
                        ORDER BY
                            created_at ASC,
                            source_priority ASC,
                            event_order ASC,
                            id ASC
                    )
                    FROM paginated p
                ),
                '[]'::jsonb
            ) AS events

    `,[
        purchase.negotiation_id,
        purchase.id,
        source,
        limit,
        (page-1)*limit
    ]);

    const total=Number(result.total);

    return {
        purchase,
        events:result.events,
        filters:{source},
        pagination:{
            page,
            limit,
            total,
            total_pages:Math.ceil(total/limit),
            has_more:page*limit<total
        }
    };
}


@Get('marketplace/negotiations/:id/history')
async marketplaceNegotiationHistory(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u = await user(h);

    const [negotiation] = await q(`
        SELECT n.id
        FROM marketplace_negotiations n
        JOIN listings l ON l.id=n.listing_id
        WHERE n.id=$1
          AND n.community=$2
          AND l.community=$2
          AND (
              n.buyer_id=$3
              OR n.seller_id=$3
          )
    `,[id,u.community,u.id]);

    if (!negotiation)
        fail('Negotiation not found',404);

    return q(`
        SELECT
            ev.id,
            ev.negotiation_id,
            ev.actor_id,
            COALESCE(a.name,'System') AS actor_name,
            ev.action,
            ev.previous_status,
            ev.new_status,
            ev.price,
            ev.note,
            ev.revision,
            ev.created_at
        FROM marketplace_negotiation_events ev
        LEFT JOIN "User" a ON a.id=ev.actor_id
        WHERE ev.negotiation_id=$1
        ORDER BY ev.revision ASC
    `,[id]);
}


@Get('marketplace/listings/:id')
async marketplaceListingDetails(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u = await user(h);

    const [listing] = await q(`
        SELECT
            l.id,l.owner,l.community,l.item,
            l.description,l.price,l.kind,l.status,
            l.category,l.item_condition,
            l.negotiable,l.currency,l.revision,
            l.created_at,l.updated_at,
            l.sold_at,l.cancelled_at,l.archived_at,
            u.name AS owner_name
        FROM listings l
        JOIN "User" u ON u.id=l.owner
        WHERE l.id=$1
          AND l.community=$2
          AND l.kind IN ('SALE','WANTED')
          AND (
              l.owner=$3
              OR l.status='OPEN'
          )
    `,[id,u.community,u.id]);

    if (!listing)
        fail('Marketplace listing not found',404);

    return {
        ...listing,
        is_owner:listing.owner===u.id
    };
}


@Patch('marketplace/listings/:id')
async editMarketplaceListing(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u = await user(h);

    if (!b || typeof b !== 'object' || Array.isArray(b))
        fail('Invalid listing update');

    const allowed = [
        'revision','item','description','price',
        'category','item_condition','negotiable'
    ];

    for (const key of Object.keys(b)) {
        if (!allowed.includes(key))
            fail('Field cannot be updated: '+key);
    }

    if (!Number.isInteger(b.revision) || b.revision<1)
        fail('Valid listing revision required');

    const fields = Object.keys(b).filter(
        key => key !== 'revision'
    );

    if (!fields.length)
        fail('No editable fields supplied');

    const categories = [
        'ELECTRONICS','BOOKS_STUDY','FURNITURE',
        'CLOTHING','SPORTS','STATIONERY','KITCHEN',
        'TOOLS','PERSONAL_CARE','ACCESSORIES','OTHER'
    ];

    const conditions = [
        'NEW','LIKE_NEW','GOOD','FAIR',
        'POOR','UNSPECIFIED'
    ];

    const result = await tx(async c => {
        const [listing] = await q(`
            SELECT id,owner,community,kind,status,
                   item,description,price,category,
                   item_condition,negotiable,revision
            FROM listings
            WHERE id=$1
              AND community=$2
              AND kind IN ('SALE','WANTED')
            FOR UPDATE
        `,[id,u.community],c);

        if (!listing)
            fail('Marketplace listing not found',404);

        if (listing.owner!==u.id)
            fail('Only the listing owner can edit it',403);

        if (listing.status!=='OPEN')
            fail('Only open listings can be edited',409);

        if (listing.revision!==b.revision)
            fail('Listing has changed. Refresh and retry.',409);

        const next = {...listing};

        if ('item' in b) {
            if (typeof b.item!=='string' ||
                !b.item.trim() || b.item.trim().length>100)
                fail('Item must contain 1-100 characters');

            next.item=b.item.trim();
        }

        if ('description' in b) {
            if (typeof b.description!=='string' ||
                !b.description.trim() ||
                b.description.trim().length>500)
                fail('Description must contain 1-500 characters');

            next.description=b.description.trim();
        }

        if ('price' in b) {
            if (!Number.isInteger(b.price) ||
                b.price<0 || b.price>10000000)
                fail('Invalid listing price');

            next.price=b.price;
        }

        if ('category' in b) {
            if (!categories.includes(b.category))
                fail('Invalid marketplace category');

            next.category=b.category;
        }

        if ('item_condition' in b) {
            if (!conditions.includes(b.item_condition))
                fail('Invalid item condition');

            if (listing.kind==='WANTED' &&
                b.item_condition!=='UNSPECIFIED')
                fail('Wanted listings cannot specify item condition');

            next.item_condition=b.item_condition;
        }

        if ('negotiable' in b) {
            if (typeof b.negotiable!=='boolean')
                fail('Negotiable must be a boolean');

            next.negotiable=b.negotiable;
        }

        const changed = fields.some(
            key => next[key]!==listing[key]
        );

        if (!changed)
            fail('No listing changes detected');

        const textChanged =
            next.item!==listing.item ||
            next.description!==listing.description ||
            next.category!==listing.category ||
            next.item_condition!==listing.item_condition;

        const [updated] = await q(`
            UPDATE listings
            SET item=$2,
                description=$3,
                price=$4,
                category=$5,
                item_condition=$6,
                negotiable=$7,
                embedding=CASE
                    WHEN $8::boolean THEN NULL
                    ELSE embedding
                END,
                embedding_model=CASE
                    WHEN $8::boolean THEN NULL
                    ELSE embedding_model
                END,
                revision=revision+1,
                updated_at=now()
            WHERE id=$1
            RETURNING id,owner,community,item,
                      description,price,kind,status,
                      category,item_condition,
                      negotiable,currency,revision,
                      created_at,updated_at
        `,[
            id,next.item,next.description,next.price,
            next.category,next.item_condition,
            next.negotiable,textChanged
        ],c);

        return updated;
    });

    await refreshCommunity(u.community);

    return result;
}

private async closeMarketplaceListing(
    h:string,
    id:string,
    b:any,
    target:'CANCELLED'|'ARCHIVED'
) {
    const u = await user(h);

    if (!b || typeof b!=='object' || Array.isArray(b))
        fail('Invalid listing action');

    if (Object.keys(b).some(key=>key!=='revision'))
        fail('Unsupported listing action field');

    if (!Number.isInteger(b.revision) || b.revision<1)
        fail('Valid listing revision required');

    const result = await tx(async c => {
        const [listing] = await q(`
            SELECT id,owner,community,kind,status,revision
            FROM listings
            WHERE id=$1
              AND community=$2
              AND kind IN ('SALE','WANTED')
            FOR UPDATE
        `,[id,u.community],c);

        if (!listing)
            fail('Marketplace listing not found',404);

        if (listing.owner!==u.id)
            fail('Only the listing owner can manage it',403);

        if (listing.revision!==b.revision)
            fail('Listing has changed. Refresh and retry.',409);

        const eligible = target==='CANCELLED'
            ? listing.status==='OPEN'
            : ['OPEN','CANCELLED','EXPIRED'].includes(
                listing.status
              );

        if (!eligible)
            fail('Listing cannot be changed from its current status',409);

        const [updated] = await q(`
            UPDATE listings
            SET status=$2,
                cancelled_at=CASE
                    WHEN $2='CANCELLED' THEN now()
                    ELSE cancelled_at
                END,
                archived_at=CASE
                    WHEN $2='ARCHIVED' THEN now()
                    ELSE archived_at
                END,
                revision=revision+1,
                updated_at=now()
            WHERE id=$1
            RETURNING id,owner,community,item,
                      description,price,kind,status,
                      category,item_condition,
                      negotiable,currency,revision,
                      created_at,updated_at,
                      cancelled_at,archived_at
        `,[id,target],c);

        return updated;
    });

    await refreshCommunity(u.community);

    return result;
}

@Post('marketplace/listings/:id/cancel')
async cancelMarketplaceListing(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    return this.closeMarketplaceListing(
        h,id,b,'CANCELLED'
    );
}

@Post('marketplace/listings/:id/archive')
async archiveMarketplaceListing(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    return this.closeMarketplaceListing(
        h,id,b,'ARCHIVED'
    );
}

@Get('availability')
async availability(@Headers('authorization') h:string) {
    const u = await user(h);

    return q(`
        SELECT l.id,l.item,l.description,l.price,
               l.owner,l.available_from,l.expires_at,
               u.name AS owner_name,
               CASE
                   WHEN l.available_from>now()
                   THEN 'SCHEDULED'
                   ELSE 'AVAILABLE'
               END AS availability_status
        FROM listings l
        JOIN "User" u ON u.id=l.owner
        WHERE l.community=$1
          AND l.kind='AVAILABLE'
          AND l.status='OPEN'
          AND l.expires_at>now()
          AND NOT EXISTS (
              SELECT 1 FROM availability_reservations a
              WHERE a.listing_id=l.id
              AND a.status IN ('PENDING','CONFIRMED','ACTIVE')
          )
        ORDER BY l.available_from
        LIMIT 100
    `,[u.community]);
}

@Get('availability/mine')
async myAvailability(@Headers('authorization') h:string) {
    const u = await user(h);

    return q(`
        SELECT l.id,l.item,l.description,l.price,
               l.available_from,l.expires_at,
               l.status,l.created_at,l.updated_at,
               CASE
                   WHEN l.status<>'OPEN' THEN l.status
                   WHEN l.expires_at<=now() THEN 'EXPIRED'
                   WHEN EXISTS (
                       SELECT 1
                       FROM availability_reservations a
                       WHERE a.listing_id=l.id
                       AND a.status IN (
                           'PENDING','CONFIRMED','ACTIVE'
                       )
                   ) THEN 'RESERVED'
                   WHEN l.available_from>now() THEN 'SCHEDULED'
                   ELSE 'AVAILABLE'
               END AS availability_status
        FROM listings l
        WHERE l.owner=$1
          AND l.community=$2
          AND l.kind='AVAILABLE'
        ORDER BY l.created_at DESC
        LIMIT 100
    `,[u.id,u.community]);
}

@Patch('availability/:id/extend')
async extendAvailability(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u = await user(h);
    const hours = num(b.hours,1,720);

    const [listing] = await q(`
        UPDATE listings
        SET expires_at=expires_at+$4::int*interval '1 hour',
            updated_at=now()
        WHERE id=$1
          AND owner=$2
          AND community=$3
          AND kind='AVAILABLE'
          AND status='OPEN'
          AND expires_at>now()
          AND expires_at+$4::int*interval '1 hour'
              <=now()+interval '60 days'
        RETURNING id,available_from,expires_at,status
    `,[id,u.id,u.community,hours]);

    if (!listing)
        fail('Availability cannot be extended',409);

    await refreshCommunity(u.community);
    return listing;
}

@Post('availability/:id/cancel')
async cancelAvailability(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u = await user(h);

    await tx(async c => {
        const [l] = await q(`
            SELECT id,status,expires_at
            FROM listings
            WHERE id=$1
              AND owner=$2
              AND community=$3
              AND kind='AVAILABLE'
            FOR UPDATE
        `,[id,u.id,u.community],c);

        if (!l) fail('Availability not found',404);

        if (l.status!=='OPEN' ||
            new Date(l.expires_at)<=new Date())
            fail('Availability is not open',409);

        const active = await q(`
            SELECT id
            FROM availability_reservations
            WHERE listing_id=$1
              AND status IN (
                  'PENDING','CONFIRMED','ACTIVE'
              )
        `,[id],c);

        if (active.length)
            fail('Resolve active reservation first',409);

        await q(`
            UPDATE listings
            SET status='CANCELLED',
                cancelled_at=now(),
                updated_at=now()
            WHERE id=$1
        `,[id],c);
    });

    await refreshCommunity(u.community);
    return {ok:true};
}


@Post('availability/:id/reserve')
async reserveAvailability(
    @Headers('authorization') h:string,
    @Param('id') id:string,
    @Body() b:any
) {
    const u=await user(h);
    const requestId=str(b.request_id,100);
    const reservationId=randomUUID();

    await tx(async c=>{
        const [r]=await q(`
            SELECT * FROM requests
            WHERE id=$1 AND owner=$2 AND community=$3
            FOR UPDATE
        `,[requestId,u.id,u.community],c);

        if(!r || r.status!=='OPEN' || r.intent!=='BORROW')
            fail('Borrow request unavailable',409);

        const [l]=await q(`
            SELECT * FROM listings
            WHERE id=$1 AND community=$2
            FOR UPDATE
        `,[id,u.community],c);

        if(!l || l.owner===u.id ||
           l.kind!=='AVAILABLE' || l.status!=='OPEN')
            fail('Resource unavailable',409);

        if(r.budget!==null && l.price>r.budget)
            fail('Resource exceeds request budget',409);

        const from=new Date();
        const until=new Date(
            from.getTime()+r.hours*3600000
        );

        if(!l.available_from || !l.expires_at ||
           new Date(l.available_from)>from ||
           new Date(l.expires_at)<until)
            fail('Insufficient availability duration',409);

        const existing=await q(`
            SELECT id FROM availability_reservations
            WHERE (listing_id=$1 OR request_id=$2)
            AND status IN ('PENDING','CONFIRMED','ACTIVE')
        `,[id,requestId],c);

        if(existing.length)
            fail('Active reservation already exists',409);

        await q(`
            INSERT INTO availability_reservations(
                id,listing_id,request_id,requester,
                reserved_from,reserved_until
            ) VALUES($1,$2,$3,$4,$5,$6)
        `,[
            reservationId,id,requestId,u.id,from,until
        ],c);

        await notify(
            c,l.owner,
            'New reservation request for '+l.item
        );
    });

    await refreshCommunity(u.community);
    return {id:reservationId,status:'PENDING'};
}

@Get('reservations')
async reservations(@Headers('authorization') h:string) {
    const u=await user(h);

    return q(`
        SELECT a.*,l.item,l.price,
               l.owner AS provider,
               p.name AS provider_name,
               b.name AS requester_name
        FROM availability_reservations a
        JOIN listings l ON l.id=a.listing_id
        JOIN "User" p ON p.id=l.owner
        JOIN "User" b ON b.id=a.requester
        WHERE l.community=$1
        AND (a.requester=$2 OR l.owner=$2)
        ORDER BY a.created_at DESC
        LIMIT 100
    `,[u.community,u.id]);
}

@Post('reservations/:id/confirm')
async confirmReservation(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u=await user(h);
    const exchangeId=randomUUID();

    await tx(async c=>{
        const [ref]=await q(`
            SELECT a.request_id,a.listing_id
            FROM availability_reservations a
            JOIN listings l ON l.id=a.listing_id
            WHERE a.id=$1 AND l.owner=$2
            AND l.community=$3
        `,[id,u.id,u.community],c);

        if(!ref) fail('Reservation not found',404);

        const [r]=await q(`
            SELECT * FROM requests
            WHERE id=$1 FOR UPDATE
        `,[ref.request_id],c);

        const [l]=await q(`
            SELECT * FROM listings
            WHERE id=$1 FOR UPDATE
        `,[ref.listing_id],c);

        const [a]=await q(`
            SELECT * FROM availability_reservations
            WHERE id=$1 FOR UPDATE
        `,[id],c);

        if(a.status!=='PENDING' ||
           r.status!=='OPEN' ||
           l.status!=='OPEN')
            fail('Reservation unavailable',409);

        const from=new Date();
        const until=new Date(
            from.getTime()+r.hours*3600000
        );

        if(new Date(a.reserved_until)<=from ||
           new Date(l.available_from)>from ||
           new Date(l.expires_at)<until)
            fail('Reservation window unavailable',409);

        await q(`
            INSERT INTO exchanges(
                id,request_id,borrower,provider,
                intent,price,hours
            ) VALUES($1,$2,$3,$4,'BORROW',$5,$6)
        `,[
            exchangeId,r.id,a.requester,
            l.owner,l.price,r.hours
        ],c);

        await q(`
            INSERT INTO exchange_events(
                id,exchange_id,actor_id,
                event_type,new_status,details
            )
            VALUES(
                $1,$2,$3,
                'EXCHANGE_ACCEPTED',
                'ACCEPTED',$4::jsonb
            )
        `,[
            randomUUID(),exchangeId,u.id,
            JSON.stringify({
                source:'RESERVATION',
                reservation_id:id,
                listing_id:l.id
            })
        ],c);

        await q(`
            UPDATE availability_reservations
            SET status='CONFIRMED',
                reserved_from=$2,
                reserved_until=$3,
                updated_at=now()
            WHERE id=$1
        `,[id,from,until],c);

        await q(`
            UPDATE requests SET status='MATCHED'
            WHERE id=$1
        `,[r.id],c);

        await q(`
            UPDATE offers SET status='REJECTED'
            WHERE request_id=$1 AND status='OPEN'
        `,[r.id],c);

        await notify(
            c,a.requester,
            'Reservation confirmed: '+l.item
        );
    });

    await refreshCommunity(u.community);
    return {id:exchangeId,status:'CONFIRMED'};
}

@Post('reservations/:id/cancel')
async cancelReservation(
    @Headers('authorization') h:string,
    @Param('id') id:string
) {
    const u=await user(h);

    await tx(async c=>{
        const [a]=await q(`
            SELECT a.*,l.owner,l.item
            FROM availability_reservations a
            JOIN listings l ON l.id=a.listing_id
            WHERE a.id=$1 AND l.community=$2
            AND (a.requester=$3 OR l.owner=$3)
            FOR UPDATE OF a
        `,[id,u.community,u.id],c);

        if(!a) fail('Reservation not found',404);

        if(a.status!=='PENDING')
            fail('Only pending reservations can be cancelled',409);

        await q(`
            UPDATE availability_reservations
            SET status='CANCELLED',updated_at=now()
            WHERE id=$1
        `,[id],c);

        await notify(
            c,
            u.id===a.requester?a.owner:a.requester,
            'Reservation cancelled: '+a.item
        );
    });

    await refreshCommunity(u.community);
    return {ok:true};
}

@Get('requests/:id/matches')
async matches(
    @Headers('authorization') h: string,
    @Param('id') id: string
) {
    const u = await user(h);

    const [r] = await q(
        `SELECT id, item, description, intent, budget,
                hours, status, embedding::text AS embedding,
                embedding_model
         FROM requests
         WHERE id=$1 AND owner=$2 AND community=$3 AND origin='COMMUNITY'`,
        [id, u.id, u.community]
    );

    if (!r) fail('Not found', 404);
    if (r.status !== 'OPEN') return [];

    let requestVector =
        r.embedding_model === EMBEDDING_MODEL
            ? r.embedding
            : null;

    if (!requestVector) {
        requestVector = await saveEmbedding(
            'requests',
            r.id,
            r.item
        );
    }

    const filters = [
        u.community,
        u.id,
        r.intent === 'BUY' ? 'SALE' : 'AVAILABLE',
        r.budget,
        r.hours
    ];

    const candidates = await q(
        `SELECT l.id, l.community, l.owner, l.item,
                l.description, l.price, l.kind,
                l.expires_at, l.status, l.created_at,
                l.revision,
                u.name AS owner_name,
                l.embedding_model,
                l.embedding IS NOT NULL AS has_embedding
         FROM listings l
         JOIN "User" u ON u.id=l.owner
         WHERE l.community=$1
           AND l.owner<>$2
           AND l.status='OPEN'
           AND l.kind=$3
           AND (
               l.kind <> 'AVAILABLE' OR
               l.available_from <= now()
           )
           AND NOT EXISTS (
               SELECT 1
               FROM availability_reservations a
               WHERE a.listing_id=l.id
                 AND a.status IN (
                     'PENDING','CONFIRMED','ACTIVE'
                 )
           )
           AND ($4::int IS NULL OR l.price<=$4)
           AND (
               l.expires_at IS NULL OR
               l.expires_at > now()
           )
           AND (
               l.kind <> 'AVAILABLE' OR
               l.expires_at IS NULL OR
               l.expires_at >=
                   now() + $5::int * interval '1 hour'
           )
         ORDER BY l.created_at DESC
         LIMIT 100`,
        filters
    );

    const missing = candidates.filter(
        l => !l.has_embedding ||
             l.embedding_model !== EMBEDDING_MODEL
    );

    if (requestVector && missing.length) {
        try {
            const response = await fetch(
                process.env.AI_URL + '/embed',
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        texts: missing.map(
                            l => 'search_document: ' +
                            (l.item + ' ' + l.description)
                                .slice(0, 900)
                        )
                    }),
                    signal: AbortSignal.timeout(50000)
                }
            );

            if (response.ok) {
                const data: any = await response.json();

                if (data.model === EMBEDDING_MODEL) {
                    for (let i = 0; i < missing.length; i++) {
                        const v = data.embeddings?.[i];

                        if (
                            Array.isArray(v) &&
                            v.length === 768 &&
                            v.every(
                                (x: unknown) =>
                                    typeof x === 'number' &&
                                    Number.isFinite(x)
                            )
                        ) {
                            await q(
                                `UPDATE listings
                                 SET embedding=$2::vector,
                                     embedding_model=$3
                                 WHERE id=$1
                                   AND revision=$4
                                   AND status='OPEN'`,
                                [
                                    missing[i].id,
                                    JSON.stringify(v),
                                    EMBEDDING_MODEL,
                                    missing[i].revision
                                ]
                            );
                        }
                    }
                }
            }
        } catch {
            // Keyword fallback remains available.
        }
    }

    const similarities = new Map<string, number>();

    if (requestVector && candidates.length) {
        const rows = await q(
            `SELECT id,revision,
                    1 - (embedding <=> $1::vector)
                    AS similarity
             FROM listings
             WHERE community=$2
               AND id=ANY($3::text[])
               AND embedding IS NOT NULL
               AND embedding_model=$4
               AND status='OPEN'`,
            [
                requestVector,
                u.community,
                candidates.map(l => l.id),
                EMBEDDING_MODEL
            ]
        );

        for (const row of rows) {
            const value = Number(row.similarity);

            const snapshot = candidates.find(
                l => l.id === row.id
            );

            if (snapshot &&
                snapshot.revision === row.revision &&
                row.similarity !== null &&
                Number.isFinite(value)) {
                similarities.set(
                    row.id,
                    Math.max(0, Math.min(1, value))
                );
            }
        }
    }

    const [currentRequest] = await q(`
        SELECT id
        FROM requests
        WHERE id=$1
          AND owner=$2
          AND community=$3
          AND origin='COMMUNITY'
          AND status='OPEN'
          AND NOT EXISTS (
              SELECT 1 FROM availability_reservations a
              WHERE a.request_id=$1
                AND a.status IN (
                    'PENDING','CONFIRMED','ACTIVE'
                )
          )
    `,[r.id,u.id,u.community]);

    if (!currentRequest || !candidates.length)
        return [];

    const currentListings = await q(`
        SELECT l.id,l.revision,l.item,l.description,
               l.price,l.kind
        FROM listings l
        WHERE l.community=$1
          AND l.owner<>$2
          AND l.kind=$3
          AND l.status='OPEN'
          AND ($4::int IS NULL OR l.price<=$4)
          AND l.id=ANY($6::text[])
          AND (
              l.expires_at IS NULL OR l.expires_at>now()
          )
          AND (
              l.kind<>'AVAILABLE' OR (
                  l.available_from<=now()
                  AND l.expires_at>=
                      now()+$5::int*interval '1 hour'
              )
          )
          AND NOT EXISTS (
              SELECT 1 FROM availability_reservations a
              WHERE a.listing_id=l.id
                AND a.status IN (
                    'PENDING','CONFIRMED','ACTIVE'
                )
          )
    `,[...filters,candidates.map(l=>l.id)]);

    const currentById = new Map(
        currentListings.map(l=>[l.id,l])
    );

    const validCandidates = candidates.filter(l=>{
        const current = currentById.get(l.id);

        return current &&
            current.revision===l.revision &&
            current.item===l.item &&
            current.description===l.description &&
            current.price===l.price &&
            current.kind===l.kind;
    });

    const queryWords = normalizedWords(r.item);

    return validCandidates.map(l => {
        const listingWords = normalizedWords(
            l.item + ' ' + l.description
        );

        const keyword = [...queryWords]
            .filter(w => listingWords.has(w))
            .length / Math.max(1, queryWords.size);

        const semantic = similarities.get(l.id);

        const score = semantic === undefined
            ? keyword
            : 0.75 * semantic + 0.25 * keyword;

        const eligible =
            keyword >= 0.5 ||
            (semantic !== undefined && semantic >= 0.65);

        const {
            has_embedding,
            embedding_model,
            ...listing
        } = l;

        return {
            ...listing,
            score: Number(score.toFixed(4)),
            semantic_score: semantic ?? null,
            keyword_score: keyword,
            matching_mode: semantic === undefined
                ? 'KEYWORD'
                : 'HYBRID',
            eligible,
            reason: semantic === undefined
                ? 'Compatible community, intent, budget and keyword overlap'
                : 'Semantic similarity, keyword overlap and availability checks'
        };
    })
    .filter(l => l.eligible)
    .sort((a, b) => b.score - a.score)
    .slice(0, 20)
    .map(({eligible, ...listing}) => listing);
}

@Get('notifications') async notifications(@Headers('authorization') h:string){const u=await user(h);return q('SELECT * FROM notifications WHERE recipient=$1 ORDER BY created_at DESC LIMIT 100',[u.id])}
@Post('notifications/read') async read(@Headers('authorization') h:string){const u=await user(h);await q('UPDATE notifications SET read_at=now() WHERE recipient=$1 AND read_at IS NULL',[u.id]);return {ok:true}}
@Get('demand') async demand(@Headers('authorization') h:string){const u=await user(h);return q("SELECT lower(item) AS item,count(*)::int AS demand FROM requests WHERE community=$1 AND origin='COMMUNITY' AND created_at>now()-interval '30 days' GROUP BY lower(item) ORDER BY demand DESC LIMIT 20",[u.community])}
}
@Module({controllers:[Api]}) class AppModule{}
async function main(){const app=await NestFactory.create(AppModule);app.use(helmet());

app.enableCors({
    origin:[
        'http://localhost:3000',
        'http://127.0.0.1:3000'
    ],
    exposedHeaders:[
        'Retry-After',
        'RateLimit',
        'RateLimit-Policy',
        'RateLimit-Limit',
        'RateLimit-Remaining',
        'RateLimit-Reset',
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
        'X-RateLimit-Reset'
    ],
    maxAge:600
});

app.use(rateLimit({
    windowMs:60000,
    limit:180,
    standardHeaders:'draft-7',
    legacyHeaders:true,

    skip:(req)=>req.method==='OPTIONS',

    handler:(_req,res)=>{
        console.warn(
            '[RateLimit] Request allowance exhausted'
        );

        res.status(429).json({
            statusCode:429,
            error:'Too Many Requests',
            message:
                'Too many requests. Please wait before retrying.'
        });
    }
}));

SwaggerModule.setup('docs',app,SwaggerModule.createDocument(app,new DocumentBuilder().setTitle('CigHive').setVersion('0.1').addBearerAuth().build()));io=new Server(app.getHttpServer(),{cors:{origin:['http://localhost:3000','http://127.0.0.1:3000']}});io.use(async(socket,next)=>{
    try{
        const authToken=socket.handshake.auth?.token;

        if(typeof authToken!=='string')
            throw Error('Unauthorized');

        const claims=jwt.verify(
            authToken,
            secret,
            {algorithms:['HS256']}
        ) as jwt.JwtPayload;

        if(!claims.exp || !claims.sub)
            throw Error('Unauthorized');

        const member=await user('Bearer '+authToken,true);

        socket.data.memberId=member.id;
        socket.data.community=member.community;
        socket.data.role=member.role;
        socket.data.expiresAt=claims.exp*1000;

        next();

    }catch{
        next(new Error('Unauthorized'));
    }
});

io.on('connection',socket=>{

    socket.join('member:'+socket.data.memberId);
    socket.join('community:'+socket.data.community);

    if(socket.data.role==='ADMIN'){
        socket.join('admin:'+socket.data.community);
    }

    const remaining=Math.max(
        0,
        socket.data.expiresAt-Date.now()
    );

    const expiryTimer=setTimeout(
        ()=>socket.disconnect(true),
        remaining
    );

    socket.once('disconnect',()=>{
        clearTimeout(expiryTimer);
    });
});

async function deliverScopedRefresh(raw:string){

    if(raw.length>1024)return;

    let event:RefreshEvent;

    try{
        event=JSON.parse(raw);
    }catch{
        return;
    }

    if(
        !event ||
        event.version!==1 ||
        !['MEMBER','COMMUNITY','ADMIN'].includes(event.scope) ||
        !validRefreshTarget(event.target)
    )return;

    const prefix={
        MEMBER:'member:',
        COMMUNITY:'community:',
        ADMIN:'admin:'
    }[event.scope];

    const sockets=await io.in(
        prefix+event.target
    ).fetchSockets();

    if(!sockets.length)return;

    const ids=[
        ...new Set(
            sockets.map(socket=>socket.data.memberId)
        )
    ];

    const members=await q(
        `SELECT m.member_id AS id,m.community_id AS community,
            CASE WHEN m.role='OWNER' OR (m.role='ADMIN' AND u.role='ADMIN') THEN 'ADMIN' ELSE 'USER' END AS role
          FROM community_memberships m JOIN "User" u ON u.id=m.member_id WHERE m.member_id=ANY($1::text[])
          UNION ALL SELECT id,'__onboarding__','USER' FROM "User" WHERE id=ANY($1::text[])`,
        [ids]
    );

    const current=new Map(
        members.map(member=>[member.id+':'+member.community,member])
    );

    for(const socket of sockets){

        const member=current.get(
            socket.data.memberId+':'+socket.data.community
        );

        if(!member){
            // A deleted account needs a final identity check to clear its
            // browser cache. The event contains no member data.
            socket.emit('refresh');
            socket.disconnect(true);
            continue;
        }

        if(
            socket.data.expiresAt<=Date.now() ||
            member.community!==socket.data.community ||
            member.role!==socket.data.role
        ){
            socket.disconnect(true);
            continue;
        }

        const authorized=
            event.scope==='MEMBER'
                ? member.id===event.target
                : event.scope==='COMMUNITY'
                    ? member.community===event.target
                    : member.community===event.target
                      && member.role==='ADMIN';

        if(authorized){
            socket.emit('refresh');
        }
    }
}

const sub=redis.duplicate();

await sub.subscribe(REFRESH_CHANNEL);

sub.on('message',(channel,message)=>{

    if(channel===REFRESH_CHANNEL){
        void deliverScopedRefresh(message).catch(()=>{
            console.warn('Scoped refresh delivery failed');
        });
    }
});await app.listen(4000,'0.0.0.0')}
main();
