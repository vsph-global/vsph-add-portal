// Local/browser regression only. No default password or access to a live DB.
import { connectDatabase } from "../src/db.js";
import { databaseConfig } from "../src/config.js";
import { hashPassword } from "../src/security.js";

const env={...process.env,PORTAL_MODE:"local",PORTAL_DATABASE_URL:process.env.PORTAL_TEST_DATABASE_URL};
const dbName=databaseConfig(env).options.database;
const password=process.env.PORTAL_TEST_PASSWORD;
if(!/^vsph_portal_test_[a-z0-9_]+$/.test(dbName)||!password||password.length<15)
  throw new Error("Synthetic browser fixture requires a disposable vsph_portal_test_* database and generated test password.");
const db=connectDatabase(env);
try{
  const passwordHash=await hashPassword(password);
  const fixtures=[
    ["portal-owner","superadmin",[]],["portal-reserved","admin",[]],
    ["portal-member","user",["lms"]],["portal-zero","user",[]]
  ];
  for(const [name,role,grants] of fixtures){
    const email=name+"@example.invalid";
    // Do not overwrite even a fixture account: use a fresh fixture DB.
    const user=await db.user.create({data:{email,role,passwordHash}});
    for(const appKey of grants) await db.grant.create({data:{userId:user.id,appKey}});
  }
  console.log("Created four isolated browser fixture accounts.");
}finally{await db.$disconnect();}
