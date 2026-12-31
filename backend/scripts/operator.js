import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { connectDatabase } from "../src/db.js";
import { normalizeEmail, validEmail, hashPassword } from "../src/security.js";
import { destinations } from "../src/access.js";
import { serializable,wouldLockout,creationTimes } from "../src/management-policy.js";
import {appendAudit,auditEvent,auditChanges,operatorActor,userTarget,appTarget,directTarget} from "../src/audit.js";
import {revokeSsoBindings} from "../src/sso.js";
const record=(tx,action,events)=>appendAudit(tx,operatorActor,"operator "+action,{kind:"exit",code:0},events);

const roles = new Set(["superadmin","admin","user"]);
// Only fixed, operator-safe messages from our own input checks may be printed.
// Database and unexpected exception details remain private.
class OperatorInputError extends Error {}
const usage = `Usage: npm run operator -- <action> [email] [role/app]
  create EMAIL superadmin|admin|user
  grant|revoke EMAIL crm|lms
  set-name EMAIL "Display Name"
  enable|disable|revoke-sessions|change-password EMAIL
  enable-app|disable-app crm|lms
  cleanup`;

async function askPassword(email) {
  if (!process.stdin.isTTY) throw new OperatorInputError("Enter the password in a private interactive terminal; redirected input is not supported.");
  const silent=new Writable({write(_chunk,_encoding,done){done();}});
  const rl=createInterface({input:process.stdin,output:silent,terminal:true});
  rl.on("SIGINT",()=>{rl.close();process.exitCode=1;});
  try {
    process.stdout.write("New portal password: ");
    const password=await rl.question("");
    process.stdout.write("\nConfirm portal password: ");
    const confirm=await rl.question("");
    process.stdout.write("\n");
    if (password!==confirm)
      throw new OperatorInputError("The two password entries did not match. Try again; input is hidden in both prompts.");
    if (Array.from(password).length<15)
      throw new OperatorInputError("The password must be at least 15 characters long.");
    if (password.length>1024)
      throw new OperatorInputError("The password must be at most 1024 characters long.");
    if (password.toLowerCase().includes(email.split("@")[0]))
      throw new OperatorInputError("The password must not contain the part of your email before @.");
    return hashPassword(password);
  } finally {rl.close();}
}

// A real, operator-supplied profile name, never inferred from an email.
// Keep Unicode names and ordinary punctuation; reject hidden formatting/control
// characters and markup delimiters. Normalize text without changing case.
function normalizeDisplayName(value) {
  if (/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))
    throw new OperatorInputError("Display name must not contain markup or hidden/control characters.");
  const name=value.normalize("NFC").replace(/\p{Zs}+/gu," ").trim();
  if (!/\p{L}/u.test(name) || Array.from(name).length>100)
    throw new OperatorInputError("Display name must contain a letter and be 1 to 100 characters long.");
  return name;
}

async function execute(db,[action,first,second,...extra]) {
  const appAction=["enable-app","disable-app"].includes(action);
  const twoArg=["create","grant","revoke","set-name"].includes(action);
  const oneArg=["enable","disable","revoke-sessions","change-password"].includes(action);
  if (extra.length || (twoArg && (!first||!second)) ||
      ((appAction||oneArg) && (!first||second)) || (action==="cleanup"&&(first||second)) ||
      !(twoArg||oneArg||appAction||action==="cleanup")) throw new OperatorInputError("Invalid command or arguments. Use --help for usage.");
  if (action==="cleanup") {
    await db.$transaction([
      db.session.deleteMany({where:{expiresAt:{lte:new Date()}}}),
      db.accountActionToken.deleteMany({where:{expiresAt:{lte:new Date()}}}),
      db.loginWindow.deleteMany({where:{bucket:{lt:Math.floor(Date.now()/300000)}}}),
      db.ssoCode.deleteMany({where:{expiresAt:{lte:new Date()}}}),
      db.ssoToken.deleteMany({where:{expiresAt:{lte:new Date()}}}),
    ]);
    return;
  }
  if (appAction) {
    if (!Object.hasOwn(destinations,first)) throw new OperatorInputError("Unknown application. Use crm or lms.");
    const enabled=action==="enable-app";
    await db.$transaction(async tx=>{
      const current=await tx.application.findUniqueOrThrow({where:{key:first},select:{key:true,enabled:true}});
      if(current.enabled!==enabled){
        await tx.application.update({where:{key:first},data:{enabled,updatedAt:new Date()}});
        if(!enabled)await revokeSsoBindings(tx,{appKey:first});
        await record(tx,action,[auditEvent("application.updated",appTarget(current),auditChanges(current,{enabled}))]);
      }
    },serializable);
    return;
  }
  const email=normalizeEmail(first);
  if (!validEmail(email)) throw new OperatorInputError("Enter a valid portal account email.");
  const user=await db.user.findUnique({where:{email}});
  if (action==="create") {
    if (!roles.has(second)) throw new OperatorInputError("Unknown role. Use superadmin, admin or user.");
    if (user) throw new OperatorInputError("Account already exists. To set a new password, use change-password with the account email.");
    const passwordHash=await askPassword(email);
    await db.$transaction(async tx=>{
      const created=await tx.user.create({data:{email,role:second,passwordHash,...creationTimes()},select:{id:true,email:true,role:true,active:true}});
      await record(tx,action,[auditEvent("user.created",userTarget(created),[{field:"role",to:created.role},{field:"active",to:created.active}])]);
    },serializable);
    return;
  }
  if (!user) throw new OperatorInputError("Portal account does not exist in this database.");
  if (action==="set-name") {
    const displayName=normalizeDisplayName(second);
    await db.$transaction(async tx=>{
      const current=await tx.user.findUniqueOrThrow({where:{id:user.id},select:{id:true,email:true,displayName:true}});
      if(current.displayName!==displayName){
        await tx.user.update({where:{id:user.id},data:{displayName,updatedAt:new Date()}});
        await record(tx,action,[auditEvent("user.updated",userTarget(current),[{field:"display_name"}])]);
      }
    },serializable);
    return;
  }
  if (action==="grant" || action==="revoke") {
    if (!Object.hasOwn(destinations,second)) throw new OperatorInputError("Unknown application. Use crm or lms.");
    const pair={userId:user.id,appKey:second};
    await db.$transaction(async tx=>{
      const current=await tx.user.findUniqueOrThrow({where:{id:user.id},select:{id:true,email:true}});
      const t=directTarget(current,{key:second});
      if(action==="grant"){
        if(await tx.grant.findUnique({where:{userId_appKey:pair}}))return;
        await tx.grant.create({data:pair});
        await record(tx,action,[auditEvent("direct_grant.added",t)]);
      }else{
        const deleted=(await tx.grant.deleteMany({where:pair})).count;
        if(deleted){
          await revokeSsoBindings(tx,{userId:user.id,appKey:second});
          await record(tx,action,[auditEvent("direct_grant.removed",t)]);
        }
      }
    },serializable);
    return;
  }
  const data={sessionVersion:{increment:1}};
  if (["enable","disable"].includes(action)) data.active=action==="enable";
  if (action==="change-password") data.passwordHash=await askPassword(email);
  await db.$transaction(async tx=>{
    const current=await tx.user.findUnique({where:{id:user.id}});
    if(!current)throw new OperatorInputError("Portal account does not exist in this database.");
    if(await wouldLockout(tx,current,data))throw new OperatorInputError("Cannot disable the last active, fully provisioned superadmin.");
    // Session-only revocation is not a profile/credential modification.
    const recorded=Object.hasOwn(data,"passwordHash")||(Object.hasOwn(data,"active")&&data.active!==current.active);
    await tx.user.update({where:{id:user.id},data:{...data,...(recorded?{updatedAt:new Date()}:{})}});
    const revoked=(await tx.session.deleteMany({where:{userId:user.id}})).count;
    // Only semantic changes, not an already-matching status or empty session
    // cleanup, are recorded. Never include password/hash/session contents.
    const changes=auditChanges(current,data);
    if(Object.hasOwn(data,"passwordHash"))changes.push({field:"password"});
    if(revoked)changes.push({field:"sessions_revoked"});
    if(changes.length)await record(tx,action,[auditEvent("user.updated",userTarget(current),changes)]);
  },serializable);
}

if (process.argv.includes("--help")) console.log(usage);
else {
  let db;
  try {
    db=connectDatabase();
    await execute(db,process.argv.slice(2));
    console.log("Portal operator action completed.");
  } catch (e) {
    // Only our static validation errors are safe to display. Prisma/unknown
    // errors may contain query parameters or credentials and are never printed.
    if (e instanceof OperatorInputError) {
      console.error("Portal operator action refused: " + e.message);
    } else {
      console.error("Portal operator action failed. Check the isolated database connection and migrations.");
    }
    process.exitCode=1;
  } finally { await db?.$disconnect(); }
}
