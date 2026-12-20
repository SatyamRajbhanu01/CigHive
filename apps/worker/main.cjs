const {Queue,Worker}=require('bullmq');const Redis=require('ioredis');const {Pool}=require('pg');const {randomUUID}=require('crypto');
const connection=new Redis({
    host:process.env.REDIS_HOST,
    maxRetriesPerRequest:null
});

const db=new Pool({
    connectionString:process.env.DATABASE_URL,
    connectionTimeoutMillis:5000,
    idleTimeoutMillis:30000,
    max:10
});

const queue=new Queue('maintenance',{connection});

function safeError(scope,error){
    const code=String(error?.code||'UNKNOWN')
        .replace(/[^a-zA-Z0-9_-]/g,'')
        .slice(0,40);

    const name=String(error?.name||'Error')
        .replace(/[^a-zA-Z0-9_-]/g,'')
        .slice(0,40);

    console.error(
        `[${scope}] ${name} (${code})`
    );
}

db.on('error',(error)=>{
    safeError('PostgreSQL idle connection',error);
});

connection.on('error',(error)=>{
    safeError('Redis connection',error);
});

queue.on('error',(error)=>{
    safeError('Maintenance queue',error);
});



const REFRESH_CHANNEL='cighive:refresh:v2';

async function publishRefresh(scope,target){

    if(
        !['MEMBER','COMMUNITY','ADMIN'].includes(scope) ||
        typeof target!=='string' ||
        !/^[a-zA-Z0-9_-]{1,200}$/.test(target)
    )return;

    try{
        await connection.publish(
            REFRESH_CHANNEL,
            JSON.stringify({
                version:1,
                scope,
                target
            })
        );
    }catch(error){
        safeError('Scoped refresh publication',error);
    }
}

async function refreshMembers(members){
    await Promise.all(
        [...new Set(members)].map(
            member=>publishRefresh('MEMBER',member)
        )
    );
}

async function refreshCommunities(communities){
    await Promise.all(
        [...new Set(communities)].map(
            community=>publishRefresh('COMMUNITY',community)
        )
    );
}

const AI_URL=process.env.AI_URL||'http://ai:8000';
const EMBEDDING_MODEL='nomic-embed-text';

function normalizedWords(text){
    return new Set(
        text.toLowerCase()
            .replace(/usb[ -]?c|type[ -]?c/g,'usbc')
            .replace(/charging/g,'charger')
            .match(/[a-z0-9]+/g)||[]
    );
}

async function ensureEmbedding(table,row){
    if(!['requests','listings'].includes(table))
        throw Error('Invalid embedding table');

    if(row.embedding &&
       row.embedding_model===EMBEDDING_MODEL)
        return row.embedding;

    const prefix=table==='requests'
        ? 'search_query: '
        : 'search_document: ';

    const text=table==='requests'
        ? row.item
        : row.item+' '+row.description;

    try{
        const response=await fetch(AI_URL+'/embed',{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({
                texts:[prefix+text.slice(0,900)]
            }),
            signal:AbortSignal.timeout(50000)
        });

        if(!response.ok)return null;

        const data=await response.json();
        const v=data.embeddings?.[0];

        if(data.model!==EMBEDDING_MODEL ||
           !Array.isArray(v) ||
           v.length!==768 ||
           !v.every(Number.isFinite))
            return null;

        const vector=JSON.stringify(v);

        const args=table==='listings'
            ? [row.id,vector,EMBEDDING_MODEL,row.revision]
            : [row.id,vector,EMBEDDING_MODEL];

        const saved=await db.query(`
            UPDATE ${table}
            SET embedding=$2::vector,
                embedding_model=$3
            WHERE id=$1
              AND status='OPEN'
              ${table==='listings' ? 'AND revision=$4' : ''}
            RETURNING id
        `,args);

        return saved.rowCount ? vector : null;

    }catch(e){
        console.warn('Embedding fallback:',e.message);
        return null;
    }
}

async function scanMatches(){
    const {rows:pairs}=await db.query(`
        SELECT
            r.id AS request_id,
            l.id AS listing_id,
            l.revision AS listing_revision,
            r.owner AS requester,
            r.item AS request_item,
            l.item AS listing_item,
            l.description AS listing_description
        FROM requests r
        JOIN listings l ON l.community=r.community
        WHERE r.status='OPEN'
          AND r.origin='COMMUNITY'
          AND l.status='OPEN'
          AND r.owner<>l.owner
          AND (
              (r.intent='BORROW' AND l.kind='AVAILABLE')
              OR
              (r.intent='BUY' AND l.kind='SALE')
          )
          AND (r.budget IS NULL OR l.price<=r.budget)
          AND (
              l.kind<>'AVAILABLE'
              OR (
                  l.available_from<=now()
                  AND l.expires_at>=
                      now()+r.hours*interval '1 hour'
              )
          )
          AND (
              l.expires_at IS NULL OR l.expires_at>now()
          )
          AND NOT EXISTS (
              SELECT 1 FROM availability_reservations a
              WHERE (
                  a.listing_id=l.id OR a.request_id=r.id
              )
              AND a.status IN (
                  'PENDING','CONFIRMED','ACTIVE'
              )
          )
          AND NOT EXISTS (
              SELECT 1 FROM match_notifications m
              WHERE m.request_id=r.id
                AND m.listing_id=l.id
          )
        ORDER BY r.created_at DESC,l.created_at DESC
        LIMIT 100
    `);

    if(!pairs.length)return;

    const cache=new Map();
    let sent=0;

    async function vector(table,id,revision){
        if(!['requests','listings'].includes(table))
            throw Error('Invalid embedding table');

        const key=table+':'+id+':'+(revision??'request');

        if(cache.has(key))return cache.get(key);

        const {rows}=await db.query(`
            SELECT id,item,description,
                   ${table==='listings' ? 'revision,' : ''}
                   embedding::text AS embedding,
                   embedding_model
            FROM ${table}
            WHERE id=$1
              AND status='OPEN'
              ${table==='listings' ? 'AND revision=$2' : ''}
        `,table==='listings' ? [id,revision] : [id]);

        const v=rows.length
            ? await ensureEmbedding(table,rows[0])
            : null;

        cache.set(key,v);
        return v;
    }

    for(const pair of pairs){
        const words=normalizedWords(pair.request_item);

        const listingWords=normalizedWords(
            pair.listing_item+' '+pair.listing_description
        );

        const keyword=[...words]
            .filter(w=>listingWords.has(w))
            .length/Math.max(1,words.size);

        const rv=await vector(
            'requests',pair.request_id
        );

        const lv=await vector(
            'listings',pair.listing_id,
            pair.listing_revision
        );

        let semantic=null;

        if(rv && lv){
            const {rows}=await db.query(`
                SELECT 1-($1::vector <=> $2::vector)
                    AS similarity
            `,[rv,lv]);

            const value=Number(rows[0].similarity);

            if(rows[0].similarity!==null &&
               Number.isFinite(value)){
                semantic=Math.max(0,Math.min(1,value));
            }
        }

        const score=semantic===null
            ? keyword
            : 0.75*semantic+0.25*keyword;

        const eligible=keyword>=0.5 ||
            (semantic!==null && semantic>=0.65);

        if(!eligible)continue;

        const mode=semantic===null
            ? 'KEYWORD'
            : 'HYBRID';

        const c=await db.connect();

        try{
            await c.query('BEGIN');

            const {rows:[r]}=await c.query(`
                SELECT * FROM requests
                WHERE id=$1
                  AND origin='COMMUNITY'
                FOR UPDATE
            `,[pair.request_id]);

            const {rows:[l]}=await c.query(`
                SELECT * FROM listings
                WHERE id=$1 FOR UPDATE
            `,[pair.listing_id]);

            const now=Date.now();

            const compatible=r && l &&
                r.status==='OPEN' &&
                l.status==='OPEN' &&
                l.revision===pair.listing_revision &&
                l.item===pair.listing_item &&
                l.description===pair.listing_description &&
                r.item===pair.request_item &&
                r.community===l.community &&
                r.owner!==l.owner &&
                (r.budget===null || l.price<=r.budget) &&
                (!l.expires_at ||
                 new Date(l.expires_at).getTime()>now) &&
                (
                    (r.intent==='BUY' && l.kind==='SALE')
                    ||
                    (
                        r.intent==='BORROW' &&
                        l.kind==='AVAILABLE' &&
                        l.available_from &&
                        l.expires_at &&
                        new Date(l.available_from).getTime()<=now &&
                        new Date(l.expires_at).getTime()>=
                            now+r.hours*3600000
                    )
                );

            if(!compatible){
                await c.query('ROLLBACK');
                continue;
            }

            const active=await c.query(`
                SELECT id
                FROM availability_reservations
                WHERE (
                    listing_id=$1 OR request_id=$2
                )
                AND status IN (
                    'PENDING','CONFIRMED','ACTIVE'
                )
            `,[l.id,r.id]);

            if(active.rows.length){
                await c.query('ROLLBACK');
                continue;
            }

            const inserted=await c.query(`
                INSERT INTO match_notifications(
                    request_id,listing_id,
                    score,matching_mode
                )
                VALUES($1,$2,$3,$4)
                ON CONFLICT DO NOTHING
                RETURNING request_id
            `,[
                r.id,l.id,score,mode
            ]);

            if(inserted.rows.length){
                await c.query(`
                    INSERT INTO notifications(
                        id,recipient,message
                    )
                    VALUES($1,$2,$3)
                `,[
                    randomUUID(),
                    r.owner,
                    'Resource match: '+l.item+
                    ' may satisfy your request for '+r.item+
                    ' ('+Math.round(score*100)+
                    '% match score)'
                ]);
            }

            await c.query('COMMIT');

            if(inserted.rows.length){
                sent++;
                await refreshMembers([r.owner]);
            }

        }catch(e){
            await c.query('ROLLBACK');
            throw e;
        }finally{
            c.release();
        }
    }



    console.log(
        'Match scan: '+pairs.length+
        ' candidates, '+sent+' notifications'
    );
}


async function recoverMissedHandovers(){
    const c=await db.connect();
    let recovered=0;
    const affectedMembers=new Set();
    const affectedCommunities=new Set();

    try{
        await c.query('BEGIN');

        const {rows}=await c.query(`
            SELECT *
            FROM exchanges
            WHERE status='ACCEPTED'
            AND COALESCE(
                preparation_due_at,
                created_at+interval '60 minutes'
            )<=clock_timestamp()
            ORDER BY COALESCE(
                preparation_due_at,
                created_at+interval '60 minutes'
            ),id
            LIMIT 50
            FOR UPDATE SKIP LOCKED
        `);

        for(const e of rows){
            await c.query(`
                UPDATE exchanges
                SET status='CANCELLED',
                    cancelled_at=statement_timestamp(),
                    cancellation_reason='Handover deadline exceeded',
                    updated_at=statement_timestamp()
                WHERE id=$1
                AND status='ACCEPTED'
            `,[e.id]);

            await c.query(`
                UPDATE availability_reservations
                SET status='EXPIRED',
                    updated_at=now()
                WHERE request_id=$1
                AND status IN ('PENDING','CONFIRMED')
            `,[e.request_id]);

            await c.query(`
                UPDATE requests
                SET status='CANCELLED'
                WHERE id=$1
            `,[e.request_id]);

            await c.query(`
                INSERT INTO exchange_events(
                    id,exchange_id,event_type,
                    previous_status,new_status,details,created_at
                )
                VALUES(
                    $1,$2,'HANDOVER_EXPIRED',
                    $3,'CANCELLED',$4::jsonb,
                    (SELECT cancelled_at FROM exchanges WHERE id=$2)
                )
            `,[
                randomUUID(),e.id,e.status,
                JSON.stringify({
                    reason:'Handover deadline exceeded',
                    timeout_minutes:60,
                    preparation_due_at:
                        e.preparation_due_at || null,
                    marketplace_purchase:
                        Boolean(e.marketplace_listing_id)
                })
            ]);

            for(const member of [e.borrower,e.provider]){
                await c.query(`
                    INSERT INTO notifications(
                        id,recipient,message
                    )
                    VALUES($1,$2,$3)
                `,[
                    randomUUID(),
                    member,
                    e.marketplace_listing_id
                    ? 'Marketplace purchase cancelled because the seller preparation deadline expired'
                    : 'Exchange cancelled because handover was not initiated within 60 minutes'
                ]);
            }

            affectedMembers.add(e.borrower);
            affectedMembers.add(e.provider);

            const {rows:requestRows}=await c.query(`
                SELECT community
                FROM requests
                WHERE id=$1
            `,[e.request_id]);

            if(requestRows.length){
                affectedCommunities.add(
                    requestRows[0].community
                );
            }

            recovered++;
        }

        await c.query('COMMIT');

    }catch(e){
        await c.query('ROLLBACK');
        throw e;
    }finally{
        c.release();
    }

    if(recovered){
        console.log(
            'Missed handovers recovered: '+recovered
        );

        await refreshMembers(affectedMembers);
        await refreshCommunities(affectedCommunities);
    }
}


async function processOverdueExchanges(){
    const c=await db.connect();

    let changed=0;
    let reminders=0;
    let expired=0;
    const affectedMembers=new Set();

    try{
        await c.query('BEGIN');

        const {rows:exchanges}=await c.query(`
            SELECT e.*,
                r.item,
                EXTRACT(
                    EPOCH FROM (now()-e.due_at)
                ) AS overdue_seconds
            FROM exchanges e
            JOIN requests r ON r.id=e.request_id
            WHERE e.intent='BORROW'
            AND e.status IN (
                'BORROWED','DUE_SOON','OVERDUE'
            )
            AND e.due_at IS NOT NULL
            ORDER BY e.id
            FOR UPDATE OF e SKIP LOCKED
        `);

        async function sendReminder(
            e,recipient,type,level,message
        ){
            const inserted=await c.query(`
                INSERT INTO exchange_reminders(
                    id,exchange_id,recipient,
                    reminder_type,deadline_at,
                    escalation_level
                )
                SELECT $1,id,$3,$4,due_at,$5
                FROM exchanges
                WHERE id=$2
                ON CONFLICT DO NOTHING
                RETURNING id
            `,[
                randomUUID(),e.id,recipient,type,level
            ]);

            if(!inserted.rows.length)return;

            await c.query(`
                INSERT INTO notifications(
                    id,recipient,message
                )
                VALUES($1,$2,$3)
            `,[randomUUID(),recipient,message]);

            await c.query(`
                UPDATE exchanges
                SET last_reminder_at=now()
                WHERE id=$1
            `,[e.id]);

            affectedMembers.add(recipient);
            reminders++;
        }

        for(const e of exchanges){
            const seconds=Number(e.overdue_seconds);

            const minutes=Math.max(
                0,Math.floor(seconds/60)
            );

            let next='BORROWED';
            let level=0;

            if(seconds>=0){
                next='OVERDUE';

                if(seconds>=172800)level=4;
                else if(seconds>=86400)level=3;
                else if(seconds>=21600)level=2;
                else if(seconds>=3600)level=1;

            }else if(seconds>=-1800){
                next='DUE_SOON';
            }

            const updated=await c.query(`
                UPDATE exchanges
                SET status=$2,
                    overdue_since=CASE
                        WHEN $2='OVERDUE' THEN due_at
                        ELSE NULL
                    END,
                    overdue_minutes=$3,
                    escalation_level=$4,
                    updated_at=now()
                WHERE id=$1
                AND (
                    status IS DISTINCT FROM $2
                    OR overdue_minutes IS DISTINCT FROM $3
                    OR escalation_level IS DISTINCT FROM $4
                    OR overdue_since IS DISTINCT FROM
                        CASE WHEN $2='OVERDUE'
                            THEN due_at ELSE NULL END
                )
                RETURNING id
            `,[e.id,next,minutes,level]);

            if(updated.rows.length){
                changed++;
                affectedMembers.add(e.borrower);
                affectedMembers.add(e.provider);
            }

            if(next!==e.status){
                await c.query(`
                    INSERT INTO exchange_events(
                        id,exchange_id,event_type,
                        previous_status,new_status,
                        details
                    )
                    VALUES(
                        $1,$2,'STATUS_CHANGED',
                        $3,$4,$5::jsonb
                    )
                `,[
                    randomUUID(),e.id,e.status,next,
                    JSON.stringify({
                        source:'overdue-worker',
                        overdue_minutes:minutes
                    })
                ]);
            }

            if(next==='DUE_SOON'){
                await sendReminder(
                    e,e.borrower,'DUE_SOON',0,
                    'Return reminder: '+e.item+
                    ' is due within 30 minutes.'
                );
            }

            if(next==='OVERDUE'){
                for(const member of [
                    e.borrower,e.provider
                ]){
                    await sendReminder(
                        e,member,'OVERDUE',0,
                        'Borrowing overdue: '+e.item+
                        ' has passed its return deadline.'
                    );
                }

                const stages=[
                    {
                        level:1,
                        type:'OVERDUE_1H',
                        label:'1 hour'
                    },
                    {
                        level:2,
                        type:'OVERDUE_6H',
                        label:'6 hours'
                    },
                    {
                        level:3,
                        type:'OVERDUE_24H',
                        label:'24 hours'
                    },
                    {
                        level:4,
                        type:'OVERDUE_48H',
                        label:'48 hours'
                    }
                ];

                for(const stage of stages){
                    if(level<stage.level)continue;

                    for(const member of [
                        e.borrower,e.provider
                    ]){
                        await sendReminder(
                            e,member,stage.type,
                            stage.level,
                            'Overdue escalation: '+e.item+
                            ' is overdue by at least '+
                            stage.label+'.'
                        );
                    }
                }

                if(level>e.escalation_level){
                    await c.query(`
                        INSERT INTO exchange_events(
                            id,exchange_id,event_type,
                            previous_status,new_status,
                            details
                        )
                        VALUES(
                            $1,$2,'OVERDUE_ESCALATED',
                            $3,$4,$5::jsonb
                        )
                    `,[
                        randomUUID(),e.id,e.status,next,
                        JSON.stringify({
                            escalation_level:level,
                            overdue_minutes:minutes
                        })
                    ]);
                }
            }

            const {rows:extensions}=await c.query(`
                UPDATE exchange_extensions
                SET status='EXPIRED',
                    updated_at=now()
                WHERE exchange_id=$1
                AND status='PENDING'
                AND proposed_due_at<=now()
                RETURNING id
            `,[e.id]);

            for(const x of extensions){
                await c.query(`
                    INSERT INTO exchange_events(
                        id,exchange_id,event_type,
                        details
                    )
                    VALUES(
                        $1,$2,'EXTENSION_EXPIRED',
                        $3::jsonb
                    )
                `,[
                    randomUUID(),e.id,
                    JSON.stringify({
                        extension_id:x.id,
                        reason:'Proposed deadline passed'
                    })
                ]);

                for(const member of [
                    e.borrower,e.provider
                ]){
                    await c.query(`
                        INSERT INTO notifications(
                            id,recipient,message
                        )
                        VALUES($1,$2,$3)
                    `,[
                        randomUUID(),member,
                        'Extension request expired for '+
                        e.item
                    ]);
                }

                affectedMembers.add(e.borrower);
                affectedMembers.add(e.provider);
                expired++;
            }
        }

        await c.query('COMMIT');

    }catch(e){
        await c.query('ROLLBACK');
        throw e;
    }finally{
        c.release();
    }

    if(changed || reminders || expired){
        console.log(
            'Overdue engine: '+changed+
            ' updated, '+reminders+
            ' reminders, '+expired+
            ' expired extensions'
        );

        await refreshMembers(affectedMembers);
    }
}


// Marketplace negotiation expiration and invalidation.
async function processMarketplaceNegotiations(){

    const {rows:candidates}=await db.query(`
        SELECT n.id,n.listing_id
        FROM marketplace_negotiations n

        JOIN listings l
            ON l.id=n.listing_id

        JOIN "User" buyer
            ON buyer.id=n.buyer_id

        JOIN "User" seller
            ON seller.id=n.seller_id

        WHERE n.status IN ('PENDING','COUNTERED')

        AND (
            n.expires_at<=clock_timestamp()
            OR l.status<>'OPEN'
            OR l.kind<>'SALE'
            OR l.revision<>n.listing_revision
            OR l.community<>n.community
            OR l.owner<>n.seller_id
            OR (
                l.expires_at IS NOT NULL
                AND l.expires_at<=clock_timestamp()
            )
            OR NOT EXISTS (SELECT 1 FROM community_memberships m WHERE m.member_id=n.buyer_id AND m.community_id=n.community)
            OR NOT EXISTS (SELECT 1 FROM community_memberships m WHERE m.member_id=n.seller_id AND m.community_id=n.community)
        )

        ORDER BY n.expires_at,n.id

        LIMIT 100
    `);

    let expired=0;
    let cancelled=0;
    let skipped=0;

    for(const candidate of candidates){

        const c=await db.connect();

        try{
            await c.query('BEGIN');

            // Match API lock order: listing before negotiation.
            const {rows:listings}=await c.query(`
                SELECT id,item,owner,community,
                       kind,status,revision,expires_at
                FROM listings
                WHERE id=$1
                FOR UPDATE SKIP LOCKED
            `,[candidate.listing_id]);

            if(!listings.length){
                await c.query('ROLLBACK');
                skipped++;
                continue;
            }

            const listing=listings[0];

            const {rows:negotiations}=await c.query(`
                SELECT n.*,

                    n.expires_at<=clock_timestamp()
                        AS deadline_passed,

                    (
                        l.expires_at IS NOT NULL
                        AND l.expires_at<=clock_timestamp()
                    ) AS listing_expired,

                    (SELECT community_id FROM community_memberships WHERE member_id=n.buyer_id AND community_id=n.community) AS buyer_community,

                    (SELECT community_id FROM community_memberships WHERE member_id=n.seller_id AND community_id=n.community) AS seller_community

                FROM marketplace_negotiations n

                JOIN listings l
                    ON l.id=n.listing_id

                JOIN "User" buyer
                    ON buyer.id=n.buyer_id

                JOIN "User" seller
                    ON seller.id=n.seller_id

                WHERE n.id=$1
                  AND n.listing_id=$2
                  AND n.status IN ('PENDING','COUNTERED')

                FOR UPDATE OF n SKIP LOCKED
            `,[candidate.id,listing.id]);

            if(!negotiations.length){
                await c.query('ROLLBACK');
                skipped++;
                continue;
            }

            const n=negotiations[0];

            let target=null;
            let reason=null;

            // Deadline expiration takes precedence.
            if(n.deadline_passed){

                target='EXPIRED';
                reason='Negotiation deadline exceeded';

            }else if(
                listing.community!==n.community ||
                listing.owner!==n.seller_id ||
                listing.kind!=='SALE'
            ){

                target='CANCELLED';
                reason='Listing is no longer eligible';

            }else if(
                n.buyer_community!==n.community ||
                n.seller_community!==n.community
            ){

                target='CANCELLED';
                reason='Participant community membership changed';

            }else if(listing.status!=='OPEN'){

                target='CANCELLED';
                reason='Listing is no longer available';

            }else if(n.listing_expired){

                target='CANCELLED';
                reason='Listing availability expired';

            }else if(
                listing.revision!==n.listing_revision
            ){

                target='CANCELLED';
                reason='Listing changed after offer creation';
            }

            // Candidate may have changed since initial scan.
            if(!target){
                await c.query('ROLLBACK');
                skipped++;
                continue;
            }

            const {rows:updated}=await c.query(`
                UPDATE marketplace_negotiations
                SET status=$2,
                    closed_at=now(),
                    updated_at=now(),
                    revision=revision+1

                WHERE id=$1
                  AND revision=$3
                  AND status IN ('PENDING','COUNTERED')

                RETURNING id,revision,current_price
            `,[n.id,target,n.revision]);

            if(!updated.length){
                await c.query('ROLLBACK');
                skipped++;
                continue;
            }

            const closed=updated[0];

            await c.query(`
                INSERT INTO marketplace_negotiation_events(
                    id,
                    negotiation_id,
                    actor_id,
                    action,
                    previous_status,
                    new_status,
                    price,
                    note,
                    revision
                )
                VALUES(
                    $1,$2,NULL,
                    $3,$4,$3,
                    $5,$6,$7
                )
            `,[
                randomUUID(),
                n.id,
                target,
                n.status,
                closed.current_price,
                reason,
                closed.revision
            ]);

            for(const member of [
                n.buyer_id,n.seller_id
            ]){

                // Do not disclose listing details to a
                // participant who has left the community.
                const currentCommunity=
                    member===n.buyer_id
                        ? n.buyer_community
                        : n.seller_community;

                const message=
                    (
                        currentCommunity!==n.community ||
                        listing.community!==n.community
                    )
                        ? 'A marketplace negotiation was closed because community membership changed.'
                        : 'Purchase offer '+
                          target.toLowerCase()+
                          ' for '+listing.item+
                          ': '+reason;

                await c.query(`
                    INSERT INTO notifications(
                        id,recipient,message
                    )
                    VALUES($1,$2,$3)
                `,[
                    randomUUID(),
                    member,
                    message
                ]);
            }

            await c.query('COMMIT');

            await refreshMembers([
                n.buyer_id,n.seller_id
            ]);

            if(target==='EXPIRED')expired++;
            else cancelled++;

        }catch(error){

            await c.query('ROLLBACK');
            throw error;

        }finally{

            c.release();
        }
    }

    console.log(
        'Marketplace maintenance: '+
        candidates.length+' candidates, '+
        expired+' expired, '+
        cancelled+' cancelled, '+
        skipped+' skipped'
    );


}


// Marketplace receipt deadlines are advisory.
// Never release inventory after handover preparation
// without an authorized lifecycle decision.

async function processMarketplaceReceiptDeadlines(){

    const c=await db.connect();

    const affectedMembers=new Set();
    const affectedAdmins=new Set();

    let escalated=0;

    try{

        await c.query('BEGIN');

        const {rows:overdue}=await c.query(`
            SELECT
                e.id,
                e.borrower,
                e.provider,
                e.receipt_due_at::text
                    AS receipt_due_at,
                r.item,
                r.community,
                (SELECT community_id FROM community_memberships WHERE member_id=e.borrower AND community_id=r.community) AS buyer_community,
                (SELECT community_id FROM community_memberships WHERE member_id=e.provider AND community_id=r.community) AS seller_community
            FROM exchanges e
            JOIN requests r
                ON r.id=e.request_id
            JOIN "User" b
                ON b.id=e.borrower
            JOIN "User" p
                ON p.id=e.provider
            WHERE e.marketplace_listing_id IS NOT NULL
            AND e.status='HANDOVER_PENDING'
            AND e.receipt_due_at<=statement_timestamp()
            AND e.receipt_overdue_at IS NULL
            ORDER BY e.receipt_due_at,e.id
            LIMIT 50
            FOR UPDATE OF e SKIP LOCKED
        `);

        for(const e of overdue){

            const {rows:updated}=await c.query(`
                UPDATE exchanges
                SET receipt_overdue_at=statement_timestamp(),
                    updated_at=statement_timestamp()
                WHERE id=$1
                AND status='HANDOVER_PENDING'
                AND receipt_due_at<=statement_timestamp()
                AND receipt_overdue_at IS NULL
                RETURNING
                    receipt_overdue_at::text
                        AS receipt_overdue_at
            `,[e.id]);

            if(!updated.length)
                continue;

            await c.query(`
                INSERT INTO exchange_events(
                    id,
                    exchange_id,
                    actor_id,
                    event_type,
                    previous_status,
                    new_status,
                    details,
                    created_at
                )
                VALUES(
                    $1,$2,NULL,
                    'MARKETPLACE_RECEIPT_OVERDUE',
                    'HANDOVER_PENDING',
                    'HANDOVER_PENDING',
                    $3::jsonb,
                    $4
                )
            `,[
                randomUUID(),
                e.id,
                JSON.stringify({
                    receipt_due_at:e.receipt_due_at,
                    receipt_overdue_at:
                        updated[0].receipt_overdue_at,
                    inventory_released:false,
                    automatic_cancellation:false
                }),
                updated[0].receipt_overdue_at
            ]);

            const buyerMessage=
                e.buyer_community===e.community
                ? 'Receipt confirmation overdue for '+e.item+
                  '. Confirm receipt if received, or raise a dispute.'
                : 'A marketplace transaction requires your attention.';

            const sellerMessage=
                e.seller_community===e.community
                ? 'Buyer receipt confirmation overdue for '+e.item+
                  '. Inventory remains reserved.'
                : 'A marketplace transaction requires your attention.';

            await c.query(`
                INSERT INTO notifications(
                    id,recipient,message
                )
                VALUES
                    ($1,$2,$3),
                    ($4,$5,$6)
            `,[
                randomUUID(),
                e.borrower,
                buyerMessage,
                randomUUID(),
                e.provider,
                sellerMessage
            ]);

            affectedMembers.add(e.borrower);
            affectedMembers.add(e.provider);
            affectedAdmins.add(e.community);

            escalated++;
        }

        await c.query('COMMIT');

    }catch(error){

        await c.query('ROLLBACK').catch(()=>{});

        throw error;

    }finally{

        c.release();
    }

    // Publish only after a successful database commit.

    await refreshMembers(affectedMembers);

    for(const community of affectedAdmins){
        await publishRefresh('ADMIN',community);
    }

    console.log(
        'Marketplace receipt deadlines: '+
        escalated+' escalated'
    );
}

const worker=new Worker('maintenance',async(job)=>{
if(job.name==='match-scan'){
    await scanMatches();
    return;
}

if(job.name==='tick'){
    await recoverMissedHandovers();
    await processOverdueExchanges();
    await processMarketplaceNegotiations();
    await processMarketplaceReceiptDeadlines();
}

const c=await db.connect();try{await c.query('BEGIN');const {rows:expiredReservations}=await c.query(`
    UPDATE availability_reservations
    SET status='EXPIRED',
        updated_at=now()
    WHERE status='PENDING'
      AND (
          reserved_until<=now()
          OR created_at<=now()-interval '15 minutes'
      )
    RETURNING requester,listing_id
`);

for(const a of expiredReservations){
    await c.query(`
        INSERT INTO notifications(
            id,recipient,message
        )
        VALUES($1,$2,$3)
    `,[
        randomUUID(),
        a.requester,
        'Pending reservation expired'
    ]);
}

const {rows:expiredListings}=await c.query(`
    UPDATE listings
    SET status='EXPIRED',
        expired_at=now(),
        updated_at=now()
    WHERE status='OPEN'
      AND kind='AVAILABLE'
      AND expires_at<=now()
    RETURNING owner,item,community
`);

for(const l of expiredListings){
    await c.query(
        'INSERT INTO notifications(id,recipient,message) VALUES($1,$2,$3)',
        [
            randomUUID(),
            l.owner,
            'Availability expired: '+l.item
        ]
    );
}
const affectedMembers=new Set();
const affectedCommunities=new Set();

for(const a of expiredReservations){

    affectedMembers.add(a.requester);

    const {rows}=await c.query(`
        SELECT owner,community
        FROM listings
        WHERE id=$1
    `,[a.listing_id]);

    if(rows.length){
        affectedMembers.add(rows[0].owner);
        affectedCommunities.add(rows[0].community);
    }
}

for(const l of expiredListings){
    affectedMembers.add(l.owner);
    affectedCommunities.add(l.community);
}

await c.query('COMMIT');

await refreshMembers(affectedMembers);
await refreshCommunities(affectedCommunities);
}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}},{connection});worker.on('failed',(job,error)=>{
    safeError('Maintenance job failed',error);
});

worker.on('error',(error)=>{
    safeError('BullMQ worker',error);
});
queue.add('tick',{}, {repeat:{every:60000},attempts:5,backoff:{type:'exponential',delay:5000},removeOnComplete:100,removeOnFail:100}).catch(error=>safeError('Job scheduling',error));


queue.add('match-scan',{},{
    repeat:{every:60000},
    attempts:3,
    backoff:{type:'exponential',delay:5000},
    removeOnComplete:100,
    removeOnFail:100
}).catch(error=>safeError('Job scheduling',error));



let shuttingDown=false;

async function shutdownWorker(signal){

    if(shuttingDown)return;

    shuttingDown=true;

    console.log(
        'Worker shutdown requested: '+signal
    );

    const deadline=setTimeout(()=>{
        console.error(
            'Worker shutdown deadline exceeded'
        );

        process.exit(1);
    },90000);

    try{

        await worker.close();

        await queue.close();

        await db.end();

        await connection.quit();

        clearTimeout(deadline);

        console.log(
            'Worker shutdown completed'
        );

        process.exit(0);

    }catch(error){

        clearTimeout(deadline);

        safeError('Worker shutdown',error);

        process.exit(1);
    }
}

process.on('SIGTERM',()=>{
    void shutdownWorker('SIGTERM');
});

process.on('SIGINT',()=>{
    void shutdownWorker('SIGINT');
});
