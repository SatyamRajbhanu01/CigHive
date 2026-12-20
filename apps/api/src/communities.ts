import {createHash,randomBytes,randomUUID} from 'crypto';
import {HttpException} from '@nestjs/common';
import type {Pool,PoolClient} from 'pg';

export const ONBOARDING='__onboarding__';
export type CommunityDB=Pool|PoolClient;
export const communityFail=(message:string,status=400):never=>{throw new HttpException(message,status)};
export const inviteHash=(code:string)=>createHash('sha256').update(code).digest('hex');

export async function membership(c:CommunityDB,id:string,community:string){
    const {rows:[row]}=await c.query(`
        SELECT CASE WHEN m.role='ADMIN' AND u.role<>'ADMIN' THEN 'MEMBER' ELSE m.role END AS role,c.name FROM community_memberships m
        JOIN "User" u ON u.id=m.member_id
        JOIN communities c ON c.id=m.community_id
        WHERE m.member_id=$1 AND m.community_id=$2
    `,[id,community]);
    return row??null;
}

export async function memberships(c:CommunityDB,id:string){
    const {rows}=await c.query(`
        SELECT c.id,c.name,CASE WHEN m.role='ADMIN' AND u.role<>'ADMIN' THEN 'MEMBER' ELSE m.role END AS role,m.joined_at,
            (SELECT count(*)::int FROM community_memberships
             WHERE community_id=c.id) AS member_count
        FROM community_memberships m JOIN communities c ON c.id=m.community_id JOIN "User" u ON u.id=m.member_id
        WHERE m.member_id=$1 ORDER BY lower(c.name),c.id
    `,[id]);
    return rows;
}

export async function createCommunity(c:PoolClient,id:string,name:unknown){
    if(typeof name!=='string'||!name.trim()||name.trim().length>80)
        return communityFail('Community name must be 1–80 characters.');
    // Serialize concurrent creations by an account, including first setup.
    await c.query('SELECT id FROM "User" WHERE id=$1 FOR UPDATE',[id]);
    const {rows:[{n}]}=await c.query("SELECT count(*)::int n FROM community_memberships WHERE member_id=$1 AND role='OWNER'",[id]);
    if(n>=20)return communityFail('Community creation limit reached.',409);
    const community=randomUUID();
    await c.query("INSERT INTO communities(id,organization_id,name) VALUES($1,'local',$2)",[community,name.trim()]);
    await c.query("INSERT INTO community_memberships(community_id,member_id,role) VALUES($1,$2,'OWNER')",[community,id]);
    await c.query('UPDATE "User" SET "communityId"=$1 WHERE id=$2',[community,id]);
    return community;
}

export async function joinCommunity(c:PoolClient,id:string,raw:unknown){
    if(typeof raw!=='string'||!/^CH-[A-F0-9]{24}$/i.test(raw.trim()))
        return communityFail('Invalid or expired community invitation.',404);
    await c.query('SELECT id FROM "User" WHERE id=$1 FOR UPDATE',[id]);
    const {rows:[invite]}=await c.query(`
        SELECT id,community_id FROM community_invites
        WHERE code_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()
        FOR UPDATE
    `,[inviteHash(raw.trim().toUpperCase())]);
    if(!invite)return communityFail('Invalid or expired community invitation.',404);
    const {rows:[{n}]}=await c.query('SELECT count(*)::int n FROM community_memberships WHERE member_id=$1',[id]);
    if(n>=100&&!await membership(c,id,invite.community_id))
        return communityFail('Community membership limit reached.',409);
    const {rows:joined}=await c.query(`
        INSERT INTO community_memberships(community_id,member_id,role)
        VALUES($1,$2,'MEMBER') ON CONFLICT DO NOTHING RETURNING member_id
    `,[invite.community_id,id]);
    if(joined.length)await c.query('UPDATE community_invites SET uses=uses+1 WHERE id=$1',[invite.id]);
    await c.query('UPDATE "User" SET "communityId"=$1 WHERE id=$2',[invite.community_id,id]);
    return invite.community_id as string;
}

async function requireManager(c:CommunityDB,id:string,community:string){
    const m=await membership(c,id,community);
    if(!m||!['OWNER','ADMIN'].includes(m.role))
        return communityFail('Only community owners or administrators manage invitations.',403);
}

export async function listInvites(c:CommunityDB,id:string,community:string){
    await requireManager(c,id,community);
    const {rows}=await c.query(`
        SELECT id,created_at,expires_at,revoked_at,uses
        FROM community_invites WHERE community_id=$1
        ORDER BY created_at DESC LIMIT 100
    `,[community]);
    return rows;
}

export async function createInvite(c:PoolClient,id:string,community:string,days:unknown){
    if(typeof days!=='number'||!Number.isInteger(days)||days<1||days>30)
        return communityFail('Invitation duration must be 1–30 days.');
    await requireManager(c,id,community);
    // Serialize invitation issue for this community.
    await c.query('SELECT id FROM communities WHERE id=$1 FOR UPDATE',[community]);
    const {rows:[{n}]}=await c.query('SELECT count(*)::int n FROM community_invites WHERE community_id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()',[community]);
    if(n>=20)return communityFail('Revoke an active invitation before creating another.',409);
    const code='CH-'+randomBytes(12).toString('hex').toUpperCase();
    const {rows:[result]}=await c.query(`
        INSERT INTO community_invites(id,community_id,created_by,code_hash,expires_at)
        VALUES($1,$2,$3,$4,clock_timestamp()+($5::int * interval '1 day'))
        RETURNING id,created_at,expires_at,uses,revoked_at
    `,[randomUUID(),community,id,inviteHash(code),days]);
    return {...result,code};
}

export async function revokeInvite(c:PoolClient,id:string,community:string,inviteId:string){
    await requireManager(c,id,community);
    const {rows:[result]}=await c.query(`
        UPDATE community_invites SET revoked_at=coalesce(revoked_at,clock_timestamp())
        WHERE id=$1 AND community_id=$2 RETURNING id
    `,[inviteId,community]);
    if(!result)return communityFail('Invitation not found.',404);
    return {ok:true};
}
