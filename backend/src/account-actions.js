import express from "express";
import { hashPassword, keyed, normalizeEmail, randomToken, validToken, verifyPassword } from "./security.js";
import { reserve } from "./rate.js";
import { serializable, sessionUser, plainText, strongPassword } from "./management-policy.js";
import { validMailbox,queueAccountNotices } from "./account-email.js";

const ttl=Object.freeze({invite:24*60*60*1000,reset:30*60*1000,email_change:30*60*1000});
const digestFor=(secret,purpose,token)=>keyed(secret,`portal-account-action:${purpose}`,token);
const sendError=(res,status,code)=>res.status(status).json({code});
const sameUser=(a,b)=>a&&b&&a.id===b.id&&a.sessionVersion===b.sessionVersion&&a.passwordHash===b.passwordHash&&a.email===b.email;
const validCurrent=value=>typeof value==="string"&&value.length>0&&value.length<=1024;
const validAddress=value=>typeof value==="string"&&value.length<=254&&!/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)&&validMailbox(normalizeEmail(value));
const strict=(body,fields)=>body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).sort().join(",")===fields;

// One outstanding link per purpose per account. The HMAC digest, recipient,
// original account identity/version and real expiry are stored; raw token only
// exists transiently to construct the intended email after commit.
export async function issueAccountLink(tx,secret,user,purpose,recipientEmail=user.email) {
  if(!Object.hasOwn(ttl,purpose)||!user.active||!validMailbox(recipientEmail)||
      (purpose==="invite"&&!user.mustChangePassword))throw new Error("Ineligible account link.");
  const token=randomToken(),now=new Date();
  const data={digest:digestFor(secret,purpose,token),userId:user.id,purpose,userVersion:user.sessionVersion,
    currentEmail:user.email,recipientEmail,createdAt:now,expiresAt:new Date(now.getTime()+ttl[purpose])};
  await tx.accountActionToken.upsert({where:{userId_purpose:{userId:user.id,purpose}},create:data,update:data});
  return {purpose,token,recipientEmail};
}
export async function clearAccountLinks(tx,userId) {
  await tx.accountActionToken.deleteMany({where:{userId}});
}
const eligible=(row,purpose)=>row&&row.purpose===purpose&&row.expiresAt>new Date()&&row.user.active&&
  row.user.sessionVersion===row.userVersion&&row.user.email===row.currentEmail&&
  (purpose==="invite"?row.user.mustChangePassword:true)&&
  (purpose==="email_change"?row.recipientEmail!==row.currentEmail:row.recipientEmail===row.currentEmail);

export function registerAccountActions(app,db,config,principal,csrfRequired,clearCookies,mailer) {
  const base="/portal-api",json=express.json({limit:8192,strict:true});
  const jsonType=(req,res,next)=>req.is("application/json")?next():sendError(res,415,"invalid_request");
  const middleware=[csrfRequired,jsonType,json];
  const rate=async(req,res,kind,subject,limit)=>{
    const retry=await reserve(db,config.secret,`account-${kind}`,subject,limit);
    if(!retry)return false;
    res.set("Retry-After",String(retry));sendError(res,429,"rate_limited");return true;
  };
  const peer= (req,res,kind,limit=30)=>rate(req,res,`${kind}-peer`,req.portalPeer||"unknown",limit);
  const requireProfile=async(req,res)=>{
    const user=await principal(req,res);
    if(!user){sendError(res,401,"authentication_required");return null;}
    if(user.mustChangePassword){sendError(res,403,"password_change_required");return null;}
    return user;
  };
  function queryless(req,res,next) { if(req.originalUrl.includes("?"))return sendError(res,400,"invalid_request");next(); }
  const post=(route,handler)=>app.post(base+route,queryless,...middleware,handler);
  const patch=(route,handler)=>app.patch(base+route,queryless,...middleware,handler);

  // Change only the authenticated portal user's display name. Existing grants,
  // sessions and credential version stay unchanged; no product side effect.
  patch("/profile",async(req,res)=>{
    if(!strict(req.body,"display_name"))return sendError(res,400,"invalid_request");
    const name=plainText(req.body.display_name,100);
    if(name===null)return sendError(res,400,"invalid_request");
    const actor=await requireProfile(req,res);if(!actor)return;
    const changed=await db.$transaction(async tx=>{
      const current=await principal(req,res,tx);
      if(!sameUser(current,actor)||current.mustChangePassword)return null;
      return current.displayName===name?current:tx.user.update({where:{id:current.id},data:{displayName:name,updatedAt:new Date()}});
    },serializable);
    if(!changed)return sendError(res,401,"authentication_required");
    return res.json({user_id:changed.id,user:sessionUser(changed)});
  });

  // Public reset request: do not return account existence or provider outcome.
  // DB lookup, token issuance and delivery happen after the identical 202,
  // avoiding a provider/known-account timing distinction. A crashed process may
  // lose a best-effort send; the user can request another link. No plaintext
  // durable outbox or debug logging. Rate limit before scheduling either path.
  post("/auth/password-reset-request",async(req,res)=>{
    if(!strict(req.body,"email")||!validAddress(req.body.email))return sendError(res,400,"invalid_request");
    if(!mailer.enabled)return sendError(res,503,"email_unavailable");
    const address=normalizeEmail(req.body.email);
    if(await peer(req,res,"reset-request")||await rate(req,res,"reset-request-email",address,5))return;
    res.status(202).json({status:"accepted"});
    setImmediate(()=>void (async()=>{
      try{
        const delivery=await db.$transaction(async tx=>{
          const user=await tx.user.findUnique({where:{email:address}});
          if(!user?.active)return null;
          return issueAccountLink(tx,config.secret,user,"reset");
        },serializable);
        if(delivery)await mailer.deliver(delivery);
      }catch{/* Generic request acceptance does not assert delivery. */}
    })());
  });

  post("/profile/email-change-request",async(req,res)=>{
    const value=req.body;
    if(!strict(value,"current_password,new_email")||!validAddress(value.new_email)||!validCurrent(value.current_password))return sendError(res,400,"invalid_request");
    const actor=await requireProfile(req,res);if(!actor)return;
    if(!mailer.enabled)return sendError(res,503,"email_unavailable");
    const address=normalizeEmail(value.new_email);
    if(address===actor.email)return sendError(res,400,"invalid_request");
    if(await peer(req,res,"email-change")||await rate(req,res,"email-change-actor",String(actor.id),5)||await rate(req,res,"email-change-target",address,5))return;
    if(!await verifyPassword(value.current_password,actor.passwordHash))return sendError(res,401,"invalid_credentials");
    const result=await db.$transaction(async tx=>{
      const current=await principal(req,res,tx);
      if(!sameUser(current,actor)||current.mustChangePassword)return {code:"authentication_required"};
      if(await tx.user.findUnique({where:{email:address},select:{id:true}}))return {code:"conflict"};
      return {delivery:await issueAccountLink(tx,config.secret,current,"email_change",address)};
    },serializable);
    if(result.code)return sendError(res,result.code==="conflict"?409:401,result.code);
    const outcome=await mailer.deliver(result.delivery);
    return outcome==="accepted"?res.status(202).json({status:"accepted"}):sendError(res,503,"email_unavailable");
  });

  // A link can only authorize its purpose, account, original address and
  // credential version. A signed-in different actor cannot redeem it. Rate
  // limit before lookup/crypto; hash/verify outside the transaction, then
  // recheck and atomically consume in the serializable write. All sessions and
  // remaining account links are invalidated only on an actual successful change.
  function redeem(purpose) {return async(req,res)=>{
    const value=req.body,changingEmail=purpose==="email_change";
    if(!strict(value,changingEmail?"current_password,token":"new_password,token")||
        (changingEmail?!validCurrent(value.current_password):typeof value.new_password!=="string"||value.new_password.length>1024))return sendError(res,400,"invalid_request");
    if(!validToken(value.token))return sendError(res,400,"invalid_link");
    if(await peer(req,res,"redeem")||await rate(req,res,"redeem-token",value.token,10))return;
    const digest=digestFor(config.secret,purpose,value.token);
    const row=await db.accountActionToken.findUnique({where:{digest},include:{user:true}});
    if(!eligible(row,purpose))return sendError(res,400,"invalid_link");
    const signed=await principal(req,res);
    if(signed&&signed.id!==row.userId)return sendError(res,400,"invalid_link");
    let passwordHash;
    if(changingEmail){
      if(row.user.mustChangePassword||!await verifyPassword(value.current_password,row.user.passwordHash))return sendError(res,401,"invalid_credentials");
    }else{
      if(!strongPassword(value.new_password,row.user.email)||await verifyPassword(value.new_password,row.user.passwordHash))return sendError(res,400,"invalid_request");
      passwordHash=await hashPassword(value.new_password);
    }
    let result;
    try{
      result=await db.$transaction(async tx=>{
        const current=await tx.accountActionToken.findUnique({where:{digest},include:{user:true}});
        if(!eligible(current,purpose)||!sameUser(current.user,row.user))return "invalid_link";
        const currentSigned=await principal(req,res,tx);
        if(currentSigned&&currentSigned.id!==current.userId)return "invalid_link";
        if(changingEmail&&(current.user.mustChangePassword||await tx.user.findUnique({where:{email:current.recipientEmail},select:{id:true}})))return "conflict";
        const consumed=await tx.accountActionToken.deleteMany({where:{digest,purpose,userId:current.userId,userVersion:current.userVersion,expiresAt:{gt:new Date()}}});
        if(consumed.count!==1)return "invalid_link";
        await tx.user.update({where:{id:current.userId},data:{
          ...(changingEmail?{email:current.recipientEmail}:{passwordHash,mustChangePassword:false}),
          sessionVersion:{increment:1},updatedAt:new Date()
        }});
        await tx.session.deleteMany({where:{userId:current.userId}});
        await clearAccountLinks(tx,current.userId);
        // The prior address receives the email-change alert. Do not expose the
        // replacement mailbox; password reset notices stay with the current actor.
        const notice=changingEmail?{purpose:"email_changed",recipientEmail:current.currentEmail}:
          purpose==="reset"?{purpose:"password_reset",userId:current.userId,recipientEmail:current.currentEmail}:null;
        return {changed:true,notice};
      },serializable);
    }catch(error){
      if(error?.code==="P2002")return sendError(res,409,"conflict");
      if(error?.code==="P2034")return sendError(res,409,"conflict");
      throw error;
    }
    if(!result.changed)return sendError(res,result==="conflict"?409:400,result);
    clearCookies(res);
    if(result.notice)queueAccountNotices(db,mailer,[result.notice]);
    return res.status(204).end();
  };}
  post("/auth/password-reset",redeem("reset"));
  post("/auth/invitation-accept",redeem("invite"));
  post("/auth/email-change-confirm",redeem("email_change"));
  app.all([base+"/auth/password-reset-request",base+"/auth/password-reset",base+"/auth/invitation-accept",base+"/auth/email-change-confirm",base+"/profile/email-change-request"],(req,res)=>res.set("Allow","POST").status(405).json({code:"method_not_allowed"}));
  app.all(base+"/profile",(req,res)=>res.set("Allow","PATCH").status(405).json({code:"method_not_allowed"}));
}
