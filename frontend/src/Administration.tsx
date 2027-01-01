import { portalHref, portalAsset } from "./portal-routes"
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type MouseEvent, type KeyboardEvent, type ChangeEvent, type ReactNode } from 'react'
import { CheckIcon } from '@phosphor-icons/react/Check'
import { ArrowRightIcon } from '@phosphor-icons/react/ArrowRight'
import { XIcon } from '@phosphor-icons/react/X'
import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft'
import { CopyIcon } from '@phosphor-icons/react/Copy'
import { EyeIcon } from '@phosphor-icons/react/Eye'
import { EyeSlashIcon } from '@phosphor-icons/react/EyeSlash'
import { SquaresFourIcon } from '@phosphor-icons/react/SquaresFour'
import AccountAvatar from './SharedAccountAvatar'
import OrganizationMark from './OrganizationMark'
import BounceCheckbox from './BounceCheckbox'
import AdminEmptyIllustration from './AdminEmptyIllustration'
import AdminRecordExport from './AdminRecordExport'
import AdminBulkStatus, {buildBulkSelection,bulkConfirmation,bulkResultMessage} from './AdminBulkStatus'
import AdminFilterToolbar, {buildAdminFilterModel,matchingKeys,emptyFilterView,type AdminFilterModel,type AdminFilterView} from './AdminFilters'
import { getManagement, managementError, performManagement, type StatusUndo,type EntityDates, type ManagedApp, type ManagedUser, type ManagementAction, type ManagementResult, type ManagementSnapshot, type Organization } from './admin-api'
import { getSession, isDynamicAppKey, isLaunchDestination, isRegistryKey, PortalActorMismatchError, PortalApiError, type AuthenticatedSession, type PortalRole, type PortalSession } from './portal-api'
import { adminAppKey, adminApplicationRoute, adminOrganizationId, adminOrganizationRoute, adminSectionRoute, adminUserId, adminUserRoute, type AdminRoute } from './portal-routes'
const roleNames: Record<PortalRole,string> = {superadmin:'Super admin',admin:'Admin',user:'User'}
function sameLease(first:AuthenticatedSession, second:PortalSession): second is AuthenticatedSession {
  return second.authenticated && second.user.role==='superadmin' && !second.user.must_change_password &&
    first.user.id===second.user.id && first.csrf_token===second.csrf_token && first.user.role===second.user.role
}
function identity(user:ManagedUser) { return user.display_name ?? user.email }
function AccountIdentity({user,children}: {user:ManagedUser;children:ReactNode}) {
  return <div className="admin-identity admin-account-identity"><AccountAvatar userId={user.id}/><div className="admin-identity-text">{children}</div></div>
}
function OrganizationIdentity({org,children}: {org:Organization;children:ReactNode}) {
  return <div className="admin-identity admin-organization-identity"><OrganizationMark organization={org}/><div className="admin-identity-text">{children}</div></div>
}

function AdminLink({target,navigate,children}: {target:AdminRoute;navigate:(route:AdminRoute)=>void;children:ReactNode}) {
  return <a className="admin-entity-link" href={portalHref(target)} onClick={event=>{if(event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){event.preventDefault();navigate(target)}}}>{children}</a>
}
function rowNavigate(event:MouseEvent<HTMLTableRowElement>,target:AdminRoute,navigate:(route:AdminRoute)=>void) {
  if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||window.getSelection()?.toString())return
  if(event.target instanceof Element&&event.target.closest('a,button,input,select,textarea,label,[role=button],[role=checkbox],.admin-selection-cell'))return
  navigate(target)
}
function MetadataItem({label,children}: {label:string;children:ReactNode}) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}
const dateFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'})
function RecordDate({value}: {value:string|null}) {
  return value?<time dateTime={value} title={value}>{dateFormat.format(new Date(value))}</time>:'Not recorded'
}
function DateMetadata({entity}: {entity:EntityDates}) {
  return <><MetadataItem label="Created"><RecordDate value={entity.created_at}/></MetadataItem><MetadataItem label="Updated"><RecordDate value={entity.updated_at}/></MetadataItem></>
}
function Status({enabled,label}: {enabled:boolean;label?:string}) { return <span className={`admin-status ${enabled?'admin-status-active':'admin-status-inactive'}`}>{label ?? (enabled?'Active':'Disabled')}</span> }
function AppMark({app}: {app:ManagedApp}) { return app.key==='crm'||app.key==='lms' ? <img src={portalAsset(`/branding/vsph-${app.key}-app.svg`)} className="admin-app-mark" width="28" height="28" alt=""/> : <span className="admin-app-mark admin-app-mark-neutral"><SquaresFourIcon aria-hidden="true" size={22}/></span> }
function AppIdentity({app}: {app:ManagedApp}) { return <div className="admin-app-cell"><AppMark app={app}/><div><strong>{app.name}</strong>{app.description&&<small>{app.description}</small>}</div></div> }
function ActionButton({children,onClick,disabled=false,danger=false,label}: {children:ReactNode;onClick:()=>void;disabled?:boolean;danger?:boolean;label?:string}) {
  return <button type="button" className={danger?'admin-link-action admin-danger-text':'admin-link-action'} onClick={onClick} disabled={disabled} aria-label={label}>{children}</button>
}
function PageHeader({title,description,action,actionLabel,disabled,exportControl}: {title:string;description?:string;action?:()=>void;actionLabel?:string;disabled:boolean;exportControl?:ReactNode}) {
  return <div className="admin-page-header"><div><h1 id="administration-heading" tabIndex={-1}>{title}</h1>{description&&<p>{description}</p>}</div>{(action||exportControl)&&<div className="admin-page-actions">{action&&<button className="admin-primary" type="button" disabled={disabled} onClick={action}>{actionLabel}</button>}{exportControl}</div>}</div>
}
function SelectionCheckbox({label,checked,mixed=false,onChange,disabled=false}: {label:string;checked:boolean;mixed?:boolean;onChange:(checked:boolean)=>void;disabled?:boolean}) {
  const id=useId()
  return <BounceCheckbox id={id} label={label} checked={checked} onChange={onChange} disabled={disabled} iconOnly indeterminate={mixed}/>
}
type TableSelection = {keys:Set<string>;total:number;all:boolean;mixed:boolean;setAll:(checked:boolean)=>void;setOne:(key:string,checked:boolean)=>void}
function Table({caption,headings,children,selection,selectionLabel,model,view,changeView,bulkToolbar}: {caption:string;headings:string[];children:ReactNode;selection:TableSelection;selectionLabel:string;model:AdminFilterModel;view:AdminFilterView;changeView:(view:AdminFilterView)=>void;bulkToolbar?:ReactNode}) {
  const hint=useId(),card=useRef<HTMLDivElement>(null)
  const narrowed=Boolean(view.query.trim()||view.filters.length)
  const visibleSelectionLabel=narrowed?selectionLabel.replace("Select all ","Select all matching "):selectionLabel
  function clearMissing(){changeView(emptyFilterView());requestAnimationFrame(()=>card.current?.querySelector<HTMLInputElement>("input[type=search]")?.focus())}
  return <div className="admin-list-card" ref={card}>
    <AdminFilterToolbar model={model} view={view} change={changeView} resultCount={selection.total}/>
    {bulkToolbar}
    <p className="admin-table-hint admin-help" id={hint}>Scroll sideways to see all columns.</p><p className="admin-sr-only" role="status">{selection.keys.size} selected</p>
    <div className="admin-table-wrap" role="region" aria-label={caption} aria-describedby={hint} tabIndex={0}><table data-record-table={model.noun}>
      <caption className="admin-sr-only">{caption}</caption>
      <colgroup><col/>{headings.map(heading=><col key={heading}/>)}</colgroup>
      <thead><tr><th scope="col" className="admin-selection-cell"><SelectionCheckbox label={visibleSelectionLabel} checked={selection.all} mixed={selection.mixed} disabled={!selection.total} onChange={selection.setAll}/></th>{headings.map(h=><th key={h} scope="col">{h}</th>)}</tr></thead>
      <tbody>{selection.total?children:null}</tbody>
    </table></div>
    {!selection.total&&<div className="admin-no-results"><h2>No matching results</h2><button type="button" className="admin-secondary" onClick={clearMissing}>Clear filters</button></div>}
  </div>
}

function ListEmpty({kind,action,disabled}: {kind:EntityForm['kind'];action:()=>void;disabled:boolean}) {
  const label=kind==='organization'?'Add organization':kind==='application'?'Add app':'Create user'
  return <section className="admin-list-empty" aria-label={kind==='organization'?'No organizations':kind==='application'?'No applications':'No users'}><AdminEmptyIllustration kind={kind}/><h2>{kind==='organization'?'Create your first organization':kind==='application'?'Add your first application':'Create your first user'}</h2><p>{kind==='organization'?'Group users and set app availability.':kind==='application'?'Register an application’s portal entry path.':'Create an account, then assign app access.'}</p><button className="admin-primary" type="button" disabled={disabled} onClick={action}>{label}</button></section>
}
function Empty({children}: {children:ReactNode}) { return <div className="admin-empty"><p>{children}</p></div> }

type EntityForm = {kind:'organization'|'application'|'user'}
type Confirmation = {kind:'confirm';title:string;description:string;button:string;action:ManagementAction;success:string;danger?:boolean;records?:string[];bulkScope?:string}
type Credential = {kind:'credential';user:ManagedUser;temporaryPassword:string}
type Invitation={kind:'invitationResult';user:ManagedUser;status:'accepted'|'failed'}
type Modal = EntityForm|Confirmation|Credential|Invitation
type DialogState = { route:AdminRoute; modal:Modal }
type ConfirmAction = (confirmation:Omit<Confirmation,'kind'>)=>void
type RunAction = (action:ManagementAction,success:string,close?:boolean)=>Promise<void>
function organizationStatusChange(o:Organization): Omit<Confirmation,'kind'> {
  return {title:o.enabled?'Disable organization?':'Enable organization?',description:o.enabled?`Disable ${o.name}? Organization-scoped access becomes inactive until reenabled. Direct or other organization grants remain.`:`Enable ${o.name}? Retained organization memberships, availability and grants become eligible again if the user and app are active.`,button:o.enabled?'Disable':'Enable',action:{kind:'updateOrganization',id:o.id,data:{enabled:!o.enabled}},success:o.enabled?'Organization disabled.':'Organization enabled.',danger:o.enabled}
}
function appStatusChange(a:ManagedApp): Omit<Confirmation,'kind'> {
  return {title:a.enabled?'Disable app?':'Enable app?',description:a.enabled?`Disable ${a.name}? The app will disappear from authorized launcher lists until reenabled. Existing grants are retained. The product itself is not disabled.`:`Enable ${a.name}? The configured entry path becomes launchable for eligible accounts. This does not verify product deployment or sign users into it.`,button:a.enabled?'Disable':'Enable',action:{kind:'updateApp',key:a.key,data:{enabled:!a.enabled}},success:a.enabled?'Application disabled.':'Application enabled.',danger:a.enabled}
}


function Dialog({title,children,busy,close}: {title:string;children:ReactNode;busy:boolean;close:()=>void}) {
  const ref=useRef<HTMLDialogElement>(null), heading=useId()
  useEffect(()=>{
    const dialog=ref.current, opener=document.activeElement instanceof HTMLElement?document.activeElement:null
    if(dialog && !dialog.open) dialog.showModal()
    return ()=>{if(dialog?.open)dialog.close();if(opener?.isConnected)opener.focus();else document.getElementById("administration-heading")?.focus()}
  },[])
  return <dialog className="admin-dialog" ref={ref} aria-labelledby={heading} onCancel={event=>{event.preventDefault();if(!busy)close()}}>
    <div className="admin-dialog-header"><h2 id={heading}>{title}</h2><button type="button" className="admin-icon-button" onClick={close} disabled={busy} aria-label="Close dialog"><XIcon aria-hidden="true"/></button></div>{children}
  </dialog>
}

function Field({name,label,defaultValue='',value,onChange,placeholder,type='text',required=false,help,error,immutable=false,multiline=false}: {name:string;label:string;defaultValue?:string;value?:string;onChange?:(value:string)=>void;placeholder?:string;type?:string;required?:boolean;help?:string;error?:string;immutable?:boolean;multiline?:boolean}) {
  const fieldId=useId(), description=[help?fieldId+'-help':null,error?fieldId+'-error':null].filter(Boolean).join(' ')||undefined
  const props={id:fieldId,name,placeholder,...(value===undefined?{defaultValue}:{value,onChange:(event:ChangeEvent<HTMLInputElement|HTMLTextAreaElement>)=>onChange?.(event.target.value)}),required,readOnly:immutable, 'aria-invalid':Boolean(error),'aria-describedby':description}
  return <div className="admin-field"><label htmlFor={fieldId}>{label}</label>{multiline?<textarea {...props} rows={3}/>:<input {...props} type={type} autoComplete={type==='email'?'email':'off'} spellCheck={name!=='key'&&name!=='launch_path'}/>}
    {help && <p id={fieldId+'-help'} className="admin-help">{help}</p>}{error && <p id={fieldId+'-error'} className="admin-error" role="alert">{error}</p>}
  </div>
}
function validText(s:string,limit:number) { return Array.from(s.normalize("NFC")).length<=limit && !/[<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s) }
function validName(s:string,limit:number) { return s.length>0 && /\p{L}/u.test(s) && validText(s,limit) }
function RoleField({role,setRole,disabled,originalRole,own=false}: {role:PortalRole;setRole:(role:PortalRole)=>void;disabled:boolean;originalRole?:PortalRole;own?:boolean}) {
  const roleId=useId()
  return <div className="admin-field"><label htmlFor={roleId}>Portal role</label><select id={roleId} value={role} onChange={event=>setRole(event.target.value as PortalRole)} disabled={disabled}><option value="user">User</option><option value="admin">Admin</option><option value="superadmin">Super admin</option></select><p className="admin-help">{role==='superadmin'?'Super admins can manage all portal organizations, users and applications, and access every enabled app.':'Users and admins access only explicitly granted applications.'}</p>{own&&<p className="admin-help">You cannot change your own role or disable your own account.</p>}{originalRole&&originalRole!==role&&<p className="admin-inline-note">Changing this role signs the user out. The selected role’s permissions apply on sign-in.</p>}</div>
}


// User-supplied TagsSelector interaction: a selected chip moves to a dedicated
// slot, with removal and remaining options below. A role is a single choice,
// not an arbitrary tag or an implicit grant.
const roleOptions:PortalRole[]=['user','admin','superadmin']
function RoleTags({selected,setSelected,disabled,error}: {selected:PortalRole|null;setSelected:(role:PortalRole|null)=>void;disabled:boolean;error?:string}) {
  const group=useRef<HTMLDivElement>(null),title=useId(),hint=useId(),errorId=useId()
  function choose(value:PortalRole|null) {
    setSelected(value)
    requestAnimationFrame(()=>group.current?.querySelector<HTMLButtonElement>(`[data-role-option="${value??'user'}"]`)?.focus({preventScroll:true}))
  }
  function keydown(event:KeyboardEvent<HTMLButtonElement>,role:PortalRole) {
    const index=roleOptions.indexOf(role)
    let next:PortalRole|undefined
    if(event.key==='ArrowRight'||event.key==='ArrowDown')next=roleOptions[(index+1)%roleOptions.length]
    if(event.key==='ArrowLeft'||event.key==='ArrowUp')next=roleOptions[(index+roleOptions.length-1)%roleOptions.length]
    if(event.key==='Home')next=roleOptions[0]
    if(event.key==='End')next=roleOptions[roleOptions.length-1]
    if(next){event.preventDefault();choose(next)}
  }
  function choice(role:PortalRole) {
    return <button key={role} type="button" role="radio" aria-checked={selected===role} data-role-option={role} tabIndex={(selected??'user')===role?0:-1} className="admin-role-chip" disabled={disabled} onClick={()=>choose(role)} onKeyDown={event=>keydown(event,role)}>{roleNames[role]}</button>
  }
  return <div className="admin-role-tags"><span id={title} className="admin-step-label">Portal role</span>
    <div className="admin-role-group" role="radiogroup" aria-labelledby={title} aria-required="true" aria-invalid={Boolean(error)} aria-describedby={error?`${hint} ${errorId}`:hint} ref={group}>
      <div className="admin-role-selected">{selected?<div className="admin-role-selected-chip" key={selected}>{choice(selected)}<button type="button" className="admin-role-clear" disabled={disabled} aria-label={`Remove ${roleNames[selected]} role selection`} onClick={()=>choose(null)}><XIcon size={16} aria-hidden="true"/></button></div>:<span className="admin-help">Choose a role</span>}</div>
      <div className="admin-role-available">{roleOptions.filter(role=>role!==selected).map(choice)}</div>
    </div>
    <p className="admin-help" id={hint}>{selected==='superadmin'?'Manage portal users, organizations and apps; access every enabled app.':selected?'Only explicitly granted apps are available.':'Select the permissions this account should have.'}</p>
    {error&&<p className="admin-error" role="alert" id={errorId}>{error}</p>}
  </div>
}

// Interaction adapted from the user-supplied PrequelUI Animate multi-step
// form (MIT, https://prequeluianimate.terravidhal.me). CSS/Phosphor retain the
// portal palette, accessible step navigation and reduced-motion behavior.
type CreationValues = {name:string;key:string;description:string;launch_path:string;email:string;display_name:string}
function EntityCreate({kind,busy,error,close,run,emailEnabled}: {kind:EntityForm['kind'];busy:boolean;error:string|null;close:()=>void;run:RunAction;emailEnabled:boolean}) {
  const [values,setValues]=useState<CreationValues>({name:'',key:'',description:'',launch_path:'',email:'',display_name:''})
  const [role,setRole]=useState<PortalRole|null>('user'),[step,setStep]=useState(0),[direction,setDirection]=useState(1),[sendInviteChoice,setSendInvite]=useState<boolean|null>(null)
  // Default to the configured secure invitation; manual credentials require an explicit choice.
  const sendInvite=emailEnabled&&(sendInviteChoice??true)
  const [errors,setErrors]=useState<Record<string,string>>({})
  const stepBody=useRef<HTMLDivElement>(null), formRef=useRef<HTMLFormElement>(null),moved=useRef(false)
  const steps=kind==='application'?['App details','Entry path']:kind==='user'?['Account details','Portal role']:['Organization details']
  const last=step===steps.length-1, title=kind==='organization'?'Add organization':kind==='application'?'Add app':'Create user'
  function goStep(next:number) {
    if(busy||next<0||next>=steps.length||next===step)return
    moved.current=true;setDirection(next>step?1:-1);setErrors({});setStep(next)
  }
  useLayoutEffect(()=>{
    if(moved.current){stepBody.current?.querySelector<HTMLElement>('input:not([disabled]),textarea:not([disabled]),[role=radio][tabindex="0"]')?.focus({preventScroll:true});moved.current=false}
  },[step])
  function update(key:keyof CreationValues,value:string) {setValues(previous=>({...previous,[key]:value}));setErrors(previous=>({...previous,[key]:''}))}
  function field(key:keyof CreationValues,label:string,options:Partial<Parameters<typeof Field>[0]>={}) {
    return <Field key={key} name={key} label={label} value={values[key]} onChange={value=>update(key,value)} error={errors[key]} {...options}/>
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(busy)return
    const {name,key,description,launch_path,email,display_name}=Object.fromEntries(Object.entries(values).map(([k,v])=>[k,v.trim()])) as CreationValues
    const invalid:Record<string,string>={}
    if(kind==='organization'||(kind==='application'&&step===0)){
      if(!validName(name,80))invalid.name='Enter a name containing a letter (up to 80 characters).'
      if(kind==='organization'?!isRegistryKey(key):!isDynamicAppKey(key))invalid.key=kind==='organization'?'Use 2–64 lowercase letters, numbers or hyphens, starting with a letter.':'Use a unique, non-reserved lowercase key (2–64 characters).'
      if(kind==='application'&&!validText(description,240))invalid.description='Use plain text, up to 240 characters.'
    }else if(kind==='application'){
      if(!isLaunchDestination(key,launch_path))invalid.launch_path='Use a safe portal path starting with the app key and ending in /login.'
    }else if(step===0){
      if(!email||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))invalid.email='Enter a valid email address.'
      if(!validName(display_name,100))invalid.display_name='Enter a name containing a letter (up to 100 characters).'
    }else if(!role)invalid.role='Choose a portal role.'
    if(Object.keys(invalid).length){
      setErrors(invalid);const first=Object.keys(invalid)[0]
      if(first==='role')stepBody.current?.querySelector<HTMLButtonElement>('[role=radio][tabindex="0"]')?.focus()
      else {const input=formRef.current?.elements.namedItem(first);if(input instanceof HTMLElement)input.focus()}
      return
    }
    if(!last){goStep(step+1);return}
    if(kind==='organization')await run({kind:'createOrganization',data:{name,key}},'Organization added.',true)
    else if(kind==='application')await run({kind:'createApp',data:{name,key,description,launch_path}},'Application added. Enable it when its entry path is ready.',true)
    else if(role)await run({kind:'createUser',data:{email,display_name,role,...(emailEnabled&&sendInvite?{send_invitation:true}:{})}},'User created.',true)
  }
  return <Dialog title={title} busy={busy} close={close}><form className="admin-dialog-form admin-creation-form" ref={formRef} onSubmit={submit} noValidate>
    {steps.length>1&&<div className="admin-step-progress">
      <div className="admin-step-caption"><span>Step {step+1} of {steps.length}</span><span>{steps[step]}</span></div>
      <div className="admin-step-track" role="progressbar" aria-label="Form progress" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={step+1} aria-valuetext={`Step ${step+1} of ${steps.length}`}><span style={{transform:`scaleX(${(step+1)/steps.length})`}}/></div>
      <ol className="admin-step-markers">{steps.map((label,index)=><li key={label}><button type="button" disabled={busy||index>=step} aria-current={index===step?'step':undefined} aria-label={`Step ${index+1}: ${label}`} data-state={index<step?'complete':index===step?'current':'upcoming'} onClick={()=>goStep(index)}><span>{index<step?<CheckIcon size={14} aria-hidden="true"/>:index+1}</span>{label}</button></li>)}</ol>
      <p className="admin-sr-only" aria-live="polite">Step {step+1} of {steps.length}: {steps[step]}</p>
    </div>}
    <fieldset disabled={busy} className="admin-form-fields"><div className="admin-step-body" key={step} data-direction={direction>0?'forward':'back'} ref={stepBody}>
      {kind==='organization'?<>
        {field('name','Organization name',{required:true})}
        {field('key','Organization key',{required:true,placeholder:'example-team',help:'Lowercase letters, numbers and hyphens. Cannot be changed later.'})}
      </>:kind==='application'?step===0?<>
        {field('name','App name',{required:true})}
        {field('key','App key',{required:true,placeholder:'reports',help:'Lowercase letters, numbers and hyphens. Cannot be changed later.'})}
        {field('description','Description (optional)',{multiline:true})}
      </>:<>
        {field('launch_path','Portal entry path',{required:true,placeholder:`/${values.key.trim()}/login`,help:`Start with /${values.key.trim()} and end with /login.`})}
        <p className="admin-help">New apps start disabled. Registration does not deploy a product.</p>
      </>:step===0?<>
        {field('email','Email',{type:'email',required:true})}
        {field('display_name','Display name',{required:true})}
      </>:<>
        <RoleTags selected={role} setSelected={value=>{setRole(value);setErrors(previous=>({...previous,role:''}))}} disabled={busy} error={errors.role}/>
        {emailEnabled?<fieldset className="admin-invite-options"><legend>Account setup</legend><label className="theme-option" data-current={sendInvite}><input type="radio" name="account-delivery" checked={sendInvite} onChange={()=>setSendInvite(true)} disabled={busy}/>Send invitation email</label><label className="theme-option" data-current={!sendInvite}><input type="radio" name="account-delivery" checked={!sendInvite} onChange={()=>setSendInvite(false)} disabled={busy}/>Temporary password</label><p className="admin-help">{sendInvite?'Create and invite sends a secure setup link to this email address. The account holder sets their own password.':'A temporary password is shown once. The account holder must change it. No email is sent.'}</p></fieldset>:<p className="admin-help admin-create-credential-note">A temporary password is generated. The account holder must change it. No email is sent.</p>}
      </>}
    </div></fieldset>
    {error&&<p className="admin-error" role="alert">{error}</p>}
    <div className="admin-dialog-actions"><button type="button" className="admin-secondary" disabled={busy} onClick={()=>step>0?goStep(step-1):close()}>{step>0?<><ArrowLeftIcon aria-hidden="true" size={16}/>Back</>:'Cancel'}</button><button type="submit" className="admin-primary" disabled={busy}>{busy?'Saving…':last?(kind==='user'&&emailEnabled&&sendInvite?'Create and invite':title):<>Continue<ArrowRightIcon aria-hidden="true" size={16}/></>}</button></div>
  </form></Dialog>
}

function CredentialResult({modal,close}: {modal:Credential;close:()=>void}) {
  const [show,setShow]=useState(false),[copyStatus,setCopyStatus]=useState('')
  useEffect(()=>{
    function hidden(){if(document.visibilityState==='hidden')close()}
    document.addEventListener('visibilitychange',hidden)
    window.addEventListener('pagehide',close)
    return ()=>{document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',close)}
  },[close])
  async function copy() {
    try {await navigator.clipboard.writeText(modal.temporaryPassword);setCopyStatus('Copied.')}
    catch {setShow(true);setCopyStatus('Couldn’t copy automatically. Select and copy the password.')}
  }
  return <Dialog title="User created" busy={false} close={close}>
    <p className="admin-inline-note">Shown only once. Share this temporary password securely with the account holder. They must change it before using the portal. No email has been sent.</p>
    <div className="admin-field"><label htmlFor="created-email">Email</label><input id="created-email" readOnly value={modal.user.email}/></div>
    <div className="admin-field"><label htmlFor="temporary-password">Temporary password</label><div className="admin-password-input"><input id="temporary-password" value={modal.temporaryPassword} readOnly autoComplete="off" type={show?'text':'password'}/><button type="button" className="admin-reveal" aria-pressed={show} aria-controls="temporary-password" aria-label={show?'Hide temporary password':'Show temporary password'} onClick={()=>setShow(value=>!value)}>{show?<EyeSlashIcon aria-hidden="true"/>:<EyeIcon aria-hidden="true"/>}</button></div></div>
    <button className="admin-secondary" type="button" onClick={()=>void copy()}><CopyIcon aria-hidden="true"/> Copy temporary password</button>
    <p className="admin-help" role="status">{copyStatus}</p>
    <div className="admin-dialog-actions"><button type="button" className="admin-primary" onClick={close}>Done</button></div>
  </Dialog>
}

function InvitationResult({modal,close}:{modal:Invitation;close:()=>void}){
  return <Dialog title="User created" busy={false} close={close}>
    <p className={modal.status==='accepted'?'admin-inline-note':'admin-error'} role={modal.status==='accepted'?'status':'alert'}>{modal.status==='accepted'?'Invitation submitted. The account holder can set a password using the email link.':'Account created, but the invitation could not be confirmed. You can resend the invitation from the user’s record.'}</p>
    <div className="admin-field"><label htmlFor="invited-email">Email</label><input id="invited-email" readOnly value={modal.user.email}/></div>
    <div className="admin-dialog-actions"><button className="admin-primary" type="button" onClick={close}>Done</button></div>
  </Dialog>
}
function AddAssociation({label,options,button,disabled,add}: {label:string;options:{value:string;text:string}[];button:string;disabled:boolean;add:(value:string)=>void}) {
  const field=useId(), [selected,setSelected]=useState('')
  const valid=options.some(o=>o.value===selected)
  return <form className="admin-association-add" onSubmit={e=>{e.preventDefault();if(valid&&!disabled)add(selected)}}>
    <div className="admin-field"><label htmlFor={field}>{label}</label><select id={field} value={valid?selected:''} disabled={disabled||!options.length} onChange={e=>setSelected(e.target.value)}><option value="">{options.length?'Select an option':'No eligible options'}</option>{options.map(o=><option key={o.value} value={o.value}>{o.text}</option>)}</select></div>
    <button type="submit" className="admin-secondary" disabled={disabled||!valid}>{button}</button>
  </form>
}
function AssociationList({children,empty}: {children:ReactNode[];empty:string}) {
  return children.length?<ul className="admin-association-list">{children}</ul>:<p className="admin-help">{empty}</p>
}

function OrganizationAssociations({org,data,disabled,run,confirm}: {org:Organization;data:ManagementSnapshot;disabled:boolean;run:RunAction;confirm:ConfirmAction}) {
  const members=data.users.filter(u=>data.memberships.some(m=>m.organization_id===org.id&&m.user_id===u.id))
  const available=data.apps.filter(a=>data.organization_apps.some(link=>link.organization_id===org.id&&link.app_key===a.key))
  return <>    <div className="admin-user-access"><h2>Organization access</h2><p className="admin-help">Membership and app availability do not grant access. Grant access from the user’s edit page.</p>
    <div className="admin-detail-grid">
      <div><h3>Members</h3><AssociationList empty="No members added.">{members.map(u=><li key={u.id}><AccountIdentity user={u}><span>{identity(u)} {!u.active&&<small> (Disabled)</small>}</span></AccountIdentity><ActionButton danger disabled={disabled} label={`Remove ${identity(u)}`} onClick={()=>confirm({title:'Remove member?',description:`Remove ${identity(u)} from ${org.name}? This also permanently removes that member’s organization-scoped grants here; direct grants remain.`,button:'Remove member',action:{kind:'membership',orgId:org.id,userId:u.id,add:false},success:'Membership removed.',danger:true})}>Remove</ActionButton></li>)}</AssociationList>
      <AddAssociation label="Add a member" button="Add member" disabled={disabled||!org.enabled} options={data.users.filter(u=>u.active&&!members.some(m=>m.id===u.id)).map(u=>({value:String(u.id),text:identity(u)}))} add={value=>void run({kind:'membership',orgId:org.id,userId:Number(value),add:true},'Member added.')}/></div>
      <div><h3>Available apps</h3><AssociationList empty="No apps made available.">{available.map(a=><li key={a.key}><span>{a.name}<small>{a.enabled?'':' (Disabled)'}</small></span><ActionButton danger disabled={disabled||!isRegistryKey(a.key)} label={`Remove availability of ${a.name}`} onClick={()=>confirm({title:'Remove app availability?',description:`Remove ${a.name} from ${org.name}? This permanently removes scoped grants for this organization and app. Direct or other organization grants remain.`,button:'Remove availability',action:{kind:'organizationApp',orgId:org.id,appKey:a.key,add:false},success:'App availability removed.',danger:true})}>Remove</ActionButton></li>)}</AssociationList>
      <AddAssociation label="Make an app available" button="Add app" disabled={disabled||!org.enabled} options={data.apps.filter(a=>isRegistryKey(a.key)&&a.launch_path!==null&&!available.some(v=>v.key===a.key)).map(a=>({value:a.key,text:a.name+(a.enabled?'':' (Disabled)')}))} add={value=>void run({kind:'organizationApp',orgId:org.id,appKey:value,add:true},'App made available. No access granted yet.')}/></div>
    </div>
    </div></>
}

type EditableRecord = {kind:'organization';entity:Organization}|{kind:'application';entity:ManagedApp}
function RecordDetail({record,data,disabled,run,confirm,cancel}: {record:EditableRecord;data:ManagementSnapshot;disabled:boolean;run:RunAction;confirm:ConfirmAction;cancel:()=>void}) {
  const entity=record.entity,org=record.kind==='organization'?record.entity:undefined,app=record.kind==='application'?record.entity:undefined
  const [name,setName]=useState(entity.name),[description,setDescription]=useState(app?.description??''),[path,setPath]=useState(app?.launch_path??'')
  const [errors,setErrors]=useState<Record<string,string>>({})
  const builtin=app?.builtin===true
  const dirty=name.trim()!==entity.name||Boolean(app&&(description.trim()!==app.description||(!builtin&&path.trim()!==(app.launch_path??''))))
  const blockAccess=disabled||dirty
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(disabled||!dirty)return
    const form=event.currentTarget, nextName=name.trim(), nextDescription=description.trim(), nextPath=path.trim()
    const invalid:Record<string,string>={}
    if(!validName(nextName,80))invalid.name='Enter a name containing a letter (up to 80 characters).'
    if(app&&!validText(nextDescription,240))invalid.description='Use plain text, up to 240 characters.'
    if(app&&!builtin&&!isLaunchDestination(app.key,nextPath))invalid.launch_path='Use a safe portal path starting with the app key and ending in /login.'
    if(Object.keys(invalid).length){setErrors(invalid);const input=form.elements.namedItem(Object.keys(invalid)[0]);if(input instanceof HTMLElement)input.focus();return}
    setErrors({})
    if(org)await run({kind:'updateOrganization',id:org.id,data:{name:nextName}},'Organization updated.')
    else if(app)await run({kind:'updateApp',key:app.key,data:{name:nextName,description:nextDescription,...(builtin?{}:{launch_path:nextPath})}},'Application updated.')
  }
  const memberCount=org?data.memberships.filter(m=>m.organization_id===org.id).length:0
  const availableCount=org?data.organization_apps.filter(link=>link.organization_id===org.id).length:0
  const orgCount=app?data.organization_apps.filter(link=>link.app_key===app.key).length:0
  const grants=app?data.grants.filter(grant=>grant.app_key===app.key):[]
  const direct=grants.filter(grant=>grant.organization_id===null).length
  return <section className="admin-user-page" aria-label={org?`${org.name} organization resources`:`${entity.name} application details`}>
    <div className="admin-detail-heading">{org?<OrganizationIdentity org={org}><h2>{org.name}</h2></OrganizationIdentity>:app&&<div className="admin-app-cell"><AppMark app={app}/><div><h2>{app.name}</h2>{app.description&&<p className="admin-help">{app.description}</p>}</div></div>}
      <div className="admin-user-status"><Status enabled={entity.enabled&&(!app||app.launch_path!==null)} label={app?.launch_path===null?'Unconfigured':undefined}/><button type="button" className={entity.enabled?'admin-danger':'admin-secondary'} disabled={blockAccess||Boolean(app&&(!isRegistryKey(app.key)||(!app.enabled&&app.launch_path===null)))} onClick={()=>{if(org)confirm(organizationStatusChange(org));else if(app)confirm(appStatusChange(app))}}>{entity.enabled?'Disable':'Enable'} {org?'organization':'app'}</button></div>
    </div>
    <dl className="admin-entity-metadata admin-record-metadata">{org?<><MetadataItem label="Members">{memberCount}</MetadataItem><MetadataItem label="Available apps">{availableCount}</MetadataItem></>:app&&<>
      <MetadataItem label="Portal entry path"><code>{app.launch_path??'Not configured'}</code></MetadataItem><MetadataItem label="Organizations with availability">{orgCount}</MetadataItem><MetadataItem label="Direct grants">{direct}</MetadataItem><MetadataItem label="Organization grants">{grants.length-direct}</MetadataItem>
    </>}<DateMetadata entity={entity}/></dl>
    <form className="admin-user-form" onSubmit={save} noValidate><fieldset disabled={disabled} className="admin-form-fields">
      <Field name="key" label={org?'Organization key':'App key'} defaultValue={entity.key} immutable/>
      <Field name="name" label={org?'Organization name':'App name'} value={name} onChange={value=>{setName(value);setErrors(previous=>({...previous,name:''}))}} required error={errors.name}/>
      {app&&<>
        <Field name="description" label="Description (optional)" value={description} onChange={value=>{setDescription(value);setErrors(previous=>({...previous,description:''}))}} multiline error={errors.description}/>
        <Field name="launch_path" label="Portal entry path" value={path} onChange={value=>{setPath(value);setErrors(previous=>({...previous,launch_path:''}))}} required immutable={builtin} help={builtin?'The built-in entry path cannot be changed.':`Start with /${app.key} and end with /login.`} error={errors.launch_path}/>
      </>}
    </fieldset><div className="admin-user-form-actions"><button type="submit" className="admin-primary" disabled={disabled||!dirty||(app!==undefined&&!builtin&&!isDynamicAppKey(app.key))}>{disabled&&dirty?'Saving…':'Save changes'}</button><button type="button" className="admin-secondary" disabled={disabled} onClick={cancel}>Cancel</button></div>
    {dirty&&<p className="admin-help admin-user-draft-note">Save or cancel changes before changing status{org?' or access':''}.</p>}</form>
    {org&&<OrganizationAssociations org={org} data={data} disabled={blockAccess} run={run} confirm={confirm}/>}
    {app&&<p className="admin-help admin-record-note">Configured portal grants do not replace the product’s own sign-in and access.</p>}
  </section>
}

function UserAccess({data,user,disabled,run,confirm,currentId,cancel,emailEnabled}: {data:ManagementSnapshot;user:ManagedUser;disabled:boolean;run:RunAction;confirm:ConfirmAction;currentId:number;cancel:()=>void;emailEnabled:boolean}) {
  const [role,setRole]=useState(user.role)
  const [name,setName]=useState(user.display_name??'')
  const [nameError,setNameError]=useState<string>()
  const own=user.id===currentId
  const dirty=name.trim()!==(user.display_name??'')||role!==user.role
  const blockAccess=disabled||dirty
  async function saveAccount(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(disabled||!dirty)return
    const next=name.trim()
    if(next&&!validName(next,100)){
      setNameError('Enter a name containing a letter (up to 100 characters).')
      event.currentTarget.querySelector<HTMLInputElement>('input[name=display_name]')?.focus()
      return
    }
    setNameError(undefined)
    await run({kind:'updateUser',id:user.id,data:{display_name:next||null,...(!own?{role}:{})}},'User updated.')
  }
  const memberships=data.organizations.filter(o=>data.memberships.some(m=>m.user_id===user.id&&m.organization_id===o.id))
  const direct=data.grants.filter(g=>g.user_id===user.id&&g.organization_id===null)
  const scoped=data.grants.filter(g=>g.user_id===user.id&&g.organization_id!==null)
  const eligible=memberships.flatMap(o=>o.enabled?data.apps.filter(a=>a.enabled&&a.launch_path!==null&&data.organization_apps.some(link=>link.organization_id===o.id&&link.app_key===a.key)&&!scoped.some(g=>g.organization_id===o.id&&g.app_key===a.key)).map(a=>({value:`${o.id}:${a.key}`,text:`${a.name} — ${o.name}`})) :[])
  const grantsEnabled=user.active&&user.role!=='superadmin'
  return <section className="admin-user-page" aria-label="Account access">
      <div className="admin-detail-heading"><AccountIdentity user={user}><h2>{identity(user)}</h2><p className="admin-help">{user.display_name ? `${user.email} · ${roleNames[user.role]}` : roleNames[user.role]}</p></AccountIdentity><div className="admin-user-status"><Status enabled={user.active&&!user.must_change_password} label={!user.active?'Disabled':user.must_change_password?'Password change required':'Active'}/>{!own&&<button className={user.active?'admin-danger':'admin-secondary'} type="button" disabled={blockAccess} onClick={()=>confirm({title:user.active?'Disable user?':'Enable user?',description:user.active?`Disable ${user.email}? Existing portal sessions are revoked. Memberships and grants are retained.`:`Enable ${user.email}? Allow this account to sign in again, subject to its current password requirement and app grants.`,button:user.active?'Disable':'Enable',action:{kind:'updateUser',id:user.id,data:{active:!user.active}},success:user.active?'User disabled.':'User enabled.',danger:user.active})}>{user.active?'Disable user':'Enable user'}</button>}</div></div>
      <dl className="admin-entity-metadata admin-user-dates"><DateMetadata entity={user}/></dl>{emailEnabled&&user.active&&user.must_change_password&&<div className="admin-invitation-action"><p className="admin-help">The account holder has not completed password setup.</p><button className="admin-secondary" type="button" disabled={blockAccess} onClick={()=>confirm({title:'Resend invitation?',description:`Request a new secure invitation for ${user.email}. Earlier invitations may no longer work.`,button:'Resend invitation',action:{kind:'resendInvitation',id:user.id},success:'Invitation requested.'})}>Resend invitation</button></div>}
      <form className="admin-user-form" onSubmit={saveAccount} noValidate>
        <fieldset disabled={disabled} className="admin-form-fields">
          <Field name="email" label="Email" type="email" defaultValue={user.email} immutable/>
          <div className="admin-field"><label htmlFor="edit-user-name">Display name (optional)</label><input id="edit-user-name" name="display_name" value={name} onChange={event=>{setName(event.target.value);setNameError(undefined)}} autoComplete="off" aria-invalid={Boolean(nameError)} aria-describedby={nameError?'edit-user-name-error':undefined}/>{nameError&&<p className="admin-error" role="alert" id="edit-user-name-error">{nameError}</p>}</div>
          <RoleField role={role} setRole={setRole} disabled={disabled||own} originalRole={user.role} own={own}/>
        </fieldset>
        <div className="admin-user-form-actions"><button className="admin-primary" type="submit" disabled={disabled||!dirty}>{disabled&&dirty?'Saving…':'Save changes'}</button><button type="button" className="admin-secondary" disabled={disabled} onClick={cancel}>Cancel</button></div>
        {dirty&&<p className="admin-help admin-user-draft-note">Save or cancel account changes before changing status or access.</p>}
      </form>
      <div className="admin-user-access"><h2>Application access</h2>
      <p className="admin-help">{!user.active?'No portal access while disabled. Configured grants remain.':user.must_change_password?'The account holder must set or change their password before accessing any apps. You can configure grants now.':user.role==='superadmin'?'Super admins can access every enabled app. Stored grants do not limit that access.':'Access requires a direct grant or an explicit organization grant. Membership alone is not access.'}</p>
      <div className="admin-detail-grid">
        <div><h3>Organization memberships</h3><AssociationList empty="No organization memberships.">{memberships.map(o=><li key={o.id}><OrganizationIdentity org={o}><span>{o.name}{!o.enabled&&<small> (Disabled)</small>}</span></OrganizationIdentity><ActionButton danger disabled={blockAccess} label={`Remove membership in ${o.name}`} onClick={()=>confirm({title:'Remove membership?',description:`Remove ${identity(user)} from ${o.name}? Their organization grants here will be permanently removed. Other grants remain.`,button:'Remove membership',action:{kind:'membership',orgId:o.id,userId:user.id,add:false},success:'Membership removed.',danger:true})}>Remove</ActionButton></li>)}</AssociationList>
        <AddAssociation label="Organization" button="Add membership" disabled={blockAccess||!user.active} options={data.organizations.filter(o=>o.enabled&&!memberships.some(m=>m.id===o.id)).map(o=>({value:String(o.id),text:o.name}))} add={value=>void run({kind:'membership',orgId:Number(value),userId:user.id,add:true},'Membership added. No app access granted yet.')}/></div>
        <div><h3>Direct app access</h3><AssociationList empty="No direct app grants.">{direct.map(g=>{const a=data.apps.find(x=>x.key===g.app_key)!;return <li key={g.app_key}><span>{a.name}{!a.enabled&&<small> (Disabled)</small>}</span><ActionButton danger disabled={blockAccess||!isRegistryKey(a.key)} label={`Revoke direct access to ${a.name}`} onClick={()=>confirm({title:'Revoke direct access?',description:`Remove the direct grant for ${a.name} from ${identity(user)}. An organization grant or super admin role may still allow access.`,button:'Revoke grant',action:{kind:'directGrant',userId:user.id,appKey:g.app_key,add:false},success:'Direct grant revoked.',danger:true})}>Revoke</ActionButton></li>})}</AssociationList>
        <AddAssociation label="App" button="Grant direct access" disabled={blockAccess||!grantsEnabled} options={data.apps.filter(a=>a.enabled&&a.launch_path!==null&&!direct.some(g=>g.app_key===a.key)).map(a=>({value:a.key,text:a.name}))} add={value=>void run({kind:'directGrant',appKey:value,userId:user.id,add:true},'Direct access granted.')}/></div>
        <div className="admin-detail-wide"><h3>Organization app access</h3><p className="admin-help">Add a membership and make an app available in that organization before granting access.</p><AssociationList empty="No organization-scoped app grants.">{scoped.map(g=>{const a=data.apps.find(x=>x.key===g.app_key)!;const o=data.organizations.find(x=>x.id===g.organization_id)!;return <li key={`${o.id}:${a.key}`}><span>{a.name} <small>through {o.name}{!o.enabled||!a.enabled?' (Disabled)':''}</small></span><ActionButton danger disabled={blockAccess||!isRegistryKey(a.key)} label={`Revoke ${a.name} through ${o.name}`} onClick={()=>confirm({title:'Revoke organization grant?',description:`Remove ${identity(user)}’s access to ${a.name} through ${o.name}. Any other direct or organization grant remains.`,button:'Revoke grant',action:{kind:'organizationGrant',orgId:o.id,userId:user.id,appKey:a.key,add:false},success:'Organization grant revoked.',danger:true})}>Revoke</ActionButton></li>})}</AssociationList>
        <AddAssociation label="Organization and app" button="Grant app access" disabled={blockAccess||!grantsEnabled} options={eligible} add={value=>{const [org,appKey]=value.split(':');void run({kind:'organizationGrant',orgId:Number(org),userId:user.id,appKey,add:true},'Organization app access granted.')}}/></div>
      </div>
      </div>
    </section>
}

export default function Administration({session,route,navigate,refreshSession,reloadCatalog}: {session:AuthenticatedSession;route:AdminRoute;navigate:(route:AdminRoute)=>void;refreshSession:()=>void;reloadCatalog:()=>void}) {
  const [state,setState]=useState<{kind:'loading'}|{kind:'error'}|{kind:'ready';data:ManagementSnapshot;route:AdminRoute;session:AuthenticatedSession}>({kind:'loading'})
  const [revision,setRevision]=useState(0), [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[notice,setNotice]=useState<string|null>(null)
  const [undo,setUndo]=useState<StatusUndo|null>(null)
  const [undoExpired,setUndoExpired]=useState(false)
  useEffect(()=>{
    if(!undo)return
    const timer=window.setTimeout(()=>{setUndo(null);setUndoExpired(true)},Math.max(0,undo.expires-Date.now()))
    return ()=>window.clearTimeout(timer)
  },[undo])
  const [dialog,setDialog]=useState<DialogState|null>(null)
  const lock=useRef(false), routeEpoch=useRef(0), focusUpdatedAccount=useRef<AdminRoute|null>(null),bulkScopeRef=useRef('')
  useLayoutEffect(()=>{routeEpoch.current++;setUndo(null);setUndoExpired(false);setDialog(null);setError(null);setNotice(null);setState({kind:'loading'});return()=>{routeEpoch.current++}},[route,session.user.id,session.csrf_token])
  useEffect(()=>{const hide=()=>{routeEpoch.current++;setUndo(null);setUndoExpired(false);setDialog(null)};const visibility=()=>{if(document.visibilityState==="hidden")hide()};document.addEventListener("visibilitychange",visibility);window.addEventListener("pagehide",hide);return()=>{document.removeEventListener("visibilitychange",visibility);window.removeEventListener("pagehide",hide)}},[])
  const reload=useCallback(()=>{setState({kind:'loading'});setRevision(x=>x+1)},[])
  useEffect(()=>{
    const controller=new AbortController()
    if(session.user.role!=='superadmin'||session.user.must_change_password){refreshSession();return()=>controller.abort()}
    void (async()=>{
      const data=await getManagement(session.user.id,controller.signal)
      const current=await getSession(controller.signal)
      if(controller.signal.aborted)return
      if(!sameLease(session,current)){refreshSession();return}
      setState({kind:'ready',data,route,session})
    })().catch(async err=>{
      if(controller.signal.aborted)return
      setState({kind:'error'})
      if(err instanceof PortalApiError&&(err.status===401||err.status===403))refreshSession()
      else if(err instanceof PortalActorMismatchError){
        try{const current=await getSession(controller.signal);if(!controller.signal.aborted&&!sameLease(session,current))refreshSession()}catch{/* Retry remains available. */}
      }
    })
    return()=>controller.abort()
  },[session,route,revision,refreshSession])
  const close=useCallback(()=>{if(!lock.current){setDialog(null);setError(null)}},[])
  function open(modal:Modal){if(!lock.current){setError(null);setUndo(null);setUndoExpired(false);setNotice(null);setDialog({route,modal})}}
  const confirm:ConfirmAction=confirmation=>open({kind:'confirm',...confirmation})
  async function run(action:ManagementAction,success:string,closeOnDone=false,expectedBulkScope?:string){
    if(lock.current)return
    if(action.kind==='bulkStatus'&&expectedBulkScope!==bulkScopeRef.current){setDialog(null);setError('The selection changed. Select the records again.');return}
    const epoch=routeEpoch.current;lock.current=true;setBusy(true);setUndo(null);setUndoExpired(false);setError(null);setNotice(null)
    try{
      const current=await getSession()
      if(!sameLease(session,current)){refreshSession();return}
      if(routeEpoch.current!==epoch||document.visibilityState!=='visible'||(action.kind==='bulkStatus'&&expectedBulkScope!==bulkScopeRef.current))return
      const result:ManagementResult=await performManagement(action,current.csrf_token,session.user.id)
      const confirmed=await getSession()
      if(!sameLease(session,confirmed)){refreshSession();return}
      // Do not retain or reveal a temporary password after navigation or an
      // account/lease change, even if the server creation completed.
      reloadCatalog()
      if(routeEpoch.current!==epoch||document.visibilityState!=="visible"){reload();return}
      if(result.kind==='createdUser'){setDialog({route,modal:{kind:'credential',user:result.user,temporaryPassword:result.temporaryPassword}})}
      else if(result.kind==='invitedUser'){setDialog({route,modal:{kind:'invitationResult',user:result.user,status:result.invitationStatus}})}
      else if(closeOnDone)setDialog(null)
      if((action.kind==='updateUser'&&adminUserId(route)===action.id)||(action.kind==='updateOrganization'&&adminOrganizationId(route)===action.id)||(action.kind==='updateApp'&&adminAppKey(route)===action.key))focusUpdatedAccount.current=route
      setUndo(result.undo??null)
      setNotice(result.kind==='bulkStatus'&&action.kind==='bulkStatus'?bulkResultMessage(action,result.changed_count,result.unchanged_count):result.kind==='invitation'?(result.invitationStatus==='accepted'?'Invitation submitted.':'Could not confirm the invitation request. You can resend it.'):result.kind==='invitedUser'?'User created.':success);reload()
    }catch(err){
      if(err instanceof PortalApiError&&(err.status===401||err.status===403)||err instanceof PortalActorMismatchError)refreshSession()
      else if(routeEpoch.current===epoch){
        const denied=err instanceof PortalApiError&&[400,404,409].includes(err.status)
        if(action.kind==='undoStatus')reload()
        setError(action.kind==='undoStatus'?(err instanceof PortalApiError&&err.status===409?'Undo is no longer available. Check the current status.':managementError(err)):action.kind==='bulkStatus'?(denied?'No records changed. '+managementError(err):'Could not confirm the bulk update. Refresh the list before trying again.'):managementError(err))
      }
    }finally{lock.current=false;setBusy(false)}
  }
  useLayoutEffect(()=>{
    if(focusUpdatedAccount.current!==null&&state.kind==='ready') {
      if(focusUpdatedAccount.current===route)document.getElementById('administration-heading')?.focus({preventScroll:true})
      focusUpdatedAccount.current=null
    }
  },[state.kind,route])
  const visibleDialog=dialog?.route===route?dialog.modal:null
  const ready=state.kind==='ready'&&state.route===route&&state.session===session&&state.data.user_id===session.user.id?state.data:null
  const selectedUserId=adminUserId(route)
  const selectedUser=selectedUserId===null?undefined:ready?.users.find(u=>u.id===selectedUserId)
  const selectedOrgId=adminOrganizationId(route), selectedAppKey=adminAppKey(route)
  const selectedOrg=selectedOrgId===null?undefined:ready?.organizations.find(o=>o.id===selectedOrgId)
  const selectedApp=selectedAppKey===null?undefined:ready?.apps.find(a=>a.key===selectedAppKey)
  const backTarget=selectedUserId!==null||selectedOrgId!==null||selectedAppKey!==null?adminSectionRoute(route):null
  const backLabel=backTarget==='/admin/users'?'users':backTarget==='/admin/applications'?'applications':'organizations'
  const model=buildAdminFilterModel(route,ready)
  const viewScope=JSON.stringify([session.user.id,route,revision])
  const [filterState,setFilterState]=useState<{scope:string;view:AdminFilterView}>(()=>({scope:viewScope,view:emptyFilterView()}))
  useLayoutEffect(()=>{setFilterState({scope:viewScope,view:emptyFilterView()})},[viewScope])
  const view=filterState.scope===viewScope?filterState.view:emptyFilterView()
  const changeView=(next:AdminFilterView)=>setFilterState({scope:viewScope,view:next})
  const keys=matchingKeys(model,view),visibleKeys=new Set(keys)
  const selectionScope=JSON.stringify([viewScope,state.kind,keys,view])
  const [selectionState,setSelectionState]=useState<{scope:string;keys:Set<string>}>(()=>({scope:selectionScope,keys:new Set()}))
  useLayoutEffect(()=>{setSelectionState({scope:selectionScope,keys:new Set()})},[selectionScope])
  const selectedKeys=selectionState.scope===selectionScope?selectionState.keys:new Set<string>()
  const selection:TableSelection={keys:selectedKeys,total:keys.length,all:keys.length>0&&selectedKeys.size===keys.length,mixed:selectedKeys.size>0&&selectedKeys.size<keys.length,
    setAll:checked=>setSelectionState({scope:selectionScope,keys:new Set(checked?keys:[])}),
    setOne:(key,checked)=>setSelectionState(previous=>{const next=new Set(previous.scope===selectionScope?previous.keys:[]);if(checked&&keys.includes(key))next.add(key);else next.delete(key);return {scope:selectionScope,keys:next}})}
  const bulkSelection=buildBulkSelection(route,ready,keys,selectedKeys,session.user.id)
  const bulkScope=JSON.stringify([selectionScope,keys.filter(key=>selectedKeys.has(key))])
  useLayoutEffect(()=>{bulkScopeRef.current=bulkScope},[bulkScope])
  const bulkToolbar=bulkSelection&&<AdminBulkStatus selection={bulkSelection} busy={busy} onChoose={enabled=>{
    const next=bulkConfirmation(bulkSelection,enabled)
    if(next)confirm({...next,success:'',bulkScope})
  }}/>
  const rowSelect=(key:string,label:string)=><td className="admin-selection-cell"><SelectionCheckbox label={`Select ${label}`} checked={selection.keys.has(key)} onChange={checked=>selection.setOne(key,checked)}/></td>
  const exportControl=route==='/admin'||route==='/admin/applications'||route==='/admin/users'
    ?<AdminRecordExport snapshot={ready} route={route} view={view} selectedKeys={selectedKeys} session={session} disabled={busy||Boolean(visibleDialog)||!ready} refreshSession={refreshSession} reload={reload}/>:undefined


  return <section className="portal-admin" aria-labelledby="administration-heading">
    {backTarget&&<a className="admin-back-link" href={portalHref(backTarget)} onClick={event=>{if(event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){event.preventDefault();navigate(backTarget)}}}><ArrowLeftIcon aria-hidden="true" size={18}/> Back to {backLabel}</a>}
    {route==='/admin'?<PageHeader title="Organizations" action={ready?.organizations.length===0?undefined:()=>open({kind:'organization'})} actionLabel="Add organization" disabled={busy||!ready} exportControl={exportControl}/>
      :route==='/admin/applications'?<PageHeader title="Applications" action={ready?.apps.length===0?undefined:()=>open({kind:'application'})} actionLabel="Add app" disabled={busy||!ready} exportControl={exportControl}/>
      :route==='/admin/users'?<PageHeader title="Users" action={ready?.users.length===0?undefined:()=>open({kind:'user'})} actionLabel="Create user" disabled={busy||!ready} exportControl={exportControl}/>
      :<PageHeader title={selectedOrgId!==null?"Edit organization":selectedAppKey!==null?"Edit app":"Edit user"} disabled={busy||!ready}/>}

    {notice&&<div className={undo?'admin-notice admin-undo-toast':'admin-notice'}>
      <span role="status">{notice}{undoExpired?' Undo expired.':''}</span>
      {undo&&<button type="button" className="admin-secondary" disabled={busy} onClick={()=>void run({kind:'undoStatus',undo},undo.target==='users'?'Previous account status restored. Revoked sessions stay signed out.':'Previous status restored.')}>Undo</button>}
    </div>}
    {error&&!visibleDialog&&<p className="admin-error admin-notice" role="alert">{error}</p>}
    {!ready&&state.kind!=='error'&&<p className="admin-loading" role="status">Loading administration…</p>}
    {state.kind==='error'&&<div className="admin-empty" role="alert"><p>Couldn’t load administration.</p><button className="admin-secondary" type="button" onClick={reload}>Try again</button></div>}
    {ready&&model&&route==='/admin'&&(ready.organizations.length?<Table caption="Organizations" headings={['Organization','Members','Available apps','Status','Actions']} selection={selection} selectionLabel="Select all organizations" model={model} view={view} changeView={changeView} bulkToolbar={bulkToolbar}>{ready.organizations.filter(o=>visibleKeys.has(String(o.id))).map(o=><tr key={o.id} data-navigable onClick={event=>rowNavigate(event,adminOrganizationRoute(o.id),navigate)}>{rowSelect(String(o.id),o.name)}<td><AdminLink target={adminOrganizationRoute(o.id)} navigate={navigate}><OrganizationIdentity org={o}><strong>{o.name}</strong><small>{o.key}</small></OrganizationIdentity></AdminLink></td><td>{ready.memberships.filter(m=>m.organization_id===o.id).length}</td><td>{ready.organization_apps.filter(a=>a.organization_id===o.id).length}</td><td><Status enabled={o.enabled}/></td><td className="admin-row-actions"><ActionButton disabled={busy} label={`Edit ${o.name}`} onClick={()=>navigate(adminOrganizationRoute(o.id))}>Edit</ActionButton></td></tr>)}</Table>:<ListEmpty kind="organization" action={()=>open({kind:'organization'})} disabled={busy}/>)}
    {ready&&model&&route==='/admin/applications'&&(ready.apps.length?<Table caption="Application registry" headings={['Application','Portal entry path','Status','Actions']} selection={selection} selectionLabel="Select all applications" model={model} view={view} changeView={changeView} bulkToolbar={bulkToolbar}>{ready.apps.filter(a=>visibleKeys.has(a.key)).map(a=><tr key={a.key} data-navigable={isRegistryKey(a.key)||undefined} onClick={event=>{if(isRegistryKey(a.key))rowNavigate(event,adminApplicationRoute(a.key),navigate)}}>{rowSelect(a.key,a.name)}<td>{isRegistryKey(a.key)?<AdminLink target={adminApplicationRoute(a.key)} navigate={navigate}><AppIdentity app={a}/></AdminLink>:<AppIdentity app={a}/>}</td><td><code>{a.launch_path??'Not configured'}</code></td><td><Status enabled={a.enabled&&a.launch_path!==null} label={a.launch_path===null?'Unconfigured':undefined}/></td><td className="admin-row-actions"><ActionButton disabled={busy||!isRegistryKey(a.key)} label={`Edit ${a.name}`} onClick={()=>navigate(adminApplicationRoute(a.key))}>Edit</ActionButton></td></tr>)}</Table>:<ListEmpty kind="application" action={()=>open({kind:'application'})} disabled={busy}/>)}
    {ready&&model&&route==='/admin/users'&&(ready.users.length?<Table caption="Portal users" headings={['Account','Role','Status','Actions']} selection={selection} selectionLabel="Select all users" model={model} view={view} changeView={changeView} bulkToolbar={bulkToolbar}>{ready.users.filter(u=>visibleKeys.has(String(u.id))).map(u=><tr key={u.id} data-navigable onClick={event=>rowNavigate(event,adminUserRoute(u.id),navigate)}>{rowSelect(String(u.id),u.email)}<td><AdminLink target={adminUserRoute(u.id)} navigate={navigate}><AccountIdentity user={u}><strong>{identity(u)}</strong>{u.display_name&&<small>{u.email}</small>}{u.id===session.user.id&&<small>Current account</small>}</AccountIdentity></AdminLink></td><td>{roleNames[u.role]}</td><td><Status enabled={u.active&&!u.must_change_password} label={!u.active?'Disabled':u.must_change_password?'Password change required':'Active'}/></td><td className="admin-row-actions"><ActionButton disabled={busy} label={`Edit ${u.email}`} onClick={()=>navigate(adminUserRoute(u.id))}>Edit</ActionButton></td></tr>)}</Table>:<ListEmpty kind="user" action={()=>open({kind:'user'})} disabled={busy}/>)}
    {ready&&selectedOrgId!==null&&(selectedOrg?<RecordDetail key={selectedOrg.id} record={{kind:'organization',entity:selectedOrg}} data={ready} disabled={busy} run={run} confirm={confirm} cancel={()=>navigate('/admin')}/>:<Empty>This organization could not be found. Return to Organizations and choose an organization.</Empty>)}
    {ready&&selectedAppKey!==null&&(selectedApp?<RecordDetail key={selectedApp.key} record={{kind:'application',entity:selectedApp}} data={ready} disabled={busy} run={run} confirm={confirm} cancel={()=>navigate('/admin/applications')}/>:<Empty>This application could not be found. Return to Applications and choose an app.</Empty>)}
    {ready&&selectedUserId!==null&&(selectedUser?<UserAccess key={selectedUser.id} data={ready} user={selectedUser} disabled={busy} run={run} confirm={confirm} currentId={session.user.id} emailEnabled={session.email_enabled} cancel={()=>navigate('/admin/users')}/>:<Empty>This user could not be found. Return to Users and choose an account.</Empty>)}
    {visibleDialog?.kind==='credential'&&<CredentialResult modal={visibleDialog} close={close}/>}
    {visibleDialog?.kind==='invitationResult'&&<InvitationResult modal={visibleDialog} close={close}/>}
    {visibleDialog?.kind==='confirm'&&<Dialog title={visibleDialog.title} busy={busy} close={close}><p className="admin-confirm-copy">{visibleDialog.description}</p>{visibleDialog.records&&<ul className="admin-bulk-records" aria-label="Selected records">{visibleDialog.records.map((record,index)=><li key={index}>{record}</li>)}</ul>}{error&&<div><p className="admin-error" role="alert">{error}</p>{visibleDialog.bulkScope&&<button type="button" className="admin-link-action" disabled={busy} onClick={()=>{close();reload()}}>Refresh list</button>}</div>}<div className="admin-dialog-actions"><button type="button" className="admin-secondary" disabled={busy} onClick={close}>Cancel</button><button type="button" className={visibleDialog.danger?'admin-danger':'admin-primary'} disabled={busy||Boolean(error&&visibleDialog.bulkScope)} onClick={()=>void run(visibleDialog.action,visibleDialog.success,true,visibleDialog.bulkScope)}>{busy?'Updating…':visibleDialog.button}</button></div></Dialog>}
    {visibleDialog&&visibleDialog.kind!=='credential'&&visibleDialog.kind!=='confirm'&&visibleDialog.kind!=='invitationResult'&&<EntityCreate kind={visibleDialog.kind} busy={busy} error={error} close={close} run={run} emailEnabled={session.email_enabled}/>}
  </section>
}
