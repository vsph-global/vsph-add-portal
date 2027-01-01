import "dotenv/config";
import express from "express";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { connectDatabase } from "./db.js";
import { serverConfig } from "./config.js";
import { allowedApplications, frequentApplications, recordAuthorizedLaunch } from "./access.js";
import { reserve } from "./rate.js";
import { registerManagement } from "./management.js";
import { accountMailer,queueAccountNotices } from "./account-email.js";
import { registerAccountActions,clearAccountLinks } from "./account-actions.js";
import { sessionUser,strongPassword,serializable } from "./management-policy.js";
import { verifyPortalSchema } from "./readiness.js";
import {registerSso,launchContexts,resolveSsoLaunch,validSsoOrgId} from "./sso.js";
import {
  randomToken, validToken, sessionDigest, normalizeEmail, validEmail, verifyPassword, hashPassword,
  cookie, csrfValue, validCsrf, sameToken,
} from "./security.js";

const path = "/portal-api/";
const cookieOptions = config => ({
  path, httpOnly:true, sameSite:"strict", secure:!config.local,
});
const eightHours = 8 * 60 * 60 * 1000;
const twoWeeks = 14 * 24 * 60 * 60 * 1000;
const pendingLifetime = 15 * 60 * 1000;
const error = (res,status,code) => res.status(status).json({code});

export function createApp(db, config = serverConfig(), {emailTransport}={}) {
  const app = express();
  app.disable("x-powered-by");
  if (!config.local&&!config.edge) app.set("trust proxy", config.proxy);
  // Render readiness only; no session, private attributes, or database data.
  if(config.edge)app.get("/healthz",(req,res)=>res.set("Cache-Control","no-store").status(204).end());
  const options = cookieOptions(config);
  const mailer=accountMailer(config,emailTransport);
  function clearCookies(res){res.clearCookie(config.sessionName,options);res.clearCookie(config.csrfName,options);}
  function rawSession(req) {
    const raw = cookie(req, config.sessionName);
    return validToken(raw) ? raw : "";
  }
  async function principal(req,res,repository=db) {
    const raw = rawSession(req);
    if (!raw) return null;
    const record = await repository.session.findUnique({where:{digest:sessionDigest(raw)},include:{user:true}});
    if (record && record.expiresAt > new Date() && record.user.active && record.userVersion === record.user.sessionVersion)
      return record.user;
    await repository.session.deleteMany({where:{digest:sessionDigest(raw)}});
    res.clearCookie(config.sessionName,options);
    return null;
  }
  function snapshot(req,res,user,raw,force=false) {
    let csrf = cookie(req,config.csrfName);
    if (force || !validCsrf(config.secret,csrf,raw)) {
      csrf = csrfValue(config.secret,raw);
      res.cookie(config.csrfName,csrf,options);
    }
    return res.json({
      authenticated: !!user,
      user: user ? sessionUser(user) : null,
      csrf_token: csrf, email_enabled:mailer.enabled
    });
  }
  function csrfRequired(req,res,next) {
    const token = req.get("X-CSRFToken");
    const saved = cookie(req,config.csrfName);
    if (!validCsrf(config.secret,saved,rawSession(req)) || !sameToken(saved,token))
      return error(res,403,"forbidden");
    next();
  }
  app.use((req,res,next) => {
    res.set({"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer","X-Frame-Options":"DENY"});
    res.vary("Cookie");
    if(config.edge){
      const ip=req.get("X-Portal-Client-IP");
      if(req.get("host")!==config.edge.host||!sameToken(config.edge.token,req.get("X-Portal-Edge-Token"))||!isIP(ip||"")) return error(res,403,"forbidden");
      req.portalPeer=ip;
      req.portalHost=config.edge.publicHost;
    }else{
      if (!config.hosts.has(req.get("host")) || (!config.local && !req.secure)) return error(res,403,"forbidden");
      req.portalPeer=req.ip||"unknown";req.portalHost=req.get("host");
    }
    if (!["GET","HEAD","OPTIONS"].includes(req.method) && !config.origins.has(req.get("origin")))
      return error(res,403,"forbidden");
    next();
  });
  if(config.edge?.webDir){
    const webDir=resolve(config.edge.webDir);
    // Other roots stay under the legacy CRM/LMS gateways. Never serve a SPA
    // document for an unknown asset or API address.
    const staticPaths=["assets","branding","licenses"];
    for(const folder of staticPaths)app.use("/portal/"+folder,express.static(resolve(webDir,folder),{index:false,redirect:false,fallthrough:false}));
    app.get("/portal/theme-bootstrap.js",(req,res)=>res.sendFile("theme-bootstrap.js",{root:webDir}));
    const ui=/^\/portal(?:\/(?:dashboard|apps|recent|profile|settings|audit-log|change-password|auth\/(?:forgot-password|invite|reset-password|confirm-email)|admin(?:\/(?:applications|users)(?:\/[a-z0-9-]+)?|\/organizations\/[1-9]\d*|\/access)?))?\/?$/;
    app.get(/^\/$|^\/login\/?$|^\/portal(?:\/.*)?$/,(req,res,next)=>{
      if(req.path!="/"&&!/^\/login\/?$/.test(req.path)&&!ui.test(req.path))return next();
      res.set("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      return res.sendFile("index.html",{root:webDir});
    });
  }
  app.get(path+"session",async(req,res)=>{
    const user = await principal(req,res);
    return snapshot(req,res,user,user ? rawSession(req):"");
  });
  function rateResponse(res,retry) {
    res.set("Retry-After",String(retry));
    return error(res,429,"rate_limited");
  }
  app.post(path+"auth/login",csrfRequired,
    async(req,res,next)=>{
      const retry = await reserve(db,config.secret,"peer",req.portalPeer||"unknown",config.ipLimit);
      if (retry) return rateResponse(res,retry);
      if (!req.is("application/json")) return error(res,415,"invalid_request");
      next();
    },
    express.json({limit:8192,strict:true}),
    async(req,res)=>{
      const value=req.body;
      if (!value || typeof value !== "object" || Array.isArray(value) ||
          Object.keys(value).sort().join(",") !== "email,password,remember_me" ||
          typeof value.email !== "string" || value.email.length > 254 || !value.email.trim() ||
          typeof value.password !== "string" || !value.password || value.password.length > 1024 ||
          typeof value.remember_me !== "boolean") return error(res,400,"invalid_request");
      const email=normalizeEmail(value.email);
      const retry=await reserve(db,config.secret,"email",email,config.identifierLimit);
      if (retry) return rateResponse(res,retry);
      const account=validEmail(email) ? await db.user.findUnique({where:{email}}) : null;
      const matched=await verifyPassword(value.password,account?.passwordHash);
      if (!matched || !account?.active) return error(res,401,"invalid_credentials");

      const raw=randomToken();
      // Do not use a user snapshot after a concurrent password/role change or disable.
      // A temporary-password session is always short-lived and browser-close.
      const signed=await db.$transaction(async tx=>{
        const current=await tx.user.findUnique({where:{id:account.id}});
        if (!current?.active || current.sessionVersion!==account.sessionVersion ||
            current.passwordHash!==account.passwordHash) return null;
        const previous=rawSession(req);
        if (previous) await tx.session.deleteMany({where:{digest:sessionDigest(previous)}});
        const lifetime=current.mustChangePassword?pendingLifetime:(value.remember_me?twoWeeks:eightHours);
        const expiresAt=new Date(Date.now()+lifetime);
        await tx.session.create({data:{digest:sessionDigest(raw),userId:current.id,userVersion:current.sessionVersion,expiresAt}});
        return current;
      },serializable);
      if (!signed) return error(res,401,"invalid_credentials");
      res.cookie(config.sessionName,raw,{...options,...(value.remember_me&&!signed.mustChangePassword?{maxAge:twoWeeks}:{})});
      return snapshot(req,res,signed,raw,true);
    });
  app.post(path+"auth/logout",csrfRequired,async(req,res)=>{
    const raw=rawSession(req);
    if (raw) await db.session.deleteMany({where:{digest:sessionDigest(raw)}});
    res.clearCookie(config.sessionName,options);
    res.clearCookie(config.csrfName,options);
    return res.status(204).end();
  });
  app.post(path+"auth/change-password",csrfRequired,
    (req,res,next)=>req.is("application/json")?next():error(res,415,"invalid_request"),
    express.json({limit:8192,strict:true}),
    async(req,res)=>{
      const value=req.body;
      if(!value||typeof value!=="object"||Array.isArray(value)||
          Object.keys(value).sort().join(",")!=="current_password,new_password"||
          typeof value.current_password!=="string"||!value.current_password||value.current_password.length>1024||
          typeof value.new_password!=="string"||req.originalUrl.includes("?"))
        return error(res,400,"invalid_request");
      const user=await principal(req,res);
      if(!user)return error(res,401,"authentication_required");
      const peerRetry=await reserve(db,config.secret,"change-peer",req.portalPeer||"unknown",config.ipLimit);
      if(peerRetry)return rateResponse(res,peerRetry);
      const actorRetry=await reserve(db,config.secret,"change-account",String(user.id),config.identifierLimit);
      if(actorRetry)return rateResponse(res,actorRetry);
      if(!strongPassword(value.new_password,user.email)||value.new_password===value.current_password)
        return error(res,400,"invalid_request");
      if(!await verifyPassword(value.current_password,user.passwordHash))return error(res,401,"invalid_credentials");
      const passwordHash=await hashPassword(value.new_password);
      const changed=await db.$transaction(async tx=>{
        const current=await principal(req,res,tx);
        if(!current||current.id!==user.id||current.sessionVersion!==user.sessionVersion||
            current.passwordHash!==user.passwordHash)return false;
        await tx.user.update({where:{id:current.id},data:{passwordHash,mustChangePassword:false,sessionVersion:{increment:1},updatedAt:new Date()}});
        await tx.session.deleteMany({where:{userId:current.id}});
        await clearAccountLinks(tx,current.id);
        return {purpose:"password_changed",userId:current.id,recipientEmail:current.email};
      },serializable);
      if(!changed)return error(res,401,"authentication_required");
      res.clearCookie(config.sessionName,options);
      res.clearCookie(config.csrfName,options);
      queueAccountNotices(db,mailer,[changed]);
      return res.status(204).end();
    });
  // Actor-bound dashboard responses and live authorization resolve inside one
  // transaction; pending credentials cannot access apps or record launches.
  const accessError=user=>!user?{status:401,code:"authentication_required"}:
    user.mustChangePassword?{status:403,code:"password_change_required"}:null;
  function sendAccess(res,result) {
    return result.status===200?res.json(result.body):error(res,result.status,result.code);
  }
  function catalog(query) {
    return async(req,res)=>{
      const result=await db.$transaction(async tx=>{
        const user=await principal(req,res,tx);
        return accessError(user)||{status:200,body:{user_id:user.id,apps:await query(tx,user)}};
      },serializable);
      return sendAccess(res,result);
    };
  }
  app.get(path+"apps",catalog(allowedApplications));
  app.get(path+"apps/frequent",catalog(frequentApplications));
  app.get(path+"apps/:key/launch-contexts",async(req,res)=>{
    if(req.originalUrl.includes("?"))return error(res,400,"invalid_request");
    const result=await db.$transaction(async tx=>{
      const user=await principal(req,res,tx);
      return accessError(user)||await launchContexts(tx,user,req.params.key,config);
    },serializable);
    return sendAccess(res,result);
  });
  function launch(doRecord) {
    return async(req,res)=>{
      if(req.originalUrl.includes("?"))return error(res,400,"invalid_request");
      let organizationId;
      const hasBody=req.headers["transfer-encoding"]||
        (req.headers["content-length"]!==undefined&&req.headers["content-length"]!=="0");
      if(hasBody){
        if(!doRecord||!req.is("application/json")||!req.body||Object.keys(req.body).length!==1||
           !Object.hasOwn(req.body,"organization_id")||!validSsoOrgId(req.body.organization_id))
          return error(res,400,"invalid_request");
        organizationId=req.body.organization_id;
      }
      const result=await db.$transaction(async tx=>{
        const user=await principal(req,res,tx);
        const denied=accessError(user);
        if(denied)return denied;
        const resolved=await resolveSsoLaunch(tx,user,req.params.key,config,organizationId);
        if(resolved.status!==200)return resolved;
        if(doRecord&&!await recordAuthorizedLaunch(tx,user,req.params.key))return {status:404,code:"not_found"};
        return resolved;
      },serializable);
      return sendAccess(res,result);
    };
  }
  app.get(path+"apps/:key/launch",launch(false));
  app.post(path+"apps/:key/launch",csrfRequired,express.json({limit:1024,strict:true}),launch(true));
  registerSso(app,db,{principal,rawSession,config});
  registerAccountActions(app,db,config,principal,csrfRequired,clearCookies,mailer);
  registerManagement(app,db,principal,csrfRequired,mailer,config);
  app.all([path+"session",path+"apps",path+"apps/frequent"],(req,res)=>res.set("Allow","GET").status(405).json({code:"method_not_allowed"}));
  app.all(path+"apps/:key/launch-contexts",(req,res)=>res.set("Allow","GET").status(405).json({code:"method_not_allowed"}));
  app.all(path+"apps/:key/launch",(req,res)=>res.set("Allow","GET, POST").status(405).json({code:"method_not_allowed"}));
  app.all([path+"auth/login",path+"auth/logout",path+"auth/change-password"],(req,res)=>res.set("Allow","POST").status(405).json({code:"method_not_allowed"}));
  app.use((req,res)=>error(res,404,"not_found"));
  // Never log raw payloads, framework error objects, cookies, or DB URLs.
  app.use((err,req,res,next)=>{
    if (res.headersSent) return next(err);
    if(err.status===404)return error(res,404,"not_found");
    if (err.type==="charset.unsupported" || err.type==="encoding.unsupported") return error(res,415,"invalid_request");
    if (err.type==="entity.too.large") return error(res,413,"invalid_request");
    if (err.type==="entity.parse.failed" || err.status===400) return error(res,400,"invalid_request");
    return error(res,503,"unavailable");
  });
  return app;
}

async function start() {
  const config=serverConfig();
  const db=connectDatabase();
  try {
    await verifyPortalSchema(db);
    const server=createApp(db,config).listen(config.port,config.bindHost,
      ()=>console.log(`Portal API listening on port ${config.port}.`));
    server.on("error",async()=>{console.error("Portal listener unavailable."); await db.$disconnect(); process.exit(1);});
    for(const signal of ["SIGTERM","SIGINT"])
      process.once(signal,()=>server.close(async()=>{await db.$disconnect();process.exit(0);}));
  } catch {
    await db.$disconnect();
    throw new Error("Portal database not ready. Verify isolated DB and migrations.");
  }
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  start().catch(()=>{console.error("Portal start failed. Check private configuration and migrated database.");process.exitCode=1;});
