'use client';
import {useEffect,useState,useCallback,useRef} from 'react';import {io} from 'socket.io-client';
import {HiveBrand,HiveIcon,HiveMotif,HiveNavigation,HiveHeader,HiveHome,MarketplaceCategoryIcon} from './appearance';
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




function useFreshActionLock(
    requestedEpoch:number,
    refreshEpoch:number,
    clearError:(value:string)=>void
){
    const lock=useRef(false);
    const requested=useRef(requestedEpoch);
    const unlockAfter=useRef<number|null>(null);

    const [stale,setStale]=useState(false);

    requested.current=requestedEpoch;

    useEffect(()=>{
        if(
            unlockAfter.current!==null&&
            refreshEpoch>unlockAfter.current
        ){
            unlockAfter.current=null;
            lock.current=false;
            setStale(false);
            clearError('');
        }
    },[refreshEpoch,clearError]);

    function waitForFresh(){
        lock.current=true;
        unlockAfter.current=requested.current;
        setStale(true);
    }

    return {lock,stale,waitForFresh};
}


function AdminDisputeActions({
    dispute,member,api,onChanged,requestedEpoch,refreshEpoch
}:{
    dispute:any,
    member:any,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    onChanged:()=>void,
    requestedEpoch:number,
    refreshEpoch:number
}){
    const [resolution,setResolution]=useState('');
    const [confirmNoTransfer,setConfirmNoTransfer]=useState(false);

    const [working,setWorking]=useState(false);
    const [error,setError]=useState('');
    const [success,setSuccess]=useState('');

    const {lock,stale,waitForFresh}=useFreshActionLock(
        requestedEpoch,refreshEpoch,setError
    );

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
           working||stale||lock.current||
           !validResolution||
           !confirmNoTransfer)return;

        const confirmed=window.confirm(
            'Cancel this failed handover and resolve the dispute? '+
            'Proceed only if no resource was transferred. '+
            'This action cannot be undone.'
        );

        if(!confirmed)return;

        lock.current=true;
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

            waitForFresh();
            onChanged();

        }catch(err){
            setError(String(err));
            waitForFresh();
        }finally{
            setWorking(false);
        }
    }

    async function decide(
        action:'review'|'resolve'|'dismiss'
    ){
        if(!authorized||own||working||stale||lock.current)return;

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

        lock.current=true;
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
            waitForFresh();
            onChanged();

        }catch(err){
            setError(String(err));
            waitForFresh();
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

        {stale&&
            <div className="ch-dispute-warning" role="status">
                <p>
                    Refresh the dispute before making another
                    administrative decision.
                </p>
                <button
                    type="button"
                    className="secondary"
                    disabled={working}
                    onClick={onChanged}
                >
                    Reload dispute
                </button>
            </div>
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
                    disabled={working||stale}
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
                        disabled={working||stale}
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
                                disabled={working||stale}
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
                                working||stale||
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
                        disabled={working||stale||!validResolution}
                        onClick={()=>decide('resolve')}
                    >Resolve dispute</button>

                    <button
                        className="danger"
                        disabled={working||stale||!validResolution}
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
    member,api,version,initialDispute=''
}:{
    member:any,
    api:(path:string,body?:any,method?:string)=>Promise<any>,
    version:string,
    initialDispute?:string
}){
    const [disputes,setDisputes]=useState<any[]>([]);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [search,setSearch]=useState(initialDispute);
    const [filter,setFilter]=useState('ALL');
    const [expanded,setExpanded]=useState(initialDispute);
    const [timelineDispute,setTimelineDispute]=useState('');

    const [revision,setRevision]=useState(0);
    const [actionRefreshEpoch,setActionRefreshEpoch]=useState(0);

    const authorized=member?.role==='ADMIN';

    useEffect(()=>{
        if(!authorized)return;

        let active=true;

        setLoading(true);
        setError('');

        api('/admin/disputes')
            .then(result=>{
                if(!Array.isArray(result))
                    throw Error('Invalid dispute response');

                if(active){
                    setDisputes(result);
                    setActionRefreshEpoch(revision);
                }
            })
            .catch(err=>{
                if(active){
                    if([401,403].includes(
                        Number((err as any)?.status)
                    )){
                        setDisputes([]);
                    }

                    setError(String(err));
                }
            })
            .finally(()=>{
                if(active)setLoading(false);
            });

        return()=>{active=false};
    },[api,authorized,member?.community,version,revision]);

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

        {error&&disputes.length>0&&
            <p className="mp-warning">
                Showing last synchronized disputes.
                Actions are disabled until refresh succeeds.
            </p>
        }

        {(disputes.length>0||(!loading&&!error))&&<>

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

                            <div inert={loading||Boolean(error)}>
<AdminDisputeActions
                                key={d.id}
                                dispute={d}
                                member={member}
                                api={api}
                                requestedEpoch={revision}
                                refreshEpoch={actionRefreshEpoch}
                                onChanged={()=>{
                                    setLoading(true);
                                    setRevision(v=>v+1);
                                }}
                            />
</div>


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


type MarketplaceApi = (
    path:string,
    body?:any,
    method?:string
)=>Promise<any>;

const marketplaceCategories=[
    'ALL','ELECTRONICS','BOOKS_STUDY',
    'FURNITURE','CLOTHING','SPORTS',
    'STATIONERY','KITCHEN','TOOLS',
    'PERSONAL_CARE','ACCESSORIES','OTHER'
];

const marketplaceConditions=[
    'ALL','NEW','LIKE_NEW','GOOD',
    'FAIR','POOR','UNSPECIFIED'
];

const marketplaceDefaults={
    q:'',
    kind:'ALL',
    category:'ALL',
    condition:'ALL',
    min_price:'',
    max_price:'',
    negotiable:'ALL',
    sort:'NEWEST'
};

function marketplaceLabel(value:string){
    return value.toLowerCase()
        .replace(/_/g,' ')
        .replace(/\b\w/g,c=>c.toUpperCase());
}

function MarketplaceDiscovery({
    api,
    version,
    onOfferCreated
}:{
    api:MarketplaceApi;
    version:number;
    onOfferCreated:()=>void;
}){
    const [draft,setDraft]=useState({
        ...marketplaceDefaults
    });

    const [filters,setFilters]=useState({
        ...marketplaceDefaults
    });

    const [page,setPage]=useState(1);
    const [result,setResult]=useState<any>(null);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [validation,setValidation]=useState('');
    const [reload,setReload]=useState(0);
    const [offerListing,setOfferListing]=useState<any>(null);

    function update(
        key:keyof typeof marketplaceDefaults,
        value:string
    ){
        setDraft(previous=>({
            ...previous,
            [key]:value
        }));
        setValidation('');
    }

    useEffect(()=>{
        let active=true;

        const timer=setTimeout(async()=>{
            setLoading(true);
            setError('');

            try{
                const params=new URLSearchParams();

                for(const [key,value] of
                    Object.entries(filters)){
                    if(value!=='')
                        params.set(key,value);
                }

                params.set('page',String(page));
                params.set('limit','12');

                const response=await api(
                    '/marketplace/listings?'+
                    params.toString()
                );

                if(!active)return;

                if(!Array.isArray(response.listings) ||
                    !response.pagination){
                    throw Error(
                        'Invalid marketplace response'
                    );
                }

                const lastPage=Math.max(
                    1,response.pagination.total_pages
                );

                if(page>lastPage){
                    setPage(lastPage);
                    return;
                }

                setResult(response);

            }catch(e){
                if(active){
                    setError(
                        e instanceof Error
                            ?e.message:String(e)
                    );
                    setResult(null);
                }
            }finally{
                if(active)setLoading(false);
            }
        },150);

        return ()=>{
            active=false;
            clearTimeout(timer);
        };

    },[api,filters,page,version,reload]);

    function apply(e:React.FormEvent<HTMLFormElement>){
        e.preventDefault();

        for(const value of [
            draft.min_price,draft.max_price
        ]){
            if(value!==''&&(
                !/^[0-9]+$/.test(value) ||
                Number(value)>10000000
            )){
                setValidation(
                    'Enter a valid whole-number price.'
                );
                return;
            }
        }

        if(
            draft.min_price!=='' &&
            draft.max_price!=='' &&
            Number(draft.min_price)>
                Number(draft.max_price)
        ){
            setValidation(
                'Minimum price cannot exceed maximum price.'
            );
            return;
        }

        setValidation('');
        setPage(1);
        setFilters({
            ...draft,
            q:draft.q.trim()
        });
    }

    function reset(){
        setDraft({...marketplaceDefaults});
        setFilters({...marketplaceDefaults});
        setPage(1);
        setValidation('');
    }

    const pagination=result?.pagination;
    const listings=result?.listings??[];

    return (
        <section className="mp-discovery">
            <div className="mp-heading">
                <div>
                    <h2>Explore marketplace</h2>
                </div>

                <button
                    className="secondary"
                    disabled={loading}
                    onClick={()=>setReload(n=>n+1)}
                >
                    Refresh
                </button>
            </div>

            <form
                className="panel mp-filter-panel"
                onSubmit={apply}
            >
                <label>
                    Search marketplace
                    <input
                        value={draft.q}
                        maxLength={100}
                        placeholder="Search books, chargers, keyboards..."
                        onChange={e=>update(
                            'q',e.target.value
                        )}
                    />
                </label>

                <div className="mp-filter-grid">
                    <label>
                        Listing type
                        <select
                            value={draft.kind}
                            onChange={e=>update(
                                'kind',e.target.value
                            )}
                        >
                            <option value="ALL">
                                All listings
                            </option>
                            <option value="SALE">
                                For sale
                            </option>
                            <option value="WANTED">
                                Wanted
                            </option>
                        </select>
                    </label>

                    <label>
                        Category
                        <select
                            value={draft.category}
                            onChange={e=>update(
                                'category',e.target.value
                            )}
                        >
                            {marketplaceCategories.map(c=>
                                <option key={c} value={c}>
                                    {marketplaceLabel(c)}
                                </option>
                            )}
                        </select>
                    </label>

                    <label>
                        Condition
                        <select
                            value={draft.condition}
                            onChange={e=>update(
                                'condition',e.target.value
                            )}
                        >
                            {marketplaceConditions.map(c=>
                                <option key={c} value={c}>
                                    {marketplaceLabel(c)}
                                </option>
                            )}
                        </select>
                    </label>

                    <label>
                        Minimum price (₹)
                        <input
                            type="number"
                            min="0"
                            max="10000000"
                            step="1"
                            value={draft.min_price}
                            onChange={e=>update(
                                'min_price',e.target.value
                            )}
                        />
                    </label>

                    <label>
                        Maximum price (₹)
                        <input
                            type="number"
                            min="0"
                            max="10000000"
                            step="1"
                            value={draft.max_price}
                            onChange={e=>update(
                                'max_price',e.target.value
                            )}
                        />
                    </label>

                    <label>
                        Price flexibility
                        <select
                            value={draft.negotiable}
                            onChange={e=>update(
                                'negotiable',e.target.value
                            )}
                        >
                            <option value="ALL">
                                Any
                            </option>
                            <option value="true">
                                Negotiable
                            </option>
                            <option value="false">
                                Fixed price
                            </option>
                        </select>
                    </label>

                    <label>
                        Sort by
                        <select
                            value={draft.sort}
                            onChange={e=>update(
                                'sort',e.target.value
                            )}
                        >
                            <option value="NEWEST">
                                Newest first
                            </option>
                            <option value="OLDEST">
                                Oldest first
                            </option>
                            <option value="RELEVANCE">
                                Search relevance
                            </option>
                            <option value="PRICE_ASC">
                                Price: low to high
                            </option>
                            <option value="PRICE_DESC">
                                Price: high to low
                            </option>
                            <option value="RECENTLY_UPDATED">
                                Recently updated
                            </option>
                        </select>
                    </label>
                </div>

                {validation&&
                    <p className="error" role="alert">
                        {validation}
                    </p>
                }

                <div className="action-row">
                    <button type="submit">
                        Apply filters
                    </button>
                    <button
                        type="button"
                        className="secondary"
                        onClick={reset}
                    >
                        Reset filters
                    </button>
                </div>
            </form>


            {offerListing&&
                <div className="panel">
                    <MarketplaceOfferForm
                        key={
                            offerListing.id+':'+
                            offerListing.revision
                        }
                        listing={offerListing}
                        api={api}
                        onCreated={()=>{
                            setOfferListing(null);
                            onOfferCreated();
                        }}
                        onClose={()=>{
                            setOfferListing(null);
                            setReload(n=>n+1);
                        }}
                    />
                </div>
            }

            {loading&&
                <p role="status">
                    Loading marketplace...
                </p>
            }

            {error&&
                <div className="panel">
                    <p className="error" role="alert">
                        {error}
                    </p>
                    <button
                        onClick={()=>setReload(n=>n+1)}
                    >
                        Try again
                    </button>
                </div>
            }

            {!loading&&!error&&result&&<>
                <div className="mp-result-heading">
                    <strong>
                        {pagination.total} matching listings
                    </strong>
                    <small>
                        Page {page} of {
                            Math.max(
                                1,pagination.total_pages
                            )
                        }
                    </small>
                </div>

                {!listings.length&&
                    <div className="panel mp-empty">
                        <h3>No matching listings</h3>
                        <p>
                            Try a different search or
                            remove some filters.
                        </p>
                        <button
                            className="secondary"
                            onClick={reset}
                        >
                            Clear filters
                        </button>
                    </div>
                }

                <div className="mp-listing-grid">
                    {listings.map((l:any)=>
                        <article
                            className="mp-listing-card"
                            key={l.id}
                        >
                            <div className="mp-card-top">
                                <span className="pill">
                                    {l.kind==='SALE'
                                        ?'For sale':'Wanted'}
                                </span>
                                {l.is_owner&&
                                    <span className="pill">
                                        Your listing
                                    </span>
                                }
                            </div>

                            <div className="hive-listing-category">
                                <MarketplaceCategoryIcon category={l.category}/>
                                <small className="eyebrow">{marketplaceLabel(l.category)}</small>
                            </div>

                            <h3>{l.item}</h3>

                            <p className="mp-description">
                                {l.description}
                            </p>

                            <div className="mp-price">
                                ₹{
                                    Number(l.price)
                                    .toLocaleString('en-IN')
                                }
                            </div>

                            <div className="mp-card-meta">
                                <span>
                                    {marketplaceLabel(
                                        l.item_condition
                                    )}
                                </span>
                                <span>
                                    {l.negotiable
                                        ?'Negotiable'
                                        :'Fixed price'}
                                </span>
                            </div>


                            {l.kind==='SALE'&&!l.is_owner&&
                                <button
                                    disabled={!!offerListing}
                                    onClick={()=>{
                                        setOfferListing({...l});
                                    }}
                                >
                                    {l.negotiable
                                        ?'Make an offer'
                                        :'Request purchase'}
                                </button>
                            }

                            <div className="mp-card-footer">
                                <span>
                                    {l.owner_name}
                                </span>
                                <small>
                                    {new Date(
                                        l.created_at
                                    ).toLocaleDateString()}
                                </small>
                            </div>
                        </article>
                    )}
                </div>

                {pagination.total_pages>1&&
                    <div className="ch-pagination">
                        <button
                            className="secondary"
                            disabled={page<=1}
                            onClick={()=>setPage(p=>p-1)}
                        >
                            Previous
                        </button>
                        <span>
                            {page} / {
                                pagination.total_pages
                            }
                        </span>
                        <button
                            className="secondary"
                            disabled={!pagination.has_more}
                            onClick={()=>setPage(p=>p+1)}
                        >
                            Next
                        </button>
                    </div>
                }
            </>}
        </section>
    );
}


function MarketplaceListingEditor({
    listing,
    api,
    onSaved,
    onCancel
}:{
    listing:any;
    api:MarketplaceApi;
    onSaved:()=>void;
    onCancel:()=>void;
}){
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');

    async function save(e:React.FormEvent<HTMLFormElement>){
        e.preventDefault();

        const form=new FormData(e.currentTarget);

        const payload={
            revision:listing.revision,
            item:String(form.get('item')).trim(),
            description:String(
                form.get('description')
            ).trim(),
            price:Number(form.get('price')),
            category:String(form.get('category')),
            item_condition:listing.kind==='WANTED'
                ?'UNSPECIFIED'
                :String(form.get('item_condition')),
            negotiable:form.get('negotiable')==='on'
        };

        if(!payload.item||!payload.description){
            setError('Item and description are required.');
            return;
        }

        setBusy(true);
        setError('');

        try{
            await api(
                '/marketplace/listings/'+listing.id,
                payload,
                'PATCH'
            );

            onSaved();
        }catch(e){
            setError(
                e instanceof Error?e.message:String(e)
            );
        }finally{
            setBusy(false);
        }
    }

    return (
        <form className="mp-editor" onSubmit={save}>
            <div className="mp-heading">
                <h3>Edit listing</h3>
                <span className="pill">
                    Revision {listing.revision}
                </span>
            </div>

            <label>
                Item
                <input
                    name="item"
                    defaultValue={listing.item}
                    maxLength={100}
                    required
                    disabled={busy}
                />
            </label>

            <label>
                Description
                <textarea
                    name="description"
                    defaultValue={listing.description}
                    maxLength={500}
                    required
                    disabled={busy}
                />
            </label>

            <div className="mp-filter-grid">
                <label>
                    Price / budget (₹)
                    <input
                        name="price"
                        type="number"
                        min="0"
                        max="10000000"
                        step="1"
                        defaultValue={listing.price}
                        required
                        disabled={busy}
                    />
                </label>

                <label>
                    Category
                    <select
                        name="category"
                        defaultValue={listing.category}
                        disabled={busy}
                    >
                        {marketplaceCategories
                            .filter(c=>c!=='ALL')
                            .map(c=>
                                <option key={c} value={c}>
                                    {marketplaceLabel(c)}
                                </option>
                            )
                        }
                    </select>
                </label>

                {listing.kind==='SALE'&&
                    <label>
                        Item condition
                        <select
                            name="item_condition"
                            defaultValue={
                                listing.item_condition
                            }
                            disabled={busy}
                        >
                            {marketplaceConditions
                                .filter(c=>c!=='ALL')
                                .map(c=>
                                    <option key={c} value={c}>
                                        {marketplaceLabel(c)}
                                    </option>
                                )
                            }
                        </select>
                    </label>
                }
            </div>

            <label className="mp-checkbox">
                <input
                    name="negotiable"
                    type="checkbox"
                    defaultChecked={listing.negotiable}
                    disabled={busy}
                />
                Price is negotiable
            </label>

            {error&&
                <p className="error" role="alert">
                    {error}
                </p>
            }

            <div className="action-row">
                <button disabled={busy}>
                    {busy?'Saving...':'Save changes'}
                </button>

                <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={onCancel}
                >
                    Close editor
                </button>
            </div>
        </form>
    );
}


function MarketplaceMyListings({
    api,
    version,
    onChanged
}:{
    api:MarketplaceApi;
    version:number;
    onChanged:()=>Promise<void>;
}){
    const [status,setStatus]=useState('ALL');
    const [kind,setKind]=useState('ALL');
    const [page,setPage]=useState(1);
    const [result,setResult]=useState<any>(null);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [actionError,setActionError]=useState('');
    const [message,setMessage]=useState('');
    const [editing,setEditing]=useState<any>(null);
    const [busy,setBusy]=useState(false);
    const [reload,setReload]=useState(0);

    useEffect(()=>{
        let active=true;

        async function load(){
            setLoading(true);
            setError('');

            try{
                const params=new URLSearchParams({
                    status,
                    kind,
                    page:String(page),
                    limit:'12'
                });

                const response=await api(
                    '/marketplace/mine?'+params.toString()
                );

                if(!active)return;

                if(!Array.isArray(response.listings)||
                    !response.pagination){
                    throw Error(
                        'Invalid listing management response'
                    );
                }

                const lastPage=Math.max(
                    1,response.pagination.total_pages
                );

                if(page>lastPage){
                    setPage(lastPage);
                    return;
                }

                setResult(response);

            }catch(e){
                if(active){
                    setError(
                        e instanceof Error
                            ?e.message:String(e)
                    );
                    setResult(null);
                }
            }finally{
                if(active)setLoading(false);
            }
        }

        load();

        return ()=>{active=false};

    },[api,status,kind,page,version,reload]);

    function changed(text:string){
        setEditing(null);
        setMessage(text);
        setActionError('');
        setReload(n=>n+1);
        void onChanged();
    }

    async function closeListing(
        listing:any,
        action:'cancel'|'archive'
    ){
        if(busy||editing)return;

        if(!window.confirm(
            'Are you sure you want to '+action+
            ' "'+listing.item+'"?'
        ))return;

        setBusy(true);
        setActionError('');
        setMessage('');

        try{
            await api(
                '/marketplace/listings/'+
                listing.id+'/'+action,
                {revision:listing.revision}
            );

            changed(
                action==='cancel'
                    ?'Listing cancelled successfully.'
                    :'Listing archived successfully.'
            );

        }catch(e){
            setActionError(
                e instanceof Error?e.message:String(e)
            );

            setReload(n=>n+1);

        }finally{
            setBusy(false);
        }
    }

    const pagination=result?.pagination;
    const listings=result?.listings??[];

    return (
        <section className="mp-management">
            <div className="mp-heading">
                <div>
                    <span className="eyebrow">
                        YOUR MARKETPLACE ACTIVITY
                    </span>
                    <h2>My listings</h2>
                    <p className="ch-muted">
                        Manage your sale and wanted listings.
                    </p>
                </div>

                <button
                    className="secondary"
                    disabled={loading||busy||!!editing}
                    onClick={()=>setReload(n=>n+1)}
                >
                    Refresh
                </button>
            </div>

            <div className="panel mp-filter-grid">
                <label>
                    Listing status
                    <select
                        value={status}
                        disabled={busy||!!editing}
                        onChange={e=>{
                            setStatus(e.target.value);
                            setPage(1);
                        }}
                    >
                        {[
                            'ALL','OPEN','RESERVED',
                            'SOLD','CANCELLED',
                            'ARCHIVED','EXPIRED'
                        ].map(v=>
                            <option key={v} value={v}>
                                {marketplaceLabel(v)}
                            </option>
                        )}
                    </select>
                </label>

                <label>
                    Listing type
                    <select
                        value={kind}
                        disabled={busy||!!editing}
                        onChange={e=>{
                            setKind(e.target.value);
                            setPage(1);
                        }}
                    >
                        <option value="ALL">All types</option>
                        <option value="SALE">For sale</option>
                        <option value="WANTED">Wanted</option>
                    </select>
                </label>
            </div>

            {message&&
                <p className="ch-success" role="status">
                    {message}
                </p>
            }

            {actionError&&
                <p className="error" role="alert">
                    {actionError}
                </p>
            }

            {editing&&
                <div className="panel">
                    <MarketplaceListingEditor
                        key={editing.id+':'+editing.revision}
                        listing={editing}
                        api={api}
                        onSaved={()=>changed(
                            'Listing updated successfully.'
                        )}
                        onCancel={()=>{
                            setEditing(null);
                            setReload(n=>n+1);
                        }}
                    />
                </div>
            }

            {loading&&
                <p role="status">Loading your listings...</p>
            }

            {error&&
                <div className="panel">
                    <p className="error" role="alert">
                        {error}
                    </p>
                    <button
                        onClick={()=>setReload(n=>n+1)}
                    >
                        Try again
                    </button>
                </div>
            }

            {!loading&&!error&&result&&<>
                <div className="mp-result-heading">
                    <strong>
                        {pagination.total} listings
                    </strong>
                    <small>
                        Page {page} of {
                            Math.max(
                                1,pagination.total_pages
                            )
                        }
                    </small>
                </div>

                {!listings.length&&
                    <div className="panel mp-empty">
                        <h3>No listings found</h3>
                        <p>
                            Publish a resource or change
                            your filters.
                        </p>
                    </div>
                }

                <div className="mp-listing-grid">
                    {listings.map((l:any)=>
                        <article
                            className="mp-listing-card"
                            key={l.id}
                        >
                            <div className="mp-card-top">
                                <span className="pill">
                                    {l.kind==='SALE'
                                        ?'For sale':'Wanted'}
                                </span>

                                <span className={
                                    'mp-state mp-state-'+
                                    l.status.toLowerCase()
                                }>
                                    {marketplaceLabel(l.status)}
                                </span>
                            </div>

                            <div className="hive-listing-category">
                                <MarketplaceCategoryIcon category={l.category}/>
                                <small className="eyebrow">{marketplaceLabel(l.category)}</small>
                            </div>

                            <h3>{l.item}</h3>

                            <p className="mp-description">
                                {l.description}
                            </p>

                            <div className="mp-price">
                                ₹{
                                    Number(l.price)
                                    .toLocaleString('en-IN')
                                }
                            </div>

                            <div className="mp-card-meta">
                                <span>
                                    {marketplaceLabel(
                                        l.item_condition
                                    )}
                                </span>
                                <span>
                                    {l.negotiable
                                        ?'Negotiable'
                                        :'Fixed price'}
                                </span>
                                <span>
                                    Revision {l.revision}
                                </span>
                            </div>

                            <small>
                                Updated {
                                    new Date(l.updated_at)
                                    .toLocaleString()
                                }
                            </small>

                            {l.status==='RESERVED'&&
                                <p className="ch-dispute-warning">
                                    Reserved for an active purchase.
                                    Listing changes are unavailable.
                                </p>
                            }

                            {l.status==='SOLD'&&
                                <p className="ch-success">
                                    Purchase completed.
                                </p>
                            }

                            <div className="mp-listing-actions">
                                {l.status==='OPEN'&&<>
                                    <button
                                        className="secondary"
                                        disabled={
                                            busy||!!editing
                                        }
                                        onClick={()=>{
                                            setMessage('');
                                            setActionError('');
                                            setEditing({...l});
                                        }}
                                    >
                                        Edit
                                    </button>

                                    <button
                                        className="danger"
                                        disabled={
                                            busy||!!editing
                                        }
                                        onClick={()=>closeListing(
                                            l,'cancel'
                                        )}
                                    >
                                        Cancel listing
                                    </button>
                                </>}

                                {[
                                    'OPEN','CANCELLED','EXPIRED'
                                ].includes(l.status)&&
                                    <button
                                        className="secondary"
                                        disabled={
                                            busy||!!editing
                                        }
                                        onClick={()=>closeListing(
                                            l,'archive'
                                        )}
                                    >
                                        Archive
                                    </button>
                                }
                            </div>
                        </article>
                    )}
                </div>

                {pagination.total_pages>1&&
                    <div className="ch-pagination">
                        <button
                            className="secondary"
                            disabled={
                                page<=1||busy||!!editing
                            }
                            onClick={()=>setPage(p=>p-1)}
                        >
                            Previous
                        </button>

                        <span>
                            {page} / {pagination.total_pages}
                        </span>

                        <button
                            className="secondary"
                            disabled={
                                !pagination.has_more||
                                busy||!!editing
                            }
                            onClick={()=>setPage(p=>p+1)}
                        >
                            Next
                        </button>
                    </div>
                }
            </>}
        </section>
    );
}


function marketplaceMoney(value:any){
    return '₹'+Number(value).toLocaleString('en-IN');
}

function MarketplaceOfferForm({
    listing,
    api,
    onCreated,
    onClose
}:{
    listing:any;
    api:MarketplaceApi;
    onCreated:()=>void;
    onClose:()=>void;
}){
    const [price,setPrice]=useState(String(listing.price));
    const [note,setNote]=useState('');
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');

    async function submit(
        e:React.FormEvent<HTMLFormElement>
    ){
        e.preventDefault();

        if(busy)return;

        const amount=Number(price);

        if(
            price.trim()===''||
            !Number.isInteger(amount)||
            amount<0||amount>10000000
        ){
            setError('Enter a valid whole-number price.');
            return;
        }

        if(!listing.negotiable&&amount!==Number(listing.price)){
            setError('This listing has a fixed price.');
            return;
        }

        setBusy(true);
        setError('');

        try{
            await api(
                '/marketplace/listings/'+
                listing.id+'/negotiate',
                {
                    listing_revision:listing.revision,
                    price:amount,
                    note:note.trim()
                }
            );

            onCreated();

        }catch(e){
            setError(
                e instanceof Error?e.message:String(e)
            );
        }finally{
            setBusy(false);
        }
    }

    return (
        <form
            className="mp-offer-form"
            onSubmit={submit}
        >
            <h3>
                {listing.negotiable
                    ?'Make an offer'
                    :'Request purchase'}
            </h3>

            <p>
                {listing.item} · {
                    marketplaceMoney(listing.price)
                }
            </p>

            <label>
                Proposed price (₹)
                <input
                    type="number"
                    min="0"
                    max="10000000"
                    step="1"
                    value={price}
                    readOnly={!listing.negotiable}
                    disabled={busy}
                    required
                    onChange={e=>setPrice(e.target.value)}
                />
            </label>

            <label>
                Message to seller (optional)
                <textarea
                    value={note}
                    maxLength={500}
                    disabled={busy}
                    placeholder="Add a message about your offer..."
                    onChange={e=>setNote(e.target.value)}
                />
            </label>

            <small>{note.length}/500 characters</small>

            <p className="ch-muted">
                Your offer is valid for 24 hours.
                No payment is collected here.
            </p>

            {error&&
                <p className="error" role="alert">
                    {error}
                </p>
            }

            <div className="action-row">
                <button disabled={busy}>
                    {busy?'Submitting...':'Submit offer'}
                </button>

                <button
                    type="button"
                    className="secondary"
                    disabled={busy}
                    onClick={onClose}
                >
                    Close
                </button>
            </div>
        </form>
    );
}


function MarketplaceNegotiationDeadline({
    expiresAt,
    active
}:{
    expiresAt:string;
    active:boolean;
}){
    const [now,setNow]=useState(Date.now());

    useEffect(()=>{
        if(!active)return;

        setNow(Date.now());

        const timer=setInterval(
            ()=>setNow(Date.now()),1000
        );

        return ()=>clearInterval(timer);

    },[active,expiresAt]);

    if(!active)return null;

    const remaining=Math.max(
        0,
        Math.ceil(
            (new Date(expiresAt).getTime()-now)/1000
        )
    );

    const hours=Math.floor(remaining/3600);
    const minutes=Math.floor((remaining%3600)/60);
    const seconds=remaining%60;

    return (
        <div className={
            'mp-negotiation-deadline'+
            (remaining===0?' mp-deadline-expired':'')
        }>
            {remaining===0
                ?'Negotiation deadline passed'
                :'Expires in '+
                    String(hours).padStart(2,'0')+':'+
                    String(minutes).padStart(2,'0')+':'+
                    String(seconds).padStart(2,'0')
            }
        </div>
    );
}


function MarketplaceNegotiationAction({
    negotiation:n,
    memberId,
    api,
    onChanged,
    requestedEpoch,
    refreshEpoch
}:{
    negotiation:any;
    memberId:string;
    api:MarketplaceApi;
    onChanged:()=>void;
    requestedEpoch:number;
    refreshEpoch:number;
}){
    const [price,setPrice]=useState(
        String(n.current_price)
    );
    const [note,setNote]=useState('');
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const {lock,stale,waitForFresh}=useFreshActionLock(
        requestedEpoch,refreshEpoch,setError
    );
    const [now,setNow]=useState(Date.now());

    useEffect(()=>{
        const timer=setInterval(
            ()=>setNow(Date.now()),1000
        );

        return ()=>clearInterval(timer);
    },[]);

    const participant=
        n.buyer_id===memberId||
        n.seller_id===memberId;

    const active=
        ['PENDING','COUNTERED'].includes(n.status);

    const expired=
        n.deadline_passed||
        new Date(n.expires_at).getTime()<=now;

    const proposer=n.last_proposed_by===memberId;

    const listingValid=
        !n.listing_changed&&
        n.listing_status==='OPEN';

    const allowed=participant&&active&&!expired;

    async function act(
        action:'counter'|'accept'|'reject'|'withdraw'
    ){
        if(busy||stale||lock.current||!allowed)return;

        if(action==='withdraw'&&!proposer)return;
        if(action!=='withdraw'&&proposer)return;

        if(
            ['counter','accept'].includes(action)&&
            !listingValid
        )return;

        const payload:any={
            revision:n.revision,
            note:note.trim()
        };

        if(action==='counter'){
            const amount=Number(price);

            if(
                !n.negotiable||
                price.trim()===''||
                !Number.isInteger(amount)||
                amount<0||
                amount>10000000||
                amount===Number(n.current_price)
            ){
                setError(
                    'Enter a different valid whole-number price.'
                );
                return;
            }

            payload.price=amount;
        }

        if(action==='accept'){
            if(!window.confirm(
                'Accept '+marketplaceMoney(n.current_price)+
                ' for "'+n.item+
                '"? This reserves the item and creates a purchase.'
            ))return;
        }

        if(action==='reject'||action==='withdraw'){
            if(!window.confirm(
                'Confirm '+action+' for this offer?'
            ))return;
        }

        lock.current=true;
        setBusy(true);
        setError('');

        try{
            await api(
                '/marketplace/negotiations/'+
                n.id+'/'+action,
                payload
            );

            setNote('');
            waitForFresh();
            onChanged();

        }catch(e){
            setError(
                e instanceof Error?e.message:String(e)
            );

            // Require explicit refresh after a failed action.
            // Never automatically replay a mutation.
            waitForFresh();

        }finally{
            setBusy(false);
        }
    }

    if(!participant)return null;

    if(!active){
        return (
            <p className="ch-muted">
                {n.status==='ACCEPTED'
                    ?'Offer accepted. Purchase created.'
                    :'This negotiation is closed.'}
            </p>
        );
    }

    if(expired){
        return (
            <p className="mp-deadline-expired">
                The negotiation deadline has passed.
                Further actions are unavailable.
            </p>
        );
    }

    return (
        <div className="mp-negotiation-actions">
            {!listingValid&&
                <p className="mp-warning" role="status">
                    The listing has changed or is unavailable.
                    Acceptance and counteroffers are disabled.
                </p>
            }

            {proposer
                ?<p>Waiting for the other participant.</p>
                :<p><strong>Your response is required.</strong></p>
            }

            {!proposer&&listingValid&&n.negotiable&&
                <label>
                    Counteroffer price (₹)
                    <input
                        type="number"
                        min="0"
                        max="10000000"
                        step="1"
                        value={price}
                        disabled={busy||stale}
                        onChange={e=>setPrice(e.target.value)}
                    />
                </label>
            }

            <label>
                Response note (optional)
                <textarea
                    maxLength={500}
                    value={note}
                    disabled={busy||stale}
                    onChange={e=>setNote(e.target.value)}
                />
            </label>

            {error&&
                <p className="error" role="alert">
                    {error}
                </p>
            }

            {stale&&
                <button
                    className="secondary"
                    disabled={busy}
                    onClick={onChanged}
                >
                    Reload current negotiation
                </button>
            }

            {!stale&&
                <div className="action-row">
                    {!proposer&&listingValid&&<>
                        <button
                            disabled={busy}
                            onClick={()=>act('accept')}
                        >
                            Accept offer
                        </button>

                        {n.negotiable&&
                            <button
                                className="secondary"
                                disabled={busy}
                                onClick={()=>act('counter')}
                            >
                                Send counteroffer
                            </button>
                        }
                    </>}

                    {!proposer&&
                        <button
                            className="danger"
                            disabled={busy}
                            onClick={()=>act('reject')}
                        >
                            Reject
                        </button>
                    }

                    {proposer&&
                        <button
                            className="danger"
                            disabled={busy}
                            onClick={()=>act('withdraw')}
                        >
                            Withdraw offer
                        </button>
                    }
                </div>
            }
        </div>
    );
}


function MarketplaceNegotiationDetails({
    id,
    api,
    version,
    memberId,
    onChanged,
    onClose,
    onOpenPurchase
}:{
    id:string;
    api:MarketplaceApi;
    version:number;
    memberId:string;
    onChanged:()=>Promise<void>;
    onClose:()=>void;
    onOpenPurchase:(id:string)=>void;
}){
    const [detail,setDetail]=useState<any>(null);
    const [history,setHistory]=useState<any[]>([]);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [reload,setReload]=useState(0);
    const [actionVersion,setActionVersion]=useState(0);

    useEffect(()=>{
        let active=true;

        async function load(){
            setLoading(true);
            setError('');

            try{
                const path=
                    '/marketplace/negotiations/'+id;

                const [n,h]=await Promise.all([
                    api(path),
                    api(path+'/history')
                ]);

                if(!active)return;

                if(!n||n.id!==id||!Array.isArray(h)){
                    throw Error(
                        'Invalid negotiation details'
                    );
                }

                setDetail(n);
                setHistory(h);
                setActionVersion(reload);

            }catch(e){
                if(active){
                    setError(
                        e instanceof Error
                            ?e.message:String(e)
                    );
                }
            }finally{
                if(active)setLoading(false);
            }
        }

        load();

        return ()=>{active=false};

    },[id,api,version,reload]);

    function changed(){
        setLoading(true);
        setReload(v=>v+1);
        void onChanged().catch(()=>{});
    }

    return (
        <section className="panel mp-negotiation-detail">
            <div className="mp-heading">
                <h2>Negotiation details</h2>

                <button
                    className="secondary"
                    onClick={onClose}
                >
                    Close details
                </button>
            </div>

            {loading&&
                <p role="status">Refreshing details...</p>
            }

            {error&&<>
                <p className="error" role="alert">
                    {error}
                </p>

                <button
                    onClick={()=>setReload(v=>v+1)}
                >
                    Retry
                </button>
            </>}

            {error&&detail&&
                <p className="mp-warning">
                    Showing last synchronized negotiation.
                    Actions are disabled until refresh succeeds.
                </p>
            }

            {detail&&<>
                <span className="pill">
                    {marketplaceLabel(detail.status)}
                </span>

                <h2>{detail.item}</h2>
                <p>{detail.description}</p>

                <div className="mp-negotiation-prices">
                    <div>
                        <small>Original listing price</small>
                        <strong>
                            {marketplaceMoney(
                                detail.listing_price
                            )}
                        </strong>
                    </div>

                    <div>
                        <small>Current offer</small>
                        <strong>
                            {marketplaceMoney(
                                detail.current_price
                            )}
                        </strong>
                    </div>

                    {detail.agreed_price!=null&&
                        <div>
                            <small>Agreed price</small>
                            <strong>
                                {marketplaceMoney(
                                    detail.agreed_price
                                )}
                            </strong>
                        </div>
                    }
                </div>

                <p>Buyer: {detail.buyer_name}</p>
                <p>Seller: {detail.seller_name}</p>

                <small>
                    Negotiation revision {detail.revision}
                </small>

                <MarketplaceNegotiationDeadline
                    expiresAt={detail.expires_at}
                    active={
                        ['PENDING','COUNTERED']
                            .includes(detail.status)
                    }
                />

                <div
                    className={
                        loading?'mp-refreshing':''
                    }
                    inert={loading||Boolean(error)}
                >
                    <MarketplaceNegotiationAction
                        key={detail.id+':'+detail.revision}
                        negotiation={detail}
                        requestedEpoch={reload}
                        refreshEpoch={actionVersion}
                        memberId={memberId}
                        api={api}
                        onChanged={changed}
                    />
                </div>

                {detail.exchange_id&&
                    <div className="mp-purchase-notice">

                        <strong>Purchase created</strong>

                        <button
                            className="secondary"
                            onClick={()=>onOpenPurchase(
                                detail.exchange_id
                            )}
                        >
                            View purchase details
                        </button>

                        <p>
                            Exchange status: {
                                marketplaceLabel(
                                    detail.exchange_status||
                                    'ACCEPTED'
                                )
                            }
                        </p>
                        <small>
                            Payment has not been verified.
                        </small>
                    </div>
                }

                <h3>Negotiation history</h3>

                <div className="mp-history">
                    {!history.length&&
                        <p>No history available.</p>
                    }

                    {history.map(event=>
                        <article
                            className="mp-history-event"
                            key={event.id}
                        >
                            <div className="mp-heading">
                                <strong>
                                    {marketplaceLabel(
                                        event.action
                                    )}
                                </strong>

                                <small>
                                    Revision {event.revision}
                                </small>
                            </div>

                            <p>
                                {event.actor_name}
                                {' · '}
                                {marketplaceMoney(event.price)}
                            </p>

                            {event.note&&
                                <p className="mp-event-note">
                                    {event.note}
                                </p>
                            }

                            <small>
                                {new Date(event.created_at)
                                    .toLocaleString()}
                            </small>
                        </article>
                    )}
                </div>
            </>}
        </section>
    );
}


function MarketplaceNegotiations({
    api,
    version,
    memberId,
    onChanged,
    onOpenPurchase
}:{
    api:MarketplaceApi;
    version:number;
    memberId:string;
    onChanged:()=>Promise<void>;
    onOpenPurchase:(id:string)=>void;
}){
    const [direction,setDirection]=useState('ALL');
    const [status,setStatus]=useState('ALL');
    const [page,setPage]=useState(1);
    const [result,setResult]=useState<any>(null);
    const [selected,setSelected]=useState('');
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [reload,setReload]=useState(0);

    useEffect(()=>{
        let active=true;

        async function load(){
            setLoading(true);
            setError('');

            try{
                const params=new URLSearchParams({
                    direction,
                    status,
                    page:String(page),
                    limit:'12'
                });

                const response=await api(
                    '/marketplace/negotiations?'+
                    params.toString()
                );

                if(!active)return;

                if(
                    !Array.isArray(response.negotiations)||
                    !response.pagination
                ){
                    throw Error(
                        'Invalid negotiation response'
                    );
                }

                const lastPage=Math.max(
                    1,response.pagination.total_pages
                );

                if(page>lastPage){
                    setPage(lastPage);
                    return;
                }

                setResult(response);

            }catch(e){
                if(active){
                    setError(
                        e instanceof Error
                            ?e.message:String(e)
                    );
                }
            }finally{
                if(active)setLoading(false);
            }
        }

        load();

        return ()=>{active=false};

    },[api,direction,status,page,version,reload]);

    async function changed(){
        setReload(v=>v+1);
        await onChanged();
    }

    const negotiations=result?.negotiations??[];
    const pagination=result?.pagination;

    return (
        <section className="mp-management">
            <div className="mp-heading">
                <div>
                    <span className="eyebrow">
                        OFFERS AND COUNTEROFFERS
                    </span>

                    <h2>Negotiations</h2>

                    <p className="ch-muted">
                        Manage purchase offers and agree
                        on a price with your community.
                    </p>
                </div>

                <button
                    className="secondary"
                    disabled={loading}
                    onClick={()=>setReload(v=>v+1)}
                >
                    Refresh
                </button>
            </div>

            <div className="panel mp-filter-grid">
                <label>
                    Direction
                    <select
                        value={direction}
                        onChange={e=>{
                            setDirection(e.target.value);
                            setPage(1);
                        }}
                    >
                        <option value="ALL">
                            All negotiations
                        </option>
                        <option value="INCOMING">
                            Incoming offers
                        </option>
                        <option value="OUTGOING">
                            Outgoing offers
                        </option>
                    </select>
                </label>

                <label>
                    Status
                    <select
                        value={status}
                        onChange={e=>{
                            setStatus(e.target.value);
                            setPage(1);
                        }}
                    >
                        {[
                            'ALL','PENDING','COUNTERED',
                            'ACCEPTED','REJECTED',
                            'WITHDRAWN','EXPIRED','CANCELLED'
                        ].map(v=>
                            <option key={v} value={v}>
                                {marketplaceLabel(v)}
                            </option>
                        )}
                    </select>
                </label>
            </div>

            {selected&&
                <MarketplaceNegotiationDetails
                    key={selected}
                    id={selected}
                    api={api}
                    version={version+reload}
                    memberId={memberId}
                    onChanged={changed}
                    onClose={()=>setSelected('')}
                    onOpenPurchase={onOpenPurchase}
                />
            }

            {loading&&
                <p role="status">Loading negotiations...</p>
            }

            {error&&
                <div className="panel">
                    <p className="error" role="alert">
                        {error}
                    </p>
                    <button
                        onClick={()=>setReload(v=>v+1)}
                    >
                        Retry
                    </button>
                </div>
            }

            {!loading&&!error&&result&&<>
                <div className="mp-result-heading">
                    <strong>
                        {pagination.total} negotiations
                    </strong>

                    <small>
                        Page {page} of {
                            Math.max(
                                1,pagination.total_pages
                            )
                        }
                    </small>
                </div>

                {!negotiations.length&&
                    <div className="panel mp-empty">
                        <h3>No negotiations found</h3>
                        <p>
                            Make an offer in Explore or
                            change your filters.
                        </p>
                    </div>
                }

                <div className="mp-listing-grid">
                    {negotiations.map((n:any)=>
                        <article
                            className="mp-listing-card"
                            key={n.id}
                        >
                            <div className="mp-card-top">
                                <span className="pill">
                                    {marketplaceLabel(
                                        n.direction
                                    )}
                                </span>

                                <span className={
                                    'mp-state mp-state-'+
                                    n.status.toLowerCase()
                                }>
                                    {marketplaceLabel(n.status)}
                                </span>
                            </div>

                            <h3>{n.item}</h3>

                            <p>
                                {n.direction==='INCOMING'
                                    ?'Buyer: '+n.buyer_name
                                    :'Seller: '+n.seller_name}
                            </p>

                            <small>Current offer</small>

                            <div className="mp-price">
                                {marketplaceMoney(
                                    n.current_price
                                )}
                            </div>

                            <MarketplaceNegotiationDeadline
                                expiresAt={n.expires_at}
                                active={
                                    ['PENDING','COUNTERED']
                                        .includes(n.status)
                                }
                            />

                            {['PENDING','COUNTERED']
                                .includes(n.status)&&
                                <small>
                                    {n.last_proposed_by===memberId
                                        ?'Waiting for response'
                                        :'Your turn to respond'}
                                </small>
                            }

                            {n.listing_changed&&
                                ['PENDING','COUNTERED']
                                    .includes(n.status)&&
                                <p className="mp-warning">
                                    Listing revision changed.
                                </p>
                            }

                            <button
                                className="secondary"
                                onClick={()=>setSelected(n.id)}
                            >
                                View negotiation
                            </button>
                        </article>
                    )}
                </div>

                {pagination.total_pages>1&&
                    <div className="ch-pagination">
                        <button
                            className="secondary"
                            disabled={page<=1}
                            onClick={()=>setPage(p=>p-1)}
                        >
                            Previous
                        </button>

                        <span>
                            {page} / {pagination.total_pages}
                        </span>

                        <button
                            className="secondary"
                            disabled={!pagination.has_more}
                            onClick={()=>setPage(p=>p+1)}
                        >
                            Next
                        </button>
                    </div>
                }
            </>}
        </section>
    );
}


function MarketplacePurchaseSummary({
    api,version
}:{
    api:MarketplaceApi;
    version:number;
}){
    const [summary,setSummary]=useState<any>(null);
    const [error,setError]=useState('');
    const [loading,setLoading]=useState(true);
    const [reload,setReload]=useState(0);

    useEffect(()=>{
        let active=true;

        setLoading(true);
        setError('');

        api('/marketplace/purchases/summary')
            .then(result=>{
                if(active)setSummary(result);
            })
            .catch(e=>{
                if(active)setError(
                    e instanceof Error?e.message:String(e)
                );
            })
            .finally(()=>{
                if(active)setLoading(false);
            });

        return ()=>{active=false};

    },[api,version,reload]);

    if(error&&!summary)return (
        <div className="panel">
            <p className="error" role="alert">{error}</p>
            <button
                className="secondary"
                onClick={()=>setReload(v=>v+1)}
            >
                Retry summary
            </button>
        </div>
    );

    if(!summary)return (
        <p role="status">Loading transaction summary...</p>
    );

    const metrics=[
        ['Total transactions',summary.total_transactions],
        ['Buying',summary.total_purchases],
        ['Selling',summary.total_sales],
        ['Active',summary.active_transactions],
        ['Completed',summary.completed_transactions],
        ['Cancelled',summary.cancelled_transactions]
    ];

    const values=[
        ['Completed purchase value',
            summary.completed_purchase_value],
        ['Completed sale value',
            summary.completed_sale_value],
        ['Pending purchase value',
            summary.pending_purchase_value],
        ['Pending sale value',
            summary.pending_sale_value]
    ];

    return (
        <section aria-busy={loading}>
            {error&&
                <div className="mp-warning">
                    <p role="alert">{error}</p>
                    <p>Showing last synchronized totals.</p>
                    <button
                        className="secondary"
                        disabled={loading}
                        onClick={()=>setReload(v=>v+1)}
                    >
                        Retry summary
                    </button>
                </div>
            }

            <div className="mp-summary-grid">
                {metrics.map(([label,value])=>
                    <article
                        className="mp-summary-card"
                        key={label}
                    >
                        <small>{label}</small>
                        <strong>{value}</strong>
                    </article>
                )}
            </div>

            <div className="mp-summary-grid mp-value-grid">
                {values.map(([label,value])=>
                    <article
                        className="mp-summary-card"
                        key={label}
                    >
                        <small>{label}</small>
                        <strong>
                            {marketplaceMoney(value)}
                        </strong>
                    </article>
                )}
            </div>

            <p className="ch-muted">
                Values represent agreed transaction prices,
                not verified payments or received revenue.
                Summary includes all your marketplace transactions.
            </p>
        </section>
    );
}


function MarketplacePurchaseActions({
    purchase,
    api,
    onChanged,
    requestedEpoch,
    refreshEpoch
}:{
    purchase:any;
    api:MarketplaceApi;
    onChanged:()=>void;
    requestedEpoch:number;
    refreshEpoch:number;
}){
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState('');
    const [reason,setReason]=useState('');
    const [showCancel,setShowCancel]=useState(false);
    const {lock,stale,waitForFresh}=useFreshActionLock(
        requestedEpoch,refreshEpoch,setError
    );
    const [now,setNow]=useState(Date.now());

    useEffect(()=>{
        const timer=setInterval(
            ()=>setNow(Date.now()),1000
        );

        return ()=>clearInterval(timer);
    },[]);

    const preparationExpired=
        purchase.preparation_deadline_passed||
        (
            purchase.preparation_due_at&&
            new Date(
                purchase.preparation_due_at
            ).getTime()<=now
        );

    const canPrepare=
        purchase.can_prepare_handover&&
        !preparationExpired;

    const canConfirm=
        purchase.can_confirm_receipt&&
        !purchase.has_active_dispute;

    async function act(
        action:'prepare'|'confirm'|'cancel'
    ){
        if(busy||stale||lock.current)return;

        if(action==='prepare'&&!canPrepare)return;
        if(action==='confirm'&&!canConfirm)return;
        if(action==='cancel'&&!purchase.can_cancel)return;

        if(action==='prepare'&&!window.confirm(
            'Confirm that the item is ready for handover?'
        ))return;

        if(action==='confirm'&&!window.confirm(
            'Confirm that you have physically received the item? '+
            'This completes the purchase and marks the listing sold.'
        ))return;

        if(action==='cancel'&&!window.confirm(
            'Cancel this purchase agreement?'
        ))return;

        lock.current=true;
        setBusy(true);
        setError('');

        try{
            const path='/exchanges/'+purchase.id;

            if(action==='cancel'){
                await api(
                    path+'/cancel',
                    {reason:reason.trim()}
                );
            }else{
                await api(path+'/advance',{});
            }

            setShowCancel(false);
            setReason('');
            waitForFresh();
            onChanged();

        }catch(e){
            setError(
                e instanceof Error?e.message:String(e)
            );

            waitForFresh();

        }finally{
            setBusy(false);
        }
    }

    if(
        ['COMPLETED','CANCELLED']
            .includes(purchase.status)
    )return (
        <p className="ch-muted">
            This transaction is closed.
        </p>
    );

    return (
        <section className="mp-purchase-actions">
            <h3>Transaction actions</h3>

            {purchase.has_active_dispute&&
                <p className="mp-warning">
                    An active dispute exists.
                    Receipt confirmation is unavailable
                    until the dispute is resolved.
                </p>
            }

            {purchase.status==='ACCEPTED'&&
                preparationExpired&&
                <p className="mp-warning">
                    Preparation deadline passed.
                    Awaiting automatic recovery.
                </p>
            }

            {purchase.status==='ACCEPTED'&&
                purchase.direction==='BUYING'&&
                !preparationExpired&&
                <p>
                    Waiting for the seller to prepare
                    the item for handover.
                </p>
            }

            {purchase.status==='HANDOVER_PENDING'&&
                purchase.direction==='SELLING'&&
                <p>
                    Waiting for the buyer to confirm receipt.
                </p>
            }

            {purchase.status==='HANDOVER_PENDING'&&
                purchase.direction==='BUYING'&&
                <p>
                    Confirm receipt only after physically
                    receiving and checking the item.
                </p>
            }

            {error&&
                <p className="error" role="alert">
                    {error}
                </p>
            }

            {stale
                ?<button
                    className="secondary"
                    disabled={busy}
                    onClick={onChanged}
                >
                    Refresh transaction
                </button>
                :<div className="action-row">
                    {canPrepare&&
                        <button
                            disabled={busy}
                            onClick={()=>act('prepare')}
                        >
                            Prepare handover
                        </button>
                    }

                    {canConfirm&&
                        <button
                            disabled={busy}
                            onClick={()=>act('confirm')}
                        >
                            Confirm receipt
                        </button>
                    }

                    {purchase.can_cancel&&
                        <button
                            className="danger"
                            disabled={busy}
                            onClick={()=>setShowCancel(
                                v=>!v
                            )}
                        >
                            Cancel purchase
                        </button>
                    }
                </div>
            }

            {showCancel&&!stale&&
                purchase.can_cancel&&
                <div className="mp-cancel-panel">
                    <label>
                        Cancellation reason (optional)
                        <textarea
                            value={reason}
                            maxLength={500}
                            disabled={busy}
                            onChange={e=>setReason(
                                e.target.value
                            )}
                        />
                    </label>

                    <div className="action-row">
                        <button
                            className="danger"
                            disabled={busy}
                            onClick={()=>act('cancel')}
                        >
                            Confirm cancellation
                        </button>

                        <button
                            className="secondary"
                            disabled={busy}
                            onClick={()=>setShowCancel(false)}
                        >
                            Keep purchase
                        </button>
                    </div>
                </div>
            }
        </section>
    );
}



function MarketplacePurchaseDeadline({
    purchase
}:{
    purchase:any;
}){
    const [now,setNow]=useState(Date.now());

    const preparing=purchase.status==='ACCEPTED';
    const receiving=purchase.status==='HANDOVER_PENDING';
    const active=preparing||receiving;

    useEffect(()=>{
        if(!active)return;

        setNow(Date.now());

        const timer=setInterval(
            ()=>setNow(Date.now()),1000
        );

        return ()=>clearInterval(timer);

    },[active]);

    if(!active)return null;

    const deadline=preparing
        ?purchase.preparation_due_at
        :purchase.receipt_due_at;

    if(!deadline||
        !Number.isFinite(new Date(deadline).getTime())
    ){
        return (
            <p className="mp-warning">
                Deadline information is unavailable.
                Refresh the transaction.
            </p>
        );
    }

    const deadlineMs=new Date(deadline).getTime();

    const expired=
        deadlineMs<=now||
        (preparing
            ?purchase.preparation_deadline_passed
            :purchase.receipt_deadline_passed);

    const remaining=expired
        ?0
        :Math.max(
            0,Math.ceil((deadlineMs-now)/1000)
        );

    const overdue=Math.max(
        0,Math.floor((now-deadlineMs)/1000)
    );

    const duration=(seconds:number)=>{
        const hours=Math.floor(seconds/3600);
        const minutes=Math.floor((seconds%3600)/60);
        const secs=seconds%60;

        return [hours,minutes,secs]
            .map(v=>String(v).padStart(2,'0'))
            .join(':');
    };

    const total=preparing?3600:86400;

    const progress=Math.max(
        0,Math.min(100,remaining/total*100)
    );

    return (
        <section className={
            'mp-purchase-deadline'+
            (expired?' mp-purchase-overdue':'')
        }>
            <div className="mp-heading">
                <strong>
                    {preparing
                        ?'Seller preparation deadline'
                        :'Buyer receipt deadline'}
                </strong>

                <span className="pill">
                    {expired?'Overdue':'Active'}
                </span>
            </div>

            <div className="mp-countdown">
                {duration(expired?overdue:remaining)}
            </div>

            <small>
                {expired?'Time overdue':'Time remaining'}
                {' · '}
                {preparing?'60-minute window':'24-hour window'}
            </small>

            <div
                className="mp-deadline-track"
                role="progressbar"
                aria-label="Remaining deadline window"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress)}
            >
                <div style={{width:progress+'%'}}/>
            </div>

            <p>
                Deadline: {
                    new Date(deadline).toLocaleString()
                }
            </p>

            {preparing&&expired&&
                <p className="mp-warning">
                    The preparation window has expired.
                    The system will attempt automatic
                    cancellation and inventory recovery.
                    Refresh to check the latest status.
                </p>
            }

            {preparing&&!expired&&
                <p>
                    The seller must prepare the item
                    before the deadline.
                </p>
            }

            {receiving&&!expired&&
                <p>
                    The buyer should confirm receipt
                    after physically receiving and
                    checking the item.
                </p>
            }

            {receiving&&expired&&
                <p className="mp-warning">
                    Receipt confirmation is overdue.
                    The item remains reserved.
                    Late confirmation is permitted
                    when no active dispute blocks it.
                    Inventory is not automatically released.
                </p>
            }

            {receiving&&purchase.receipt_overdue_at&&
                <p>
                    <strong>Overdue escalation recorded:</strong>
                    {' '}
                    {new Date(
                        purchase.receipt_overdue_at
                    ).toLocaleString()}
                </p>
            }

            {purchase.has_active_dispute&&
                <p className="mp-warning">
                    An active dispute requires resolution.
                    Receipt confirmation is currently blocked.
                </p>
            }

            <small>
                Countdown uses your device clock.
                Server deadlines remain authoritative.
            </small>
        </section>
    );
}


function MarketplacePurchaseLifecycle({
    purchase
}:{
    purchase:any;
}){
    const steps=[
        {
            label:'Agreement accepted',
            time:purchase.agreement_accepted_at
                ||purchase.created_at
        },
        {
            label:'Handover prepared',
            time:purchase.handover_prepared_at
        },
        {
            label:'Receipt confirmed',
            time:purchase.completed_at
        }
    ];

    const cancelled=purchase.status==='CANCELLED';

    return (
        <section className="mp-lifecycle">
            <h3>Transaction progress</h3>

            <div className="mp-lifecycle-steps">
                {steps.map((step,i)=>{
                    const current=!cancelled&&(
                        (i===1&&purchase.status==='ACCEPTED')||
                        (i===2&&purchase.status==='HANDOVER_PENDING')
                    );

                    return (
                        <div
                            key={step.label}
                            className={
                                'mp-lifecycle-step'+
                                (step.time?' mp-step-done':'')+
                                (current?' mp-step-current':'')
                            }
                        >
                            <span className="mp-step-number">
                                {step.time?'✓':i+1}
                            </span>

                            <div>
                                <strong>{step.label}</strong>

                                <small>
                                    {step.time
                                        ?new Date(step.time)
                                            .toLocaleString()
                                        :cancelled
                                            ?'Not completed'
                                            :current
                                                ?'Awaiting action'
                                                :'Pending'}
                                </small>
                            </div>
                        </div>
                    );
                })}
            </div>

            {cancelled&&
                <div className="mp-warning">
                    <strong>Transaction cancelled</strong>

                    {purchase.cancelled_at&&
                        <p>
                            {new Date(
                                purchase.cancelled_at
                            ).toLocaleString()}
                        </p>
                    }

                    {purchase.cancellation_reason&&
                        <p>{purchase.cancellation_reason}</p>
                    }
                </div>
            }

            {purchase.status==='COMPLETED'&&
                <div className="mp-lifecycle-complete">
                    Purchase completed.
                    Payment settlement has not been verified.
                </div>
            }
        </section>
    );
}


function MarketplacePurchaseTimeline({
    purchaseId,api,version
}:{
    purchaseId:string;
    api:MarketplaceApi;
    version:number;
}){
    const [source,setSource]=useState('ALL');
    const [page,setPage]=useState(1);
    const [result,setResult]=useState<any>(null);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [reload,setReload]=useState(0);

    useEffect(()=>{
        let active=true;

        async function load(){
            setLoading(true);
            setError('');

            try{
                const params=new URLSearchParams({
                    source,
                    page:String(page),
                    limit:'20'
                });

                const response=await api(
                    '/marketplace/purchases/'+
                    purchaseId+'/timeline?'+
                    params.toString()
                );

                if(!active)return;

                if(
                    response?.purchase?.id!==purchaseId||
                    !Array.isArray(response.events)||
                    !response.pagination
                ){
                    throw Error('Invalid timeline response');
                }

                const lastPage=Math.max(
                    1,response.pagination.total_pages
                );

                if(page>lastPage){
                    setPage(lastPage);
                    return;
                }

                setResult(response);

            }catch(e){
                if(active)setError(
                    e instanceof Error?e.message:String(e)
                );
            }finally{
                if(active)setLoading(false);
            }
        }

        load();

        return ()=>{active=false};

    },[purchaseId,api,version,source,page,reload]);

    const events=result?.events??[];
    const pagination=result?.pagination;

    const eventLabels:Record<string,string>={
        CREATED:'Purchase offer created',
        COUNTERED:'Counteroffer submitted',
        ACCEPTED:'Offer accepted',
        REJECTED:'Offer rejected',
        WITHDRAWN:'Offer withdrawn',
        EXPIRED:'Negotiation expired',
        CANCELLED:'Negotiation cancelled',
        EXCHANGE_ACCEPTED:'Purchase agreement created',
        STATUS_CHANGED:'Transaction status changed',
        HANDOVER_EXPIRED:'Preparation deadline expired',
        MARKETPLACE_RECEIPT_OVERDUE:
            'Receipt overdue escalation',
        DISPUTE_RAISED:'Dispute raised',
        DISPUTE_RESOLVED:'Dispute resolved',
        DISPUTE_DISMISSED:'Dispute dismissed',
        DISPUTED_HANDOVER_CANCELLED:
            'Disputed handover cancelled'
    };

    return (
        <section className="mp-purchase-timeline">
            <div className="mp-heading">
                <div>
                    <h3>Transaction timeline</h3>
                    <p className="ch-muted">
                        Recorded negotiation and exchange events,
                        ordered from oldest to newest.
                    </p>
                </div>

                <button
                    className="secondary"
                    disabled={loading}
                    onClick={()=>setReload(v=>v+1)}
                >
                    Refresh timeline
                </button>
            </div>

            <label>
                Event source
                <select
                    value={source}
                    onChange={e=>{
                        setSource(e.target.value);
                        setPage(1);
                    }}
                >
                    <option value="ALL">All events</option>
                    <option value="NEGOTIATION">
                        Negotiation events
                    </option>
                    <option value="EXCHANGE">
                        Exchange events
                    </option>
                </select>
            </label>

            {loading&&
                <p role="status">Loading timeline...</p>
            }

            {error&&<>
                <p className="error" role="alert">
                    {error}
                </p>

                <button
                    onClick={()=>setReload(v=>v+1)}
                >
                    Retry timeline
                </button>
            </>}

            {!loading&&!error&&result&&<>
                <div className="mp-result-heading">
                    <strong>
                        {pagination.total} recorded events
                    </strong>

                    <small>
                        Page {page} of {
                            Math.max(
                                1,pagination.total_pages
                            )
                        }
                    </small>
                </div>

                {!events.length&&
                    <p>No events match this filter.</p>
                }

                <div className="mp-history">
                    {events.map((event:any)=>
                        <article
                            className="mp-history-event"
                            key={event.source+':'+event.id}
                        >
                            <div className="mp-card-top">
                                <span className="pill">
                                    {marketplaceLabel(
                                        event.source
                                    )}
                                </span>

                                {event.revision!=null&&
                                    <small>
                                        Revision {event.revision}
                                    </small>
                                }
                            </div>

                            <h4>
                                {eventLabels[event.event_type]||
                                    marketplaceLabel(
                                        event.event_type
                                    )}
                            </h4>

                            <p>
                                By {event.actor_name||'System'}
                            </p>

                            {(event.previous_status||
                                event.new_status)&&
                                <p className="mp-event-transition">
                                    {event.previous_status
                                        ?marketplaceLabel(
                                            event.previous_status
                                        )
                                        :'Initial'}
                                    {' → '}
                                    {event.new_status
                                        ?marketplaceLabel(
                                            event.new_status
                                        )
                                        :'Recorded'}
                                </p>
                            }

                            {event.price!=null&&
                                <p>
                                    Agreed or proposed price:
                                    {' '}
                                    <strong>
                                        {marketplaceMoney(
                                            event.price
                                        )}
                                    </strong>
                                </p>
                            }

                            {event.note&&
                                <p className="mp-event-note">
                                    {event.note}
                                </p>
                            }

                            {event.event_type===
                                'MARKETPLACE_RECEIPT_OVERDUE'&&
                                <p className="mp-warning">
                                    Receipt overdue.
                                    Inventory was not
                                    automatically released.
                                </p>
                            }

                            <small>
                                {new Date(
                                    event.created_at
                                ).toLocaleString()}
                            </small>
                        </article>
                    )}
                </div>

                {pagination.total_pages>1&&
                    <div className="ch-pagination">
                        <button
                            className="secondary"
                            disabled={page<=1}
                            onClick={()=>setPage(v=>v-1)}
                        >
                            Previous
                        </button>

                        <span>
                            {page} / {pagination.total_pages}
                        </span>

                        <button
                            className="secondary"
                            disabled={!pagination.has_more}
                            onClick={()=>setPage(v=>v+1)}
                        >
                            Next
                        </button>
                    </div>
                }
            </>}
        </section>
    );
}

function MarketplacePurchaseDetails({
    id,api,version,memberId,onChanged,onClose
}:{
    id:string;
    api:MarketplaceApi;
    version:number;
    memberId:string;
    onChanged:()=>Promise<void>;
    onClose:()=>void;
}){
    const [purchase,setPurchase]=useState<any>(null);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [reload,setReload]=useState(0);
    const [actionVersion,setActionVersion]=useState(0);
    const [showDisputes,setShowDisputes]=useState(false);
    const [showTimeline,setShowTimeline]=useState(false);

    useEffect(()=>{
        let active=true;

        async function load(){
            setLoading(true);
            setError('');

            try{
                const result=await api(
                    '/marketplace/purchases/'+id
                );

                if(!active)return;

                if(!result||result.id!==id)
                    throw Error('Invalid purchase response');

                setPurchase(result);
                setActionVersion(reload);

            }catch(e){
                if(active)setError(
                    e instanceof Error?e.message:String(e)
                );
            }finally{
                if(active)setLoading(false);
            }
        }

        load();

        return ()=>{active=false};

    },[id,api,version,reload]);

    async function changed(){
        setLoading(true);
        setReload(v=>v+1);
        await onChanged().catch(()=>{});
    }

    const exchange=purchase?{
        ...purchase,
        borrower:purchase.buyer_id,
        provider:purchase.seller_id,
        intent:'BUY',
        marketplace_listing_id:purchase.listing_id,
        hours:1
    }:null;

    return (
        <section className="panel mp-purchase-detail">
            <div className="mp-heading">
                <h2>Purchase details</h2>

                <button
                    className="secondary"
                    onClick={onClose}
                >
                    Close details
                </button>
            </div>

            {loading&&
                <p role="status">Refreshing purchase...</p>
            }

            {error&&<>
                <p className="error" role="alert">
                    {error}
                </p>

                <button
                    onClick={()=>setReload(v=>v+1)}
                >
                    Retry
                </button>
            </>}

            {error&&purchase&&
                <p className="mp-warning">
                    Showing last synchronized purchase.
                    Transaction actions are disabled
                    until refresh succeeds.
                </p>
            }

            {purchase&&<>
                <div className="mp-card-top">
                    <span className="pill">
                        {marketplaceLabel(
                            purchase.direction
                        )}
                    </span>

                    <span className={
                        'mp-state mp-state-'+
                        purchase.status.toLowerCase()
                    }>
                        {marketplaceLabel(purchase.status)}
                    </span>
                </div>

                <h2>{purchase.item}</h2>
                <p>{purchase.description}</p>

                <div className="mp-negotiation-prices">
                    <div>
                        <small>Original listing price</small>
                        <strong>
                            {marketplaceMoney(
                                purchase.original_listing_price
                            )}
                        </strong>
                    </div>

                    <div>
                        <small>Agreed purchase price</small>
                        <strong>
                            {marketplaceMoney(
                                purchase.agreed_price
                            )}
                        </strong>
                    </div>
                </div>

                <div className="mp-purchase-meta">
                    <div>
                        <small>Buyer</small>
                        <strong>{purchase.buyer_name}</strong>
                    </div>

                    <div>
                        <small>Seller</small>
                        <strong>{purchase.seller_name}</strong>
                    </div>

                    <div>
                        <small>Current inventory status</small>
                        <strong>
                            {marketplaceLabel(
                                purchase.current_listing_status
                            )}
                        </strong>
                    </div>

                    <div>
                        <small>Current item category</small>
                        <strong>
                            {marketplaceLabel(
                                purchase.current_listing_category
                            )}
                        </strong>
                    </div>

                    <div>
                        <small>Current item condition</small>
                        <strong>
                            {marketplaceLabel(
                                purchase.current_item_condition
                            )}
                        </strong>
                    </div>

                    <div>
                        <small>Agreement revision</small>
                        <strong>
                            {purchase.agreed_listing_revision}
                        </strong>
                    </div>
                </div>

                <div className="mp-purchase-notice">
                    <strong>Payment not verified</strong>
                    <p>
                        CigHive records the purchase agreement
                        and handover status. It does not verify
                        payment settlement.
                    </p>
                </div>


                <MarketplacePurchaseLifecycle
                    purchase={purchase}
                />

                <MarketplacePurchaseDeadline
                    purchase={purchase}
                />

                <div className="mp-purchase-dates">
                    {[
                        ['Agreement accepted',
                            purchase.agreement_accepted_at],
                        ['Preparation deadline',
                            purchase.preparation_due_at],
                        ['Handover prepared',
                            purchase.handover_prepared_at],
                        ['Receipt deadline',
                            purchase.receipt_due_at],
                        ['Receipt overdue recorded',
                            purchase.receipt_overdue_at],
                        ['Completed',purchase.completed_at],
                        ['Cancelled',purchase.cancelled_at]
                    ].filter(([,value])=>value).map(
                        ([label,value])=>
                            <div key={label}>
                                <small>{label}</small>
                                <strong>
                                    {new Date(value)
                                        .toLocaleString()}
                                </strong>
                            </div>
                    )}
                </div>

                {purchase.cancellation_reason&&
                    <p className="mp-warning">
                        Cancellation reason: {
                            purchase.cancellation_reason
                        }
                    </p>
                }

                <div inert={loading||Boolean(error)}
                    className={loading?'mp-refreshing':''}
                >
                    <MarketplacePurchaseActions
                        key={purchase.id+':'+purchase.status}
                        purchase={purchase}
                        requestedEpoch={reload}
                        refreshEpoch={actionVersion}
                        api={api}
                        onChanged={()=>void changed()}
                    />
                </div>

                <button
                    className="secondary"
                    aria-expanded={showDisputes}
                    onClick={()=>setShowDisputes(v=>!v)}
                >
                    {showDisputes
                        ?'Hide dispute management'
                        :'View dispute management'}
                    {' · '+purchase.dispute_count}
                </button>


                <div className="mp-timeline-controls">
                    <button
                        className="secondary"
                        aria-expanded={showTimeline}
                        onClick={()=>setShowTimeline(v=>!v)}
                    >
                        {showTimeline
                            ?'Hide transaction timeline'
                            :'View transaction timeline'}
                        {' · '+(
                            Number(purchase.negotiation_event_count)+
                            Number(purchase.exchange_event_count)
                        )+' events'}
                    </button>
                </div>

                {showTimeline&&
                    <MarketplacePurchaseTimeline
                        key={'purchase-timeline:'+id}
                        purchaseId={id}
                        api={api}
                        version={version+reload}
                    />
                }

                {showDisputes&&exchange&&
                    <div inert={loading||Boolean(error)}>
                    <ExchangeDisputes
                        key={'purchase-disputes:'+id}
                        exchange={exchange}
                        memberId={memberId}
                        api={api}
                        refresh={changed}
                        version={
                            JSON.stringify(purchase)+
                            version+reload
                        }
                    />
                    </div>
                }
            </>}
        </section>
    );
}


function MarketplacePurchases({
    api,version,memberId,onChanged,
    selected,onSelect
}:{
    api:MarketplaceApi;
    version:number;
    memberId:string;
    onChanged:()=>Promise<void>;
    selected:string;
    onSelect:(id:string)=>void;
}){
    const [direction,setDirection]=useState('ALL');
    const [status,setStatus]=useState('ALL');
    const [sort,setSort]=useState('NEWEST');
    const [page,setPage]=useState(1);
    const [result,setResult]=useState<any>(null);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [reload,setReload]=useState(0);

    useEffect(()=>{
        let active=true;

        async function load(){
            setLoading(true);
            setError('');

            try{
                const params=new URLSearchParams({
                    direction,status,sort,
                    page:String(page),
                    limit:'12'
                });

                const response=await api(
                    '/marketplace/purchases?'+
                    params.toString()
                );

                if(!active)return;

                if(
                    !Array.isArray(response.purchases)||
                    !response.pagination
                ){
                    throw Error('Invalid purchase response');
                }

                const lastPage=Math.max(
                    1,response.pagination.total_pages
                );

                if(page>lastPage){
                    setPage(lastPage);
                    return;
                }

                setResult(response);

            }catch(e){
                if(active)setError(
                    e instanceof Error?e.message:String(e)
                );
            }finally{
                if(active)setLoading(false);
            }
        }

        load();

        return ()=>{active=false};

    },[api,version,direction,status,sort,page,reload]);

    async function changed(){
        await onChanged();
    }

    const purchases=result?.purchases??[];
    const pagination=result?.pagination;

    return (
        <section className="mp-management">
            <div className="mp-heading">
                <div>
                    <span className="eyebrow">
                        MARKETPLACE TRANSACTIONS
                    </span>

                    <h2>Purchases & Sales</h2>

                    <p className="ch-muted">
                        Manage your purchase agreements,
                        handovers and completed transactions.
                    </p>
                </div>

                <button
                    className="secondary"
                    disabled={loading}
                    onClick={()=>setReload(v=>v+1)}
                >
                    Refresh
                </button>
            </div>

            <MarketplacePurchaseSummary
                api={api}
                version={version+reload}
            />

            <div className="panel mp-filter-grid">
                <label>
                    Transaction type
                    <select
                        value={direction}
                        onChange={e=>{
                            setDirection(e.target.value);
                            setPage(1);
                        }}
                    >
                        <option value="ALL">
                            All transactions
                        </option>
                        <option value="BUYING">
                            My purchases
                        </option>
                        <option value="SELLING">
                            My sales
                        </option>
                    </select>
                </label>

                <label>
                    Transaction status
                    <select
                        value={status}
                        onChange={e=>{
                            setStatus(e.target.value);
                            setPage(1);
                        }}
                    >
                        {[
                            'ALL','ACCEPTED',
                            'HANDOVER_PENDING',
                            'COMPLETED','CANCELLED'
                        ].map(v=>
                            <option key={v} value={v}>
                                {marketplaceLabel(v)}
                            </option>
                        )}
                    </select>
                </label>

                <label>
                    Sort by
                    <select
                        value={sort}
                        onChange={e=>{
                            setSort(e.target.value);
                            setPage(1);
                        }}
                    >
                        <option value="NEWEST">
                            Newest first
                        </option>
                        <option value="OLDEST">
                            Oldest first
                        </option>
                        <option value="PRICE_ASC">
                            Price: low to high
                        </option>
                        <option value="PRICE_DESC">
                            Price: high to low
                        </option>
                        <option value="RECENTLY_UPDATED">
                            Recently updated
                        </option>
                    </select>
                </label>
            </div>

            {selected&&
                <MarketplacePurchaseDetails
                    key={selected}
                    id={selected}
                    api={api}
                    version={version+reload}
                    memberId={memberId}
                    onChanged={changed}
                    onClose={()=>onSelect('')}
                />
            }

            {loading&&
                <p role="status">Loading transactions...</p>
            }

            {error&&
                <div className="panel">
                    <p className="error" role="alert">
                        {error}
                    </p>
                    <button
                        onClick={()=>setReload(v=>v+1)}
                    >
                        Retry
                    </button>
                </div>
            }

            {!loading&&!error&&result&&<>
                <div className="mp-result-heading">
                    <strong>
                        {pagination.total} transactions
                    </strong>

                    <small>
                        Page {page} of {
                            Math.max(
                                1,pagination.total_pages
                            )
                        }
                    </small>
                </div>

                {!purchases.length&&
                    <div className="panel mp-empty">
                        <h3>No transactions found</h3>
                        <p>
                            Accepted marketplace offers
                            will appear here.
                        </p>
                    </div>
                }

                <div className="mp-listing-grid">
                    {purchases.map((item:any)=>
                        <article
                            className="mp-listing-card"
                            key={item.id}
                        >
                            <div className="mp-card-top">
                                <span className="pill">
                                    {marketplaceLabel(
                                        item.direction
                                    )}
                                </span>

                                <span className={
                                    'mp-state mp-state-'+
                                    item.status.toLowerCase()
                                }>
                                    {marketplaceLabel(
                                        item.status
                                    )}
                                </span>
                            </div>

                            <h3>{item.item}</h3>

                            <p>
                                {item.direction==='BUYING'
                                    ?'Seller: '+item.seller_name
                                    :'Buyer: '+item.buyer_name}
                            </p>

                            <small>Agreed price</small>

                            <div className="mp-price">
                                {marketplaceMoney(item.price)}
                            </div>

                            <p>
                                Inventory: {
                                    marketplaceLabel(
                                        item.listing_status
                                    )
                                }
                            </p>

                            {item.has_active_dispute&&
                                <p className="mp-warning">
                                    Active dispute
                                </p>
                            }

                            <small>
                                Created {
                                    new Date(item.created_at)
                                        .toLocaleString()
                                }
                            </small>

                            <button
                                className="secondary"
                                onClick={()=>onSelect(item.id)}
                            >
                                View purchase
                            </button>
                        </article>
                    )}
                </div>

                {pagination.total_pages>1&&
                    <div className="ch-pagination">
                        <button
                            className="secondary"
                            disabled={page<=1}
                            onClick={()=>setPage(p=>p-1)}
                        >
                            Previous
                        </button>

                        <span>
                            {page} / {pagination.total_pages}
                        </span>

                        <button
                            className="secondary"
                            disabled={!pagination.has_more}
                            onClick={()=>setPage(p=>p+1)}
                        >
                            Next
                        </button>
                    </div>
                }
            </>}
        </section>
    );
}


function MarketplaceAdminOverdue({
    member,api,version,onOpenDispute
}:{
    member:any;
    api:MarketplaceApi;
    version:number;
    onOpenDispute:(id:string)=>void;
}){
    const [records,setRecords]=useState<any[]>([]);
    const [loading,setLoading]=useState(true);
    const [error,setError]=useState('');
    const [search,setSearch]=useState('');
    const [filter,setFilter]=useState('ALL');
    const [sort,setSort]=useState('OLDEST');
    const [expanded,setExpanded]=useState('');
    const [reload,setReload]=useState(0);
    const [now,setNow]=useState(Date.now());
    const [updated,setUpdated]=useState<number|null>(null);

    const authorized=member?.role==='ADMIN';

    useEffect(()=>{
        if(!authorized)return;

        const timer=setInterval(
            ()=>setNow(Date.now()),1000
        );

        return()=>clearInterval(timer);
    },[authorized]);

    useEffect(()=>{
        if(!authorized)return;

        let active=true;

        setLoading(true);
        setError('');

        api('/admin/marketplace/overdue-receipts')
            .then(result=>{
                if(!Array.isArray(result))
                    throw Error('Invalid overdue receipt response');

                if(active){
                    setRecords(result);
                    setUpdated(Date.now());
                }
            })
            .catch(err=>{
                if(active){
                    setRecords([]);
                    setError(String(err));
                }
            })
            .finally(()=>{
                if(active)setLoading(false);
            });

        return()=>{active=false};
    },[api,authorized,member?.community,version,reload]);

    if(!authorized)return <section className="panel">
        <h1>Access restricted</h1>
        <p>Administrator access is required.</p>
    </section>;

    const date=(value:any)=>
        value?new Date(value).toLocaleString():'Not recorded';

    const money=(value:any)=>
        new Intl.NumberFormat('en-IN',{
            style:'currency',
            currency:'INR',
            maximumFractionDigits:0
        }).format(Number(value)||0);

    const overdue=(value:any)=>{
        const deadline=new Date(value).getTime();

        if(!value||!Number.isFinite(deadline))
            return 'Unavailable';

        const seconds=Math.max(
            0,Math.floor((now-deadline)/1000)
        );

        const days=Math.floor(seconds/86400);
        const hours=Math.floor(seconds%86400/3600);
        const minutes=Math.floor(seconds%3600/60);
        const remaining=seconds%60;

        return (days?days+'d ':'')+
            [hours,minutes,remaining]
                .map(v=>String(v).padStart(2,'0'))
                .join(':');
    };

    const disputed=records.filter(
        r=>Boolean(r.active_dispute_id)
    ).length;

    const reserved=records.filter(
        r=>r.inventory_status==='RESERVED'
    ).length;

    const escalated=records.filter(
        r=>Boolean(r.receipt_overdue_at)
    ).length;

    const totalValue=records.reduce(
        (sum,r)=>sum+(Number(r.price)||0),0
    );

    const filtered=records.filter(r=>{
        const text=[
            r.item,r.buyer_name,r.seller_name,
            r.exchange_id,r.marketplace_listing_id,
            r.active_dispute_id
        ].filter(Boolean).join(' ').toLowerCase();

        if(!text.includes(search.trim().toLowerCase()))
            return false;

        if(filter==='DISPUTED')
            return Boolean(r.active_dispute_id);

        if(filter==='UNDISPUTED')
            return !r.active_dispute_id;

        if(filter==='ESCALATED')
            return Boolean(r.receipt_overdue_at);

        if(filter==='AWAITING_ESCALATION')
            return !r.receipt_overdue_at;

        return true;
    }).sort((a,b)=>{
        if(sort==='PRICE_DESC')
            return Number(b.price)-Number(a.price);

        if(sort==='PRICE_ASC')
            return Number(a.price)-Number(b.price);

        const difference=
            new Date(a.receipt_due_at).getTime()-
            new Date(b.receipt_due_at).getTime();

        return sort==='NEWEST'?-difference:difference;
    });

    return <section className="mp-admin-overdue">

        <div className="mp-heading">
            <div>
                <span className="eyebrow">
                    COMMUNITY ADMINISTRATION
                </span>
                <h1>Overdue marketplace receipts</h1>
                <p>
                    Monitor delayed receipts and inspect
                    unresolved marketplace handovers.
                </p>
            </div>

            <button
                className="secondary"
                disabled={loading}
                onClick={()=>setReload(v=>v+1)}
            >Refresh dashboard</button>
        </div>

        <div className="ch-admin-scope">
            <strong>Administrator workspace</strong>
            <small>Community: {member.community}</small>
            <small>
                Records are restricted to your community.
            </small>
        </div>

        {loading&&
            <p role="status">Refreshing overdue receipts...</p>
        }

        {error&&<div className="panel">
            <p role="alert" className="error">{error}</p>
            <button onClick={()=>setReload(v=>v+1)}>Retry</button>
        </div>}

        {!error&&(!loading||updated!==null)&&<>

            <div className="mp-admin-metrics">
                {[
                    ['Overdue receipts',records.length],
                    ['Active disputes',disputed],
                    ['Reserved inventory',reserved],
                    ['Recorded escalations',escalated],
                    ['Agreed transaction value',money(totalValue)]
                ].map(([label,value])=>
                    <div className="panel" key={label}>
                        <small>{label}</small>
                        <strong>{value}</strong>
                    </div>
                )}
            </div>

            <p className="ch-muted">
                Metrics cover the {records.length} loaded records.
                The server returns at most 200 overdue receipts.
                Agreed transaction values are not verified payments.
            </p>

            {updated!==null&&
                <small className="ch-muted">
                    Last refreshed: {date(updated)}
                </small>
            }

            <div className="mp-admin-safety">
                <strong>Inventory protection</strong>
                <p>
                    An overdue receipt does not establish that
                    a physical handover failed. Inventory must
                    remain reserved until receipt is confirmed
                    or an authorized recovery safely resolves
                    the transaction.
                </p>
            </div>

            <div className="panel mp-admin-filters">

                <label>Search transactions
                    <input
                        value={search}
                        maxLength={150}
                        onChange={e=>setSearch(e.target.value)}
                        placeholder="Item, buyer, seller or ID"
                    />
                </label>

                <label>Review status
                    <select
                        value={filter}
                        onChange={e=>setFilter(e.target.value)}
                    >
                        <option value="ALL">All receipts</option>
                        <option value="DISPUTED">Active dispute</option>
                        <option value="UNDISPUTED">No active dispute</option>
                        <option value="ESCALATED">Escalated</option>
                        <option value="AWAITING_ESCALATION">
                            Awaiting escalation
                        </option>
                    </select>
                </label>

                <label>Sort by
                    <select
                        value={sort}
                        onChange={e=>setSort(e.target.value)}
                    >
                        <option value="OLDEST">Longest overdue</option>
                        <option value="NEWEST">Recently overdue</option>
                        <option value="PRICE_DESC">Highest value</option>
                        <option value="PRICE_ASC">Lowest value</option>
                    </select>
                </label>

                <button
                    className="secondary"
                    onClick={()=>{
                        setSearch('');
                        setFilter('ALL');
                        setSort('OLDEST');
                    }}
                >Clear filters</button>
            </div>

            <p className="ch-muted">
                Showing {filtered.length} of {records.length} receipts
            </p>

            {!loading&&!filtered.length&&
                <div className="panel mp-empty">
                    <h3>
                        {records.length
                            ?'No matching receipts'
                            :'No overdue marketplace receipts'}
                    </h3>
                    <p>
                        {records.length
                            ?'Try changing your filters.'
                            :'There are no overdue receipts in the loaded queue.'}
                    </p>
                </div>
            }

            {filtered.map(r=>{
                const own=
                    r.buyer_id===member.id||
                    r.seller_id===member.id;

                return <article
                    className="panel mp-admin-receipt"
                    key={r.exchange_id}
                >
                    <div className="mp-heading">
                        <div>
                            <span className="mp-admin-overdue-label">
                                Receipt overdue
                            </span>
                            <h2>{r.item}</h2>
                        </div>
                        <strong className="mp-price">
                            {money(r.price)}
                        </strong>
                    </div>

                    <div className="mp-admin-details">
                        <div>
                            <small>Buyer</small>
                            <strong>{r.buyer_name}</strong>
                        </div>

                        <div>
                            <small>Seller</small>
                            <strong>{r.seller_name}</strong>
                        </div>

                        <div>
                            <small>Inventory status</small>
                            <strong>
                                {marketplaceLabel(
                                    r.inventory_status||'UNKNOWN'
                                )}
                            </strong>
                        </div>

                        <div>
                            <small>Active dispute</small>
                            <strong>
                                {r.active_dispute_id
                                    ?marketplaceLabel(
                                        r.active_dispute_status||'OPEN'
                                    )
                                    :'None'}
                            </strong>
                        </div>
                    </div>

                    <div className="mp-admin-clock">
                        <small>Time overdue</small>
                        <strong>{overdue(r.receipt_due_at)}</strong>
                        <small>
                            Receipt deadline: {date(r.receipt_due_at)}
                        </small>
                    </div>

                    <div className="mp-admin-details">
                        <div>
                            <small>Handover prepared</small>
                            <strong>
                                {date(r.handover_prepared_at)}
                            </strong>
                        </div>

                        <div>
                            <small>Escalation recorded</small>
                            <strong>
                                {r.receipt_overdue_at
                                    ?date(r.receipt_overdue_at)
                                    :'Awaiting worker escalation'}
                            </strong>
                        </div>
                    </div>

                    {r.inventory_status!=='RESERVED'&&
                        <p className="error" role="alert">
                            Unexpected inventory status.
                            Investigate before taking action.
                        </p>
                    }

                    {own&&
                        <div className="mp-admin-safety">
                            Conflict of interest: you are a
                            participant in this transaction.
                            Administrative decisions are prohibited.
                        </div>
                    }

                    <div className="action-row">

                        <button
                            className="secondary"
                            aria-expanded={expanded===r.exchange_id}
                            onClick={()=>setExpanded(
                                expanded===r.exchange_id
                                    ?'':r.exchange_id
                            )}
                        >
                            {expanded===r.exchange_id
                                ?'Hide audit history'
                                :'View audit history'}
                        </button>

                        {r.active_dispute_id&&
                            <button
                                onClick={()=>onOpenDispute(
                                    r.active_dispute_id
                                )}
                            >View dispute</button>
                        }
                    </div>

                    {!r.active_dispute_id&&
                        <p className="ch-muted">
                            No active dispute has been reported.
                            An overdue receipt alone does not
                            authorize cancellation.
                        </p>
                    }

                    {expanded===r.exchange_id&&
                        <section className="ch-management">

                            <div className="ch-admin-identifiers">
                                <small>Exchange ID</small>
                                <code>{r.exchange_id}</code>

                                <small>Listing ID</small>
                                <code>{r.marketplace_listing_id}</code>

                                {r.active_dispute_id&&<>
                                    <small>Dispute ID</small>
                                    <code>{r.active_dispute_id}</code>
                                </>}
                            </div>

                            <ExchangeTimeline
                                key={'overdue:'+r.exchange_id}
                                exchangeId={r.exchange_id}
                                api={api}
                                admin={true}
                                version={
                                    String(version)+':'+
                                    String(reload)+':'+
                                    JSON.stringify(r)
                                }
                            />

                        </section>
                    }
                </article>
            })}
        </>}
    </section>;
}


type CigHiveRefreshSession = {
    token:string;
    active:boolean;
    pending:boolean;
    flight:Promise<void>|null;
    controller:AbortController;
};

function AdminDataManagement({
    api,onReset
}:{
    api:MarketplaceApi;
    onReset:()=>void;
}){
    const [preview,setPreview]=useState<any>(null);
    const [loading,setLoading]=useState(false);
    const [password,setPassword]=useState('');
    const [confirmation,setConfirmation]=useState('');
    const [acknowledged,setAcknowledged]=useState(false);
    const [error,setError]=useState('');
    const [result,setResult]=useState<any>(null);
    const [working,setWorking]=useState(false);
    const lock=useRef(false);
    const mounted=useRef(true);

    const load=useCallback(async()=>{
        if(lock.current)return;
        lock.current=true;
        setLoading(true);
        setError('');
        setPreview(null);
        setPassword('');
        setConfirmation('');
        setAcknowledged(false);
        try{
            const data=await api('/admin/data-reset/preview');
            if(!data?.counts||typeof data.preview_token!=='string'||
               data.confirmation!=='RESET ALL DATA'||!Array.isArray(data.history))
                throw Error('Invalid reset preview.');
            if(mounted.current)setPreview(data);
        }catch(err){
            if(mounted.current)setError(err instanceof Error?err.message:String(err));
        }finally{
            lock.current=false;
            if(mounted.current)setLoading(false);
        }
    },[api]);

    useEffect(()=>{
        mounted.current=true;
        void load();
        return()=>{mounted.current=false};
    },[load]);

    async function reset(e:React.FormEvent<HTMLFormElement>){
        e.preventDefault();
        if(lock.current||!preview||confirmation!=='RESET ALL DATA'||
           !acknowledged||!password)return;
        lock.current=true;
        setWorking(true);
        setError('');
        // Do not keep the password in any persistent browser state.
        const currentPassword=password;
        setPassword('');
        try{
            const data=await api('/admin/data-reset',{
                preview_token:preview.preview_token,
                confirmation,
                password:currentPassword,
                acknowledge_active:true
            });
            if(!data?.id||data.counts?.ordinary_users!==0)
                throw Error('Reset outcome could not be verified. Refresh the preview; do not retry blindly.');
            if(mounted.current)setResult(data);
            onReset();
        }catch(err){
            if(mounted.current)setError(err instanceof Error?err.message:String(err));
        }finally{
            lock.current=false;
            if(mounted.current){
                // A fresh preview and new confirmation are mandatory before
                // another destructive action, even after an uncertain error.
                setPreview(null);
                setWorking(false);
                setConfirmation('');
                setAcknowledged(false);
            }
        }
    }

    const counts=preview?.counts;
    const rows:[string,string][]=[
        ['ordinary_users','Ordinary user accounts'],
        ['ordinary_memberships','Ordinary community memberships'],
        ['community_invites','Community invitations'],
        ['requests','Requests'],
        ['listings','Listings'],
        ['offers','Offers'],
        ['marketplace_negotiations','Marketplace negotiations'],
        ['exchanges','Transactions and exchanges'],
        ['availability_reservations','Reservations'],
        ['exchange_disputes','Disputes'],
        ['exchange_extensions','Extensions'],
        ['exchange_events','Exchange events'],
        ['exchange_reminders','Exchange reminders'],
        ['marketplace_negotiation_events','Negotiation events'],
        ['match_notifications','Match notifications'],
        ['notifications','Notifications'],
        ['reliability','Reliability records']
    ];
    const total=counts?rows.reduce((sum,[key])=>sum+counts[key],0):0;

    return <section className="ch-admin-dashboard">
        <div className="ch-admin-heading">
            <div>
                <h1>Data management</h1>
                <p>Preview and reset deployment-wide activity without changing the website or administrator accounts.</p>
            </div>
            <button className="secondary" disabled={loading||working}
                onClick={()=>void load()}>
                {loading?'Loading...':'Load reset preview'}
            </button>
        </div>

        {error&&<p className="error" role="alert">{error}</p>}

        {result&&<section className="panel" role="status">
            <h2>Data reset completed</h2>
            <p>Ordinary accounts and all activity records were removed. Administrator accounts and the database structure were retained.</p>
            <p>Encrypted recovery snapshot: <code>{result.id}</code></p>
            <small>Keep the deployment secret and database backup safe. Select Load reset preview to verify the new totals.</small>
        </section>}

        {counts&&<>
            <div className="ch-reset-summary">
                <article className="panel">
                    <small>Ordinary accounts to delete</small>
                    <h2>{counts.ordinary_users}</h2>
                </article>
                <article className="panel">
                    <small>Requests and listings</small>
                    <h2>{counts.requests+counts.listings}</h2>
                </article>
                <article className="panel">
                    <small>Protected administrators</small>
                    <h2>{counts.protected_admins}</h2>
                </article>
            </div>

            <section className="panel">
                <h2>Reset preview</h2>
                <p>This reset applies to all communities, including admin-authored activity. Organization and community configuration, admin login credentials, migrations and triggers are preserved.</p>
                <div className="ch-reset-counts">
                    {rows.map(([key,label])=><div key={key}>
                        <span>{label}</span><strong>{counts[key]}</strong>
                    </div>)}
                </div>
                <div className="ch-dispute-warning">
                    <strong>Active records: {counts.active_exchanges} exchanges, {counts.active_reservations} reservations.</strong>
                    <p>Resetting records does not return physical resources, cancel external agreements or verify payments. Resolve real-world obligations first.</p>
                </div>
            </section>

            {total>0?<form className="panel ch-reset-danger" onSubmit={reset}>
                <h2>Reset all application data</h2>
                <p>An encrypted recovery snapshot and administrative audit record are saved before the transaction commits. Deleted ordinary accounts will have to register again.</p>

                <label className="ch-reset-check">
                    <input type="checkbox" checked={acknowledged}
                        disabled={working}
                        onChange={e=>setAcknowledged(e.target.checked)} required/>
                    <span>I understand the data will be erased and have resolved any real-world handovers or obligations.</span>
                </label>

                <label>Type RESET ALL DATA
                    <input value={confirmation} disabled={working}
                        onChange={e=>setConfirmation(e.target.value)}
                        autoComplete="off" spellCheck={false} required/>
                </label>
                <label>Administrator password
                    <input type="password" value={password} maxLength={128}
                        autoComplete="current-password" disabled={working}
                        onChange={e=>setPassword(e.target.value)} required/>
                </label>
                <small>The preview is valid for five minutes. A changed record count requires a new preview.</small>
                <div className="action-row">
                    <button type="submit" className="danger"
                        disabled={working||!acknowledged||confirmation!=='RESET ALL DATA'||!password}>
                        {working?'Backing up and resetting...':'Reset all data'}
                    </button>
                </div>
            </form>:<section className="panel"><h2>No activity to reset</h2><p>All activity and ordinary account counts are zero.</p></section>}

            <section className="panel">
                <h2>Reset history</h2>
                {preview.history.length===0?<p>No resets recorded.</p>:
                    preview.history.map((entry:any)=><div key={entry.id} className="ch-reset-history">
                        <strong>{new Date(entry.created_at).toLocaleString()}</strong>
                        <small>Recovery snapshot: {entry.id}</small>
                    </div>)
                }
            </section>
        </>}
    </section>;
}


function CommunityWorkspace({
    api,member,onSwitch
}:{api:MarketplaceApi;member:any;onSwitch:(token:string)=>void}){
    const [communities,setCommunities]=useState<any[]>([]);
    const [members,setMembers]=useState<any[]>([]);
    const [invites,setInvites]=useState<any[]>([]);
    const [name,setName]=useState('');
    const [code,setCode]=useState('');
    const [days,setDays]=useState('7');
    const [issued,setIssued]=useState('');
    const [message,setMessage]=useState('');
    const [error,setError]=useState('');
    const [busy,setBusy]=useState(false);
    const [loading,setLoading]=useState(true);
    const lock=useRef(false);
    const onboarding=member.community==='__onboarding__';
    const manager=['OWNER','ADMIN'].includes(member.membership_role);

    const load=useCallback(async()=>{
        setLoading(true);
        setError('');
        try{
            const next=await api('/communities/mine');
            if(!Array.isArray(next))throw Error('Invalid community list');
            setCommunities(next);
            if(!onboarding){
                const people=await api('/communities/members');
                if(!Array.isArray(people))throw Error('Invalid member list');
                setMembers(people);
                if(manager){
                    const records=await api('/communities/invites');
                    if(!Array.isArray(records))throw Error('Invalid invitation list');
                    setInvites(records);
                }
            }
        }catch(e){setError(e instanceof Error?e.message:String(e))}
        finally{setLoading(false)}
    },[api,onboarding,manager]);
    useEffect(()=>{void load()},[load]);

    async function act(path:string,payload:any,switching=false){
        if(lock.current)return;
        lock.current=true;setBusy(true);setError('');setMessage('');
        try{
            const result=await api(path,payload);
            if(switching){
                if(typeof result?.token!=='string'||!result.token)throw Error('Invalid community session');
                onSwitch(result.token);
            }else{
                if(typeof result?.code==='string'){
                    setIssued(result.code);
                    setMessage('Invitation created. Copy the code now; it is displayed only once.');
                }else{
                    setIssued('');
                    setMessage('Invitation revoked.');
                }
                await load();
            }
        }catch(e){setError(e instanceof Error?e.message:String(e))}
        finally{lock.current=false;setBusy(false)}
    }
    return <section className="ch-community-workspace">
        <div className="ch-admin-heading">
            <div><h1>{onboarding?'Find your community':'My communities'}</h1>
                <p>{onboarding?'Create a private community or join with an invitation from an existing member.':'Create, join and switch between your private communities.'}</p></div>
            <button className="secondary" disabled={busy||loading} onClick={()=>void load()}>Refresh communities</button>
        </div>
        {error&&<p className="error" role="alert">{error}</p>}
        {message&&<p role="status">{message}</p>}
        {loading&&<p role="status">Loading communities...</p>}
        <div className="ch-community-forms">
            <form className="panel" onSubmit={e=>{e.preventDefault();void act('/communities/create',{name},true)}}>
                <h2>Create a community</h2>
                <label>Community name<input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Campus engineering club" maxLength={80} required disabled={busy}/></label>
                <button type="submit" disabled={busy||!name.trim()}>Create community</button>
            </form>
            <form className="panel" onSubmit={e=>{e.preventDefault();void act('/communities/join',{code},true)}}>
                <h2>Join a community</h2>
                <label>Community invitation code<input value={code} onChange={e=>setCode(e.target.value)} placeholder="Enter the code from your invite" maxLength={40} autoComplete="off" required disabled={busy}/></label>
                <button type="submit" disabled={busy||!code.trim()}>Join community</button>
            </form>
        </div>
        <section className="panel">
            <h2>Switch community</h2>
            {!loading&&!communities.length&&<p>You're not a member of a community yet.</p>}
            {communities.map(c=><div className="ch-community-row" key={c.id}>
                <div><strong>{c.name}</strong><p>{c.role==='OWNER'?'Owner':c.role==='ADMIN'?'Administrator':'Member'} · {c.member_count} members</p></div>
                <button className="secondary" disabled={busy||c.id===member.community}
                    onClick={()=>void act('/communities/switch',{community:c.id},true)}>
                    {c.id===member.community?'Current community':'Switch'}
                </button>
            </div>)}
        </section>
        {!onboarding&&<section className="panel">
            <h2>{member.community_name} members</h2>
            <small>Showing up to 200 members of the selected community.</small>
            {members.map(m=><div className="ch-community-row" key={m.id}><strong>{m.name}{m.id===member.id?' (you)':''}</strong><span>{m.role==='OWNER'?'Owner':m.role==='ADMIN'?'Administrator':'Member'}</span></div>)}
        </section>}
        {!onboarding&&manager&&<section className="panel">
            <h2>Invite people to {member.community_name}</h2>
            <p>Share a code privately. Friends create an account without a code, then enter it in My communities.</p>
            <form onSubmit={e=>{e.preventDefault();void act('/communities/invites',{days:Number(days)})}}>
                <label>Invitation validity<select value={days} onChange={e=>setDays(e.target.value)} disabled={busy}>
                    <option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option>
                </select></label>
                <button type="submit" disabled={busy||loading}>Generate invitation code</button>
            </form>
            {issued&&<div className="ch-community-code">
                <label>New invitation code<input readOnly value={issued} onFocus={e=>e.target.select()}/></label>
                <button className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(issued);setMessage('Code copied.')}catch{setMessage('Select and copy the code manually.')}}}>Copy code</button>
                <button className="secondary" onClick={()=>setIssued('')}>Hide code</button>
            </div>}
            <h3>Recent invitations</h3>
            {!invites.length&&<p>No invitations issued.</p>}
            {invites.map(i=>{
                const active=!i.revoked_at&&new Date(i.expires_at).getTime()>Date.now();
                return <div className="ch-community-row" key={i.id}>
                    <div><strong>{active?'Active':i.revoked_at?'Revoked':'Expired'}</strong><p>{i.uses} uses · Expires {new Date(i.expires_at).toLocaleString()}</p></div>
                    {active&&<button className="danger" disabled={busy} onClick={()=>{if(window.confirm('Revoke this code? Existing members will remain.'))void act('/communities/invites/'+i.id+'/revoke',{})}}>Revoke code</button>}
                </div>
            })}
        </section>}
    </section>;
}


export default function Home(){const [token,T]=useState(''),[me,M]=useState<any>(null),[tab,S]=useState('Home'),[error,E]=useState(''),[busy,B]=useState(false),[register,R]=useState(false),[requests,Q]=useState<any[]>([]),[listings,L]=useState<any[]>([]),[exchanges,X]=useState<any[]>([]),[notifications,N]=useState<any[]>([]),[demand,D]=useState<any[]>([]),[description,A]=useState(''),[parsed,P]=useState<any>(null),[selected,J]=useState(''),[offers,O]=useState<any[]>([]),[matches,H]=useState<any[]>([]),
    [availability,AV]=useState<any[]>([]),
    [myAvailability,MAV]=useState<any[]>([]),
    [reservations,RS]=useState<any[]>([]),
    [listingKind,LK]=useState('SALE'),
    [expandedExchange,EE]=useState(''),
    [marketplaceVersion,MV]=useState(0),
    [marketplaceTab,MT]=useState('Explore'),
    [selectedPurchase,SP]=useState(''),
    [selectedAdminDispute,SAD]=useState('');

const sessionRef=useRef<CigHiveRefreshSession|null>(null);

const [syncStatus,setSyncStatus]=useState('Connecting');
const [syncError,setSyncError]=useState('');
const [lastSync,setLastSync]=useState<number|null>(null);
const [socketConnected,setSocketConnected]=useState(false);


const requestPool=useRef(
    new Map<string,Promise<any>>()
);

const readEpoch=useRef(0);

const identityRef=useRef<{
    id:string;
    community:string;
    role:string;
}|null>(null);

const cooldownRef=useRef({
    token:'',
    until:0
});

const activeTabRef=useRef(tab);
activeTabRef.current=tab;

// Keep each top-level workspace heading in view after navigation.
useEffect(()=>{window.scrollTo(0,0)},[tab]);


const api=useCallback(async(
    path:string,
    body?:any,
    method?:string,
    signal?:AbortSignal
)=>{
    const verb=method||
        (body===undefined?'GET':'POST');

    const session=sessionRef.current;

    const sessionSignal=
        session?.token===token
            ?session.controller.signal
            :undefined;

    const read=verb==='GET';
    const epoch=readEpoch.current;

    if(token&&(
        !session?.active||
        session.token!==token
    )){
        throw Error('Session request cancelled.');
    }

    const key=token+':'+verb+':'+path;

    if(signal?.aborted||sessionSignal?.aborted)
        throw Error('Session request cancelled.');

    if(
        cooldownRef.current.token===token&&
        cooldownRef.current.until>Date.now()
    ){
        const seconds=Math.ceil(
            (cooldownRef.current.until-Date.now())/1000
        );

        throw Error(
            'Rate limit reached. Retry in '+seconds+' seconds.'
        );
    }

    if(read){
        const existing=requestPool.current.get(key);
        if(existing)return existing;
    }

    const execute=async()=>{

        const controller=new AbortController();

        const timeout=setTimeout(
            ()=>controller.abort(),
            read?20000:65000
        );

        const cancel=()=>controller.abort();

        signal?.addEventListener(
            'abort',cancel,{once:true}
        );

        sessionSignal?.addEventListener(
            'abort',cancel,{once:true}
        );

        if(signal?.aborted||sessionSignal?.aborted)
            cancel();

        try{

            const response=await fetch(base+path,{
                method:verb,
                headers:{
                    ...(body===undefined?{}:{
                        'Content-Type':'application/json'
                    }),
                    ...(token?{
                        Authorization:'Bearer '+token
                    }:{})
                },
                ...(body===undefined?{}:{
                    body:JSON.stringify(body)
                }),
                signal:controller.signal
            });

            if(response.status===429){

                const retry=response.headers.get(
                    'Retry-After'
                );

                let seconds=60;

                if(retry){
                    const numeric=Number(retry);

                    if(Number.isFinite(numeric)){
                        seconds=Math.max(1,numeric);
                    }else{
                        const date=Date.parse(retry);

                        if(Number.isFinite(date))
                            seconds=Math.max(
                                1,
                                Math.ceil(
                                    (date-Date.now())/1000
                                )
                            );
                    }
                }

                const until=Date.now()+seconds*1000;

                if(!sessionSignal?.aborted){

                    const previous=cooldownRef.current;

                    cooldownRef.current={
                        token,
                        until:Math.max(
                            until,
                            previous.token===token
                                ?previous.until:0
                        )
                    };
                }

                throw Error(
                    'Rate limit reached. Retry in '+
                    seconds+' seconds.'
                );
            }

            const raw=await response.text();

            let payload:any;

            try{
                payload=raw?JSON.parse(raw):null;
            }catch{
                if(response.ok)
                    throw Error('Invalid API response.');

                throw Object.assign(
                    Error('Request failed ('+response.status+')'),
                    {status:response.status}
                );
            }

            if(!response.ok){
                throw Object.assign(
                    Error(
                        typeof payload?.message==='string'
                            ?payload.message
                            :'Request failed ('+
                                response.status+')'
                    ),
                    {status:response.status}
                );
            }

            if(signal?.aborted||sessionSignal?.aborted)
                throw Error('Session request cancelled.');

            if(token&&(
                !session?.active||
                sessionRef.current!==session
            )){
                throw Error('Session request cancelled.');
            }

            if(read&&epoch!==readEpoch.current){
                throw Error(
                    'Read superseded by a transaction. Refresh required.'
                );
            }

            return payload;

        }catch(err){

            if(
                signal?.aborted||
                sessionSignal?.aborted
            ){
                throw Error('Session request cancelled.');
            }

            if(controller.signal.aborted){
                throw Error(
                    read
                        ?'Request timed out. Please refresh.'
                        :'Request timed out. Verify the current state before retrying.'
                );
            }

            throw err;

        }finally{

            clearTimeout(timeout);

            signal?.removeEventListener(
                'abort',cancel
            );

            sessionSignal?.removeEventListener(
                'abort',cancel
            );
        }
    };

    const flight=execute();

    if(!read){
        try{
            return await flight;
        }finally{
            // Never reuse reads started before an authenticated
            // mutation settled, even if its outcome was uncertain.
            if(
                token&&session?.active&&
                sessionRef.current===session
            ){
                readEpoch.current++;
                requestPool.current.clear();
            }
        }
    }

    requestPool.current.set(key,flight);

    try{
        return await flight;
    }finally{
        if(requestPool.current.get(key)===flight)
            requestPool.current.delete(key);
    }

},[token]);


const refresh=useCallback(async()=>{
    const session=sessionRef.current;

    if(!token||
        !session||
        !session.active||
        session.token!==token
    )return;

    session.pending=true;

    // Reuse the current refresh instead of starting
    // another overlapping request batch.

    if(session.flight)return session.flight;

    const valid=()=>
        session.active&&
        sessionRef.current===session&&
        !session.controller.signal.aborted;


    const dashboardPaths:Record<string,string[]>={
        Home:[
            '/requests','/listings','/exchanges'
        ],
        Ask:[],
        Community:['/requests'],
        Marketplace:[],
        Availability:[
            '/availability',
            '/availability/mine',
            '/requests'
        ],
        Reservations:['/reservations'],
        Exchanges:['/exchanges'],
        Notifications:[],
        'Demand Radar':['/demand'],
        Profile:[],
        'Admin Disputes':[],
        'Admin Marketplace':[],
        'Admin Data':[],
        'My Communities':[]
    };

    const setters:Record<string,(value:any)=>void>={
        '/me':M,
        '/requests':Q,
        '/listings':L,
        '/exchanges':X,
        '/notifications':N,
        '/demand':D,
        '/availability':AV,
        '/availability/mine':MAV,
        '/reservations':RS
    };

    session.flight=(async()=>{

        while(session.pending&&valid()){

            session.pending=false;

            const currentTab=activeTabRef.current;

            const paths=Array.from(new Set([
                '/me',
                ...(identityRef.current&&identityRef.current.community!=='__onboarding__'
                    ?['/notifications',...(dashboardPaths[currentTab]||[])]
                    :[])
            ]));

            if(
                cooldownRef.current.token===token&&
                cooldownRef.current.until>Date.now()
            ){
                setSyncStatus('Degraded');
                setSyncError(
                    'API rate limit reached. Synchronization will retry automatically.'
                );
                return;
            }

            setSyncStatus('Synchronizing');

            try{
                const batchEpoch=readEpoch.current;

                const results=await Promise.allSettled(
                    paths.map(path=>api(
                        path,
                        undefined,
                        'GET',
                        session.controller.signal
                    ))
                );

                if(!valid())return;

                if(batchEpoch!==readEpoch.current){
                    session.pending=true;
                    continue;
                }

                const failures:string[]=[];

                let successful=0;

                // Identity must be available before applying
                // community-scoped dashboard responses.

                const identityResult=results[0];

                if(
                    identityResult.status==='rejected'&&
                    [401,403].includes(
                        Number(identityResult.reason?.status)
                    )
                ){
                    endAuthSession(
                        'Your session is no longer authorized. Please sign in again.'
                    );
                    return;
                }

                if(
                    identityResult.status!=='fulfilled'||
                    typeof identityResult.value?.id!=='string'||
                    !identityResult.value.id||
                    typeof identityResult.value?.community!=='string'||
                    !identityResult.value.community||
                    typeof identityResult.value?.role!=='string'||
                    !identityResult.value.role
                ){
                    setSyncStatus('Degraded');

                    setSyncError(
                        'Unable to verify your session. '+
                        'Refresh or sign in again if necessary.'
                    );

                    continue;
                }

                const identity=identityResult.value;
                const previous=identityRef.current;

                if(previous&&(
                    previous.id!==identity.id||
                    previous.community!==identity.community||
                    previous.role!==identity.role
                )){
                    endAuthSession(
                        'Your account access has changed. Please sign in again.'
                    );
                    return;
                }

                identityRef.current={
                    id:identity.id,
                    community:identity.community,
                    role:identity.role
                };

                // The first refresh loads identity before reading any workspace data.
                if(!previous&&identity.community!=='__onboarding__')session.pending=true;

                results.forEach((result,index)=>{

                    if(result.status==='fulfilled'){

                        const validPayload=index===0
                            ?Boolean(result.value?.id)
                            :Array.isArray(result.value);

                        if(!validPayload){
                            failures.push(paths[index]);
                            return;
                        }

                        setters[paths[index]](result.value);
                        successful++;

                    }else{
                        failures.push(paths[index]);
                    }
                });

                if(successful>0){
                    setLastSync(Date.now());
                }

                // Refresh specialized marketplace endpoints
                // independently of unrelated dashboard failures.

                if([
                    'Marketplace',
                    'Admin Marketplace',
                    'Admin Disputes'
                ].includes(activeTabRef.current)){
                    MV(v=>v+1);
                }

                if(failures.length){
                    setSyncStatus('Degraded');

                    setSyncError(
                        'Could not refresh: '+
                        failures.join(', ')+
                        '. Last available data is retained.'
                    );

                }else{
                    setSyncStatus('Synchronized');
                    setSyncError('');
                }

            }catch(err){
                if(valid()){
                    setSyncStatus('Degraded');
                    setSyncError(String(err));
                }
            }
        }

    })();

    try{
        await session.flight;

    }finally{
        session.flight=null;
    }

},[api,token]);


useEffect(()=>{
    if(!token)return;

    const session:CigHiveRefreshSession={
        token,
        active:true,
        pending:false,
        flight:null,
        controller:new AbortController()
    };

    sessionRef.current=session;

    setSyncStatus('Connecting');
    setSyncError('');
    setLastSync(null);
    setSocketConnected(false);

    let debounce:ReturnType<typeof setTimeout>|null=null;

    const socket=io(base,{
        auth:{token},
        reconnection:true,
        reconnectionDelay:1000,
        reconnectionDelayMax:5000
    });

    const scheduleRefresh=()=>{
        if(!session.active)return;

        if(debounce!==null)return;

        debounce=setTimeout(()=>{
            debounce=null;

            if(session.active)
                void refresh();

        },750);
    };

    const connected=()=>{
        if(!session.active)return;

        setSocketConnected(true);
        scheduleRefresh();
    };

    const disconnected=()=>{
        if(!session.active)return;

        setSocketConnected(false);
    };

    socket.on('connect',connected);
    socket.on('disconnect',disconnected);
    socket.on('connect_error',disconnected);
    socket.on('refresh',scheduleRefresh);

    const visible=()=>{
        if(document.visibilityState==='visible')
            scheduleRefresh();
    };

    document.addEventListener(
        'visibilitychange',visible
    );

    window.addEventListener(
        'online',scheduleRefresh
    );

    const timer=setInterval(
        scheduleRefresh,30000
    );

    void refresh();

    return()=>{
        session.active=false;
        session.pending=false;
        session.controller.abort();

        if(sessionRef.current===session)
            sessionRef.current=null;

        if(debounce!==null)
            clearTimeout(debounce);

        clearInterval(timer);

        socket.off('connect',connected);
        socket.off('disconnect',disconnected);
        socket.off('connect_error',disconnected);
        socket.off('refresh',scheduleRefresh);

        socket.disconnect();

        document.removeEventListener(
            'visibilitychange',visible
        );

        window.removeEventListener(
            'online',scheduleRefresh
        );
    };

},[token,refresh]);



useEffect(()=>{
    if(!token)return;

    const timer=setTimeout(()=>{
        void refresh();
    },150);

    return ()=>clearTimeout(timer);

},[tab,token,refresh]);


function invalidateSession(){
    const session=sessionRef.current;

    if(session){
        session.active=false;
        session.pending=false;
        session.controller.abort();
        sessionRef.current=null;
    }

    requestPool.current.clear();
    readEpoch.current++;
    identityRef.current=null;

    cooldownRef.current={
        token:'',
        until:0
    };

    setSocketConnected(false);
    setSyncStatus('Disconnected');
    setSyncError('');
    setLastSync(null);
    B(false);
}



function endAuthSession(message:string=''){
    invalidateSession();

    T('');
    M(null);
    R(false);
    S('Home');

    EE('');
    MT('Explore');
    SP('');
    SAD('');
    LK('SALE');

    Q([]);
    L([]);
    X([]);
    N([]);
    D([]);

    J('');
    O([]);
    H([]);

    AV([]);
    MAV([]);
    RS([]);

    P(null);
    A('');

    E(message);
}


async function authenticate(credentials:any){
    B(true);
    E('');

    try{
        const result=await api(
            register?'/register':'/login',
            credentials
        );

        if(
            typeof result?.token!=='string'||
            !result.token
        ){
            throw Error('Invalid authentication response');
        }

        R(false);
        T(result.token);

    }catch(err){
        E(err instanceof Error?err.message:String(err));

    }finally{
        B(false);
    }
}

async function run(f:()=>Promise<any>){
    const session=sessionRef.current;

    const valid=()=>
        Boolean(session?.active)&&
        sessionRef.current===session;

    B(true);
    E('');

    try{
        await f();

        if(valid())
            await refresh();

    }catch(err){
        if(valid())
            E(String(err));

    }finally{
        if(valid())
            B(false);
    }
}

function changeCommunitySession(nextToken:string){
    if(nextToken===token){void refresh();return;}
    endAuthSession();
    S('My Communities');
    T(nextToken);
}

function data(e:React.FormEvent<HTMLFormElement>){e.preventDefault();return Object.fromEntries(new FormData(e.currentTarget)) as any}
if(!token)return <main className="landing">
    <section className="hive-landing-intro">
        <HiveBrand/>
        <div className="hive-landing-copy">
            <h1>Good things<br/>are closer<br/>than you think.</h1>
            <p>Don't search for who has it. Just ask — we'll find who can help.</p>
            <span className="tag">Ask. Match. Exchange.</span>
        </div>
        <HiveMotif/>
    </section>
    <section className="hive-auth-area">
        <form className="panel auth" onSubmit={e=>{const d=data(e);void authenticate(d)}}>
            <h2>{register?'Create your account':'Welcome back'}</h2>
            <p className="ch-muted">{register?'Create or join a private community after signing up.':'Sign in to your CigHive account.'}</p>
            {register&&<label>Name<input name="name" autoComplete="name" placeholder="Your name" required/></label>}
            <label>Email<input name="email" type="email" autoComplete="email" placeholder="you@example.com" required/></label>
            <label>Password<input name="password" type="password" autoComplete={register?'new-password':'current-password'} placeholder="Enter your password" required minLength={10}/></label>
            {register&&<small>Use at least 10 characters.</small>}
            {error&&<p className="error" role="alert">{error}</p>}
            <button type="submit" disabled={busy}>{busy?'Please wait…':register?'Create account':'Sign in'} <HiveIcon name="Arrow"/></button>
            <div className="hive-auth-switch">
                <button type="button" className="hive-text-button" disabled={busy} onClick={()=>{E('');R(!register)}}>{register?'Already a member? Sign in':'New here? Join CigHive'}</button>
            </div>
        </form>
    </section>
</main>;
if(!me||me.community==='__onboarding__')return <main className="ch-community-onboarding">
    <header><HiveBrand/><button className="secondary" onClick={()=>endAuthSession()}>Sign out</button></header>
    {error&&<p className="error" role="alert">{error}</p>}
    {!me?<p role="status">Loading your account...</p>:
        <CommunityWorkspace key={me.id+':'+me.community} api={api} member={me} onSwitch={changeCommunitySession}/>}
</main>;
return <div className="shell">
    <HiveNavigation member={me} tab={tab} unread={notifications.filter(n=>!n.read_at).length}
        onNavigate={t=>{S(t);J('');SAD('')}} onSignOut={()=>endAuthSession()}/>
    <main className="content">
        <HiveHeader member={me} tab={tab} status={syncStatus} socketConnected={socketConnected}/>
        {error&&<p className="error" role="alert">{error}</p>}
        {busy&&<p className="hive-working" role="status">Working…</p>}
{tab==='My Communities'&&<CommunityWorkspace key={me.id+':'+me.community} api={api} member={me} onSwitch={changeCommunitySession}/>}
{tab==='Home'&&<HiveHome member={me} requests={requests} listings={listings} exchanges={exchanges} busy={busy}
    onAsk={()=>S('Ask')} onCommunity={()=>S('Community')}
    onMarketplace={()=>{MT('Explore');S('Marketplace')}}
    onPublish={()=>{LK('SALE');MT('Publish');S('Marketplace')}}
    onAvailability={()=>{LK('AVAILABLE');MT('Publish');S('Marketplace')}}
    onCommunities={()=>S('My Communities')}/>}
{tab==='Ask'&&<section className="panel hive-ask-panel"><h1>Ask CigHive</h1><label>Describe your need<textarea value={description} onChange={e=>{A(e.target.value);P(null)}} placeholder="I need a Type-C charger for two hours" maxLength={500}/></label><button disabled={busy||!description.trim()} onClick={()=>run(async()=>P(await api('/parse',{description})))}>Understand my request</button>{parsed&&<form onSubmit={e=>{const d=data(e);run(async()=>{await api('/requests',{description,item:d.item,intent:d.intent,hours:Number(d.hours),budget:d.budget===''?null:Number(d.budget)});P(null);A('');S('Community')})}}><p>Review interpretation · {parsed.source}</p><label>Item<input name="item" defaultValue={parsed.item} required/></label><label>Intent<select name="intent" defaultValue={parsed.intent}><option>BORROW</option><option>BUY</option></select></label><label>Hours<input name="hours" type="number" min="1" max="720" defaultValue={parsed.hours} required/></label><label>Budget (₹)<input name="budget" type="number" min="0" defaultValue={parsed.budget??''}/></label><button disabled={busy}>Publish request</button></form>}</section>}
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


{(
    tab==='Marketplace'||
    tab==='Admin Marketplace'||
    tab==='Admin Disputes'||
    tab==='Admin Data'
)&&
    <section className="mp-sync-status">

        <div className="mp-sync-main">

            <span className={
                'mp-sync-dot'+
                (socketConnected?' mp-sync-online':'')
            }/>

            <div>
                <strong>
                    {socketConnected
                        ?'Live connection'
                        :'Polling fallback'}
                </strong>

                <small>
                    {syncStatus}
                    {lastSync!==null&&
                        ' · Last refresh: '+
                        new Date(lastSync).toLocaleTimeString()}
                </small>
            </div>

            <button
                className="secondary"
                disabled={syncStatus==='Synchronizing'}
                onClick={()=>void refresh()}
            >
                Refresh data
            </button>

        </div>

        {syncError&&
            <p className="mp-sync-warning" role="status">
                {syncError}
            </p>
        }

    </section>
}

{tab==='Marketplace'&&<>
    <div className="mp-heading">
        <div>
            <h1>Marketplace</h1>
            <p>
                Discover and exchange resources
                within your community.
            </p>
        </div>
    </div>

    <nav
        className="mp-navigation"
        aria-label="Marketplace navigation"
    >
        {[
            'Explore','My Listings','Publish','Negotiations','Purchases & Sales'
        ].map(v=>
            <button
                key={v}
                className={
                    marketplaceTab===v
                        ?'mp-nav-active':'secondary'
                }
                aria-pressed={marketplaceTab===v}
                onClick={()=>MT(v)}
                disabled={busy}
            >
                {v}
            </button>
        )}
    </nav>

    {marketplaceTab==='Explore'&&
        <MarketplaceDiscovery
            api={api}
            version={marketplaceVersion}
            onOfferCreated={()=>{
                MT('Negotiations');
                void refresh();
            }}
        />
    }

    {marketplaceTab==='My Listings'&&
        <MarketplaceMyListings
            api={api}
            version={marketplaceVersion}
            onChanged={refresh}
        />
    }


    {marketplaceTab==='Negotiations'&&me?.id&&
        <MarketplaceNegotiations
            api={api}
            version={marketplaceVersion}
            memberId={me.id}
            onChanged={refresh}
            onOpenPurchase={id=>{
                SP(id);
                MT('Purchases & Sales');
            }}
        />
    }


    {marketplaceTab==='Purchases & Sales'&&me?.id&&
        <MarketplacePurchases
            api={api}
            version={marketplaceVersion}
            memberId={me.id}
            onChanged={refresh}
            selected={selectedPurchase}
            onSelect={SP}
        />
    }

    {marketplaceTab==='Publish'&&
        <form
            className="panel mp-publish"
            onSubmit={e=>{
                const form=e.currentTarget;
                const d=data(e);

                const payload:any={
                    kind:listingKind,
                    item:String(d.item).trim(),
                    description:String(
                        d.description
                    ).trim(),
                    price:Number(d.price),
                    category:d.category,
                    item_condition:listingKind==='SALE'
                        ?d.item_condition:'UNSPECIFIED',
                    negotiable:listingKind!=='AVAILABLE'
                        &&d.negotiable==='on',
                    currency:'INR'
                };

                if(listingKind==='AVAILABLE'){
                    payload.hours=Number(d.hours);

                    if(d.available_from){
                        payload.available_from=
                            new Date(
                                d.available_from
                            ).toISOString();
                    }
                }

                run(async()=>{
                    await api('/listings',payload);

                    form.reset();

                    if(listingKind==='AVAILABLE'){
                        S('Availability');
                    }else{
                        MT('My Listings');
                    }

                    LK('SALE');
                });
            }}
        >
            <h2>Share a resource</h2>

            <label>
                Listing type
                <select
                    name="kind"
                    value={listingKind}
                    disabled={busy}
                    onChange={e=>LK(e.target.value)}
                >
                    <option value="SALE">For sale</option>
                    <option value="WANTED">Wanted</option>
                    <option value="AVAILABLE">
                        Temporary availability
                    </option>
                </select>
            </label>

            <label>
                Item name
                <input
                    name="item"
                    placeholder="e.g. Mechanical keyboard"
                    maxLength={100}
                    required
                    disabled={busy}
                />
            </label>

            <label>
                Description
                <textarea
                    name="description"
                    placeholder="Describe the resource..."
                    maxLength={500}
                    required
                    disabled={busy}
                />
            </label>

            <div className="mp-filter-grid">
                <label>
                    Price / budget (₹)
                    <input
                        name="price"
                        type="number"
                        min="0"
                        max="10000000"
                        step="1"
                        defaultValue="0"
                        required
                        disabled={busy}
                    />
                </label>

                <label>
                    Category
                    <select
                        name="category"
                        defaultValue="OTHER"
                        disabled={busy}
                    >
                        {marketplaceCategories
                            .filter(c=>c!=='ALL')
                            .map(c=>
                                <option key={c} value={c}>
                                    {marketplaceLabel(c)}
                                </option>
                            )
                        }
                    </select>
                </label>

                {listingKind==='SALE'&&
                    <label>
                        Item condition
                        <select
                            name="item_condition"
                            defaultValue="GOOD"
                            disabled={busy}
                        >
                            {marketplaceConditions
                                .filter(c=>c!=='ALL')
                                .map(c=>
                                    <option key={c} value={c}>
                                        {marketplaceLabel(c)}
                                    </option>
                                )
                            }
                        </select>
                    </label>
                }
            </div>

            {listingKind!=='AVAILABLE'&&
                <label className="mp-checkbox">
                    <input
                        name="negotiable"
                        type="checkbox"
                        disabled={busy}
                    />
                    Price is negotiable
                </label>
            }

            {listingKind==='AVAILABLE'&&<>
                <label>
                    Available from
                    <input
                        name="available_from"
                        type="datetime-local"
                        disabled={busy}
                    />
                </label>

                <small>
                    Leave empty to start immediately.
                </small>

                <label>
                    Availability hours
                    <input
                        name="hours"
                        type="number"
                        min="1"
                        max="720"
                        step="1"
                        defaultValue="3"
                        required
                        disabled={busy}
                    />
                </label>
            </>}

            <button disabled={busy}>
                Publish listing
            </button>
        </form>
    }
</>}

{tab==='Availability'&&<>
    <h1>Smart Availability</h1>
    <p>Share resources when you are not using them.</p>

    <button onClick={()=>{
        LK('AVAILABLE');MT('Publish');S('Marketplace')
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

{tab==='Notifications'&&<><h1>Notifications</h1><p>Account notifications across all your communities.</p><button onClick={()=>run(()=>api('/notifications/read',{}))}>Mark all read</button>{notifications.map(n=><article className="panel" key={n.id}>{!n.read_at&&'● '}{n.message}<p><small>{new Date(n.created_at).toLocaleString()}</small></p></article>)}</>}
{tab==='Demand Radar'&&<><h1>Demand Radar</h1><p>Observed requests over the last 30 days. No forecast is available.</p>{demand.map(d=><div className="panel" key={d.item}>{d.item} · {d.demand}<progress value={d.demand} max={Math.max(1,...demand.map(x=>x.demand))}/></div>)}</>}

{tab==='Admin Data'&&me?.role==='ADMIN'&&me?.can_reset_data&&
    <AdminDataManagement
        key={me.id+':'+me.community}
        api={api}
        onReset={()=>{
            Q([]);L([]);X([]);N([]);D([]);
            J('');O([]);H([]);AV([]);MAV([]);RS([]);
            EE('');SP('');SAD('');P(null);A('');
            MV(v=>v+1);
            void refresh();
        }}
    />
}
{tab==='Admin Data'&&(!me?.can_reset_data||me?.role!=='ADMIN')&&
    <section className="panel">
        <h1>Access restricted</h1>
        <p>Administrator access is required.</p>
        <button onClick={()=>S('Home')}>Return home</button>
    </section>
}

{tab==='Admin Marketplace'&&me?.role==='ADMIN'&&
    <MarketplaceAdminOverdue
        key={me.id+':'+me.community}
        member={me}
        api={api}
        version={marketplaceVersion}
        onOpenDispute={id=>{
            SAD(id);
            S('Admin Disputes');
        }}
    />
}

{tab==='Admin Marketplace'&&me?.role!=='ADMIN'&&
    <section className="panel">
        <h1>Access restricted</h1>
        <p>Administrator access is required.</p>
        <button onClick={()=>S('Home')}>
            Return home
        </button>
    </section>
}

{tab==='Admin Disputes'&&me?.role==='ADMIN'&&
    <AdminDisputeDashboard
        key={me.id+':'+me.community+':'+selectedAdminDispute}
        member={me}
        api={api}
        initialDispute={selectedAdminDispute}
        version={String(marketplaceVersion)}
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

{tab==='Profile'&&<section className="panel"><h1>{me?.name}</h1><p>Community: {me?.community_name||me?.community}</p><h2>{me?.reliability?.points??0} reliability points</h2><p>{me?.reliability?.events??0} recorded returns. On-time return +5, late return −2.</p></section>}
</main></div>}
