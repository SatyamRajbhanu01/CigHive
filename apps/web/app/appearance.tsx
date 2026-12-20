'use client';

import {useState} from 'react';

const symbols:Record<string,string>={
    Home:'⌂','My Communities':'◉',Ask:'✦',Community:'◉',
    Marketplace:'▦',Availability:'◷',Reservations:'▤',
    Exchanges:'⇄',Notifications:'♧','Demand Radar':'⌁',
    Profile:'◎','Admin Disputes':'⚑','Admin Marketplace':'▦',
    'Admin Data':'▥','Sign out':'⇥',Arrow:'→',Add:'+',
    Menu:'☰',Close:'×',Switch:'⌄'
};

export function HiveIcon({name,className=''}:{name:string;className?:string}){
    return <span className={'hive-icon '+className} aria-hidden="true">{symbols[name]||'◇'}</span>;
}

export function HiveBrand(){
    return <div className="brand"><span className="hive-logo" aria-hidden="true"/><span>CigHive</span></div>;
}

export function HiveMotif(){
    return <div className="hive-motif" aria-hidden="true">
        {['Ask','Community','Marketplace','Exchanges','Availability','My Communities'].map((name,i)=>
            <span key={name} className={'hive-cell hive-cell-'+i}><HiveIcon name={name}/></span>
        )}
    </div>;
}

export function HiveNavigation({
    member,tab,unread,onNavigate,onSignOut
}:{
    member:any;tab:string;unread:number;onNavigate:(tab:string)=>void;onSignOut:()=>void
}){
    const [open,setOpen]=useState(false);
    const navigate=(next:string)=>{setOpen(false);onNavigate(next)};
    const admin=member?.role==='ADMIN';
    const groups=[
        {label:'Workspace',tabs:['Home','Ask','Community','Marketplace','Availability','Reservations','Exchanges','Notifications','Demand Radar']},
        {label:'Account',tabs:['My Communities','Profile']},
        ...(admin?[{label:'Administration',tabs:['Admin Disputes','Admin Marketplace',...(member?.can_reset_data?['Admin Data']:[])]}]:[])
    ];
    const name=String(member?.community_name||member?.community||'Your community');
    return <aside className={'hive-sidebar'+(open?' hive-sidebar-open':'')}>
        <div className="hive-sidebar-top">
            <HiveBrand/>
            <button type="button" className="hive-menu-toggle secondary"
                aria-label={open?'Close navigation':'Open navigation'} aria-controls="hive-sidebar-content"
                aria-expanded={open} onClick={()=>setOpen(v=>!v)}>
                <HiveIcon name={open?'Close':'Menu'}/><span>{open?'Close':'Menu'}</span>
            </button>
        </div>
        <div id="hive-sidebar-content" className="hive-sidebar-content">
            <button type="button" className="hive-workspace-switch" aria-label="Switch community"
                onClick={()=>navigate('My Communities')}>
                <span className="hive-workspace-avatar" aria-hidden="true">{name.slice(0,1).toUpperCase()}</span>
                <span className="hive-workspace-label"><strong>{name}</strong><small>Switch community</small></span>
                <HiveIcon name="Switch"/>
            </button>
            <nav className="hive-nav" aria-label="Main navigation">
                {groups.map(group=><div className="hive-nav-group" key={group.label}>
                    <div className="hive-nav-label">{group.label}</div>
                    {group.tabs.map(name=><button type="button" key={name}
                        className={tab===name?'active':'nav'}
                        aria-current={tab===name?'page':undefined}
                        onClick={()=>navigate(name)}>
                        <HiveIcon name={name}/>
                        <span>{name}{name==='Notifications'&&<span className="hive-nav-count"> ({unread})</span>}</span>
                    </button>)}
                </div>)}
            </nav>
            <div className="hive-sidebar-footer">
                <button type="button" className="nav" onClick={()=>{setOpen(false);onSignOut()}}>
                    <HiveIcon name="Sign out"/>Sign out
                </button>
            </div>
        </div>
    </aside>;
}

export function HiveHeader({member,tab,status,socketConnected}:{
    member:any;tab:string;status:string;socketConnected:boolean
}){
    const name=String(member?.name||'');
    const initials=name.trim().split(/\s+/).slice(0,2).map(part=>part.slice(0,1).toUpperCase()).join('')||'?';
    return <header className="hive-topbar">
        <div className="hive-breadcrumb">
            <span>{member?.community_name||member?.community||'Your community'}</span>
            <span aria-hidden="true"> / </span>
            <strong>{tab}</strong>
        </div>
        <div className="hive-header-account">
            {!['Marketplace','Admin Marketplace','Admin Disputes','Admin Data'].includes(tab)&&
                <span className={'hive-connection'+(status==='Synchronized'?' hive-connected':'')}
                    title={socketConnected?'Live connection':'Polling fallback'}>
                    <span aria-hidden="true"/>{status}
                </span>
            }
            <span className="hive-avatar" aria-hidden="true">{initials}</span>
            <span className="hive-account-name">{name||'Loading…'}</span>
        </div>
    </header>;
}

export function HiveHome({
    member,requests,listings,exchanges,busy,onAsk,onCommunity,onMarketplace,onPublish,onAvailability,onCommunities
}:{
    member:any;requests:any[];listings:any[];exchanges:any[];busy:boolean;
    onAsk:()=>void;onCommunity:()=>void;onMarketplace:()=>void;onPublish:()=>void;
    onAvailability:()=>void;onCommunities:()=>void
}){
    const openRequests=requests.filter(r=>r.status==='OPEN');
    const first=String(member?.name||'').trim().split(/\s+/)[0];
    const metrics=[
        {value:openRequests.length,label:'Open community requests',icon:'Ask'},
        {value:listings.length,label:'Available listings',icon:'Marketplace'},
        {value:exchanges.length,label:'Your exchanges',icon:'Exchanges'}
    ];
    const shortcuts=[
        {title:'Explore marketplace',description:'Discover items for sale',icon:'Marketplace',action:onMarketplace},
        {title:'Share availability',description:'Lend a resource temporarily',icon:'Availability',action:onAvailability},
        {title:'Manage communities',description:'Switch or invite members',icon:'My Communities',action:onCommunities}
    ];
    return <div className="hive-home">
        <div className="hive-welcome">
            <div><h1>{first?'Welcome, '+first+'.':'Welcome to CigHive.'}</h1>
                <p>Here’s what’s happening in your community.</p></div>
            <button type="button" disabled={busy} onClick={onPublish}><HiveIcon name="Add"/>Publish listing</button>
        </div>
        <section className="hero hive-home-hero">
            <div className="hive-hero-copy">
                <span className="hive-hero-tag">Ask. Match. Exchange.</span>
                <h2>What do you need today?</h2>
                <p>From a charger to a textbook, your community might already have it.</p>
                <button type="button" onClick={onAsk}>Ask CigHive <HiveIcon name="Arrow"/></button>
            </div>
            <HiveMotif/>
        </section>
        <section className="hive-metrics" aria-label="Community activity">
            {metrics.map(metric=><div className="panel hive-metric" key={metric.label}>
                <div><strong>{metric.value.toLocaleString('en-IN')}</strong><span>{metric.label}</span></div>
                <span className="hive-metric-icon"><HiveIcon name={metric.icon}/></span>
            </div>)}
        </section>
        <div className="hive-home-grid">
            <section className="panel hive-recent-requests">
                <div className="hive-card-heading"><h2>Recent community requests</h2>
                    <button type="button" className="hive-text-button" onClick={onCommunity}>View all <HiveIcon name="Arrow"/></button>
                </div>
                {openRequests.length===0?<div className="hive-empty">
                    <span className="hive-empty-icon"><HiveIcon name="Ask"/></span>
                    <h3>No open requests yet</h3><p>Start by asking for something you need.</p>
                    <button type="button" className="secondary" onClick={onAsk}>Create a request</button>
                </div>:openRequests.slice(0,3).map(r=><div className="hive-request-row" key={r.id}>
                    <span className="hive-item-icon"><HiveIcon name="Ask"/></span>
                    <div><strong>{r.item}</strong><small>{r.owner_name||'Community member'}{r.intent==='BORROW'
                        ?' · '+r.hours+' hours':r.budget!=null?' · ₹'+Number(r.budget).toLocaleString('en-IN'):''}</small></div>
                    <span className="pill">{r.intent==='BORROW'?'Borrow':'Buy'}</span>
                </div>)}
            </section>
            <section className="panel hive-shortcuts">
                <div className="hive-card-heading"><h2>Quick actions</h2></div>
                {shortcuts.map(action=><button type="button" className="hive-shortcut" key={action.title} onClick={action.action}>
                    <span className="hive-item-icon"><HiveIcon name={action.icon}/></span>
                    <span className="hive-shortcut-label"><strong>{action.title}</strong><small>{action.description}</small></span>
                    <HiveIcon name="Arrow"/>
                </button>)}
            </section>
        </div>
    </div>;
}

export function MarketplaceCategoryIcon({category}:{category:string}){
    const names:Record<string,string>={
        ELECTRONICS:'⌘',BOOKS_STUDY:'▤',FURNITURE:'▥',CLOTHING:'◇',
        SPORTS:'◉',STATIONERY:'✎',KITCHEN:'⌂',TOOLS:'⚒',
        PERSONAL_CARE:'✦',ACCESSORIES:'◈',OTHER:'▦'
    };
    return <span className="hive-category-icon" aria-hidden="true">{names[category]||'▦'}</span>;
}
