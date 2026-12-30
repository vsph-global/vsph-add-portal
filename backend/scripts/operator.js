import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { connectDatabase } from "../src/db.js";
import { normalizeEmail, validEmail, hashPassword } from "../src/security.js";
import { destinations } from "../src/access.js";

const roles = new Set(["superadmin","admin","user"]);
const usage = `Usage: npm run operator -- <action> [email] [role/app]
  create EMAIL superadmin|admin|user
  grant|revoke EMAIL crm|lms
  enable|disable|revoke-sessions|change-password EMAIL
  enable-app|disable-app crm|lms
  cleanup`;

async function askPassword(email) {
  if (!process.stdin.isTTY) throw new Error("Passwords must be entered at a private terminal.");
  const silent=new Writable({write(_chunk,_encoding,done){done();}});
  const rl=createInterface({input:process.stdin,output:silent,terminal:true});
  rl.on("SIGINT",()=>{rl.close();process.exitCode=1;});
  try {
    process.stdout.write("New portal password: ");
    const password=await rl.question("");
    process.stdout.write("\nConfirm portal password: ");
    const confirm=await rl.question("");
    process.stdout.write("\n");
    if (password!==confirm || password.length<15 || password.length>1024 ||
        new Set(password).size<8 || password.toLowerCase().includes(email.split("@")[0]))
      throw new Error("Use a matching private password of at least 15 characters, not based on your email.");
    return hashPassword(password);
  } finally {rl.close();}
}

async function execute(db,[action,first,second,...extra]) {
  const appAction=["enable-app","disable-app"].includes(action);
  const twoArg=["create","grant","revoke"].includes(action);
  const oneArg=["enable","disable","revoke-sessions","change-password"].includes(action);
  if (extra.length || (twoArg && (!first||!second)) ||
      ((appAction||oneArg) && (!first||second)) || (action==="cleanup"&&(first||second)) ||
      !(twoArg||oneArg||appAction||action==="cleanup")) throw new Error(usage);
  if (action==="cleanup") {
    await db.$transaction([
      db.session.deleteMany({where:{expiresAt:{lte:new Date()}}}),
      db.loginWindow.deleteMany({where:{bucket:{lt:Math.floor(Date.now()/300000)}}}),
    ]);
    return;
  }
  if (appAction) {
    if (!Object.hasOwn(destinations,first)) throw new Error("Unknown application.");
    await db.application.update({where:{key:first},data:{enabled:action==="enable-app"}});
    return;
  }
  const email=normalizeEmail(first);
  if (!validEmail(email)) throw new Error("Invalid account email.");
  const user=await db.user.findUnique({where:{email}});
  if (action==="create") {
    if (user || !roles.has(second)) throw new Error("Account exists or requested role is unknown.");
    await db.user.create({data:{email,role:second,passwordHash:await askPassword(email)}});
    return;
  }
  if (!user) throw new Error("Unknown portal account.");
  if (action==="grant" || action==="revoke") {
    if (!Object.hasOwn(destinations,second)) throw new Error("Unknown application.");
    if(action==="grant") await db.grant.upsert({where:{userId_appKey:{userId:user.id,appKey:second}},
      create:{userId:user.id,appKey:second},update:{}});
    else await db.grant.deleteMany({where:{userId:user.id,appKey:second}});
    return;
  }
  const data={sessionVersion:{increment:1}};
  if (["enable","disable"].includes(action)) data.active=action==="enable";
  if (action==="change-password") data.passwordHash=await askPassword(email);
  await db.$transaction([
    db.user.update({where:{id:user.id},data}),
    db.session.deleteMany({where:{userId:user.id}}),
  ]);
}

if (process.argv.includes("--help")) console.log(usage);
else {
  let db;
  try {
    db=connectDatabase();
    await execute(db,process.argv.slice(2));
    console.log("Portal operator action completed.");
  } catch (e) {
    // Prisma errors may include arguments/DSN. Never display the exception.
    console.error("Portal operator action refused or failed. Check usage, account, password requirements and isolated database.");
    console.error(usage);
    process.exitCode=1;
  } finally { await db?.$disconnect(); }
}
