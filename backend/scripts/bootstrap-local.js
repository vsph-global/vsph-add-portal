import "dotenv/config";
import {connectDatabase} from "../src/db.js";
import {databaseConfig,mode} from "../src/config.js";
import {normalizeEmail,validEmail,hashPassword} from "../src/security.js";
import {strongPassword,serializable,creationTimes} from "../src/management-policy.js";
import {appendAudit,auditEvent,bootstrapActor,userTarget} from "../src/audit.js";

// Initial owner provisioning only for the explicitly local portal. Never log
// input values, DB connection strings, password hashes or exception internals.
class BootstrapInputError extends Error {}
function readBootstrap(env) {
  const kind=mode(env);
  if(kind!=="local"&&kind!=="compose")
    throw new BootstrapInputError("Initial owner bootstrap is disabled outside explicit local or compose mode.");
  // Enforce the same exact dedicated local/Compose DB boundary as the service.
  try {databaseConfig(env);} catch {
    throw new BootstrapInputError("Bootstrap requires the isolated local portal database configuration.");
  }
  const raw=env.PORTAL_BOOTSTRAP_EMAIL??"owner@example.test";
  if(typeof raw!=="string"||raw.length>254||/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(raw))
    throw new BootstrapInputError("Configure a valid local PORTAL_BOOTSTRAP_EMAIL.");
  const email=normalizeEmail(raw);
  if(!validEmail(email))
    throw new BootstrapInputError("Configure a valid local PORTAL_BOOTSTRAP_EMAIL.");
  const password=env.PORTAL_BOOTSTRAP_PASSWORD;
  if(!strongPassword(password,email))
    throw new BootstrapInputError("Set a private PORTAL_BOOTSTRAP_PASSWORD of at least 15 characters, not containing the email local part.");
  return {email,password};
}

async function provision(db,{email,password}) {
  // A restart must not recreate an owner, reset an existing credential,
  // promote an account, or add a new admin when its configured email changes.
  // The serializable empty-table check also protects concurrent provisions.
  for(let attempt=0;attempt<3;attempt++){
    try{
      return await db.$transaction(async tx=>{
        if(await tx.user.count()!==0)return false;
        const created=await tx.user.create({data:{
          email,role:"superadmin",passwordHash:await hashPassword(password),
          active:true,mustChangePassword:false,...creationTimes()
        },select:{id:true,email:true,role:true,active:true}});
        await appendAudit(tx,bootstrapActor,"bootstrap-local",{kind:"exit",code:0},
          [auditEvent("user.created",userTarget(created),[{field:"role",to:created.role},{field:"active",to:created.active}])]);
        return true;
      },serializable);
    }catch(e){
      if(attempt===2||!["P2002","P2034","P2028"].includes(e?.code))throw e;
    }
  }
  throw new Error("Local bootstrap did not complete.");
}

let db;
try{
  const input=readBootstrap(process.env);
  db=connectDatabase();
  const created=await provision(db,input);
  console.log(created
    ?"Created initial local portal superadmin."
    :"Local portal accounts already exist; bootstrap skipped. Existing credentials and roles unchanged.");
}catch(e){
  console.error(e instanceof BootstrapInputError?e.message:
    "Local portal bootstrap failed. Verify the isolated database, applied migrations, and private configuration.");
  process.exitCode=1;
}finally{
  if(db)await db.$disconnect().catch(()=>{process.exitCode=1;});
}
