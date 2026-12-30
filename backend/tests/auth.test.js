import assert from "node:assert/strict";
import { before, after, beforeEach, test } from "node:test";
import { randomBytes } from "node:crypto";
import { request as nativeRequest } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { connectDatabase } from "../src/db.js";
import { createApp } from "../src/server.js";
import { databaseConfig, serverConfig } from "../src/config.js";
import { hashPassword, verifyPassword, sessionDigest } from "../src/security.js";
import { reserve } from "../src/rate.js";

const secret=randomBytes(48).toString("hex");
const password=randomBytes(24).toString("hex");
const baseEnv={...process.env,PORTAL_MODE:"local",PORTAL_SECRET_KEY:secret};
const origin="http://127.0.0.1:5173";
const prefix="/portal-api/";
const login=prefix+"auth/login", logout=prefix+"auth/logout", state=prefix+"session", apps=prefix+"apps";
const launch=key=>prefix+"apps/"+key+"/launch";

test("configuration denies non-portal or insecure remote database and missing prod secrets",()=>{
  for(const u of ["mysql://u:p@remote/vsph_portal_test","mysql://u:p@localhost/crm","mysql://u:p@localhost/vsph_portal_test?sslaccept=accept_invalid_certs"])
    assert.throws(()=>databaseConfig({PORTAL_MODE:"local",PORTAL_DATABASE_URL:u}));
  assert.throws(()=>databaseConfig({PORTAL_DATABASE_URL:"mysql://u:p@remote/vsph_portal_test"}));
  assert.throws(()=>serverConfig({PORTAL_MODE:"production"}));
  assert.throws(()=>serverConfig({PORTAL_MODE:"production",PORTAL_SECRET_KEY:secret,PORTAL_PUBLIC_ORIGIN:"http://portal.example.invalid"}));
  const prod=serverConfig({PORTAL_MODE:"production",PORTAL_SECRET_KEY:secret,PORTAL_PUBLIC_ORIGIN:"https://portal.example.invalid",PORTAL_TRUST_PROXY_IP:"127.0.0.1"});
  assert.equal(prod.local,false);
  assert.equal(prod.sessionName,"__Secure-vsph-portal-session");
});

test("native hashes use different salted values, validate and reject wrong passwords",async()=>{
  const a=await hashPassword(password),b=await hashPassword(password);
  assert.notEqual(a,b); assert.ok(!a.includes(password));
  assert.ok(await verifyPassword(password,a)); assert.equal(await verifyPassword("wrong",a),false);
  assert.equal(await verifyPassword(password,null),false);
});

// Deliberately fixed throwaway naming guard. No production database can be reset by the tests.
const testUrl=process.env.PORTAL_TEST_DATABASE_URL;
if(!testUrl) throw new Error("Set PORTAL_TEST_DATABASE_URL to an explicitly disposable loopback vsph_portal_test_* DB; migrate first.");
const isolated=databaseConfig({...baseEnv,PORTAL_DATABASE_URL:testUrl});
if(!/^vsph_portal_test_[a-z0-9_]+$/.test(isolated.options.database)) throw new Error("Test DB must have prefix vsph_portal_test_.");
const db=connectDatabase({...baseEnv,PORTAL_DATABASE_URL:testUrl});
let server, address, config, users;
class Browser {
  cookies=new Map();
  csrf=null;
  async request(path,{method="GET",body,csrf=this.csrf,sourceOrigin=origin,headers={}}={}){
    const sent={Cookie:[...this.cookies].map(([k,v])=>k+"="+v).join("; "),...headers};
    if(method!=="GET"){
      if(sourceOrigin!==null) sent.Origin=sourceOrigin;
      if(csrf!==null) sent["X-CSRFToken"]=csrf;
    }
    if(body!==undefined){sent["Content-Type"]="application/json";}
    const response=await fetch(address+path,{method,headers:sent,body:body===undefined?undefined:typeof body==="string"?body:JSON.stringify(body)});
    const setCookie=response.headers.getSetCookie();
    for(const header of setCookie){
      const [pair]=header.split(";");
      const index=pair.indexOf("=");
      if(!pair.slice(index+1))this.cookies.delete(pair.slice(0,index));
      else this.cookies.set(pair.slice(0,index),pair.slice(index+1));
    }
    const data=response.status===204?null:await response.json();
    if(data?.csrf_token)this.csrf=data.csrf_token;
    return {status:response.status,data,headers:response.headers,setCookie};
  }
  async signIn(role="user",remember=false,extra={}){
    if(this.csrf===null)await this.request(state);
    return this.request(login,{method:"POST",body:{email:users[role]?.email||role,password,remember_me:remember,...extra}});
  }
  async list(){return (await this.request(apps)).data.apps.map(app=>app.key);}
}
before(async()=>{
  config={...serverConfig(baseEnv),ipLimit:60,identifierLimit:10};
  server=createApp(db,config).listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  const port=server.address().port;
  address=`http://127.0.0.1:${port}`; config.hosts.add(`127.0.0.1:${port}`);
  assert.equal(await db.application.count({where:{key:{in:["crm","lms"]}}}),2);
});
beforeEach(async()=>{
  await db.$transaction([db.session.deleteMany(),db.grant.deleteMany(),db.user.deleteMany(),db.loginWindow.deleteMany()]);
  await db.application.deleteMany({where:{key:{notIn:["crm","lms"]}}});
  await db.application.updateMany({data:{enabled:true}});
  const hash=await hashPassword(password);
  users={};
  for(const role of ["user","admin","superadmin","zero","inactive"]){
    users[role]=await db.user.create({data:{email:`${role}@example.invalid`,role:["zero","inactive"].includes(role)?"user":role,passwordHash:hash,active:role!=="inactive"}});
  }
});
after(async()=>{
  if(server) await new Promise(resolve=>server.close(resolve));
  await db.$disconnect();
});

test("anonymous session envelope and protected routes",async()=>{
  const b=new Browser(),s=await b.request(state);
  assert.equal(s.data.authenticated,false);
  assert.equal(s.data.user,null); assert.ok(s.data.csrf_token);
  assert.ok(!b.cookies.has(config.sessionName));
  for(const p of [apps,launch("crm")]){
    const r=await b.request(p);
    assert.equal(r.status,401); assert.equal(r.data.code,"authentication_required");
    assert.ok(r.headers.get("Cache-Control").includes("no-store"));
  }
});

test("same login and live role grant matrix including revocations and zero",async()=>{
  const b=new Browser(); assert.equal((await b.signIn()).status,200);
  for(const grants of [[],["lms"],["crm","lms"],["crm"],[]]){
    await db.grant.deleteMany({where:{userId:users.user.id}});
    for(const appKey of grants) await db.grant.create({data:{appKey,userId:users.user.id}});
    assert.deepEqual(await b.list(),grants);
    for(const key of ["crm","lms"]){
      const r=await b.request(launch(key));
      assert.equal(r.status,grants.includes(key)?200:404);
      if(r.status===200) assert.deepEqual(r.data,{url:key==="crm"?"/crm/v2/login":"/lms/login"});
    }
  }
  assert.equal((await b.signIn("admin")).status,200); assert.deepEqual(await b.list(),[]);
  await db.grant.create({data:{userId:users.admin.id,appKey:"crm"}});
  assert.deepEqual(await b.list(),["crm"]);
  assert.equal((await b.signIn("superadmin")).status,200);assert.deepEqual(await b.list(),["crm","lms"]);
  await db.application.update({where:{key:"lms"},data:{enabled:false}});
  await db.application.create({data:{key:"future",name:"Unregistered"}});
  assert.deepEqual(await b.list(),["crm"]);
  for(const key of ["lms","unknown","future"])assert.equal((await b.request(launch(key))).status,404);
  assert.equal((await b.request(launch("crm")+"?next=/elsewhere")).status,400);
  await db.user.update({where:{id:users.superadmin.id},data:{role:"user"}});
  assert.deepEqual(await b.list(),[]);assert.equal((await b.request(launch("crm"))).status,404);
});

test("invalid, inactive and unknown credentials identical",async()=>{
  const b=new Browser();
  for(const [role,opts] of [["user",{password:"wrong"}],["inactive",{}],["absent@example.invalid",{}]]){
    const r=await b.signIn(role,false,opts);
    assert.equal(r.status,401); assert.deepEqual(r.data,{code:"invalid_credentials"});
    assert.ok(!b.cookies.has(config.sessionName));
  }
});

test("login canonicalizes email; no session/password in response; rotation and remember me expiry",async()=>{
  const b=new Browser();await b.request(state);
  const oldCsrf=b.csrf;
  const r=await b.signIn("user",false,{email:" USER@EXAMPLE.INVALID "});
  assert.equal(r.status,200);assert.equal(r.data.user.email,users.user.email);
  const first=b.cookies.get(config.sessionName);
  const cookie=r.setCookie.find(v=>v.startsWith(config.sessionName+"="));
  assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);assert.match(cookie,/Path=\/portal-api\//);assert.doesNotMatch(cookie,/Domain|Max-Age/);
  assert.ok(!JSON.stringify(r.data).includes(password));assert.ok(!JSON.stringify(r.data).includes(first));
  assert.equal((await b.request(logout,{method:"POST",csrf:oldCsrf})).status,403);
  const old=await db.session.findUniqueOrThrow({where:{digest:sessionDigest(first)}});
  assert.ok(old.expiresAt-Date.now()>28790000 && old.expiresAt-Date.now()<=28800000);
  const remembered=await b.signIn("user",true);
  assert.equal(remembered.status,200);assert.notEqual(first,b.cookies.get(config.sessionName));
  assert.ok(remembered.setCookie.some(s=>/Max-Age=1209600/.test(s)));
  const token=b.cookies.get(config.sessionName);
  assert.equal(await db.session.findUnique({where:{digest:sessionDigest(first)}}),null);
  const expires=(await db.session.findUniqueOrThrow({where:{digest:sessionDigest(token)}})).expiresAt;
  assert.ok(expires-Date.now()>1209500000 && expires-Date.now()<=1209600000);
  assert.equal((await b.request(logout,{method:"POST"})).status,204);
  const replay=new Browser();replay.cookies.set(config.sessionName,token);
  assert.equal((await replay.request(apps)).status,401);
});

test("expired, inactive and revoked sessions fail on every protected request",async()=>{
  for(const change of ["expire","disable","revoke","password"]){
    const b=new Browser();
    await db.user.update({where:{id:users.user.id},data:{active:true,passwordHash:await hashPassword(password)}});
    assert.equal((await b.signIn()).status,200);
    if(change==="expire")await db.session.updateMany({data:{expiresAt:new Date(0)}});
    else if(change==="disable")await db.user.update({where:{id:users.user.id},data:{active:false}});
    else await db.user.update({where:{id:users.user.id},data:{sessionVersion:{increment:1},...(change==="password"?{passwordHash:await hashPassword(randomBytes(24).toString("hex"))}:{})}});
    assert.equal((await b.request(launch("lms"))).status,401);
    assert.equal((await b.request(state)).data.authenticated,false);
  }
});

test("exact origin and CSRF required; strict body contract",async()=>{
  const b=new Browser();await b.request(state);
  const body={email:users.user.email,password,remember_me:false};
  for(const opts of [{sourceOrigin:null},{sourceOrigin:"https://sibling.example.invalid"},{csrf:null},{csrf:"not-valid"},{csrf:"é".repeat(128)}])
    assert.equal((await b.request(login,{method:"POST",body,...opts})).status,403);
  for(const value of [{...body,role:"superadmin"},{...body,remember_me:"true"},{...body,password:""},{...body,password:"x".repeat(9000)}])
    assert.ok([400,413].includes((await b.request(login,{method:"POST",body:value})).status));
  assert.equal((await b.signIn()).status,200);
  assert.equal((await b.request(logout,{method:"POST",sourceOrigin:null})).status,403);
  assert.equal((await b.request(state)).data.authenticated,true);
});

test("peer and identifier limits are atomically bounded for concurrent workers",async()=>{
  const t=Date.now();
  const results=await Promise.all(Array.from({length:12},()=>reserve(db,secret,"test","fixture",3,t)));
  assert.equal(results.filter(v=>v===0).length,3);
  assert.equal(await reserve(db,secret,"test","fixture",3,t+300000),0);
  const b=new Browser();config.identifierLimit=2;
  try{
    assert.equal((await b.signIn("user",false,{password:"wrong"})).status,401);
    assert.equal((await b.signIn("user",false,{password:"wrong",email:" USER@EXAMPLE.INVALID "})).status,401);
    const denied=await b.signIn(); assert.equal(denied.status,429);assert.ok(Number(denied.headers.get("Retry-After"))>0);
    assert.equal((await b.signIn("admin")).status,200);
    assert.ok((await db.loginWindow.findMany()).every(w=>w.digest.length===64));
  }finally{config.identifierLimit=10;}
});

test("peer limit applies across identifiers and does not trust client-supplied forwarded address",async()=>{
  const b=new Browser();config.ipLimit=2;
  try{
    assert.equal((await b.signIn("user")).status,200);
    assert.equal((await b.signIn("admin")).status,200);
    const attempt=await b.request(login,{method:"POST",body:{email:users.superadmin.email,password,remember_me:false},headers:{"X-Forwarded-For":"192.0.2.10"}});
    assert.equal(attempt.status,429);
  }finally{config.ipLimit=60;}
});

test("production proxy enforces HTTPS, host and secure strict cookies",async()=>{
  const prod=serverConfig({PORTAL_MODE:"production",PORTAL_SECRET_KEY:secret,PORTAL_PUBLIC_ORIGIN:"https://portal.example.invalid",PORTAL_TRUST_PROXY_IP:"127.0.0.1"});
  const secureApp=createApp(db,prod).listen(0,"127.0.0.1");
  await new Promise(resolve=>secureApp.once("listening",resolve));
  const url="http://127.0.0.1:"+secureApp.address().port;
  const proxyHeaders={Host:"portal.example.invalid","X-Forwarded-Proto":"https"};
  try{
    assert.equal((await fetch(url+state,{headers:{Host:"portal.example.invalid"}})).status,403);
    // The native HTTP client retains an explicit Host; fetch normalizes it.
    function throughProxy(path,headers,body) {
      return new Promise((resolve,reject)=>{
        const req=nativeRequest(url+path,{method:body?"POST":"GET",headers},res=>{
          let text="";res.on("data",chunk=>text+=chunk);res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,data:JSON.parse(text)}));
        });
        req.on("error",reject);req.end(body);
      });
    }
    const check=await throughProxy(state,proxyHeaders);
    assert.equal(check.status,200);
    const csrf=check.data.csrf_token;
    const saved=check.headers["set-cookie"].find(h=>h.startsWith(prod.csrfName+"="));
    assert.match(saved,/Secure/);
    const body=JSON.stringify({email:users.user.email,password,remember_me:false});
    const signed=await throughProxy(login,{...proxyHeaders,Origin:"https://portal.example.invalid","Content-Type":"application/json","Content-Length":Buffer.byteLength(body),"X-CSRFToken":csrf,Cookie:saved.split(";")[0]},body);
    assert.equal(signed.status,200);
    const result=signed.headers["set-cookie"].find(h=>h.startsWith(prod.sessionName+"="));
    assert.match(result,/Secure/);assert.match(result,/HttpOnly/);assert.match(result,/SameSite=Strict/);
  }finally{await new Promise(resolve=>secureApp.close(resolve));}
});


test("operator commands grant, revoke and deactivate accounts without public privilege endpoint",async()=>{
  const run=promisify(execFile);
  const cmd=(...args)=>run(process.execPath,["scripts/operator.js",...args],{
    env:{...baseEnv,PORTAL_DATABASE_URL:testUrl},timeout:30000
  });
  const b=new Browser();assert.equal((await b.signIn()).status,200);
  await cmd("grant",users.user.email,"lms");
  await cmd("grant",users.user.email,"lms");
  assert.deepEqual(await b.list(),["lms"]);
  await cmd("revoke",users.user.email,"lms");
  assert.deepEqual(await b.list(),[]);
  await cmd("disable",users.user.email);
  assert.equal((await b.request(apps)).status,401);
  await cmd("enable",users.user.email);
  assert.equal((await b.request(apps)).status,401);
  // Revocation cleared the cookie; a stale session-bound CSRF must also fail.
  assert.equal((await b.signIn()).status,403);
  assert.equal((await b.request(state)).data.authenticated,false);
  assert.equal((await b.signIn()).status,200);
  await cmd("revoke-sessions",users.user.email);
  assert.equal((await b.request(apps)).status,401);
  await assert.rejects(()=>cmd("create","new@example.invalid","superadmin"),err=>
    err.stderr.includes("private interactive terminal") && !err.stderr.includes(password)); // no default account
  assert.equal(await db.user.findUnique({where:{email:"new@example.invalid"}}),null);
  await assert.rejects(()=>cmd("create",users.user.email,"superadmin"),err=>
    err.stderr.includes("Account already exists.") && !err.stderr.includes(password));
  await assert.rejects(()=>cmd("create","new@example.invalid","root"),err=>
    err.stderr.includes("Unknown role.") && !err.stderr.includes(password));
  await assert.rejects(()=>cmd("change-password","missing@example.invalid"),err=>
    err.stderr.includes("Portal account does not exist") && !err.stderr.includes(password));
  assert.equal((await db.user.findUniqueOrThrow({where:{id:users.user.id}})).role,"user");
});
