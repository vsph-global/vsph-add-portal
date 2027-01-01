import assert from "node:assert/strict";
import { before,after,beforeEach,test } from "node:test";
import { randomBytes } from "node:crypto";
import { connectDatabase } from "../src/db.js";
import { createApp } from "../src/server.js";
import { databaseConfig,serverConfig } from "../src/config.js";
import { accountEmail,accountLink,accountMailer,validMailbox,sendResend } from "../src/account-email.js";
import { hashPassword,keyed } from "../src/security.js";

const original=randomBytes(24).toString("hex"),replacement=randomBytes(24).toString("hex"),secret=randomBytes(48).toString("hex");
const env={PORTAL_MODE:"local",PORTAL_SECRET_KEY:secret,PORTAL_EMAIL_MODE:"disabled"};
const origin="http://127.0.0.1:5173",base="/portal-api",disabledConfig=serverConfig(env);
const enabledConfig={...serverConfig(env),email:{enabled:true,origin,from:"noreply@example.invalid"}};
const url=process.env.PORTAL_TEST_DATABASE_URL;
if(!url||!/^vsph_portal_test_[a-z0-9_]+$/.test(databaseConfig({...env,PORTAL_DATABASE_URL:url}).options.database))throw new Error("Use an explicit disposable portal fixture DB.");
const db=connectDatabase({...env,PORTAL_DATABASE_URL:url});
const outbox=[];let failTransport=false,servers=[],addresses=[],owner,user,inactive;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const tokenFrom=mail=>new URL(mail.text.match(/https?:\/\/[^\s]+#token=[a-f0-9]{64}/u)?.[0]).hash.slice(7);
async function waitMail(count){for(let i=0;i<100&&outbox.length<count;i++)await pause(25);assert.equal(outbox.length,count);return outbox.at(-1);}
class Client {
  constructor(enabled=true){this.address=addresses[enabled?1:0]}
  cookies=new Map();csrf=null;
  async request(path,{method="GET",body,requestOrigin=origin,csrf=this.csrf}={}){
    const headers={Cookie:[...this.cookies].map(([a,b])=>`${a}=${b}`).join("; ")};
    if(method!=="GET"){if(requestOrigin!==null)headers.Origin=requestOrigin;if(csrf!==null)headers["X-CSRFToken"]=csrf;}
    if(body!==undefined)headers["Content-Type"]="application/json";
    const response=await fetch(this.address+base+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
    for(const line of response.headers.getSetCookie()){const [pair]=line.split(";");const split=pair.indexOf("=");if(pair.slice(split+1))this.cookies.set(pair.slice(0,split),pair.slice(split+1));else this.cookies.delete(pair.slice(0,split));}
    const data=response.status===204?null:await response.json();if(data?.csrf_token)this.csrf=data.csrf_token;else if(!this.cookies.has(disabledConfig.csrfName))this.csrf=null;
    return {status:response.status,data};
  }
  async post(path,body,options={}){if(!this.csrf)await this.request("/session");return this.request(path,{method:"POST",body,...options});}
  async login(address,password=original){return this.post("/auth/login",{email:address,password,remember_me:false});}
}
before(async()=>{
  for(const [config,transport] of [[disabledConfig,undefined],[enabledConfig,async msg=>{outbox.push(msg);if(failTransport)throw new Error("synthetic provider refusal");}]]){
    const srv=createApp(db,config,{emailTransport:transport}).listen(0,"127.0.0.1");
    await new Promise(resolve=>srv.once("listening",resolve));servers.push(srv);
    const port=srv.address().port;config.hosts.add(`127.0.0.1:${port}`);addresses.push(`http://127.0.0.1:${port}`);
  }
});
beforeEach(async()=>{
  // Only this disposable test database: the package test command serializes files.
  await db.$transaction([db.session.deleteMany(),db.organization.deleteMany({where:{key:{not:"vsph"}}}),db.grant.deleteMany(),db.user.deleteMany(),db.loginWindow.deleteMany(),db.auditEvent.deleteMany(),db.auditSequence.update({where:{id:1},data:{lastId:0}})]);
  outbox.length=0;failTransport=false;
  const passwordHash=await hashPassword(original);
  owner=await db.user.create({data:{email:"emailowner@example.invalid",role:"superadmin",passwordHash}});
  user=await db.user.create({data:{email:"learner@example.invalid",role:"user",passwordHash}});
  inactive=await db.user.create({data:{email:"inactive@example.invalid",role:"user",active:false,passwordHash}});
});
after(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));await db.$disconnect();});

test("portal Resend configuration is opt-in production only; branded HTML/text use fixed account destination",async()=>{
  assert.equal(disabledConfig.email.enabled,false);
  assert.throws(()=>serverConfig({...env,PORTAL_EMAIL_MODE:"resend"}));
  assert.throws(()=>accountMailer(enabledConfig));
  const real={...env,PORTAL_MODE:"production",PORTAL_PUBLIC_ORIGIN:"https://portal.example.invalid",PORTAL_TRUST_PROXY_IP:"127.0.0.1",PORTAL_EMAIL_MODE:"resend",PORTAL_EMAIL_FROM:"noreply@example.invalid",PORTAL_EMAIL_DOMAIN:"example.invalid",PORTAL_RESEND_API_KEY:"re_syntheticFixtureKeyOnly"};
  assert.equal(serverConfig(real).email.origin,real.PORTAL_PUBLIC_ORIGIN);
  for(const override of [{PORTAL_EMAIL_DOMAIN:"another.invalid"},{PORTAL_EMAIL_FROM:"bad\n@example.invalid"},{PORTAL_RESEND_API_KEY:""}])assert.throws(()=>serverConfig({...real,...override}));
  const token=randomBytes(32).toString("hex"),config=enabledConfig.email;
  for(const [purpose,path] of [["invite","/auth/invite"],["reset","/auth/reset-password"],["email_change","/auth/confirm-email"]]){
    const mail=accountEmail(config,{purpose,token,recipientEmail:user.email}),link=origin+path+"#token="+token;
    assert.deepEqual(mail.to,[user.email]);assert.match(mail.html,/#001B44/);assert.match(mail.html,/#00255A/);assert.match(mail.html,/VSPH|App Portal/);
    assert.ok(mail.html.includes(link)&&mail.text.includes(link));assert.ok(!mail.html.includes(original)&&!mail.text.includes(original));
  }
  assert.throws(()=>accountLink("https://evil.invalid/path","invite",token));
  assert.throws(()=>accountLink("https://portal.invalid","bad",token));
  assert.equal(validMailbox("a@example.invalid, b@example.invalid"),false);
  const mail=accountEmail(config,{purpose:"reset",token,recipientEmail:user.email});
  let captured;
  await sendResend(mail,"synthetic-no-network",async(url,request)=>{captured={url,request};return {ok:true,json:async()=>({id:"12345678-1234-1234-1234-123456789abc"})}});
  assert.equal(captured.url,"https://api.resend.com/emails");assert.equal(captured.request.redirect,"error");
  assert.equal(captured.request.headers.Authorization,"Bearer synthetic-no-network");assert.ok(!captured.request.headers["Idempotency-Key"].includes(token));
  assert.deepEqual(JSON.parse(captured.request.body),mail);
  await assert.rejects(()=>sendResend(mail,"synthetic-no-network",async()=>({ok:true,json:async()=>({id:"bad"})})));
});

test("disabled email denies opt-in without creating account, preserves manual local temporary credential",async()=>{
  const guest=new Client(false),admin=new Client(false);
  assert.equal((await guest.request("/session")).data.email_enabled,false);
  for(const email of [user.email,"unknown@example.invalid"])assert.deepEqual(await guest.post("/auth/password-reset-request",{email}),{status:503,data:{code:"email_unavailable"}});
  assert.equal((await admin.login(owner.email)).status,200);
  const input={email:"new@example.invalid",display_name:"Test Learner",role:"user",send_invitation:true};
  assert.equal((await admin.post("/manage/users",input)).status,503);
  assert.equal(await db.user.count({where:{email:input.email}}),0);assert.equal(await db.accountActionToken.count(),0);
  const manual=await admin.post("/manage/users",{...input,send_invitation:false});
  assert.equal(manual.status,201);assert.equal(typeof manual.data.temporary_password,"string");assert.equal(manual.data.user.must_change_password,true);assert.equal(outbox.length,0);
});

test("invitation is explicit, real account creation once, purpose-bound reissue and single use",async()=>{
  const admin=new Client(),guest=new Client();assert.equal((await admin.login(owner.email)).data.email_enabled,true);
  const email="onboarding@example.invalid";
  const r=await admin.post("/manage/users",{email,display_name:"Test Invite",role:"user",send_invitation:true});
  assert.equal(r.status,201);assert.equal(r.data.user_id,owner.id);assert.equal(r.data.invitation_status,"accepted");assert.equal(Object.hasOwn(r.data,"temporary_password"),false);
  const id=r.data.user.id,first=tokenFrom(await waitMail(1));
  const record=await db.accountActionToken.findFirstOrThrow({where:{userId:id}});
  assert.equal(record.digest,keyed(secret,"portal-account-action:invite",first));assert.notEqual(record.digest,first);assert.equal(record.purpose,"invite");assert.equal(record.recipientEmail,email);
  assert.equal((await guest.post("/auth/password-reset",{token:first,new_password:replacement})).status,400);
  assert.equal((await admin.post(`/manage/users/${id}/invitation`,{})).data.user_id,owner.id);
  const next=tokenFrom(await waitMail(2));assert.notEqual(first,next);
  assert.equal((await guest.post("/auth/invitation-accept",{token:first,new_password:replacement})).status,400);
  assert.equal((await guest.post("/auth/invitation-accept",{token:next,new_password:"weak"})).status,400);
  // Delivery can be disabled after issuing the link without stranding it.
  const noMailGuest=new Client(false);
  // Synthetic low-character-diversity fixture: the composition rule is gone,
  // but single-factor minimum length and the single-use contract stay enforced.
  const chosen="ab".repeat(8);
  assert.equal((await noMailGuest.post("/auth/invitation-accept",{token:next,new_password:chosen.slice(0,14)})).status,400);
  assert.equal((await noMailGuest.post("/auth/invitation-accept",{token:next,new_password:chosen})).status,204);
  assert.equal((await guest.post("/auth/invitation-accept",{token:next,new_password:replacement})).status,400);
  assert.equal((await guest.login(email,chosen)).data.user.must_change_password,false);
  assert.equal(await db.grant.count({where:{userId:id}}),0);assert.equal(await db.accountActionToken.count({where:{userId:id}}),0);
  assert.equal((await admin.post(`/manage/users/${id}/invitation`,{})).status,409);
});

test("provider refusal leaves one real pending account, no reusable credential or false delivery",async()=>{
  const admin=new Client();assert.equal((await admin.login(owner.email)).status,200);failTransport=true;
  const input={email:"failinvite@example.invalid",display_name:"Pending Account",send_invitation:true};
  const made=await admin.post("/manage/users",input);
  assert.equal(made.status,201);assert.equal(made.data.invitation_status,"failed");assert.equal(Object.hasOwn(made.data,"temporary_password"),false);
  const id=made.data.user.id;assert.equal(await db.user.count({where:{email:input.email}}),1);
  assert.equal((await admin.post("/manage/users",input)).status,409);
  failTransport=false;assert.equal((await admin.post(`/manage/users/${id}/invitation`,{})).data.invitation_status,"accepted");
  assert.equal(outbox.length,2);assert.equal(await db.accountActionToken.count({where:{userId:id}}),1);
});

test("reset request has same public result, no mail for unknown/inactive, actual reset revokes sessions and is single-use",async()=>{
  const guest=new Client(),existing=new Client();assert.equal((await existing.login(user.email)).status,200);
  const expected={status:202,data:{status:"accepted"}};
  for(const email of ["unknown@example.invalid",inactive.email,user.email])assert.deepEqual(await guest.post("/auth/password-reset-request",{email}),expected);
  const mail=await waitMail(1),token=tokenFrom(mail);assert.deepEqual(mail.to,[user.email]);await pause(75);assert.equal(outbox.length,1);
  assert.equal((await existing.request("/session")).data.authenticated,true);
  const other=new Client();assert.equal((await other.login(owner.email)).status,200);
  assert.equal((await other.post("/auth/password-reset",{token,new_password:replacement})).data.code,"invalid_link");
  assert.equal((await guest.post("/auth/password-reset",{token,new_password:replacement},{requestOrigin:"https://untrusted.invalid"})).status,403);
  const concurrent=new Client();await concurrent.request("/session");
  failTransport=true; // A completion notice cannot roll back a successful reset.
  const results=await Promise.all([guest.post("/auth/password-reset",{token,new_password:replacement}),concurrent.post("/auth/password-reset",{token,new_password:replacement})]);
  assert.equal(results.filter(r=>r.status===204).length,1);assert.equal(await db.accountActionToken.count({where:{userId:user.id}}),0);
  assert.equal((await existing.request("/session")).data.authenticated,false);
  assert.equal((await existing.login(user.email,original)).status,401);assert.equal((await guest.login(user.email,replacement)).status,200);
  const notice=await waitMail(2);
  assertNotice(notice,user.email,/password reset completed/i,[token,original,replacement]);
  await pause(100);assert.equal(outbox.length,2); // exactly one successful redemption
});

test("expired/inactive/version-changed links deny without credential mutation, public rate and CSRF gated",async()=>{
  const guest=new Client();await guest.request("/session");
  assert.equal((await guest.post("/auth/password-reset-request",{email:user.email},{csrf:null})).status,403);
  assert.equal((await guest.post("/auth/password-reset-request",{email:user.email})).status,202);
  let token=tokenFrom(await waitMail(1));
  await db.accountActionToken.updateMany({where:{userId:user.id},data:{expiresAt:new Date(Date.now()-1000)}});
  assert.equal((await guest.post("/auth/password-reset",{token,new_password:replacement})).data.code,"invalid_link");
  assert.equal((await guest.post("/auth/password-reset-request",{email:user.email})).status,202);
  token=tokenFrom(await waitMail(2));await db.user.update({where:{id:user.id},data:{sessionVersion:{increment:1}}});
  assert.equal((await guest.post("/auth/password-reset",{token,new_password:replacement})).data.code,"invalid_link");
  assert.equal((await db.user.findUniqueOrThrow({where:{id:user.id}})).passwordHash,user.passwordHash);
  for(let i=0;i<5;i++)assert.equal((await guest.post("/auth/password-reset-request",{email:"rate@example.invalid"})).status,202);
  assert.equal((await guest.post("/auth/password-reset-request",{email:"rate@example.invalid"})).status,429);await pause(100);
});

test("profile is actor-bound and verified email change needs current password with one-time new-address proof",async()=>{
  const client=new Client(),guest=new Client(),another=new Client();assert.equal((await client.login(user.email)).status,200);
  assert.equal((await another.login(user.email)).status,200);
  const profile=await client.request("/profile",{method:"PATCH",body:{display_name:"  Test Name  "}});
  assert.equal(profile.status,200);assert.equal(profile.data.user_id,user.id);assert.equal(profile.data.user.display_name,"Test Name");
  assert.equal((await client.request("/profile",{method:"PATCH",body:{display_name:"New Name",role:"superadmin"}})).status,400);
  const next="changed@example.invalid";
  assert.equal((await client.post("/profile/email-change-request",{new_email:next,current_password:"wrong"})).status,401);
  assert.equal((await client.post("/profile/email-change-request",{new_email:owner.email,current_password:original})).status,409);
  assert.equal((await client.post("/profile/email-change-request",{new_email:next,current_password:original})).status,202);
  const message=await waitMail(1),token=tokenFrom(message);assert.deepEqual(message.to,[next]);
  assert.equal((await client.request("/session")).data.user.email,user.email);
  assert.equal((await guest.post("/auth/password-reset",{token,new_password:replacement})).data.code,"invalid_link");
  assert.equal((await guest.post("/auth/email-change-confirm",{token,current_password:"wrong"})).status,401);
  assert.equal((await guest.post("/auth/email-change-confirm",{token,current_password:original})).status,204);
  assert.equal((await client.request("/session")).data.authenticated,false);assert.equal((await another.request("/session")).data.authenticated,false);
  assert.equal((await guest.post("/auth/email-change-confirm",{token,current_password:original})).status,400);
  assert.equal((await client.login(user.email)).status,401);
  const logged=await client.login(next);assert.equal(logged.status,200);assert.equal(logged.data.user.id,user.id);assert.equal(logged.data.user.display_name,"Test Name");
  const notice=await waitMail(2);
  assertNotice(notice,user.email,/email address changed/i,[next,token,original]);
  await pause(100);assert.equal(outbox.length,2);
});

function assertNotice(message,recipient,subject,forbidden=[]){
  assert.deepEqual(message.to,[recipient]);
  assert.match(message.subject,subject);
  assert.match(message.html,/#001B44/);
  assert.match(message.html,/https:\/\/app\.vsph\.in\/portal\/branding\/vsph-logo-white\.png/);
  for(const value of ["#token=",original,replacement,...forbidden]){
    assert.ok(!JSON.stringify(message).includes(value));
  }
  assert.ok(message.html.includes(origin+"/")&&message.text.includes(origin+"/"));
}

test("actual password change alerts after commit; failed notice and disabled mail never block the change",async()=>{
  const client=new Client();
  assert.equal((await client.login(user.email)).status,200);
  assert.equal((await client.post("/auth/change-password",{current_password:"wrong",new_password:replacement})).status,401);
  assert.equal((await client.post("/auth/change-password",{current_password:original,new_password:original})).status,400);
  await pause(50);assert.equal(outbox.length,0);
  failTransport=true;
  assert.equal((await client.post("/auth/change-password",{current_password:original,new_password:replacement})).status,204);
  assertNotice(await waitMail(1),user.email,/password changed/i);
  assert.equal((await client.request("/session")).data.authenticated,false);
  const noMail=new Client(false);
  assert.equal((await noMail.login(user.email,replacement)).status,200);
  assert.equal((await noMail.post("/auth/change-password",{current_password:replacement,new_password:original})).status,204);
  await pause(75);assert.equal(outbox.length,1);
  assert.equal((await client.login(user.email,original)).status,200);
});

test("actual app and membership changes notify only their recipient and no-op or denied actions never notify",async()=>{
  const admin=new Client(),learner=new Client();
  assert.equal((await admin.login(owner.email)).status,200);
  assert.equal((await learner.login(user.email)).status,200);
  const direct=`/manage/users/${user.id}/grants/crm`;
  const write=(client,path,method)=>client.request(path,{method});
  assert.equal((await write(learner,direct,"PUT")).status,403);
  await pause(30);assert.equal(outbox.length,0);
  const org=(await admin.post("/manage/organizations",{key:"mail-fixture",name:"Synthetic & Learning"})).data.organization;
  const member=`/manage/organizations/${org.id}/members/${user.id}`;
  const available=`/manage/organizations/${org.id}/apps/crm`;
  const scoped=member+"/apps/crm";
  assert.equal((await write(admin,scoped,"PUT")).status,409);
  const check=async(count,subject)=>{
    const notice=await waitMail(count);
    assertNotice(notice,user.email,subject,[owner.email]);
    return notice;
  };
  // A provider error cannot alter the grant response or cause a failed audit.
  failTransport=true;
  assert.equal((await write(admin,direct,"PUT")).status,204);
  assert.match((await check(1,/application permission granted/i)).text,/VSPH CRM/);
  assert.equal(await db.grant.count({where:{userId:user.id,appKey:"crm"}}),1);
  assert.equal((await write(admin,direct,"PUT")).status,204);
  assert.equal((await write(admin,member,"PUT")).status,204);
  const joined=await check(2,/organization membership added/i);
  assert.match(joined.html,/Synthetic &amp; Learning/);
  assert.match(joined.text,/membership alone does not grant/i);
  assert.equal((await write(admin,member,"PUT")).status,204);
  assert.equal((await write(admin,available,"PUT")).status,204);
  assert.equal((await write(admin,scoped,"PUT")).status,204);
  const scopedNotice=await check(3,/application permission granted/i);
  assert.match(scopedNotice.text,/Synthetic & Learning/);
  assert.equal((await write(admin,direct,"DELETE")).status,204);
  const removed=await check(4,/application permission revoked/i);
  assert.match(removed.text,/other permissions may still provide access/i);
  assert.equal((await learner.request("/apps")).data.apps.some(app=>app.key==="crm"),true);
  assert.equal((await write(admin,direct,"DELETE")).status,204);
  assert.equal((await write(admin,available,"DELETE")).status,204);
  assert.match((await check(5,/application permission revoked/i)).text,/Synthetic & Learning/);
  assert.equal(await db.organizationGrant.count({where:{organizationId:org.id,userId:user.id}}),0);
  assert.equal((await write(admin,available,"DELETE")).status,204);
  assert.equal((await write(admin,available,"PUT")).status,204);
  assert.equal((await write(admin,scoped,"PUT")).status,204);
  await check(6,/application permission granted/i);
  assert.equal((await write(admin,member,"DELETE")).status,204);
  const left=await check(7,/organization membership removed/i);
  assert.match(left.text,/organization-scoped application permissions/i);
  assert.equal(await db.organizationGrant.count({where:{organizationId:org.id,userId:user.id}}),0);
  assert.equal((await write(admin,member,"DELETE")).status,204);
  const disabledAdmin=new Client(false);
  assert.equal((await disabledAdmin.login(owner.email)).status,200);
  assert.equal((await write(disabledAdmin,direct,"PUT")).status,204);
  assert.equal((await write(disabledAdmin,direct,"DELETE")).status,204);
  await pause(120);assert.equal(outbox.length,7);
});

test("organization availability removal alerts only active scoped grantees, once per affected recipient",async()=>{
  const admin=new Client();
  assert.equal((await admin.login(owner.email)).status,200);
  const second=await db.user.create({data:{email:"scopedsecond@example.invalid",role:"user",passwordHash:user.passwordHash}});
  const org=await db.organization.create({data:{key:"multi-notice",name:"Synthetic organization"}});
  await db.organizationApplication.create({data:{organizationId:org.id,appKey:"crm"}});
  for(const account of [owner,user,inactive,second]){
    await db.organizationMembership.create({data:{organizationId:org.id,userId:account.id}});
    if(account.id!==owner.id)await db.organizationGrant.create({data:{organizationId:org.id,userId:account.id,appKey:"crm"}});
  }
  const path=`/manage/organizations/${org.id}/apps/crm`;
  assert.equal((await admin.request(path,{method:"DELETE"})).status,204);
  await waitMail(2);
  const expected=[user.email,second.email].sort();
  assert.deepEqual(outbox.map(message=>message.to[0]).sort(),expected);
  for(const message of outbox)assertNotice(message,message.to[0],/application permission revoked/i,[owner.email,inactive.email]);
  assert.equal(await db.organizationGrant.count({where:{organizationId:org.id,appKey:"crm"}}),0);
  assert.equal(await db.organizationMembership.count({where:{organizationId:org.id}}),4);
  assert.equal((await admin.request(path,{method:"DELETE"})).status,204);
  await pause(100);assert.equal(outbox.length,2);
});

test("previously issued reset and new-email links still complete without notices when mail is disabled",async()=>{
  const enabled=new Client(),disabled=new Client(false);
  assert.equal((await enabled.post("/auth/password-reset-request",{email:user.email})).status,202);
  const resetToken=tokenFrom(await waitMail(1));
  assert.equal((await disabled.post("/auth/password-reset",{token:resetToken,new_password:replacement})).status,204);
  assert.equal((await enabled.login(user.email,replacement)).status,200);
  const next="disablemailfixture@example.invalid";
  assert.equal((await enabled.post("/profile/email-change-request",{new_email:next,current_password:replacement})).status,202);
  const changeToken=tokenFrom(await waitMail(2));
  assert.equal((await disabled.post("/auth/email-change-confirm",{token:changeToken,current_password:replacement})).status,204);
  assert.equal((await disabled.login(next,replacement)).status,200);
  await pause(100);assert.equal(outbox.length,2);
});
