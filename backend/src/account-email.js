import { createHash,randomUUID } from "node:crypto";

// A single mailbox, never display-name lists, whitespace, header controls or
// an arbitrary relay. Email addresses that cannot be delivered fail closed.
export function validMailbox(value) {
  if (typeof value!=="string" || value.length>254 || !/^[\x21-\x7e]+$/.test(value)) return false;
  const parts=value.split("@");
  if (parts.length!==2) return false;
  const [local,domain]=parts;
  return local.length>=1 && local.length<=64 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) &&
    !local.startsWith(".") && !local.endsWith(".") && !local.includes("..") &&
    domain.length<=253 && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(domain);
}
export function emailConfig(env,local,origins) {
  const mode=env.PORTAL_EMAIL_MODE||"disabled";
  if(mode==="disabled")return Object.freeze({enabled:false});
  if(mode!=="resend"||local)throw new Error("Portal email requires explicit production Resend configuration.");
  const origin=env.PORTAL_PUBLIC_ORIGIN;
  const from=env.PORTAL_EMAIL_FROM;
  const domain=env.PORTAL_EMAIL_DOMAIN;
  const apiKey=env.PORTAL_RESEND_API_KEY;
  if(!origins.has(origin)||!origin.startsWith("https://")||!validMailbox(from)||
      typeof domain!=="string"||domain!==from.split("@")[1].toLowerCase()||
      typeof apiKey!=="string"||!/^re_[A-Za-z0-9_-]{10,200}$/.test(apiKey))
    throw new Error("Configure the dedicated portal Resend sender, domain and API key.");
  return Object.freeze({enabled:true,origin,from,apiKey,...(env.PORTAL_EDGE_SECRET?{namespace:"/portal"}:{})});
}
const escapes={"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
const escape=value=>String(value).replace(/[&<>"']/g,ch=>escapes[ch]);
const copy=Object.freeze({
  invite:{path:"/auth/invite",title:"Set your portal password",subject:"Your VSPH App Portal invitation",intro:"A VSPH App Portal account has been created for you.",action:"Choose a password using the button below.",button:"Set password",note:"This invitation link expires in 24 hours and can be used once. If you were not expecting this invitation, you can safely ignore this email."},
  reset:{path:"/auth/reset-password",title:"Reset your password",subject:"Reset your VSPH App Portal password",intro:"We received a request to reset the password for your VSPH App Portal account.",action:"Choose a new password using the button below.",button:"Reset password",note:"This link expires in 30 minutes and can be used once. If you did not request a password reset, you can safely ignore this email."},
  email_change:{path:"/auth/confirm-email",title:"Confirm your email address",subject:"Confirm your VSPH App Portal email address",intro:"We received a request to change the sign-in email for your VSPH App Portal account.",action:"Confirm this email address using the button below. You will need your current password.",button:"Confirm email address",note:"This link expires in 30 minutes and can be used once. If you did not request this change, you can safely ignore this email."}
});
function accountOrigin(origin) {
  const base=new URL(origin);
  if(base.origin!==origin||base.username||base.password||
      (base.protocol!=="https:"&&!(base.protocol==="http:"&&["localhost","127.0.0.1"].includes(base.hostname))))
    throw new Error("Invalid account link origin.");
  return base.origin;
}
export function accountLink(origin,purpose,token,namespace="") {
  if(!Object.hasOwn(copy,purpose)||typeof token!=="string"||!/^[0-9a-f]{64}$/.test(token))throw new Error("Invalid account link.");
  accountOrigin(origin);
  // Fragment stays out of request URLs/referrers; the SPA removes it immediately.
  if(namespace!==""&&namespace!=="/portal")throw new Error("Invalid portal namespace.");
  return `${origin}${namespace}${copy[purpose].path}#token=${token}`;
}
// First-party source: vsph-global/vsph-lms @ 4783781c, lms_core/email_utils.py
// render_resend_password_reset_email; CRM source vsph-global/crm-vsph @
// 0d316b56, backend/src/lib/email-templates.js. Exact shared table, navy header,
// typography, button, fallback link and footer. The original white artwork is
// bundled under the Portal-owned static namespace, independent of CRM/LMS.
export function accountEmail(config,{purpose,token,recipientEmail}) {
  const link=accountLink(config.origin,purpose,token,config.namespace);
  return brandedEmail(config,recipientEmail,copy[purpose],link);
}
const accessCopy=Object.freeze({
  membership_added:{title:"Organization membership added",subject:"VSPH App Portal: organization membership added",intro:"Your portal account was added to organization",note:"Membership alone does not grant application access."},
  membership_removed:{title:"Organization membership removed",subject:"VSPH App Portal: organization membership removed",intro:"Your portal account was removed from organization",note:"The organization-scoped application permissions associated with this membership no longer apply. Other permissions may still provide access."},
  grant_added:{title:"Application permission granted",subject:"VSPH App Portal: application permission granted",intro:"An application permission was granted for",note:"Access still depends on your account status, the application's availability and any required product setup."},
  grant_removed:{title:"Application permission revoked",subject:"VSPH App Portal: application permission revoked",intro:"An application permission was revoked for",note:"Other permissions may still provide access."}
});
const securityCopy=Object.freeze({
  password_changed:{title:"Password changed",subject:"VSPH App Portal: password changed",intro:"Your VSPH App Portal password has been changed."},
  password_reset:{title:"Password reset completed",subject:"VSPH App Portal: password reset completed",intro:"Your VSPH App Portal password reset has been completed."},
  email_changed:{title:"Email address changed",subject:"VSPH App Portal: email address changed",intro:"The sign-in email address for your VSPH App Portal account has been changed. This notice is being sent to your previous address."}
});
function label(value) {
  if(typeof value!=="string"||!value.trim()||Array.from(value).length>80||/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value))
    throw new Error("Invalid notice label.");
  return value;
}
// Completed-action notifications carry no credential, token, new email address,
// administrator identity, or internal identifiers. Open only the configured portal.
export function accountNotice(config,{purpose,recipientEmail,appName,organizationName}) {
  let content,kicker="Account security",footer="Automated account security message.";
  if(Object.hasOwn(securityCopy,purpose)){
    content={...securityCopy[purpose],action:"If you did not make this change, contact your organization’s administrator immediately.",
      note:"This is a security notification. No password or account recovery link is included.",button:"Open the portal"};
  }else if(Object.hasOwn(accessCopy,purpose)){
    const c=accessCopy[purpose];
    kicker="Portal access";footer="Automated portal access message.";
    const accessLabel=purpose.startsWith("membership_")?label(organizationName):
      label(appName)+(organizationName===undefined?" (direct permission)":" through "+label(organizationName));
    content={...c,intro:c.intro+" "+accessLabel+".",action:"If you have questions about this change, contact your organization’s administrator.",
      button:"Open the portal"};
  }else throw new Error("Invalid notice purpose.");
  return brandedEmail(config,recipientEmail,content,accountOrigin(config.origin)+"/",kicker,footer);
}
function brandedEmail(config,recipientEmail,c,link,kicker="Account security",footer="Automated account security message.") {
  if(!validMailbox(recipientEmail)||!validMailbox(config.from))throw new Error("Invalid email mailbox.");
  const href=escape(link),account=escape(recipientEmail),title=escape(c.title),intro=escape(c.intro),action=escape(c.action),button=escape(c.button),note=escape(c.note);
  const html=`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#ffffff;color:#334155;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;background:#ffffff">
<tr><td bgcolor="#001B44" style="background:#001B44;padding:30px 20px;text-align:center">
<img src="https://app.vsph.in/portal/branding/vsph-logo-white.png" alt="VSPH" width="200" style="display:block;width:200px;max-width:100%;height:auto;border:0;margin:0 auto;color:#ffffff;font:700 22px Arial,Helvetica,sans-serif">
<p style="color:#ffffff;margin:10px 0 0;font:600 14px/1.5 Arial,Helvetica,sans-serif">App Portal</p>
</td></tr>
<tr><td style="padding:28px 24px;font:16px/1.65 Arial,Helvetica,sans-serif;overflow-wrap:anywhere;word-break:break-word">
<p style="margin:0 0 12px;color:#0069C8;font-size:14px;font-weight:700">${escape(kicker)}</p>
<h1 style="margin:0 0 20px;color:#00255A;font-size:28px;font-weight:700;line-height:1.25">${title}</h1>
<p style="margin:0 0 16px">${intro}</p>
<p style="margin:0 0 16px"><strong>Account:</strong> ${account}</p>
<p style="margin:0 0 16px">${action}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr><td bgcolor="#00255A" style="background:#00255A;border-radius:4px"><a href="${href}" style="display:inline-block;border:1px solid #00255A;padding:12px 20px;color:#ffffff;font:600 16px/1.4 Arial,Helvetica,sans-serif;text-decoration:none">${button}</a></td></tr></table>
<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.65">${note}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse"><tr><td style="border-top:1px solid #D5DEE7;padding-top:18px;color:#334155;font:14px/1.6 Arial,Helvetica,sans-serif">If the button doesn't work, copy and paste this link into your browser:<br><a href="${href}" style="color:#0069C8;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere">${href}</a></td></tr></table>
</td></tr>
<tr><td bgcolor="#001B44" style="background:#001B44;padding:30px 20px;text-align:center;color:#bfcddd;font:13px/1.6 Arial,Helvetica,sans-serif"><p style="margin:0 0 8px;font-size:16px;font-weight:700;color:#ffffff">VSPH</p><p style="margin:0 0 6px">Innovation. Technology. People.</p><p style="margin:0 0 6px"><a href="https://vsph.in/" style="color:#9bc9ff;text-decoration:underline">vsph.in</a></p><p style="margin:0;font-size:12px">${escape(footer)}</p></td></tr>
</table></body></html>`;
  const text=["VSPH App Portal",c.title,c.intro,`Account: ${recipientEmail}`,c.action,link,c.note,footer,"https://vsph.in/"].join("\n\n");
  return {from:`VSPH <${config.from}>`,to:[recipientEmail],subject:c.subject,text,html};
}
export async function sendResend(message,apiKey,fetcher=fetch,eventId) {
  const body=JSON.stringify(message);
  const digest=createHash("sha256").update(body);
  // Link messages contain their unique token in the body. Completed notices
  // can legitimately have the same body on distinct committed changes.
  if(eventId!==undefined)digest.update("\0"+eventId);
  const idempotency=digest.digest("hex");
  const response=await fetcher("https://api.resend.com/emails",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
    headers:{Authorization:`Bearer ${apiKey}`,"Content-Type":"application/json","Idempotency-Key":`portal/${idempotency}`},body
  });
  if(!response.ok)throw new Error("Email could not be confirmed.");
  const result=await response.json();
  if(typeof result?.id!=="string"||!/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(result.id))throw new Error("Email could not be confirmed.");
}
export function accountMailer(config,transport) {
  const cfg=config.email||{enabled:false};
  // Test seam only via explicitly passed function, never environment. Local
  // configurations cannot dispatch real Resend requests even if constructed.
  if(cfg.enabled&&config.local&&typeof transport!=="function")throw new Error("Real email unavailable in local mode.");
  if(cfg.enabled&&typeof transport!=="function"&&!cfg.apiKey)throw new Error("Portal email not configured.");
  const send=transport||((message,eventId)=>sendResend(message,cfg.apiKey,fetch,eventId));
  return Object.freeze({enabled:cfg.enabled===true,async deliver(delivery){
    if(!cfg.enabled)return "failed";
    try {await send(accountEmail(cfg,delivery));return "accepted";} catch {return "failed";}
  },async notify(notice){
    if(!cfg.enabled)return "failed";
    try {await send(accountNotice(cfg,notice),randomUUID());return "accepted";} catch {return "failed";}
  }});
}

// Best-effort post-commit notices: do not delay the mutation response, retry an
// ambiguous send, or log its content. A notification cannot undo a committed
// mutation. Access/password recipients must still be active at the same
// address; the old-mailbox security alert intentionally omits that check.
export function queueAccountNotices(db,mailer,notices=[]) {
  if(!mailer.enabled||!notices.length)return;
  setImmediate(()=>void (async()=>{
    for(const notice of notices){
      try{
        if(notice.userId!==undefined){
          const current=await db.user.findUnique({where:{id:notice.userId},select:{active:true,email:true}});
          if(!current?.active||current.email!==notice.recipientEmail)continue;
        }
        await mailer.notify(notice);
      }catch{/* Best effort; never expose mail content or contradict a committed mutation. */}
    }
  })());
}
