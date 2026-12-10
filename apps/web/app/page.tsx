'use client';
import {useEffect,useState,useCallback} from 'react';import {io} from 'socket.io-client';
const base='http://localhost:4000';




function ExchangeDeadline({exchange}:{exchange:any}){
    const [now,setNow]=useState(Date.now);

    useEffect(()=>{
        const timer=setInterval(
            ()=>setNow(Date.now()),1000
        );

        return()=>clearInterval(timer);
    },[]);

    const active=[
        'BORROWED','DUE_SOON','OVERDUE'
    ].includes(exchange.status);

    if(exchange.intent!=='BORROW')return null;

    if(!active){
        if(Number(exchange.overdue_minutes)>0){
            return <div className="ch-deadline ch-deadline-overdue">
                <small>Recorded overdue duration</small>
                <strong>
                    {Math.floor(exchange.overdue_minutes/60)}h{' '}
                    {exchange.overdue_minutes%60}m
                </strong>
            </div>
        }

        return null;
    }

    if(!exchange.due_at)return null;

    const deadline=new Date(exchange.due_at).getTime();

    if(!Number.isFinite(deadline))return null;

    const difference=deadline-now;
    const overdue=difference<=0;
    const dueSoon=!overdue&&difference<=1800000;

    const seconds=overdue
        ?Math.floor(Math.abs(difference)/1000)
        :Math.ceil(difference/1000);

    const days=Math.floor(seconds/86400);
    const hours=Math.floor(seconds%86400/3600);
    const minutes=Math.floor(seconds%3600/60);
    const remaining=seconds%60;

    const pad=(n:number)=>String(n).padStart(2,'0');

    const duration=
        (days>0?days+'d ':'')+
        pad(hours)+':'+pad(minutes)+':'+pad(remaining);

    const level=Number(exchange.escalation_level||0);

    return <div className={
        'ch-deadline'+
        (overdue?' ch-deadline-overdue':
         dueSoon?' ch-deadline-soon':'')
    }>
        <small>
            {overdue?'Overdue duration':
             dueSoon?'Return due soon':'Time remaining'}
        </small>

        <strong className="ch-live-clock">
            {duration}
        </strong>

        <small>
            Return deadline: {
                new Date(deadline).toLocaleString()
            }
        </small>

        {overdue&&
            <p>
                Please arrange the resource return.
                The borrowing obligation remains active.
            </p>
        }

        {level>0&&
            <div className="ch-escalation">
                Escalation level {level} of 4
                <div className="ch-escalation-track">
                    {[1,2,3,4].map(n=>
                        <span key={n}
                            className={n<=level?'reached':''}
                        />
                    )}
                </div>
            </div>
        }

        <small>
            Countdown uses your device clock.
            Exchange status is confirmed by the server.
        </small>
    </div>
}

function ExchangeReminders({
    exchangeId,api,version
}:{
    exchangeId:string,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    version:string
}){
    const [view,setView]=useState<any>(null);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [revision,setRevision]=useState(0);

    useEffect(()=>{
        let active=true;

        setLoading(true);
        setError('');

        api('/exchanges/'+exchangeId+'/reminders')
            .then(result=>{
                if(active)setView(result);
            })
            .catch(err=>{
                if(active)setError(String(err));
            })
            .finally(()=>{
                if(active)setLoading(false);
            });

        return()=>{active=false};
    },[api,exchangeId,version,revision]);

    const labels:Record<string,string>={
        DUE_SOON:'Return deadline approaching',
        OVERDUE:'Return deadline exceeded',
        OVERDUE_1H:'One-hour overdue reminder',
        OVERDUE_6H:'Six-hour overdue reminder',
        OVERDUE_24H:'24-hour overdue reminder',
        OVERDUE_48H:'48-hour overdue reminder'
    };

    const date=(value:any)=>
        value?new Date(value).toLocaleString():'Not recorded';

    return <section className="ch-management">
        <div className="ch-timeline-heading">
            <h3>Return reminders</h3>
            <button
                className="secondary"
                disabled={loading}
                onClick={()=>setRevision(v=>v+1)}
            >Refresh reminders</button>
        </div>

        <p className="ch-muted">
            Only reminders addressed to your account are shown.
        </p>

        {loading&&<p role="status">Loading reminders...</p>}

        {error&&<p role="alert" className="error">{error}</p>}

        {!loading&&!error&&view&&<>
            <div className="ch-exchange-summary">
                <div>
                    <small>Overdue minutes</small>
                    <strong>{view.overdue_minutes}</strong>
                </div>

                <div>
                    <small>Escalation level</small>
                    <strong>{view.escalation_level}/4</strong>
                </div>

                <div>
                    <small>Personal reminders</small>
                    <strong>{view.reminders.length}</strong>
                </div>
            </div>

            {!view.reminders.length&&
                <p>No personal reminders recorded yet.</p>
            }

            {view.reminders.map((r:any)=>
                <article
                    className={
                        'ch-reminder-card'+
                        (r.reminder_type==='DUE_SOON'
                            ?' ch-reminder-soon':
                            ' ch-reminder-overdue')
                    }
                    key={r.id}
                >
                    <strong>
                        {labels[r.reminder_type]||
                            r.reminder_type.replace(/_/g,' ')}
                    </strong>

                    <small>
                        Recorded: {date(r.created_at)}
                    </small>

                    <small>
                        Associated deadline: {date(r.deadline_at)}
                    </small>

                    {Number(r.escalation_level)>0&&
                        <small>
                            Escalation level {r.escalation_level}
                        </small>
                    }
                </article>
            )}

            <small className="ch-muted">
                Reminder history contains the latest 100
                records for your account.
            </small>
        </>}
    </section>
}

function ExchangeLifecycleAction({
    exchange,label,busy,api,version,onAdvance
}:{
    exchange:any,
    label:string,
    busy:boolean,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    version:string,
    onAdvance:()=>void
}){
    const guarded=[
        'HANDOVER_PENDING','RETURNED'
    ].includes(exchange.status);

    const [verifiedVersion,setVerifiedVersion]=useState('');
    const [blocked,setBlocked]=useState(false);
    const [loading,setLoading]=useState(guarded);
    const [error,setError]=useState('');
    const [revision,setRevision]=useState(0);
    const [checking,setChecking]=useState(false);

    useEffect(()=>{
        if(!guarded)return;

        let active=true;

        setLoading(true);
        setError('');

        api('/exchanges/'+exchange.id+'/disputes')
            .then(result=>{
                if(!active)return;

                setBlocked(result.some((d:any)=>
                    ['OPEN','UNDER_REVIEW'].includes(d.status)
                ));

                setVerifiedVersion(version);
            })
            .catch(err=>{
                if(active)setError(String(err));
            })
            .finally(()=>{
                if(active)setLoading(false);
            });

        return()=>{active=false};
    },[api,exchange.id,guarded,version,revision]);

    const disabled=
        busy||checking||
        (guarded&&(
            loading||blocked||!!error||
            verifiedVersion!==version
        ));

    async function advance(){
        if(disabled)return;

        if(!window.confirm(label+'?'))return;

        if(!guarded){
            onAdvance();
            return;
        }

        setChecking(true);
        setError('');

        try{
            const result=await api(
                '/exchanges/'+exchange.id+'/disputes'
            );

            const disputed=result.some((d:any)=>
                ['OPEN','UNDER_REVIEW'].includes(d.status)
            );

            setBlocked(disputed);

            if(!disputed)onAdvance();

        }catch(err){
            setError(String(err));
        }finally{
            setChecking(false);
        }
    }

    return <div className="ch-lifecycle-action">
        <button
            disabled={disabled}
            onClick={advance}
        >{label}</button>

        {guarded&&loading&&
            <small>Checking dispute status...</small>
        }

        {guarded&&blocked&&!loading&&
            <small className="ch-blocked-action">
                Action restricted by an active dispute.
            </small>
        }

        {guarded&&error&&<>
            <small role="alert" className="error">
                Unable to verify dispute status: {error}
            </small>

            <button
                className="secondary"
                disabled={loading||checking}
                onClick={()=>setRevision(v=>v+1)}
            >Retry status check</button>
        </>}
    </div>
}

function ExchangeDisputes({
    exchange,memberId,api,refresh,version
}:{
    exchange:any,
    memberId:string,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    refresh:()=>Promise<any>,
    version:string
}){
    const [disputes,setDisputes]=useState<any[]>([]);
    const [loading,setLoading]=useState(true);
    const [working,setWorking]=useState(false);
    const [loadError,setLoadError]=useState('');
    const [error,setError]=useState('');
    const [success,setSuccess]=useState('');
    const [revision,setRevision]=useState(0);
    const [category,setCategory]=useState('OTHER');
    const [description,setDescription]=useState('');
    const [cancelReason,setCancelReason]=useState('');
    const [showReport,setShowReport]=useState(false);
    const [showCancel,setShowCancel]=useState(false);

    const path='/exchanges/'+exchange.id;

    useEffect(()=>{
        let active=true;

        setLoading(true);
        setLoadError('');

        api(path+'/disputes').then(result=>{
            if(active)setDisputes(result);
        }).catch(err=>{
            if(active)setLoadError(String(err));
        }).finally(()=>{
            if(active)setLoading(false);
        });

        return()=>{active=false};
    },[api,path,version,revision]);

    const borrower=exchange.borrower===memberId;
    const provider=exchange.provider===memberId;
    const participant=borrower||provider;

    const activeDispute=disputes.some(
        d=>['OPEN','UNDER_REVIEW'].includes(d.status)
    );

    const activeBorrowing=[
        'BORROWED','DUE_SOON','OVERDUE'
    ].includes(exchange.status);

    const reportable=[
        'HANDOVER_PENDING',
        'BORROWED',
        'DUE_SOON',
        'OVERDUE',
        'RETURNED',
        'COMPLETED'
    ].includes(exchange.status);

    const withinWindow=
        exchange.status!=='COMPLETED'||
        (
            !!exchange.completed_at&&
            Date.now()-new Date(
                exchange.completed_at
            ).getTime()<=7*24*3600000
        );

    const canReport=
        participant&&reportable&&withinWindow&&
        !activeDispute&&!loading&&!loadError;

    const canCancel=
        participant&&exchange.status==='ACCEPTED';

    const categories=[
        {value:'HANDOVER_ISSUE',label:'Handover issue'},
        {value:'PAYMENT_ISSUE',label:'Payment issue'},
        {value:'ITEM_MISMATCH',label:'Item mismatch'},
        {value:'OTHER',label:'Other issue'}
    ];

    if([
        'BORROWED','DUE_SOON','OVERDUE',
        'RETURNED','COMPLETED'
    ].includes(exchange.status)){
        categories.unshift({
            value:'DAMAGED_ITEM',
            label:'Damaged item'
        });
    }

    if(
        provider&&exchange.intent==='BORROW'&&
        activeBorrowing&&exchange.due_at&&
        new Date(exchange.due_at).getTime()<=Date.now()
    ){
        categories.unshift({
            value:'NOT_RETURNED',
            label:'Resource not returned'
        });
    }

    const validCategory=categories.some(
        c=>c.value===category
    );

    const date=(value:any)=>
        value?new Date(value).toLocaleString():'Not recorded';

    const human=(value:string)=>
        String(value||'').replace(/_/g,' ');

    async function perform(
        action:()=>Promise<any>,
        message:string,
        after?:()=>void
    ){
        setWorking(true);
        setError('');
        setSuccess('');

        try{
            await action();
            after?.();
            setSuccess(message);
            setRevision(v=>v+1);
            await refresh();
        }catch(err){
            setError(String(err));
        }finally{
            setWorking(false);
        }
    }

    return <section className="ch-management">
        <div className="ch-timeline-heading">
            <h3>Exchange support</h3>
            <button
                className="secondary"
                disabled={working||loading}
                onClick={()=>setRevision(v=>v+1)}
            >Refresh support</button>
        </div>

        {loading&&
            <p role="status">Loading dispute history...</p>
        }

        {loadError&&
            <p role="alert" className="error">{loadError}</p>
        }

        {error&&
            <p role="alert" className="error">{error}</p>
        }

        {success&&
            <p role="status" className="ch-success">{success}</p>
        }

        {!loading&&!loadError&&activeDispute&&
            <div className="ch-dispute-warning">
                <strong>Active dispute</strong>
                <p>
                    Handover confirmation, exchange completion,
                    new extensions and extension approvals
                    are restricted until the dispute is resolved.
                    Returning a borrowed resource remains allowed.
                </p>
            </div>
        }

        {canCancel&&<>
            <button
                className="danger"
                disabled={working}
                aria-expanded={showCancel}
                onClick={()=>setShowCancel(v=>!v)}
            >
                {showCancel?'Close cancellation':'Cancel exchange'}
            </button>

            {showCancel&&
                <form className="ch-management-form"
                    onSubmit={e=>{
                        e.preventDefault();

                        if(!cancelReason.trim())return;

                        if(!window.confirm(
                            'Cancel this exchange permanently?'
                        ))return;

                        perform(
                            ()=>api(path+'/cancel',{
                                reason:cancelReason.trim()
                            }),
                            'Exchange cancelled successfully.',
                            ()=>{
                                setShowCancel(false);
                                setCancelReason('');
                            }
                        );
                    }}
                >
                    <h4>Cancel exchange</h4>
                    <p>
                        Cancellation is allowed only before
                        handover begins. Any associated
                        confirmed reservation will be released.
                    </p>

                    <label>Cancellation reason
                        <textarea
                            required
                            maxLength={500}
                            value={cancelReason}
                            onChange={e=>setCancelReason(
                                e.target.value
                            )}
                        />
                    </label>

                    <button
                        className="danger"
                        disabled={working||!cancelReason.trim()}
                    >Confirm cancellation</button>
                </form>
            }
        </>}

        {canReport&&<>
            <button
                className="secondary"
                disabled={working}
                aria-expanded={showReport}
                onClick={()=>setShowReport(v=>!v)}
            >
                {showReport?'Close report':'Raise dispute'}
            </button>

            {showReport&&
                <form className="ch-management-form"
                    onSubmit={e=>{
                        e.preventDefault();

                        if(!validCategory||
                           description.trim().length<10)return;

                        if(!window.confirm(
                            'Submit this dispute for administrator review?'
                        ))return;

                        perform(
                            ()=>api(path+'/disputes',{
                                category,
                                description:description.trim()
                            }),
                            'Dispute submitted successfully.',
                            ()=>{
                                setShowReport(false);
                                setDescription('');
                                setCategory('OTHER');
                            }
                        );
                    }}
                >
                    <h4>Report an exchange issue</h4>

                    <label>Issue category
                        <select
                            value={category}
                            onChange={e=>setCategory(e.target.value)}
                        >
                            {categories.map(c=>
                                <option key={c.value} value={c.value}>
                                    {c.label}
                                </option>
                            )}
                        </select>
                    </label>

                    <label>Describe the issue
                        <textarea
                            required
                            minLength={10}
                            maxLength={2000}
                            value={description}
                            onChange={e=>setDescription(
                                e.target.value
                            )}
                            placeholder="Explain what happened..."
                        />
                    </label>

                    <small>
                        {description.length}/2000 characters
                    </small>

                    <p className="ch-muted">
                        Both exchange participants will be notified.
                        An administrator must review the dispute.
                    </p>

                    <button disabled={
                        working||!validCategory||
                        description.trim().length<10
                    }>Submit dispute</button>
                </form>
            }
        </>}

        {exchange.status==='COMPLETED'&&!withinWindow&&
            <p className="ch-muted">
                The seven-day dispute reporting window has closed,
                or the historical completion date is unavailable.
            </p>
        }

        {exchange.status==='HANDOVER_PENDING'&&
            <p className="ch-muted">
                Direct cancellation is unavailable after handover
                starts. Report a handover issue if assistance is needed.
            </p>
        }

        {!loading&&!loadError&&<>
            <h4>Dispute history</h4>

            {!disputes.length&&<p>No disputes reported.</p>}

            {disputes.map(d=>
                <article className="ch-dispute-card" key={d.id}>
                    <div className="ch-exchange-heading">
                        <strong>{human(d.category)}</strong>
                        <span className={
                            'ch-status ch-dispute-'+
                            d.status.toLowerCase()
                        }>{human(d.status)}</span>
                    </div>

                    <p className="ch-dispute-description">
                        {d.description}
                    </p>

                    <small>
                        Reported by: {d.raised_by_name}
                    </small>

                    <p><small>{date(d.created_at)}</small></p>

                    {d.resolution&&
                        <div className="ch-resolution">
                            <strong>Administrator resolution</strong>
                            <p>{d.resolution}</p>
                            {d.resolved_by_name&&
                                <small>
                                    Reviewed by: {d.resolved_by_name}
                                </small>
                            }
                            {d.resolved_at&&
                                <p><small>
                                    {date(d.resolved_at)}
                                </small></p>
                            }
                        </div>
                    }
                </article>
            )}
        </>}
    </section>
}

function ExchangeExtensions({
    exchange,memberId,api,refresh,version
}:{
    exchange:any,
    memberId:string,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    refresh:()=>Promise<any>,
    version:string
}){
    const [extensions,setExtensions]=useState<any[]>([]);
    const [disputes,setDisputes]=useState<any[]>([]);
    const [hours,setHours]=useState('1');
    const [reason,setReason]=useState('');
    const [notes,setNotes]=useState<Record<string,string>>({});
    const [loading,setLoading]=useState(true);
    const [working,setWorking]=useState(false);
    const [error,setError]=useState('');
    const [success,setSuccess]=useState('');
    const [revision,setRevision]=useState(0);

    const path='/exchanges/'+exchange.id;

    useEffect(()=>{
        let active=true;

        setLoading(true);
        setError('');

        Promise.all([
            api(path+'/extensions'),
            api(path+'/disputes')
        ]).then(([x,d])=>{
            if(active){
                setExtensions(x);
                setDisputes(d);
            }
        }).catch(err=>{
            if(active)setError(String(err));
        }).finally(()=>{
            if(active)setLoading(false);
        });

        return()=>{active=false};
    },[api,path,version,revision]);

    const borrower=exchange.borrower===memberId;
    const provider=exchange.provider===memberId;

    const active=[
        'BORROWED','DUE_SOON','OVERDUE'
    ].includes(exchange.status);

    const pending=extensions.some(
        x=>x.status==='PENDING'
    );

    const disputed=disputes.some(
        d=>['OPEN','UNDER_REVIEW'].includes(d.status)
    );

    const proposed=exchange.due_at
        ?new Date(exchange.due_at).getTime()+
            Number(hours)*3600000
        :0;

    const validHours=
        Number.isInteger(Number(hours))&&
        Number(hours)>=1&&
        Number(hours)<=168;

    const canRequest=
        borrower&&active&&
        exchange.intent==='BORROW'&&
        !!exchange.due_at&&
        !pending&&!disputed;

    const date=(value:any)=>
        value?new Date(value).toLocaleString():'Not recorded';

    async function perform(
        action:()=>Promise<any>,
        message:string,
        after?:()=>void
    ){
        setWorking(true);
        setError('');
        setSuccess('');

        try{
            await action();
            after?.();
            setSuccess(message);
            setRevision(v=>v+1);
            await refresh();
        }catch(err){
            setError(String(err));
        }finally{
            setWorking(false);
        }
    }

    if(exchange.intent!=='BORROW')return null;

    return <section className="ch-management">
        <div className="ch-timeline-heading">
            <h3>Borrowing extensions</h3>
            <button
                type="button"
                className="secondary"
                disabled={loading||working}
                onClick={()=>setRevision(v=>v+1)}
            >Refresh extensions</button>
        </div>

        <p className="ch-muted">
            Request additional borrowing time or manage
            existing extension requests.
        </p>

        {loading&&<p role="status">Loading extensions...</p>}

        {error&&
            <p className="error" role="alert">{error}</p>
        }

        {success&&
            <p className="ch-success" role="status">{success}</p>
        }

        {!loading&&<>
            {disputed&&
                <div className="ch-dispute-warning">
                    New extension requests and approvals
                    are blocked while a dispute is active.
                    Pending requests may still be rejected
                    or withdrawn.
                </div>
            }

            {pending&&borrower&&
                <p className="ch-muted">
                    An extension request is awaiting a decision.
                </p>
            }

            {canRequest&&
                <form className="ch-management-form"
                    onSubmit={e=>{
                        e.preventDefault();

                        if(!validHours||
                           !reason.trim()||
                           proposed<=Date.now())return;

                        perform(
                            ()=>api(path+'/extensions',{
                                additional_hours:Number(hours),
                                reason:reason.trim()
                            }),
                            'Extension request submitted.',
                            ()=>{
                                setReason('');
                                setHours('1');
                            }
                        );
                    }}
                >
                    <h4>Request more time</h4>

                    <label>Additional hours
                        <input
                            type="number"
                            min="1"
                            max="168"
                            step="1"
                            value={hours}
                            onChange={e=>setHours(e.target.value)}
                            required
                        />
                    </label>

                    <label>Reason
                        <textarea
                            value={reason}
                            maxLength={500}
                            onChange={e=>setReason(e.target.value)}
                            placeholder="Why do you need more time?"
                            required
                        />
                    </label>

                    <small>{reason.length}/500 characters</small>

                    {validHours&&
                        <div className="ch-extension-preview">
                            <small>Current deadline</small>
                            <strong>{date(exchange.due_at)}</strong>
                            <small>Proposed deadline</small>
                            <strong>{date(proposed)}</strong>
                        </div>
                    }

                    {validHours&&proposed<=Date.now()&&
                        <p className="error">
                            Choose enough additional hours to
                            reach a future deadline.
                        </p>
                    }

                    <button disabled={
                        working||loading||
                        !validHours||
                        !reason.trim()||
                        proposed<=Date.now()
                    }>
                        Request extension
                    </button>

                    <small>
                        Your deadline changes only after
                        provider approval.
                    </small>
                </form>
            }

            <h4>Extension history</h4>

            {!extensions.length&&
                <p>No extension requests yet.</p>
            }

            {extensions.map(x=>{
                const isPending=x.status==='PENDING';

                const expired=
                    new Date(x.proposed_due_at).getTime()
                    <=Date.now();

                return <div
                    className="ch-extension-card"
                    key={x.id}
                >
                    <div className="ch-exchange-heading">
                        <strong>
                            +{x.additional_hours} hours
                        </strong>
                        <span className={
                            'ch-status ch-extension-'+
                            x.status.toLowerCase()
                        }>{x.status}</span>
                    </div>

                    <p>{x.reason}</p>

                    <small>Requested: {date(x.created_at)}</small>

                    <div className="ch-extension-dates">
                        <div>
                            <small>Previous deadline</small>
                            <p>{date(x.previous_due_at)}</p>
                        </div>
                        <div>
                            <small>Proposed deadline</small>
                            <p>{date(x.proposed_due_at)}</p>
                        </div>
                    </div>

                    {x.decision_note&&
                        <p>Provider note: {x.decision_note}</p>
                    }

                    {x.decided_at&&
                        <small>
                            Decision recorded: {date(x.decided_at)}
                        </small>
                    }

                    {isPending&&expired&&
                        <p className="ch-muted">
                            Proposed deadline has passed.
                            Automatic expiry is pending.
                        </p>
                    }

                    {provider&&isPending&&active&&!expired&&<>
                        <label>Decision note (optional)
                            <textarea
                                maxLength={500}
                                value={notes[x.id]||''}
                                onChange={e=>setNotes(old=>({
                                    ...old,
                                    [x.id]:e.target.value
                                }))}
                                placeholder="Add a note for the borrower"
                            />
                        </label>

                        <div className="action-row">
                            <button
                                disabled={
                                    working||loading||
                                    disputed
                                }
                                onClick={()=>{
                                    if(window.confirm(
                                        'Approve the revised deadline?'
                                    )){
                                        perform(
                                            ()=>api(
                                                '/extensions/'+x.id+
                                                '/decide',{
                                                    decision:'APPROVED',
                                                    note:(notes[x.id]||'').trim()
                                                }
                                            ),
                                            'Extension approved.'
                                        );
                                    }
                                }}
                            >Approve extension</button>

                            <button
                                className="danger"
                                disabled={working||loading}
                                onClick={()=>{
                                    if(window.confirm(
                                        'Reject this extension request?'
                                    )){
                                        perform(
                                            ()=>api(
                                                '/extensions/'+x.id+
                                                '/decide',{
                                                    decision:'REJECTED',
                                                    note:(notes[x.id]||'').trim()
                                                }
                                            ),
                                            'Extension rejected.'
                                        );
                                    }
                                }}
                            >Reject extension</button>
                        </div>
                    </>}

                    {borrower&&isPending&&
                     x.requested_by===memberId&&
                        <button
                            className="danger"
                            disabled={working||loading}
                            onClick={()=>{
                                if(window.confirm(
                                    'Withdraw this extension request?'
                                )){
                                    perform(
                                        ()=>api(
                                            '/extensions/'+x.id+
                                            '/cancel',{}
                                        ),
                                        'Extension request withdrawn.'
                                    );
                                }
                            }}
                        >Withdraw request</button>
                    }
                </div>
            })}
        </>}
    </section>
}

function ExchangeTimeline({
    exchangeId,api,version,admin=false
}:{
    exchangeId:string,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    version:string,
    admin?:boolean
}){
    const [view,setView]=useState<any>(null);
    const [page,setPage]=useState(1);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [revision,setRevision]=useState(0);

    useEffect(()=>{
        let active=true;

        setLoading(true);
        setError('');

        api(
            (admin?'/admin/exchanges/':'/exchanges/')+
            exchangeId+
            '/timeline?page='+page+'&limit=20'
        ).then(result=>{
            if(active)setView(result);
        }).catch(err=>{
            if(active)setError(String(err));
        }).finally(()=>{
            if(active)setLoading(false);
        });

        return()=>{active=false};
    },[api,exchangeId,page,version,revision,admin]);

    const human=(value:string)=>
        String(value||'')
            .toLowerCase()
            .replace(/_/g,' ')
            .replace(/^./,c=>c.toUpperCase());

    const date=(value:string)=>
        value?new Date(value).toLocaleString():'Not recorded';

    const labels:Record<string,string>={
        EXCHANGE_ACCEPTED:'Exchange accepted',
        HANDOVER_CONFIRMED:'Handover confirmed',
        RESOURCE_RETURNED:'Resource returned',
        EXCHANGE_COMPLETED:'Exchange completed',
        EXCHANGE_CANCELLED:'Exchange cancelled',
        HANDOVER_EXPIRED:'Handover expired',
        EXTENSION_REQUESTED:'Extension requested',
        EXTENSION_APPROVED:'Extension approved',
        EXTENSION_REJECTED:'Extension rejected',
        EXTENSION_CANCELLED:'Extension cancelled',
        EXTENSION_EXPIRED:'Extension expired',
        DISPUTE_OPENED:'Dispute opened',
        DISPUTE_UNDER_REVIEW:'Dispute under review',
        DISPUTE_RESOLVED:'Dispute resolved',
        DISPUTE_DISMISSED:'Dispute dismissed',
        DISPUTED_HANDOVER_CANCELLED:'Disputed handover cancelled',
        REMINDER_SENT:'Reminder sent',
        OVERDUE_ESCALATED:'Overdue escalation',
        RELIABILITY_UPDATED:'Reliability updated'
    };

    return <section className="ch-timeline">
        <div className="ch-timeline-heading">
            <h3>
                {admin?'Administrator exchange activity':
                    'Exchange activity'}
            </h3>
            <button
                type="button"
                className="secondary"
                disabled={loading}
                onClick={()=>setRevision(v=>v+1)}
            >Refresh activity</button>
        </div>


        {admin&&
            <div className="ch-admin-timeline-notice">
                <strong>Administrator audit view</strong>
                <p>
                    Community-scoped exchange history,
                    including recorded reminders for
                    both participants.
                </p>
                <small>
                    Historical reconstructed events
                    are identified separately.
                    Recorded reminders do not prove delivery.
                </small>
            </div>
        }

        {loading&&<p role="status">Loading activity...</p>}
        {error&&<p role="alert" className="error">{error}</p>}

        {!loading&&!error&&view&&<>
            <div className="ch-exchange-summary">
                <div>
                    <small>Extensions</small>
                    <strong>{view.summary.extensions.total}</strong>
                    <small>{view.summary.extensions.pending} pending</small>
                </div>
                <div>
                    <small>Disputes</small>
                    <strong>{view.summary.disputes.total}</strong>
                    <small>{view.summary.disputes.active} active</small>
                </div>
                <div>
                    <small>Activity events</small>
                    <strong>{view.pagination.total}</strong>
                </div>
            </div>

            {view.summary.disputes.active>0&&
                <div className="ch-dispute-warning">
                    An active dispute requires resolution before
                    exchange completion.
                </div>
            }

            <div className="ch-participants">
                <p>Borrower: {view.exchange.borrower_name}</p>
                <p>Provider: {view.exchange.provider_name}</p>
                {view.exchange.original_due_at&&
                    <p>Original deadline: {
                        date(view.exchange.original_due_at)
                    }</p>
                }
                {view.exchange.due_at&&
                    <p>Current deadline: {
                        date(view.exchange.due_at)
                    }</p>
                }
            </div>

            {view.summary.reliability.map((r:any,i:number)=>
                <div className="ch-reliability" key={i}>
                    Reliability: {Number(r.points)>0?'+':''}
                    {r.points} points — {r.reason}
                </div>
            )}

            {!view.events.length&&<p>No activity recorded.</p>}

            <ol className="ch-timeline-list">
                {view.events.map((event:any)=>{
                    const d=event.details||{};
                    const title=event.event_type==='STATUS_CHANGED'
                        ?human(event.new_status)
                        :labels[event.event_type]||
                            human(event.event_type);

                    return <li key={event.id}>
                        <div className="ch-timeline-dot"/>
                        <div className="ch-timeline-event">
                            <strong>{title}</strong>

                            <small>
                                {date(event.created_at)}
                                {' · '}{event.actor_name}
                            </small>

                            {event.previous_status&&event.new_status&&
                                event.previous_status!==event.new_status&&
                                <p>
                                    {human(event.previous_status)}
                                    {' → '}
                                    {human(event.new_status)}
                                </p>
                            }

                            {d.additional_hours!=null&&
                                <p>Additional hours: {d.additional_hours}</p>
                            }

                            {d.proposed_due_at&&
                                <p>Proposed deadline: {
                                    date(d.proposed_due_at)
                                }</p>
                            }

                            {d.category&&
                                <p>Category: {human(d.category)}</p>
                            }

                            {d.resolution&&<p>{d.resolution}</p>}
                            {d.reason&&<p>{d.reason}</p>}

                            {d.reminder_type&&
                                <p>{human(d.reminder_type)}</p>
                            }


                            {admin&&d.recipient&&
                                <p>
                                    Reminder recipient: {
                                        d.recipient===view.exchange.borrower
                                            ?view.exchange.borrower_name:
                                        d.recipient===view.exchange.provider
                                            ?view.exchange.provider_name:
                                            d.recipient
                                    }
                                </p>
                            }

                            {d.source&&
                                event.event_type==='EXCHANGE_ACCEPTED'&&
                                <p>Acceptance source: {human(d.source)}</p>
                            }

                            {d.previous_dispute_status&&
                             d.new_dispute_status&&
                                <p>
                                    Dispute: {
                                        human(d.previous_dispute_status)
                                    }
                                    {' → '}
                                    {human(d.new_dispute_status)}
                                </p>
                            }

                            {d.confirmed_no_transfer===true&&
                                <p>
                                    Administrator recorded
                                    no-transfer confirmation.
                                </p>
                            }

                            {d.escalation_level!=null&&
                                <p>Escalation level: {
                                    d.escalation_level
                                }</p>
                            }

                            {d.overdue_minutes!=null&&
                                <p>{d.overdue_minutes} minutes overdue</p>
                            }

                            {d.points!=null&&
                                <p>
                                    {Number(d.points)>0?'+':''}
                                    {d.points} points
                                </p>
                            }

                            {event.source==='RECONSTRUCTED'&&
                                <span className="ch-history-label">
                                    Reconstructed historical event
                                </span>
                            }
                        </div>
                    </li>
                })}
            </ol>

            <div className="ch-pagination">
                <button
                    className="secondary"
                    disabled={page<=1}
                    onClick={()=>setPage(v=>v-1)}
                >Previous</button>

                <small>
                    Page {view.pagination.page} of {
                        Math.max(1,view.pagination.total_pages)
                    }
                </small>

                <button
                    className="secondary"
                    disabled={!view.pagination.has_more}
                    onClick={()=>setPage(v=>v+1)}
                >Next</button>
            </div>
        </>}
    </section>
}



function AdminDisputeActions({
    dispute,member,api,onChanged
}:{
    dispute:any,
    member:any,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    onChanged:()=>void
}){
    const [resolution,setResolution]=useState('');
    const [confirmNoTransfer,setConfirmNoTransfer]=useState(false);

    const [working,setWorking]=useState(false);
    const [error,setError]=useState('');
    const [success,setSuccess]=useState('');

    const authorized=member?.role==='ADMIN';

    const own=
        dispute.borrower===member?.id||
        dispute.provider===member?.id;

    const open=dispute.status==='OPEN';
    const reviewing=dispute.status==='UNDER_REVIEW';

    const validResolution=
        resolution.trim().length>=10&&
        resolution.trim().length<=2000;


    const recoveryEligible=
        authorized&&
        !own&&
        reviewing&&
        dispute.exchange_status==='HANDOVER_PENDING';

    async function recoverHandover(){
        if(!recoveryEligible||
           working||
           !validResolution||
           !confirmNoTransfer)return;

        const confirmed=window.confirm(
            'Cancel this failed handover and resolve the dispute? '+
            'Proceed only if no resource was transferred. '+
            'This action cannot be undone.'
        );

        if(!confirmed)return;

        setWorking(true);
        setError('');
        setSuccess('');

        try{
            await api(
                '/disputes/'+dispute.id+'/recover',
                {
                    action:'CANCEL_FAILED_HANDOVER',
                    confirm_no_transfer:true,
                    resolution:resolution.trim()
                }
            );

            setSuccess(
                'Failed handover cancelled and dispute resolved.'
            );

            setResolution('');
            setConfirmNoTransfer(false);

            onChanged();

        }catch(err){
            setError(String(err));
        }finally{
            setWorking(false);
        }
    }

    async function decide(
        action:'review'|'resolve'|'dismiss'
    ){
        if(!authorized||own||working)return;

        if(action==='review'&&!open)return;

        if(action!=='review'&&
           (!reviewing||!validResolution))return;

        const confirmation=
            action==='review'
                ?'Start reviewing this dispute?':
            action==='resolve'
                ?'Resolve this dispute with the recorded explanation?':
                'Dismiss this dispute with the recorded explanation?';

        if(!window.confirm(confirmation))return;

        setWorking(true);
        setError('');
        setSuccess('');

        try{
            await api(
                '/disputes/'+dispute.id+'/'+action,
                action==='review'
                    ?{}
                    :{resolution:resolution.trim()}
            );

            setSuccess(
                action==='review'
                    ?'Dispute moved to review.':
                action==='resolve'
                    ?'Dispute resolved successfully.':
                    'Dispute dismissed successfully.'
            );

            setResolution('');
            onChanged();

        }catch(err){
            setError(String(err));
        }finally{
            setWorking(false);
        }
    }

    if(!authorized)return null;

    return <section className="ch-management">

        <h3>Administrative decision</h3>

        {error&&
            <p role="alert" className="error">{error}</p>
        }

        {success&&
            <p role="status" className="ch-success">
                {success}
            </p>
        }

        {own?
            <div className="ch-dispute-warning">
                You cannot review, resolve or dismiss
                a dispute involving your own exchange.
            </div>:

        open?
            <div className="ch-admin-decision">
                <h4>Begin investigation</h4>

                <p>
                    Review the participant statements and
                    available exchange activity before
                    making a final decision.
                </p>

                <button
                    disabled={working}
                    onClick={()=>decide('review')}
                >
                    {working?'Processing...':'Start review'}
                </button>

                <small>
                    Both participants will be notified.
                </small>
            </div>:

        reviewing?
            <div className="ch-admin-decision">
                <h4>Record your decision</h4>

                <label>Resolution explanation
                    <textarea
                        value={resolution}
                        minLength={10}
                        maxLength={2000}
                        disabled={working}
                        onChange={e=>setResolution(
                            e.target.value
                        )}
                        placeholder="Explain the findings and final decision..."
                    />
                </label>

                <small>
                    {resolution.length}/2000 characters.
                    Minimum 10 characters.
                </small>


                {recoveryEligible&&
                    <section className="ch-recovery-panel">

                        <span className="ch-recovery-label">
                            RESTRICTED RECOVERY ACTION
                        </span>

                        <h4>Recover failed handover</h4>

                        <p>
                            Cancel an unconfirmed handover
                            when the resource was never
                            transferred to the requester.
                        </p>

                        <div className="ch-recovery-effects">
                            <strong>Recovery consequences</strong>

                            <ul>
                                <li>Exchange becomes CANCELLED.</li>
                                <li>Dispute becomes RESOLVED.</li>
                                <li>Associated request is cancelled.</li>
                                <li>Pending or confirmed reservation is released.</li>
                                <li>Pending extensions are cancelled.</li>
                                <li>Both participants are notified.</li>
                                <li>Recovery is recorded in the activity history.</li>
                            </ul>
                        </div>

                        <div className="ch-dispute-warning">
                            Do not use this action if the
                            requester possesses the resource
                            or its location is uncertain.
                            This action does not issue refunds
                            or automatically adjust reliability points.
                        </div>

                        <label className="ch-recovery-confirm">
                            <input
                                type="checkbox"
                                checked={confirmNoTransfer}
                                disabled={working}
                                onChange={e=>setConfirmNoTransfer(
                                    e.target.checked
                                )}
                            />

                            <span>
                                I have verified that no resource
                                was transferred to the requester.
                            </span>
                        </label>

                        <small>
                            Enter the recovery explanation
                            in the resolution field above.
                        </small>

                        <button
                            type="button"
                            className="danger"
                            disabled={
                                working||
                                !validResolution||
                                !confirmNoTransfer
                            }
                            onClick={recoverHandover}
                        >
                            {working
                                ?'Processing...':
                                'Cancel failed handover'}
                        </button>

                    </section>
                }

                <div className="ch-admin-decision-info">
                    <strong>Resolve</strong>
                    <p>
                        Close the dispute after documenting
                        the outcome.
                    </p>

                    <strong>Dismiss</strong>
                    <p>
                        Close the dispute when the reported
                        issue does not warrant further action.
                    </p>
                </div>

                <div className="action-row">
                    <button
                        disabled={working||!validResolution}
                        onClick={()=>decide('resolve')}
                    >Resolve dispute</button>

                    <button
                        className="danger"
                        disabled={working||!validResolution}
                        onClick={()=>decide('dismiss')}
                    >Dismiss dispute</button>
                </div>

                <small>
                    Final decisions are recorded in the
                    exchange activity history. Both participants
                    will receive notifications.
                </small>

                <div className="ch-dispute-warning">
                    Closing a dispute does not automatically
                    cancel the exchange, release a resource,
                    refund a payment or change reliability points.
                </div>
            </div>:

            <div className="ch-admin-final">
                <strong>Decision finalized</strong>
                <p>
                    This dispute is closed. Further administrative
                    decisions are unavailable.
                </p>
            </div>
        }

    </section>
}

function AdminDisputeDashboard({
    member,api,version
}:{
    member:any,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    version:string
}){
    const [disputes,setDisputes]=useState<any[]>([]);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [search,setSearch]=useState('');
    const [filter,setFilter]=useState('ALL');
    const [expanded,setExpanded]=useState('');
    const [timelineDispute,setTimelineDispute]=useState('');

    const [revision,setRevision]=useState(0);

    const authorized=member?.role==='ADMIN';

    useEffect(()=>{
        if(!authorized)return;

        let active=true;

        setLoading(true);
        setError('');

        api('/admin/disputes')
            .then(result=>{
                if(active)setDisputes(result);
            })
            .catch(err=>{
                if(active){
                    setDisputes([]);
                    setError(String(err));
                }
            })
            .finally(()=>{
                if(active)setLoading(false);
            });

        return()=>{active=false};
    },[api,authorized,version,revision]);

    if(!authorized)return <section className="panel">
        <h1>Access restricted</h1>
        <p>Administrator access is required.</p>
    </section>;

    const statuses=[
        'OPEN','UNDER_REVIEW','RESOLVED','DISMISSED'
    ];

    const human=(value:string)=>
        String(value||'').replace(/_/g,' ');

    const date=(value:any)=>
        value?new Date(value).toLocaleString():'Not recorded';

    const filtered=disputes.filter(d=>{
        const matchesStatus=
            filter==='ALL'||d.status===filter;

        const text=[
            d.id,d.exchange_id,d.item,d.category,
            d.description,d.borrower_name,
            d.provider_name,d.raised_by_name
        ].filter(Boolean).join(' ').toLowerCase();

        return matchesStatus&&
            text.includes(search.trim().toLowerCase());
    });

    return <section className="ch-admin-dashboard">

        <div className="ch-admin-heading">
            <div>
                <span className="eyebrow">
                    COMMUNITY ADMINISTRATION
                </span>

                <h1>Dispute management</h1>

                <p>
                    Review and manage exchange issues
                    within your community.
                </p>
            </div>

            <button
                className="secondary"
                disabled={loading}
                onClick={()=>setRevision(v=>v+1)}
            >Refresh disputes</button>
        </div>

        <div className="ch-admin-scope">
            <strong>Administrator workspace</strong>
            <small>Community: {member.community}</small>
            <small>
                Access is restricted to authorized
                community administrators.
            </small>
        </div>

        {loading&&
            <p role="status">Loading community disputes...</p>
        }

        {error&&
            <p role="alert" className="error">{error}</p>
        }

        {!loading&&!error&&<>

            <div className="ch-admin-stats">
                {statuses.map(status=>
                    <div className="panel" key={status}>
                        <span className={
                            'ch-status ch-dispute-'+
                            status.toLowerCase()
                        }>{human(status)}</span>

                        <strong>
                            {disputes.filter(
                                d=>d.status===status
                            ).length}
                        </strong>
                    </div>
                )}
            </div>

            <p className="ch-muted">
                Statistics cover the latest
                {` ${disputes.length} `}loaded disputes.
                The server returns at most 200 records.
            </p>

            <div className="panel ch-admin-filters">
                <label>Search disputes
                    <input
                        value={search}
                        onChange={e=>setSearch(e.target.value)}
                        placeholder="Item, participant or issue..."
                    />
                </label>

                <label>Dispute status
                    <select
                        value={filter}
                        onChange={e=>setFilter(e.target.value)}
                    >
                        <option value="ALL">All statuses</option>

                        {statuses.map(status=>
                            <option key={status} value={status}>
                                {human(status)}
                            </option>
                        )}
                    </select>
                </label>

                <button
                    className="secondary"
                    onClick={()=>{
                        setSearch('');
                        setFilter('ALL');
                    }}
                >Clear filters</button>
            </div>

            <p className="ch-muted">
                Showing {filtered.length} of
                {' '}{disputes.length} disputes
            </p>

            {!filtered.length&&
                <div className="panel">
                    <h3>No matching disputes</h3>
                    <p>
                        No disputes match the selected filters.
                    </p>
                </div>
            }

            {filtered.map(d=>{
                const own=
                    d.borrower===member.id||
                    d.provider===member.id;

                return <article
                    className="panel ch-admin-dispute"
                    key={d.id}
                >
                    <div className="ch-exchange-heading">
                        <div>
                            <span className={
                                'ch-status ch-dispute-'+
                                d.status.toLowerCase()
                            }>{human(d.status)}</span>

                            <h2>{d.item}</h2>
                        </div>

                        <span className="pill">
                            {d.intent}
                        </span>
                    </div>

                    <p className="ch-admin-category">
                        {human(d.category)}
                    </p>

                    <p className="ch-dispute-description">
                        {d.description}
                    </p>

                    <div className="ch-admin-details">
                        <div>
                            <small>Borrower</small>
                            <strong>{d.borrower_name}</strong>
                        </div>

                        <div>
                            <small>Provider</small>
                            <strong>{d.provider_name}</strong>
                        </div>

                        <div>
                            <small>Reported by</small>
                            <strong>{d.raised_by_name}</strong>
                        </div>

                        <div>
                            <small>Exchange status</small>
                            <strong>{human(d.exchange_status)}</strong>
                        </div>
                    </div>

                    <small>
                        Reported: {date(d.created_at)}
                    </small>

                    {own&&
                        <div className="ch-dispute-warning">
                            Conflict of interest: you are a
                            participant in this exchange.
                            Administrative decisions are prohibited.
                        </div>
                    }

                    <div className="action-row">
                        <button
                            className="secondary"
                            aria-expanded={expanded===d.id}
                            onClick={()=>setExpanded(
                                expanded===d.id?'':d.id
                            )}
                        >
                            {expanded===d.id
                                ?'Hide details':'View dispute details'}
                        </button>
                    </div>

                    {expanded===d.id&&
                        <section className="ch-management">
                            <h3>Dispute information</h3>

                            <div className="ch-admin-identifiers">
                                <small>Dispute ID</small>
                                <code>{d.id}</code>

                                <small>Exchange ID</small>
                                <code>{d.exchange_id}</code>
                            </div>

                            <p>
                                Last updated: {date(d.updated_at)}
                            </p>

                            {d.due_at&&
                                <p>
                                    Return deadline: {date(d.due_at)}
                                </p>
                            }

                            {Number(d.overdue_minutes)>0&&
                                <p>
                                    Recorded overdue duration:
                                    {' '}{d.overdue_minutes} minutes
                                </p>
                            }

                            {Number(d.escalation_level)>0&&
                                <p>
                                    Escalation level:
                                    {' '}{d.escalation_level}/4
                                </p>
                            }

                            {d.resolution&&
                                <div className="ch-resolution">
                                    <strong>
                                        Administrator resolution
                                    </strong>

                                    <p>{d.resolution}</p>

                                    <small>
                                        Decided by:
                                        {' '}{d.resolved_by_name||
                                            'Not recorded'}
                                    </small>

                                    <p><small>
                                        {date(d.resolved_at)}
                                    </small></p>
                                </div>
                            }

                            <AdminDisputeActions
                                key={d.id}
                                dispute={d}
                                member={member}
                                api={api}
                                onChanged={()=>setRevision(v=>v+1)}
                            />

                            
                            <div className="ch-admin-timeline-control">
                                <h3>Exchange audit history</h3>

                                <p>
                                    Inspect recorded exchange events,
                                    participant actions, extensions,
                                    disputes and reminder history.
                                </p>

                                <button
                                    className="secondary"
                                    aria-expanded={timelineDispute===d.id}
                                    onClick={()=>setTimelineDispute(
                                        timelineDispute===d.id?'':d.id
                                    )}
                                >
                                    {timelineDispute===d.id
                                        ?'Hide exchange timeline':
                                        'View exchange timeline'}
                                </button>

                                {timelineDispute===d.id&&
                                    <ExchangeTimeline
                                        key={'admin:'+d.exchange_id}
                                        exchangeId={d.exchange_id}
                                        api={api}
                                        admin={true}
                                        version={
                                            JSON.stringify(d)+
                                            version+
                                            revision
                                        }
                                    />
                                }
                            </div>


                        </section>
                    }
                </article>
            })}
        </>}
    </section>
}

export default function Home(){const [token,T]=useState(''),[me,M]=useState<any>(null),[tab,S]=useState('Home'),[error,E]=useState(''),[busy,B]=useState(false),[register,R]=useState(false),[requests,Q]=useState<any[]>([]),[listings,L]=useState<any[]>([]),[exchanges,X]=useState<any[]>([]),[notifications,N]=useState<any[]>([]),[demand,D]=useState<any[]>([]),[description,A]=useState(''),[parsed,P]=useState<any>(null),[selected,J]=useState(''),[offers,O]=useState<any[]>([]),[matches,H]=useState<any[]>([]),
    [availability,AV]=useState<any[]>([]),
    [myAvailability,MAV]=useState<any[]>([]),
    [reservations,RS]=useState<any[]>([]),
    [listingKind,LK]=useState('SALE'),
    [expandedExchange,EE]=useState('');
const api=useCallback(async(path:string,body?:any,method?:string)=>{const r=await fetch(base+path,{method:method||(body===undefined?'GET':'POST'),headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},...(body===undefined?{}:{body:JSON.stringify(body)})});const x=await r.json();if(!r.ok)throw Error(typeof x.message==='string'?x.message:'Request failed');return x},[token]);
const refresh=useCallback(async()=>{if(!token)return;try{const [m,q,l,x,n,d,av,mav,rs]=await Promise.all(
        ['/me','/requests','/listings','/exchanges',
         '/notifications','/demand','/availability',
         '/availability/mine','/reservations']
        .map(p=>api(p))
    );
    AV(av);MAV(mav);RS(rs);M(m);Q(q);L(l);X(x);N(n);D(d)}catch(e){E(String(e))}},[api,token]);
useEffect(()=>{if(!token)return;refresh();const s=io(base,{auth:{token}});s.on('refresh',refresh);const timer=setInterval(refresh,30000);return()=>{s.disconnect();clearInterval(timer)}},[token,refresh]);
async function run(f:()=>Promise<any>){B(true);E('');try{await f();await refresh()}catch(e){E(String(e))}finally{B(false)}}
function data(e:React.FormEvent<HTMLFormElement>){e.preventDefault();return Object.fromEntries(new FormData(e.currentTarget)) as any}
if(!token)return <main className="landing"><section><div className="brand">⬡ CigHive</div><span className="eyebrow">THE COMMUNITY EXCHANGE</span><h1>Good things<br/>are closer<br/>than you think.</h1><p>Don't search for who has it. Just ask — we'll find who can help.</p><div className="tag">Ask. Match. Exchange.</div></section><form className="panel auth" onSubmit={e=>{const d=data(e);run(async()=>{const r=await api(register?'/register':'/login',d);T(r.token)})}}><h2>{register?'Join your community':'Welcome back'}</h2>{register&&<><label>Name<input name="name" required/></label><label>Invitation code<input name="code" required/></label></>}<label>Email<input name="email" type="email" required/></label><label>Password<input name="password" type="password" required minLength={10}/></label><button disabled={busy}>{register?'Create account':'Sign in'}</button><button type="button" className="secondary" onClick={()=>R(!register)}>{register?'Already a member? Sign in':'New here? Join CigHive'}</button>{error&&<p role="alert">{error}</p>}</form></main>;
return <div className="shell"><aside><div className="brand">⬡ CigHive</div><small>YOUR COMMUNITY</small>{['Home','Ask','Community','Marketplace','Availability','Reservations','Exchanges','Notifications','Demand Radar','Profile',...(me?.role==='ADMIN'?['Admin Disputes']:[])].map(t=><button key={t} className={tab===t?'active':'nav'} onClick={()=>{S(t);J('')}}>{t}{t==='Notifications'&&` (${notifications.filter(n=>!n.read_at).length})`}</button>)}<button className="nav" onClick={()=>{S('Home');EE('');T('');M(null);Q([]);L([]);X([]);N([]);D([]);J('');O([]);H([]);AV([]);MAV([]);RS([]);P(null);A('')}}>Sign out</button></aside><main className="content"><header><span className="eyebrow">ASK. MATCH. EXCHANGE.</span><span>{me?.name||'Loading…'}</span></header>{error&&<p className="error" role="alert">{error}</p>}{busy&&<p role="status">Working…</p>}
{tab==='Home'&&<><div className="hero"><span className="eyebrow">NEIGHBOURS HELPING NEIGHBOURS</span><h1>What do you need today?</h1><p>From a charger to a textbook, your community might already have it.</p><button onClick={()=>S('Ask')}>Ask CigHive →</button></div><div className="stats">{[[requests.filter(r=>r.status==='OPEN').length,'Open requests'],[listings.length,'Available listings'],[exchanges.length,'Your exchanges']].map(([v,l])=><div className="panel" key={l}><h2>{v}</h2>{l}</div>)}</div></>}
{tab==='Ask'&&<section className="panel"><h1>Ask CigHive</h1><label>Describe your need<textarea value={description} onChange={e=>{A(e.target.value);P(null)}} placeholder="I need a Type-C charger for two hours" maxLength={500}/></label><button disabled={busy||!description.trim()} onClick={()=>run(async()=>P(await api('/parse',{description})))}>Understand my request</button>{parsed&&<form onSubmit={e=>{const d=data(e);run(async()=>{await api('/requests',{description,item:d.item,intent:d.intent,hours:Number(d.hours),budget:d.budget===''?null:Number(d.budget)});P(null);A('');S('Community')})}}><p>Review interpretation · {parsed.source}</p><label>Item<input name="item" defaultValue={parsed.item} required/></label><label>Intent<select name="intent" defaultValue={parsed.intent}><option>BORROW</option><option>BUY</option></select></label><label>Hours<input name="hours" type="number" min="1" max="720" defaultValue={parsed.hours} required/></label><label>Budget (₹)<input name="budget" type="number" min="0" defaultValue={parsed.budget??''}/></label><button disabled={busy}>Publish request</button></form>}</section>}
{tab==='Community'&&<><h1>Community requests</h1>{!requests.length&&<p>No requests yet. Be the first to ask.</p>}{requests.map(r=><article className="panel" key={r.id}><span className="pill">{r.intent} · {r.status}</span><h2>{r.item}</h2><p>{r.description}</p><small>{r.owner_name} · {r.hours} hours · {r.budget==null?'Flexible budget':'₹'+r.budget}</small>{r.owner!==me?.id&&r.status==='OPEN'&&<form onSubmit={e=>{const d=data(e);run(()=>api('/requests/'+r.id+'/offers',{note:d.note,price:Number(d.price)}))}}><label>Offer details<input name="note" required placeholder="I can help…"/></label><label>Price (₹)<input name="price" type="number" min="0" defaultValue="0" required/></label><button disabled={busy}>I can help</button></form>}{r.owner===me?.id&&<button className="secondary" onClick={()=>run(async()=>{J(r.id);O(await api('/requests/'+r.id+'/offers'));H(await api('/requests/'+r.id+'/matches'))})}>View offers & matches</button>}{selected===r.id&&<div><h3>Offers</h3>{offers.length===0&&<p>No offers yet.</p>}{offers.map(o=><div key={o.id}><p>{o.provider_name}: {o.note} · ₹{o.price} · {o.status}</p>{o.status==='OPEN'&&r.status==='OPEN'&&<button onClick={()=>run(async()=>{await api('/offers/'+o.id+'/accept',{});J('');S('Exchanges')})}>Accept offer</button>}</div>)}<h3>Matching listings</h3>{matches.length===0&&<p>No compatible listings found.</p>}{matches.map(m=>
        <div className="match-card" key={m.id}>
            <span className="pill">
                {Math.round(m.score*100)}% match
            </span>
            <span className="pill">{m.matching_mode}</span>
            <h3>{m.item}</h3>
            <p>{m.description}</p>
            <p>{m.owner_name} · ₹{m.price}</p>
            <small>{m.reason}</small>
            {m.expires_at&&
                <p>Available until: {
                    new Date(m.expires_at).toLocaleString()
                }</p>
            }
            {r.intent==='BORROW'&&
             r.status==='OPEN'&&
             m.kind==='AVAILABLE'&&
                <button disabled={busy||reservations.some(
                    a=>a.request_id===r.id&&
                    ['PENDING','CONFIRMED','ACTIVE'].includes(a.status)
                )} onClick={()=>run(async()=>{
                    await api('/availability/'+m.id+'/reserve',{
                        request_id:r.id
                    });
                    H([]);J('');S('Reservations');
                })}>
                    Reserve resource
                </button>
            }
        </div>
    )}</div>}</article>)}</>}
{tab==='Marketplace'&&<><h1>Marketplace & availability</h1><form className="panel" onSubmit={e=>{const d=data(e);run(()=>api('/listings',{
        ...d,
        price:Number(d.price),
        hours:Number(d.hours),
        available_from:d.available_from
            ?new Date(d.available_from).toISOString()
            :undefined
    }))}}><h2>Share a resource</h2><label>Type<select name="kind" value={listingKind} onChange={e=>LK(e.target.value)}><option>SALE</option><option>AVAILABLE</option><option>WANTED</option></select></label><label>Item<input name="item" required/></label><label>Description<input name="description" required/></label><label>Price / budget (₹)<input name="price" type="number" min="0" defaultValue="0" required/></label>{listingKind==='AVAILABLE'&&<>
        <label>Available from
            <input name="available_from" type="datetime-local"/>
        </label>
        <small>Leave empty to start immediately.</small>
        <label>Availability hours
            <input name="hours" type="number"
                min="1" max="720" defaultValue="3" required/>
        </label>
    </>}<button disabled={busy}>Publish listing</button></form><div className="stats">{listings.map(l=><article className="panel" key={l.id}><span className="pill">{l.kind}</span><h2>{l.item}</h2><p>{l.description}</p><p>₹{l.price} · {l.owner_name}</p></article>)}</div></>}

{tab==='Availability'&&<>
    <h1>Smart Availability</h1>
    <p>Share resources when you are not using them.</p>

    <button onClick={()=>{
        LK('AVAILABLE');S('Marketplace')
    }}>+ Share available resource</button>

    <h2>My availability</h2>

    {!myAvailability.length&&
        <p>You have not shared any temporary resources yet.</p>
    }

    {myAvailability.map(l=>
        <article className="panel" key={l.id}>
            <span className="pill">{l.availability_status}</span>
            <h2>{l.item}</h2>
            <p>{l.description}</p>
            <p>₹{l.price}</p>

            <small>From: {
                new Date(l.available_from).toLocaleString()
            }</small>
            <p>Until: {
                new Date(l.expires_at).toLocaleString()
            }</p>

            {['AVAILABLE','SCHEDULED','RESERVED']
                .includes(l.availability_status)&&
                l.status==='OPEN'&&
                new Date(l.expires_at).getTime()>Date.now()&&
                <form onSubmit={e=>{
                    const d=data(e);
                    run(()=>api(
                        '/availability/'+l.id+'/extend',
                        {hours:Number(d.hours)},'PATCH'
                    ))
                }}>
                    <label>Extend by hours
                        <input name="hours" type="number"
                            min="1" max="720"
                            defaultValue="1" required/>
                    </label>
                    <button disabled={busy}>
                        Extend availability
                    </button>
                </form>
            }

            {['AVAILABLE','SCHEDULED']
                .includes(l.availability_status)&&
                <button className="danger" disabled={busy}
                    onClick={()=>{
                        if(window.confirm('Cancel this availability?'))
                            run(()=>api(
                                '/availability/'+l.id+'/cancel',{}
                            ))
                    }}>
                    Cancel availability
                </button>
            }
        </article>
    )}

    <h2>Community availability</h2>

    {!availability.length&&
        <p>No available community resources yet.</p>
    }

    <div className="stats">
        {availability.map(l=>
            <article className="panel" key={l.id}>
                <span className="pill">
                    {l.availability_status}
                </span>
                <h2>{l.item}</h2>
                <p>{l.description}</p>
                <p>₹{l.price} · {l.owner_name}</p>
                <small>From: {
                    new Date(l.available_from).toLocaleString()
                }</small>
                <p>Until: {
                    new Date(l.expires_at).toLocaleString()
                }</p>
                {l.owner!==me?.id&&
                    <button className="secondary"
                        onClick={()=>{
                            A('I need '+l.item);
                            P(null);S('Ask')
                        }}>
                        Request this resource
                    </button>
                }
            </article>
        )}
    </div>
</>}

{tab==='Reservations'&&<>
    <h1>Your reservations</h1>
    <p>Manage resource requests and provider confirmations.</p>

    {!reservations.length&&
        <p>No reservations yet. Find a matching resource
            from your community requests.</p>
    }

    {reservations.map(a=>
        <article className="panel" key={a.id}>
            <span className="pill">{a.status}</span>
            <span className="pill">
                {a.provider===me?.id?'INCOMING':'OUTGOING'}
            </span>
            <h2>{a.item}</h2>
            <p>Provider: {a.provider_name}</p>
            <p>Requester: {a.requester_name}</p>
            <p>Price: ₹{a.price}</p>
            <p>Reserved until: {
                new Date(a.reserved_until).toLocaleString()
            }</p>

            {a.status==='PENDING'&&<>
                <small>Pending reservations expire automatically
                    after at most 15 minutes.</small>

                <div className="action-row">
                    {a.provider===me?.id&&
                        <button disabled={busy}
                            onClick={()=>run(async()=>{
                                await api(
                                    '/reservations/'+a.id+'/confirm',{}
                                );
                                S('Exchanges');
                            })}>
                            Confirm reservation
                        </button>
                    }
                    <button className="danger" disabled={busy}
                        onClick={()=>{
                            if(window.confirm('Cancel reservation?'))
                                run(()=>api(
                                    '/reservations/'+a.id+'/cancel',{}
                                ))
                        }}>
                        Cancel reservation
                    </button>
                </div>
            </>}

            {['CONFIRMED','ACTIVE','COMPLETED']
                .includes(a.status)&&
                <button className="secondary"
                    onClick={()=>S('Exchanges')}>
                    View exchange
                </button>
            }
        </article>
    )}
</>}


{tab==='Exchanges'&&<>
    <h1>Your exchanges</h1>
    <p>Manage handovers, borrowing deadlines and exchange activity.</p>

    {!exchanges.length&&<p>No exchanges yet.</p>}

    {exchanges.map(e=>{
        const borrower=e.borrower===me?.id;
        const provider=e.provider===me?.id;

        const active=[
            'BORROWED','DUE_SOON','OVERDUE'
        ].includes(e.status);

        const label=
            e.status==='ACCEPTED'&&provider
                ?'Ready for handover':
            e.status==='HANDOVER_PENDING'&&borrower
                ?'Confirm receipt':
            active&&borrower
                ?'Mark returned':
            e.status==='RETURNED'&&provider
                ?'Confirm return':null;



        return <article
            className="panel ch-exchange-card"
            key={e.id}
        >
            <div className="ch-exchange-heading">
                <div>
                    <span className={
                        'ch-status ch-status-'+e.status.toLowerCase()
                    }>
                        {e.status.replace(/_/g,' ')}
                    </span>
                    <h2>{e.item}</h2>
                </div>

                <span className="pill">
                    {borrower?'REQUESTER':'PROVIDER'}
                </span>
            </div>

            <p>
                {e.intent==='BORROW'?'Borrowing':'Purchase'}
                {' · '}
                {Number(e.price)===0?'Free':'₹'+e.price}
            </p>

            {e.due_at&&
                <p>Due: {new Date(e.due_at).toLocaleString()}</p>
            }

            <ExchangeDeadline exchange={e}/>

            {e.status==='CANCELLED'&&e.cancellation_reason&&
                <p>Cancellation reason: {e.cancellation_reason}</p>
            }

            <div className="action-row">
                {label&&
                    <ExchangeLifecycleAction
                        exchange={e}
                        label={label}
                        busy={busy}
                        api={api}
                        version={
                            JSON.stringify(e)+
                            JSON.stringify(notifications)
                        }
                        onAdvance={()=>run(()=>api(
                            '/exchanges/'+e.id+'/advance',{}
                        ))}
                    />
                }

                <button
                    className="secondary"
                    aria-expanded={expandedExchange===e.id}
                    onClick={()=>EE(
                        expandedExchange===e.id?'':e.id
                    )}
                >
                    {expandedExchange===e.id
                        ?'Hide exchange details':'Manage exchange'}
                </button>
            </div>

            {expandedExchange===e.id&&<>
                <ExchangeDisputes
                    key={'disputes:'+e.id}
                    exchange={e}
                    memberId={me?.id||''}
                    api={api}
                    refresh={refresh}
                    version={JSON.stringify(e)+JSON.stringify(notifications)}
                />

                <ExchangeExtensions
                    key={'extensions:'+e.id}
                    exchange={e}
                    memberId={me?.id||''}
                    api={api}
                    refresh={refresh}
                    version={JSON.stringify(e)+JSON.stringify(notifications)}
                />

                {e.intent==='BORROW'&&
                    <ExchangeReminders
                        key={'reminders:'+e.id}
                        exchangeId={e.id}
                        api={api}
                        version={
                            JSON.stringify(e)+
                            JSON.stringify(notifications)
                        }
                    />
                }

                <ExchangeTimeline
                    key={e.id}
                    exchangeId={e.id}
                    api={api}
                    version={JSON.stringify(e)+JSON.stringify(notifications)}
                />
            </>}
        </article>
    })}
</>}

{tab==='Notifications'&&<><h1>Notifications</h1><button onClick={()=>run(()=>api('/notifications/read',{}))}>Mark all read</button>{notifications.map(n=><article className="panel" key={n.id}>{!n.read_at&&'● '}{n.message}<p><small>{new Date(n.created_at).toLocaleString()}</small></p></article>)}</>}
{tab==='Demand Radar'&&<><h1>Demand Radar</h1><p>Observed requests over the last 30 days. No forecast is available.</p>{demand.map(d=><div className="panel" key={d.item}>{d.item} · {d.demand}<progress value={d.demand} max={Math.max(1,...demand.map(x=>x.demand))}/></div>)}</>}

{tab==='Admin Disputes'&&me?.role==='ADMIN'&&
    <AdminDisputeDashboard
        key={me.id}
        member={me}
        api={api}
        version={JSON.stringify(notifications)}
    />
}

{tab==='Admin Disputes'&&me?.role!=='ADMIN'&&
    <section className="panel">
        <h1>Access restricted</h1>
        <p>Administrator access is required.</p>
        <button onClick={()=>S('Home')}>
            Return home
        </button>
    </section>
}

{tab==='Profile'&&<section className="panel"><h1>{me?.name}</h1><p>Community: {me?.community}</p><h2>{me?.reliability?.points??0} reliability points</h2><p>{me?.reliability?.events??0} recorded returns. On-time return +5, late return −2.</p></section>}
</main></div>}
