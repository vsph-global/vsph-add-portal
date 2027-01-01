import assert from "node:assert/strict";
import {createHash, randomBytes} from "node:crypto";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {request as httpRequest} from "node:http";
import {test} from "node:test";
import {accountEmail,accountNotice,accountMailer,sendResend,queueAccountNotices} from "../src/account-email.js";
import {serverConfig} from "../src/config.js";
import {createApp} from "../src/server.js";
import {handle} from "../../deployment/worker.mjs";

const site = "https://app.vsph.in";
const render = "https://vsph-portal-test.onrender.com";
const logoPath = "/portal/branding/vsph-logo-white.png";
const logoUrl = site + logoPath;
// Backend CI runs before frontend build; use the bundled directory when explicitly
// verifying the production build locally. The same approved source bytes must serve.
const webDir = fileURLToPath(new URL(process.env.PORTAL_TEST_BUILT_WEB === "1"
  ? "../../frontend/dist/" : "../../frontend/public/", import.meta.url));
const logoFile = new URL("../../frontend/public/branding/vsph-logo-white.png", import.meta.url);

test("every portal account email uses its independently owned logo and preserves the common format and secure link", () => {
  const config = {origin:site, namespace:"/portal", from:"noreply@example.invalid"};
  const token = "a".repeat(64);
  for (const [purpose,path,label] of [
    ["invite","invite","Set password"],
    ["reset","reset-password","Reset password"],
    ["email_change","confirm-email","Confirm email address"],
  ]) {
    const message = accountEmail(config,{purpose,token,recipientEmail:"recipient@example.invalid"});
    assert.deepEqual([...message.html.matchAll(/<img\s[^>]*src="([^"]+)"/g)].map(m=>m[1]),[logoUrl]);
    assert.match(message.html, /alt="VSPH" width="200"/);
    assert.equal((message.html.match(/bgcolor="#001B44"/g)||[]).length,2);
    assert.match(message.html, /background:#00255A;border-radius:4px/);
    assert.match(message.html, /font:16px\/1\.65 Arial,Helvetica,sans-serif/);
    assert.ok(!message.html.includes("/vsph-logo-email.png"));
    const link = `${site}/portal/auth/${path}#token=${token}`;
    assert.ok(message.html.includes(`href="${link}"`));
    assert.ok(message.html.includes(`>${label}</a>`));
    assert.ok(message.text.includes(link));
    assert.deepEqual(message.to,["recipient@example.invalid"]);
  }
});

test("public logo is the approved unchanged white PNG and travels only through Portal's real edge/static route", async () => {
  const expected = readFileSync(logoFile);
  assert.equal(createHash("sha256").update(expected).digest("hex"),
    "651a411ce31682b628d2603c14c8692a117f08b1e77185e831e162f6c4cee1b7");
  const edgeSecret=randomBytes(32).toString("hex");
  const config=serverConfig({PORTAL_MODE:"production", PORTAL_SECRET_KEY:randomBytes(48).toString("hex"),
    PORTAL_PUBLIC_ORIGIN:site, PORTAL_EDGE_SECRET:edgeSecret, PORTAL_EDGE_ORIGIN_HOST:new URL(render).host,
    PORTAL_WEB_DIR:webDir});
  // Static brand assets are public through the authenticated edge; reading them
  // must not access a database, an account, or mail delivery.
  const db = new Proxy({}, {get(){throw Error("Static assets must not query the database");}});
  const server=createApp(db,config).listen(0,"127.0.0.1");
  await new Promise(resolve=>server.once("listening",resolve));
  try {
    const loopback="http://127.0.0.1:"+server.address().port;
    const env={PORTAL_SITE:site, PORTAL_RENDER_ORIGIN:render, PORTAL_EDGE_SECRET:edgeSecret, PASSTHROUGH:"yes"};
    const edgeFetch=(target, options)=>{
      assert.equal(target, render+logoPath);
      assert.equal(options.headers.get("Cookie"),null);
      assert.equal(options.headers.get("Authorization"),null);
      assert.equal(options.headers.get("X-Portal-Edge-Token"),edgeSecret);
      const headers=new Headers(options.headers);
      headers.set("Host",new URL(render).host);
      // Node fetch replaces Host with the loopback URL's host. Preserve the
      // actual Render Host in the local HTTP transport, as the deployed edge does.
      return new Promise((resolve,reject)=>{
        const upstream=httpRequest(loopback+logoPath,{method:options.method,headers:Object.fromEntries(headers)},response=>{
          const chunks=[];
          response.on("data",chunk=>chunks.push(chunk));
          response.on("error",reject);
          response.on("end",()=>resolve(new Response(Buffer.concat(chunks),{
            status:response.statusCode,headers:response.headers
          })));
        });
        upstream.on("error",reject);
        upstream.end();
      });
    };
    for (const method of ["GET","HEAD"]) {
      const response=await handle(new Request(logoUrl,{method,
        headers:{"CF-Connecting-IP":"192.0.2.1",Cookie:"__Secure-vsph-portal-session=fixture",Authorization:"Bearer fixture"}}),env,edgeFetch);
      assert.equal(response.status,200);
      assert.match(response.headers.get("Content-Type"),/^image\/png(?:;|$)/);
      assert.equal(response.headers.get("Cache-Control"),"private, no-store");
      assert.equal(response.headers.get("Set-Cookie"),null);
      const bytes=Buffer.from(await response.arrayBuffer());
      assert.deepEqual(bytes,method==="GET"?expected:Buffer.alloc(0));
    }
    const denied=await fetch(loopback+logoPath,{headers:{Host:new URL(render).host}});
    assert.equal(denied.status,403);
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
});

test("completed-action notices share the brand shell, use only the portal home and escape labels",()=>{
  const config={origin:site,namespace:"/portal",from:"noreply@example.invalid"};
  const recipientEmail="previous@example.invalid";
  for(const purpose of ["password_changed","password_reset","email_changed","membership_added",
    "membership_removed","grant_added","grant_removed"]){
    const message=accountNotice(config,{purpose,recipientEmail,appName:"CRM <b>",
      organizationName:"Synthetic & Learning",token:"secret-fixture",newEmail:"new@example.invalid"});
    assert.deepEqual(message.to,[recipientEmail]);
    assert.ok(message.html.includes(logoUrl));
    assert.equal((message.html.match(/bgcolor="#001B44"/g)||[]).length,2);
    assert.deepEqual([...new Set([...message.html.matchAll(/href="([^"]+)"/g)].map(m=>m[1]))].sort(),
      ["https://app.vsph.in/","https://vsph.in/"]);
    assert.ok(!JSON.stringify(message).includes("secret-fixture"));
    assert.ok(!JSON.stringify(message).includes("new@example.invalid"));
    if(purpose.startsWith("grant_")){
      assert.match(message.html,/CRM &lt;b&gt;/);
      assert.match(message.html,/Synthetic &amp; Learning/);
      assert.ok(!message.html.includes("CRM <b>"));
    }
  }
  assert.throws(()=>accountNotice({...config,origin:"https://evil.invalid/path"},{purpose:"password_changed",recipientEmail}));
  assert.throws(()=>accountNotice(config,{purpose:"invite",recipientEmail}));
});

test("separate completed events with identical content have distinct provider idempotency keys",async()=>{
  const config={local:true,email:{enabled:true,origin:site,from:"noreply@example.invalid"}};
  const deliveries=[];
  const mailer=accountMailer(config,async(message,eventId)=>deliveries.push({message,eventId}));
  const notice={purpose:"password_changed",recipientEmail:"fixture@example.invalid"};
  assert.equal(await mailer.notify(notice),"accepted");
  assert.equal(await mailer.notify(notice),"accepted");
  assert.deepEqual(deliveries[0].message,deliveries[1].message);
  assert.notEqual(deliveries[0].eventId,deliveries[1].eventId);
  const keys=[];
  const fetcher=async(_url,options)=>{
    keys.push(options.headers["Idempotency-Key"]);
    return {ok:true,json:async()=>({id:"12345678-1234-1234-1234-123456789abc"})};
  };
  for(const delivery of [deliveries[0],deliveries[0],deliveries[1]]){
    await sendResend(delivery.message,"synthetic-no-network",fetcher,delivery.eventId);
  }
  assert.equal(keys[0],keys[1]);assert.notEqual(keys[0],keys[2]);
});

test("queued notices recheck the intended active mailbox; old-email alerts remain deliberately addressed to the prior account",async()=>{
  const recipientEmail="old@example.invalid",events=[];
  const db={user:{findUnique:async({where:{id}})=>({
    1:{active:true,email:"new@example.invalid"},2:{active:false,email:recipientEmail},
    3:{active:true,email:recipientEmail}
  }[id])}};
  const mailer={enabled:true,notify:async notice=>{events.push(notice);if(notice.userId===3)throw Error("fixture refusal");}};
  queueAccountNotices(db,mailer,[
    {purpose:"grant_added",userId:1,recipientEmail},
    {purpose:"password_changed",userId:2,recipientEmail},
    {purpose:"grant_removed",userId:3,recipientEmail},
    {purpose:"email_changed",recipientEmail}
  ]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events.map(n=>n.purpose),["grant_removed","email_changed"]);
  queueAccountNotices(db,{...mailer,enabled:false},[{purpose:"email_changed",recipientEmail}]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(events.length,2);
});
