import {createContext,useContext,useEffect,useLayoutEffect,useState,useRef,type ReactNode} from 'react'
export type ThemePreference='system'|'light'|'dark'
const storageKey='vsph-portal-theme'
function valid(value:unknown):value is ThemePreference{return value==='system'||value==='light'||value==='dark'}
function stored():ThemePreference{
  try{const value=localStorage.getItem(storageKey);return valid(value)?value:'light'}catch{return 'light'}
}
function apply(mode:ThemePreference){
  const dark=mode==='dark'||mode==='system'&&window.matchMedia('(prefers-color-scheme: dark)').matches
  const root=document.documentElement
  const next=dark?'dark':'light'
  if(root.dataset.theme!==next){
    // Apply all theme colors in one paint, without animating every idle control.
    root.setAttribute('data-theme-changing','')
    root.dataset.theme=next;root.style.colorScheme=next
    void root.offsetWidth
    root.removeAttribute('data-theme-changing')
  }
  root.dataset.themeMode=mode
  document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.setAttribute('content',dark?'dark':'light')
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content',dark?'#101722':'#F1F2F2')
}
const ThemeContext=createContext<{mode:ThemePreference;choose:(mode:ThemePreference)=>boolean}>({mode:'light',choose:()=>false})
export function usePortalTheme(){return useContext(ThemeContext)}
export function PortalThemeProvider({children}:{children:ReactNode}){
  const [mode,setMode]=useState<ThemePreference>(stored),current=useRef(mode)
  useLayoutEffect(()=>{current.current=mode;apply(mode)},[mode])
  useEffect(()=>{
    const media=window.matchMedia('(prefers-color-scheme: dark)')
    const mediaChanged=()=>{if(current.current==='system')apply('system')}
    const sync=(event:StorageEvent)=>{if(event.key===storageKey||event.key===null){const next=stored();current.current=next;apply(next);setMode(next)}}
    media.addEventListener('change',mediaChanged);window.addEventListener('storage',sync)
    return()=>{media.removeEventListener('change',mediaChanged);window.removeEventListener('storage',sync)}
  },[])
  const choose=(next:ThemePreference)=>{
    if(!valid(next))return false
    current.current=next;apply(next);setMode(next)
    try{localStorage.setItem(storageKey,next);return true}catch{return false}
  }
  return <ThemeContext.Provider value={{mode,choose}}>{children}</ThemeContext.Provider>
}
