import "dotenv/config";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { connectDatabase } from "../src/db.js";
import { normalizeEmail, validEmail, hashPassword } from "../src/security.js";
import { destinations } from "../src/access.js";

const roles = new Set(["superadmin","admin","user"]);
// Only fixed, operator-safe messages from our own input checks may be printed.
// Database and unexpected exception details remain private.
class OperatorInputError extends Error {}
const usage = `Usage: npm run operator -- <action> [email] [role/app]
  create EMAIL superadmin|admin|user
  grant|revoke EMAIL crm|lms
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
    if (password.length<15)
      throw new OperatorInputError("The password must be at least 15 characters long.");
    if (password.length>1024)
      throw new OperatorInputError("The password must be at most 1024 characters long.");
    if (new Set(password).size<8)
      throw new OperatorInputError("The password must contain at least 8 distinct characters.");
    if (password.toLowerCase().includes(email.split("@")[0]))
      throw new OperatorInputError("The password must not contain the part of your email before @.");
    return hashPassword(password);
  } finally {rl.close();}
}

async function execute(db,[action,first,second,...extra]) {
  const appAction=["enable-app","disable-app"].includes(action);
  const twoArg=["create","grant","revoke"].includes(action);
  const oneArg=["enable","disable","revoke-sessions","change-password"].includes(action);
  if (extra.length || (twoArg && (!first||!second)) ||
      ((appAction||oneArg) && (!first||second)) || (action==="cleanup"&&(first||second)) ||
      !(twoArg||oneArg||appAction||action==="cleanup")) throw new OperatorInputError("Invalid command or arguments. Use --help for usage.");
  if (action==="cleanup") {
    await db.$transaction([
      db.session.deleteMany({where:{expiresAt:{lte:new Date()}}}),
      db.loginWindow.deleteMany({where:{bucket:{lt:Math.floor(Date.now()/300000)}}}),
    ]);
    return;
  }
  if (appAction) {
    if (!Object.hasOwn(destinations,first)) throw new OperatorInputError("Unknown application. Use crm or lms.");
    await db.application.update({where:{key:first},data:{enabled:action==="enable-app"}});
    return;
  }
  const email=normalizeEmail(first);
  if (!validEmail(email)) throw new OperatorInputError("Enter a valid portal account email.");
  const user=await db.user.findUnique({where:{email}});
  if (action==="create") {
    if (!roles.has(second)) throw new OperatorInputError("Unknown role. Use superadmin, admin or user.");
    if (user) throw new OperatorInputError("Account already exists. To set a new password, use change-password with the account email.");
    await db.user.create({data:{email,role:second,passwordHash:await askPassword(email)}});
    return;
  }
  if (!user) throw new OperatorInputError("Portal account does not exist in this database.");
  if (action==="grant" || action==="revoke") {
    if (!Object.hasOwn(destinations,second)) throw new OperatorInputError("Unknown application. Use crm or lms.");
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
