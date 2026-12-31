import {CheckIcon} from '@phosphor-icons/react/Check'

export const MIN_PASSWORD_LENGTH=15
export const MAX_PASSWORD_LENGTH=1024
export const emptyPasswordChecks={length:false,match:false,email:false,different:false}
export function passwordChecks(password:string,confirm:string,current='',email=''){
  const local=email.split('@')[0].toLowerCase()
  return {
    length:Array.from(password).length>=MIN_PASSWORD_LENGTH&&password.length<=MAX_PASSWORD_LENGTH,
    match:password.length>0&&confirm.length>0&&password===confirm,
    email:password.length>0&&local.length>0&&!password.toLowerCase().includes(local),
    different:password.length>0&&current.length>0&&password!==current,
  }
}

// Adapted from the user-supplied 21st.dev PasswordStrength component: header,
// four segments and dashed-top square checklist. Count only actual locally
// verifiable policy criteria, not arbitrary composition or a strength score.
export default function PasswordRequirements({id,checks,accountChecks=false}:{id:string;checks:ReturnType<typeof passwordChecks>;accountChecks?:boolean}){
  const criteria=[
    {label:`At least ${MIN_PASSWORD_LENGTH} characters`,met:checks.length,kind:'length'},
    ...(accountChecks?[{label:'Does not include your email before @',met:checks.email,kind:'email'},{label:'Different from current password',met:checks.different,kind:'different'}]:[]),
    {label:'Passwords match',met:checks.match,kind:'match'},
  ]
  const metCount=criteria.filter(c=>c.met).length,all=metCount===criteria.length
  const activeSegments=Math.round(4*metCount/criteria.length)
  return <div id={id} className="password-requirements" data-complete={all}>
    <div className="password-requirements-header">
      <span>Password requirements</span>
      <strong role="status" aria-live="polite" aria-atomic="true">{metCount} of {criteria.length} met</strong>
    </div>
    <div className="password-requirements-meter" aria-hidden="true">{[0,1,2,3].map(step=><span key={step} data-active={step<activeSegments}/>)}</div>
    <ul className="password-check-list" aria-label="Password requirements">
      {criteria.map(({label,met,kind})=><li key={kind} data-rule={kind} data-met={met}>
        <span className="password-check-box" aria-hidden="true"><CheckIcon size={11} weight="bold"/></span>
        <span>{label}<span className="admin-sr-only">{met?': met':': not yet met'}</span></span>
      </li>)}
    </ul>
    {!accountChecks&&<p className="admin-help">Avoid the part of your email before @.</p>}
  </div>
}
