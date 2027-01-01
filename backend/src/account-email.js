import { createHash } from "node:crypto";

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
export function accountLink(origin,purpose,token,namespace="") {
  if(!Object.hasOwn(copy,purpose)||typeof token!=="string"||!/^[0-9a-f]{64}$/.test(token))throw new Error("Invalid account link.");
  const base=new URL(origin);
  if(base.origin!==origin||base.username||base.password||
      (base.protocol!=="https:"&&!(base.protocol==="http:"&&["localhost","127.0.0.1"].includes(base.hostname))))
    throw new Error("Invalid account link origin.");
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
  if(!validMailbox(recipientEmail)||!validMailbox(config.from))throw new Error("Invalid email mailbox.");
  const c=copy[purpose];
  const link=accountLink(config.origin,purpose,token,config.namespace);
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
<p style="margin:0 0 12px;color:#0069C8;font-size:14px;font-weight:700">Account security</p>
<h1 style="margin:0 0 20px;color:#00255A;font-size:28px;font-weight:700;line-height:1.25">${title}</h1>
<p style="margin:0 0 16px">${intro}</p>
<p style="margin:0 0 16px"><strong>Account:</strong> ${account}</p>
<p style="margin:0 0 16px">${action}</p>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr><td bgcolor="#00255A" style="background:#00255A;border-radius:4px"><a href="${href}" style="display:inline-block;border:1px solid #00255A;padding:12px 20px;color:#ffffff;font:600 16px/1.4 Arial,Helvetica,sans-serif;text-decoration:none">${button}</a></td></tr></table>
<p style="margin:0 0 16px;color:#334155;font-size:14px;line-height:1.65">${note}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse"><tr><td style="border-top:1px solid #D5DEE7;padding-top:18px;color:#334155;font:14px/1.6 Arial,Helvetica,sans-serif">If the button doesn't work, copy and paste this link into your browser:<br><a href="${href}" style="color:#0069C8;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere">${href}</a></td></tr></table>
</td></tr>
<tr><td bgcolor="#001B44" style="background:#001B44;padding:30px 20px;text-align:center;color:#bfcddd;font:13px/1.6 Arial,Helvetica,sans-serif"><p style="margin:0 0 8px;font-size:16px;font-weight:700;color:#ffffff">VSPH</p><p style="margin:0 0 6px">Innovation. Technology. People.</p><p style="margin:0 0 6px"><a href="https://vsph.in/" style="color:#9bc9ff;text-decoration:underline">vsph.in</a></p><p style="margin:0;font-size:12px">Automated account security message.</p></td></tr>
</table></body></html>`;
  const text=["VSPH App Portal",c.title,c.intro,`Account: ${recipientEmail}`,c.action,link,c.note,"Automated account security message.","https://vsph.in/"].join("\n\n");
  return {from:`VSPH <${config.from}>`,to:[recipientEmail],subject:c.subject,text,html};
}
export async function sendResend(message,apiKey,fetcher=fetch) {
  const body=JSON.stringify(message);
  const idempotency=createHash("sha256").update(body).digest("hex");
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
  const send=transport||((message)=>sendResend(message,cfg.apiKey));
  return Object.freeze({enabled:cfg.enabled===true,async deliver(delivery){
    if(!cfg.enabled)return "failed";
    try {await send(accountEmail(cfg,delivery));return "accepted";} catch {return "failed";}
  }});
}
