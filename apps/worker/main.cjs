const {Queue,Worker}=require('bullmq');const Redis=require('ioredis');const {Pool}=require('pg');const {randomUUID}=require('crypto');
const connection=new Redis({host:process.env.REDIS_HOST,maxRetriesPerRequest:null});const db=new Pool({connectionString:process.env.DATABASE_URL});const queue=new Queue('maintenance',{connection});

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

            if(inserted.rows.length)sent++;

        }catch(e){
            await c.query('ROLLBACK');
            throw e;
        }finally{
            c.release();
        }
    }

    if(sent){
        await connection.publish('cighive:refresh','1');
    }

    console.log(
        'Match scan: '+pairs.length+
        ' candidates, '+sent+' notifications'
    );
}


async function recoverMissedHandovers(){
    const c=await db.connect();
    let recovered=0;

    try{
        await c.query('BEGIN');

        const {rows}=await c.query(`
            SELECT *
            FROM exchanges
            WHERE status='ACCEPTED'
            AND created_at<=now()-interval '60 minutes'
            ORDER BY created_at
            LIMIT 50
            FOR UPDATE SKIP LOCKED
        `);

        for(const e of rows){
            await c.query(`
                UPDATE exchanges
                SET status='CANCELLED',
                    cancelled_at=now(),
                    cancellation_reason='Handover deadline exceeded',
                    updated_at=now()
                WHERE id=$1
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
                    previous_status,new_status,details
                )
                VALUES(
                    $1,$2,'HANDOVER_EXPIRED',
                    $3,'CANCELLED',$4::jsonb
                )
            `,[
                randomUUID(),e.id,e.status,
                JSON.stringify({
                    reason:'Handover deadline exceeded',
                    timeout_minutes:60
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
                    'Exchange cancelled because handover was not initiated within 60 minutes'
                ]);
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

        await connection.publish(
            'cighive:refresh','1'
        );
    }
}


async function processOverdueExchanges(){
    const c=await db.connect();

    let changed=0;
    let reminders=0;
    let expired=0;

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

            if(updated.rows.length)changed++;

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

        await connection.publish(
            'cighive:refresh','1'
        );
    }
}

const worker=new Worker('maintenance',async(job)=>{
if(job.name==='match-scan'){
    await scanMatches();
    return;
}

if(job.name==='tick'){
    await recoverMissedHandovers();
    await processOverdueExchanges();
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
    RETURNING owner,item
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
await c.query('COMMIT');if(expiredListings.length || expiredReservations.length)await connection.publish('cighive:refresh','1')}catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}},{connection});worker.on('failed',(j,e)=>console.error('Maintenance failed',e.message));queue.add('tick',{}, {repeat:{every:60000},attempts:5,backoff:{type:'exponential',delay:5000},removeOnComplete:100,removeOnFail:100}).catch(console.error);


queue.add('match-scan',{},{
    repeat:{every:60000},
    attempts:3,
    backoff:{type:'exponential',delay:5000},
    removeOnComplete:100,
    removeOnFail:100
}).catch(console.error);

