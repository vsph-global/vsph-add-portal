import {issueUndo,resolveUndo} from "./status-undo.js";
import express from "express";
import {randomBytes} from "node:crypto";
import {issueAccountLink} from "./account-actions.js";
import {validMailbox,queueAccountNotices} from "./account-email.js";
import {reserve} from "./rate.js";
import {normalizeEmail,validEmail,hashPassword} from "./security.js";
import {isBuiltin,validKey,validNewAppKey,validCustomLaunchPath,launchPathFor} from "./registry.js";
import {roles,plainText,strongPassword,serializable,wouldLockout,usableSuperadmin,managementUser,managementDates,creationTimes,hasChanges} from "./management-policy.js";
import {actorSnapshot,auditEvent,auditChanges,appendAudit,auditQuery,auditPage,failedTarget,
  userTarget,orgTarget,appTarget,memberTarget,orgAppTarget,directTarget,scopedTarget} from "./audit.js";
import {revokeSsoBindings} from "./sso.js";

class RequestError extends Error {
  constructor(status,code){super(code);this.status=status;this.code=code;}
}
const fail=(status,code)=>{throw new RequestError(status,code);};
const invalid=()=>fail(400,"invalid_request");
const missing=()=>fail(404,"not_found");
const conflict=()=>fail(409,"conflict");
const done=(body,status=200,events=[])=>({status,body,events});
const empty=(events=[],notices=[])=>({...done(null,204,events),notices});
const noticeFor=(user,purpose,details)=>({purpose,userId:user.id,recipientEmail:user.email,...details});
const timestamps={createdAt:true,updatedAt:true};
const userSelect={id:true,email:true,displayName:true,role:true,active:true,mustChangePassword:true,sessionVersion:true,...timestamps};
const appSelect={key:true,name:true,description:true,launchPath:true,enabled:true,...timestamps};
const orgSelect={id:true,key:true,name:true,enabled:true,brandMark:true,...timestamps};
const managementApp=app=>({key:app.key,name:app.name,description:app.description,
  launch_path:launchPathFor(app),enabled:app.enabled,builtin:isBuiltin(app.key),...managementDates(app)});
const managementOrg=org=>({id:org.id,key:org.key,name:org.name,enabled:org.enabled,brand_mark:org.brandMark==="vsph"?"vsph":null,...managementDates(org)});
const membershipDto=({organizationId,userId})=>({organization_id:organizationId,user_id:userId});
const orgAppDto=({organizationId,appKey})=>({organization_id:organizationId,app_key:appKey});
const grantDto=({organizationId,userId,appKey})=>({organization_id:organizationId??null,user_id:userId,app_key:appKey});

function fields(body,required,optional=[]){
  if(!body||typeof body!=="object"||Array.isArray(body))invalid();
  const keys=Object.keys(body);
  if(!keys.length||!required.every(k=>Object.hasOwn(body,k))||
     keys.some(k=>!required.includes(k)&&!optional.includes(k)))invalid();
  return body;
}
function text(value,max,required=true){
  const safe=plainText(value,max,{required});
  if(safe===null)invalid();
  return safe;
}
function bool(value){if(typeof value!=="boolean")invalid();return value;}
function key(value){if(!validKey(value))invalid();return value;}
function id(value){
  if(typeof value!=="string"||!/^[1-9][0-9]{0,9}$/.test(value)||Number(value)>2147483647)invalid();
  return Number(value);
}
function email(value){
  if(typeof value!=="string"||value.length>254||/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))invalid();
  const normalized=normalizeEmail(value);
  if(!validEmail(normalized))invalid();
  return normalized;
}
function role(value){if(!roles.has(value))invalid();return value;}
function bodyless(req){
  if(req.headers["transfer-encoding"]||(req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0"))invalid();
}
function temporaryPassword(address){
  // Random generated credential shown once, never persisted in plaintext.
  for(let i=0;i<64;i++){
    const value=randomBytes(24).toString("base64url");
    if(strongPassword(value,address))return value;
  }
  throw new Error("Could not generate credential");
}
async function getUser(tx,userId){
  const u=await tx.user.findUnique({where:{id:userId},select:userSelect});
  if(!u)missing();
  return u;
}
async function getOrg(tx,organizationId){
  const o=await tx.organization.findUnique({where:{id:organizationId},select:orgSelect});
  if(!o)missing();
  return o;
}
async function getApp(tx,appKey){
  const a=await tx.application.findUnique({where:{key:appKey},select:appSelect});
  if(!a)missing();
  return a;
}
function activeUser(u){if(!u.active)conflict();}
function enabledOrg(o){if(!o.enabled)conflict();}
function usableApp(a){if(!a.enabled||!launchPathFor(a))conflict();}

async function registry(tx,actor){
  const users=await tx.user.findMany({select:userSelect,orderBy:{id:"asc"}});
  const organizations=await tx.organization.findMany({select:orgSelect,orderBy:{key:"asc"}});
  const apps=await tx.application.findMany({select:appSelect,orderBy:{key:"asc"}});
  const memberships=await tx.organizationMembership.findMany({select:{organizationId:true,userId:true},
    orderBy:[{organizationId:"asc"},{userId:"asc"}]});
  const organizationApps=await tx.organizationApplication.findMany({select:{organizationId:true,appKey:true},
    orderBy:[{organizationId:"asc"},{appKey:"asc"}]});
  const direct=await tx.grant.findMany({select:{userId:true,appKey:true},
    orderBy:[{userId:"asc"},{appKey:"asc"}]});
  const scoped=await tx.organizationGrant.findMany({select:{organizationId:true,userId:true,appKey:true},
    orderBy:[{organizationId:"asc"},{userId:"asc"},{appKey:"asc"}]});
  return done({user_id:actor.id,users:users.map(managementUser),organizations:organizations.map(managementOrg),apps:apps.map(managementApp),
    memberships:memberships.map(membershipDto),organization_apps:organizationApps.map(orgAppDto),
    grants:[...direct,...scoped].map(grantDto)});
}
async function createUser(tx,actor,req,mailer,config){
  const b=fields(req.body,["email","display_name"],["role","send_invitation"]);
  const address=email(b.email),displayName=text(b.display_name,100),newRole=Object.hasOwn(b,"role")?role(b.role):"user";
  const invite=Object.hasOwn(b,"send_invitation")?bool(b.send_invitation):false;
  if(invite&&!validMailbox(address))invalid();
  if(invite&&!mailer.enabled)fail(503,"email_unavailable");
  if(await tx.user.findUnique({where:{email:address},select:{id:true}}))conflict();
  const temporary_password=temporaryPassword(address);
  const u=await tx.user.create({data:{email:address,displayName,role:newRole,
    passwordHash:await hashPassword(temporary_password),mustChangePassword:true,...creationTimes()},select:userSelect});
  const result=done({user:managementUser(u),...(invite?{user_id:actor.id}:{temporary_password})},201,[auditEvent("user.created",userTarget(u),[{field:"role",to:u.role},{field:"active",to:u.active}])]);
  if(invite)result.delivery=await issueAccountLink(tx,config.secret,u,"invite");
  return result;
}
async function resendInvitation(tx,actor,req,mailer,config){
  // Explicit empty JSON body; never accept a caller-provided destination.
  if(!req.body||typeof req.body!=="object"||Array.isArray(req.body)||Object.keys(req.body).length)invalid();
  if(!mailer.enabled)fail(503,"email_unavailable");
  const user=await getUser(tx,id(req.params.id));
  if(!user.active||!user.mustChangePassword)conflict();
  if(!validMailbox(user.email))invalid();
  return {...done({user_id:actor.id}),delivery:await issueAccountLink(tx,config.secret,user,"invite")};
}
async function updateUser(tx,actor,req){
  const b=fields(req.body,[],["display_name","role","active"]);
  const u=await getUser(tx,id(req.params.id));
  const patch={};
  if(Object.hasOwn(b,"display_name"))patch.displayName=b.display_name===null?null:text(b.display_name,100);
  if(Object.hasOwn(b,"role"))patch.role=role(b.role);
  if(Object.hasOwn(b,"active"))patch.active=bool(b.active);
  if(!hasChanges(u,patch))return done({user:managementUser(u)});
  if(await wouldLockout(tx,u,patch))fail(409,"last_superadmin");
  const changes=auditChanges(u,patch);
  const authChanged=(Object.hasOwn(patch,"role")&&patch.role!==u.role)||
    (Object.hasOwn(patch,"active")&&patch.active!==u.active);
  if(authChanged){
    patch.sessionVersion={increment:1};
    await tx.session.deleteMany({where:{userId:u.id}});
  }
  const updated=await tx.user.update({where:{id:u.id},data:{...patch,updatedAt:new Date()},select:userSelect});
  return done({user:managementUser(updated)},200,[auditEvent("user.updated",userTarget(updated),changes)]);
}
async function createOrg(tx,actor,req){
  const b=fields(req.body,["key","name"]);
  const orgKey=key(b.key);
  if(await tx.organization.findUnique({where:{key:orgKey},select:{id:true}}))conflict();
  const o=await tx.organization.create({data:{key:orgKey,name:text(b.name,80),...creationTimes()},select:orgSelect});
  return done({organization:managementOrg(o)},201,[auditEvent("organization.created",orgTarget(o),[{field:"enabled",to:o.enabled}])]);
}
async function updateOrg(tx,actor,req){
  const b=fields(req.body,[],["name","enabled"]);
  const o=await getOrg(tx,id(req.params.id));
  const patch={};
  if(Object.hasOwn(b,"name"))patch.name=text(b.name,80);
  if(Object.hasOwn(b,"enabled"))patch.enabled=bool(b.enabled);
  if(!hasChanges(o,patch))return done({organization:managementOrg(o)});
  const updated=await tx.organization.update({where:{id:o.id},data:{...patch,updatedAt:new Date()},select:orgSelect});
  if(o.enabled&&!updated.enabled)await revokeSsoBindings(tx,{organizationId:o.id});
  return done({organization:managementOrg(updated)},200,[auditEvent("organization.updated",orgTarget(updated),auditChanges(o,patch))]);
}
async function createApp(tx,actor,req){
  const b=fields(req.body,["key","name","description","launch_path"]);
  if(!validNewAppKey(b.key)||!validCustomLaunchPath(b.key,b.launch_path))invalid();
  if(await tx.application.findUnique({where:{key:b.key},select:{key:true}}))conflict();
  const a=await tx.application.create({data:{key:b.key,name:text(b.name,80),description:text(b.description,240,false),
    launchPath:b.launch_path,enabled:false,...creationTimes()},select:appSelect});
  return done({app:managementApp(a)},201,[auditEvent("application.created",appTarget(a),[{field:"enabled",to:a.enabled}])]);
}
async function updateApp(tx,actor,req){
  const b=fields(req.body,[],["name","description","launch_path","enabled"]);
  const a=await getApp(tx,key(req.params.appKey));
  const patch={};
  // Built-in portal labels are editable; their code-owned product paths are not.
  if(isBuiltin(a.key)&&Object.hasOwn(b,"launch_path"))invalid();
  if(Object.hasOwn(b,"name"))patch.name=text(b.name,80);
  if(Object.hasOwn(b,"description"))patch.description=text(b.description,240,false);
  if(Object.hasOwn(b,"launch_path")){
    if(!validCustomLaunchPath(a.key,b.launch_path))invalid();
    patch.launchPath=b.launch_path;
  }
  if(Object.hasOwn(b,"enabled"))patch.enabled=bool(b.enabled);
  const combined={...a,...patch};
  if(combined.enabled&&!launchPathFor(combined))invalid();
  if(!hasChanges(a,patch))return done({app:managementApp(a)});
  const updated=await tx.application.update({where:{key:a.key},data:{...patch,updatedAt:new Date()},select:appSelect});
  if(a.enabled&&!updated.enabled)await revokeSsoBindings(tx,{appKey:a.key});
  return done({app:managementApp(updated)},200,[auditEvent("application.updated",appTarget(updated),auditChanges(a,patch))]);
}
async function membership(tx,actor,req,add){
  const organizationId=id(req.params.orgId),userId=id(req.params.userId);
  const o=await getOrg(tx,organizationId),u=await getUser(tx,userId);
  const pair={organizationId,userId};
  const t=memberTarget(o,u);
  if(add){
    enabledOrg(o);activeUser(u);
    if(await tx.organizationMembership.findUnique({where:{organizationId_userId:pair}}))return empty();
    await tx.organizationMembership.create({data:pair});
    return empty([auditEvent("membership.added",t)],[noticeFor(u,"membership_added",{organizationName:o.name})]);
  }
  // Membership deletion implicitly revokes only its scoped grants. Capture the
  // actual dependent keys before the FK cascade, in this same transaction.
  const scoped=await tx.organizationGrant.findMany({where:pair,select:{appKey:true},orderBy:{appKey:"asc"}});
  const deleted=await tx.organizationMembership.deleteMany({where:pair});
  if(!deleted.count)return empty();
  await revokeSsoBindings(tx,{organizationId,userId});
  return empty([auditEvent("membership.removed",t),
    ...scoped.map(g=>auditEvent("scoped_grant.removed",scopedTarget(o,u,{key:g.appKey}),[{field:"cascade_membership"}]))],
    [noticeFor(u,"membership_removed",{organizationName:o.name})]);
}
async function organizationApp(tx,actor,req,add){
  const organizationId=id(req.params.orgId),appKey=key(req.params.appKey);
  const o=await getOrg(tx,organizationId),a=await getApp(tx,appKey);
  const pair={organizationId,appKey};
  const t=orgAppTarget(o,a);
  if(add){
    enabledOrg(o);if(!launchPathFor(a))conflict();
    if(await tx.organizationApplication.findUnique({where:{organizationId_appKey:pair}}))return empty();
    await tx.organizationApplication.create({data:pair});
    return empty([auditEvent("organization_application.added",t)]);
  }
  const scoped=await tx.organizationGrant.findMany({where:pair,select:{membership:{select:{user:{select:{id:true,email:true}}}}},
    orderBy:{userId:"asc"}});
  const deleted=await tx.organizationApplication.deleteMany({where:pair});
  if(!deleted.count)return empty();
  await revokeSsoBindings(tx,{organizationId,appKey});
  return empty([auditEvent("organization_application.removed",t),
    ...scoped.map(g=>auditEvent("scoped_grant.removed",scopedTarget(o,g.membership.user,a),[{field:"cascade_availability"}]))],
    scoped.map(g=>noticeFor(g.membership.user,"grant_removed",{appName:a.name,organizationName:o.name})));
}
async function directGrant(tx,actor,req,add){
  const userId=id(req.params.userId),appKey=key(req.params.appKey);
  const u=await getUser(tx,userId),a=await getApp(tx,appKey);
  const pair={userId,appKey};
  const t=directTarget(u,a);
  if(add){
    activeUser(u);usableApp(a);
    if(await tx.grant.findUnique({where:{userId_appKey:pair}}))return empty();
    await tx.grant.create({data:pair});
    return empty([auditEvent("direct_grant.added",t)],[noticeFor(u,"grant_added",{appName:a.name})]);
  }
  const deleted=(await tx.grant.deleteMany({where:pair})).count;
  if(deleted)await revokeSsoBindings(tx,{userId,appKey});
  return empty(deleted?[auditEvent("direct_grant.removed",t)]:[],deleted?[noticeFor(u,"grant_removed",{appName:a.name})]:[]);
}
async function organizationGrant(tx,actor,req,add){
  const organizationId=id(req.params.orgId),userId=id(req.params.userId),appKey=key(req.params.appKey);
  const o=await getOrg(tx,organizationId),u=await getUser(tx,userId),a=await getApp(tx,appKey);
  const triple={organizationId,userId,appKey};
  const t=scopedTarget(o,u,a);
  if(add){
    enabledOrg(o);activeUser(u);usableApp(a);
    if(!await tx.organizationMembership.findUnique({where:{organizationId_userId:{organizationId,userId}}})||
       !await tx.organizationApplication.findUnique({where:{organizationId_appKey:{organizationId,appKey}}}))conflict();
    if(await tx.organizationGrant.findUnique({where:{organizationId_userId_appKey:triple}}))return empty();
    await tx.organizationGrant.create({data:triple});
    return empty([auditEvent("scoped_grant.added",t)],[noticeFor(u,"grant_added",{appName:a.name,organizationName:o.name})]);
  }
  const deleted=(await tx.organizationGrant.deleteMany({where:triple})).count;
  if(deleted)await revokeSsoBindings(tx,{organizationId,userId,appKey});
  return empty(deleted?[auditEvent("scoped_grant.removed",t)]:[],deleted?[noticeFor(u,"grant_removed",{appName:a.name,organizationName:o.name})]:[]);
}

// Bulk status is a single authorized unit of work, never a browser-side
// sequence of individually committed edits. Re-read every explicitly selected
// record and validate the entire selection before the first business write.
function bulkSelection(body,field,isValid) {
  const values=body[field];
  if(!Array.isArray(values)||values.length<1||values.length>100||
     !values.every(isValid)||new Set(values).size!==values.length)invalid();
  return values;
}
const validId=value=>Number.isSafeInteger(value)&&value>0&&value<=2147483647;
const bulkResult=(actor,rows,changed,events)=>done({user_id:actor.id,selected_count:rows.length,
  changed_count:changed.length,unchanged_count:rows.length-changed.length},200,events);
async function bulkStatus(tx,actor,req,type){
  if(type==="users"){
    const b=fields(req.body,["ids","active"]);
    const ids=bulkSelection(b,"ids",validId),active=bool(b.active);
    const rows=await tx.user.findMany({where:{id:{in:ids}},select:userSelect,orderBy:{id:"asc"}});
    if(rows.length!==ids.length)missing();
    if(!active&&ids.includes(actor.id))fail(409,"self_disable");
    const changed=rows.filter(u=>u.active!==active);
    if(!active&&changed.some(usableSuperadmin)&&!await tx.user.count({where:{
      role:"superadmin",active:true,mustChangePassword:false,id:{notIn:ids}
    }}))fail(409,"last_superadmin");
    if(changed.length){
      const selection=changed.map(u=>u.id);
      const result=await tx.user.updateMany({where:{id:{in:selection},active:!active},
        data:{active,sessionVersion:{increment:1},updatedAt:new Date()}});
      if(result.count!==changed.length)conflict();
      await tx.session.deleteMany({where:{userId:{in:selection}}});
    }
    return bulkResult(actor,rows,changed,changed.map(u=>auditEvent("user.updated",userTarget(u),
      auditChanges(u,{active}))));
  }
  if(type==="organizations"){
    const b=fields(req.body,["ids","enabled"]);
    const ids=bulkSelection(b,"ids",validId),enabled=bool(b.enabled);
    const rows=await tx.organization.findMany({where:{id:{in:ids}},select:orgSelect,orderBy:{id:"asc"}});
    if(rows.length!==ids.length)missing();
    const changed=rows.filter(o=>o.enabled!==enabled);
    if(changed.length){
      const result=await tx.organization.updateMany({where:{id:{in:changed.map(o=>o.id)},enabled:!enabled},
        data:{enabled,updatedAt:new Date()}});
      if(result.count!==changed.length)conflict();
      if(!enabled)await revokeSsoBindings(tx,{organizationIds:changed.map(o=>o.id)});
    }
    return bulkResult(actor,rows,changed,changed.map(o=>auditEvent("organization.updated",orgTarget(o),
      auditChanges(o,{enabled}))));
  }
  if(type!=="apps")invalid();
  const b=fields(req.body,["keys","enabled"]);
  const keys=bulkSelection(b,"keys",validKey),enabled=bool(b.enabled);
  const rows=await tx.application.findMany({where:{key:{in:keys}},select:appSelect,orderBy:{key:"asc"}});
  const selectedKeys=new Set(keys);
  if(rows.length!==keys.length||rows.some(a=>!selectedKeys.has(a.key)))missing();
  // Match single-record launch-path validation even for an already-enabled
  // invalid legacy registry record. A corrupt selection fails as a whole.
  if(enabled&&rows.some(a=>!launchPathFor(a)))invalid();
  const changed=rows.filter(a=>a.enabled!==enabled);
  if(changed.length){
    const result=await tx.application.updateMany({where:{key:{in:changed.map(a=>a.key)},enabled:!enabled},
      data:{enabled,updatedAt:new Date()}});
    if(result.count!==changed.length)conflict();
    if(!enabled)for(const app of changed)await revokeSsoBindings(tx,{appKey:app.key});
  }
  return bulkResult(actor,rows,changed,changed.map(a=>auditEvent("application.updated",appTarget(a),
    auditChanges(a,{enabled}))));
}

async function readAudit(tx,actor,req){
  bodyless(req);
  const query=auditQuery(req.originalUrl);
  if(!query)invalid();
  const page=await auditPage(tx,actor,query);
  if(!page)invalid();
  return done(page);
}

export function registerManagement(app,db,principal,csrfRequired,mailer={enabled:false},config) {
  const base="/portal-api/manage";
  const withActor=(handler,{body=false,mutation=false,query=false,audit=null}={})=>async(req,res)=>{
    let verified=null,result;
    try{
      result=await db.$transaction(async tx=>{
        const actor=await principal(req,res,tx);
        if(!actor)fail(401,"authentication_required");
        if(actor.mustChangePassword)fail(403,"password_change_required");
        if(actor.role!=="superadmin")fail(403,"forbidden");
        if(audit)verified=actorSnapshot(actor);
        if(!query&&req.originalUrl.includes("?"))invalid();
        if(mutation&&!body)bodyless(req);
        const result=await handler(tx,actor,req);
        if(audit&&result.events.length){
          const batch=await appendAudit(tx,verified,audit.operation,{kind:"http",code:result.status},result.events);
          if(audit.undoType&&req.get("Prefer")==="return=status-undo"){
            const undo=await issueUndo(tx,config.secret,[actor.id,req.get("X-CSRFToken")],audit.undoType,batch,result.events);
            if(undo)result.body={...result.body,user_id:actor.id,undo};
          }
        }
        return result;
      },serializable);
    }catch(e){
      const status=e instanceof RequestError?e.status:["P2002","P2003"].includes(e?.code)?409:503;
      const code=e instanceof RequestError?e.code:status===409?"conflict":"unavailable";
      // A verified management action's failure can be logged only after its
      // business transaction has rolled back. Never log raw input/errors.
      // Reverify the same current actor; audit outage must not mask the denial.
      if(verified&&audit&&[400,404,409,503].includes(status)){
        try{
          await db.$transaction(async tx=>{
            const current=await principal(req,res,tx);
            if(!current||current.id!==verified.id||current.role!=="superadmin"||current.mustChangePassword)return;
            await appendAudit(tx,verified,audit.operation,{kind:"http",code:status},
              [auditEvent(audit.action,failedTarget(audit.action.split(".")[0]))],"failure",code);
          },{...serializable,maxWait:1000,timeout:3000});
        }catch{/* Preserve the actual denial; never claim an event was saved. */}
      }
      return res.status(status).json({code});
    }
    // A post-commit response/delivery error must never create a contradictory
    // failed-mutation record: the transaction's business action already won.
    if(result.delivery){
      const invitation_status=await mailer.deliver(result.delivery);
      return res.status(result.status).json({...result.body,invitation_status});
    }
    queueAccountNotices(db,mailer,result.notices);
    return result.status===204?res.status(204).end():res.status(result.status).json(result.body);
  };
  const jsonType=(req,res,next)=>req.is("application/json")?next():res.status(415).json({code:"invalid_request"});
  const json=express.json({limit:8192,strict:true});
  const operation=(method,route,action)=>({action,operation:method.toUpperCase()+" "+base+route});
  const invitationRate=(force=false)=>async(req,res,next)=>{
    if((!force&&req.body?.send_invitation!==true)||!mailer.enabled)return next();
    const actor=await principal(req,res);
    if(!actor||actor.mustChangePassword||actor.role!=="superadmin")return next();
    const subjects=[["invite-peer",req.portalPeer||"unknown",30],["invite-actor",String(actor.id),15]];
    if(force)subjects.push(["invite-target",String(req.params.id),5]);
    for(const [kind,subject,limit] of subjects){
      const retry=await reserve(db,config.secret,kind,subject,limit);
      if(retry)return res.set("Retry-After",String(retry)).status(429).json({code:"rate_limited"});
    }
    return next();
  };
  const write=(method,route,handler,action,...before)=>app[method](base+route,csrfRequired,jsonType,json,...before,
    withActor(handler,{body:true,mutation:true,audit:operation(method,route,action)}));
  const link=(route,handler,type)=>{
    for(const method of ["put","delete"])app[method](base+route,csrfRequired,
      withActor((tx,actor,req)=>handler(tx,actor,req,method==="put"),{mutation:true,
        audit:operation(method,route,type+(method==="put"?".added":".removed"))}));
  };
  const statusWrite=(route,type,handler,action)=>app.patch(base+route,csrfRequired,jsonType,json,
    withActor(handler,{body:true,mutation:true,audit:{...operation("patch",route,action),undoType:type}}));
  for(const [type,action] of [["users","user.updated"],["organizations","organization.updated"],["apps","application.updated"]]){
    write("post","/undo-status/"+type,async(tx,actor,req)=>{
      const {token}=fields(req.body,["token"]);
      const inverse=await resolveUndo(tx,config.secret,[actor.id,req.get("X-CSRFToken")],actor.id,type,token);
      if(!inverse)conflict();
      const result=await bulkStatus(tx,actor,{body:inverse},type);
      if(result.body.unchanged_count!==0)conflict();
      return result;
    },action);
  }
  app.get(base,withActor(registry));
  app.get(base+"/audit",withActor(readAudit,{query:true}));
  statusWrite("/bulk-status/users","users",(tx,actor,req)=>bulkStatus(tx,actor,req,"users"),"user.updated");
  statusWrite("/bulk-status/organizations","organizations",(tx,actor,req)=>bulkStatus(tx,actor,req,"organizations"),"organization.updated");
  statusWrite("/bulk-status/apps","apps",(tx,actor,req)=>bulkStatus(tx,actor,req,"apps"),"application.updated");
  write("post","/users",(tx,actor,req)=>createUser(tx,actor,req,mailer,config),"user.created",invitationRate());
  // Token issuance is not a user field/grant mutation. It is not falsely
  // represented as a successful user.updated audit event.
  app.post(base+"/users/:id/invitation",csrfRequired,jsonType,json,invitationRate(true),
    withActor((tx,actor,req)=>resendInvitation(tx,actor,req,mailer,config),{body:true,mutation:true}));
  statusWrite("/users/:id","users",updateUser,"user.updated");
  write("post","/organizations",createOrg,"organization.created");statusWrite("/organizations/:id","organizations",updateOrg,"organization.updated");
  write("post","/apps",createApp,"application.created");statusWrite("/apps/:appKey","apps",updateApp,"application.updated");
  link("/organizations/:orgId/members/:userId",membership,"membership");
  link("/organizations/:orgId/apps/:appKey",organizationApp,"organization_application");
  link("/users/:userId/grants/:appKey",directGrant,"direct_grant");
  link("/organizations/:orgId/members/:userId/apps/:appKey",organizationGrant,"scoped_grant");
}
