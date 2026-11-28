import * as React from 'react';
import type { AppPreferences } from '@muse-code-desktop/shared-contracts';
export const CHAT_STYLES = [
    {
        "id": "modern",
        "label": "Modern",
        "en": "Inter",
        "ar": "Noto Sans Arabic"
    },
    {
        "id": "geometric",
        "label": "Geometric / Kufi",
        "en": "Manrope",
        "ar": "Noto Kufi Arabic"
    },
    {
        "id": "friendly",
        "label": "Friendly",
        "en": "Lato",
        "ar": "Tajawal"
    },
    {
        "id": "classic",
        "label": "Classic UI",
        "en": "IBM Plex Sans",
        "ar": "Cairo"
    },
    {
        "id": "reading",
        "label": "Reading",
        "en": "Source Serif 4",
        "ar": "Noto Naskh Arabic"
    },
    {
        "id": "editorial",
        "label": "Editorial",
        "en": "Libre Baskerville",
        "ar": "Amiri"
    },
    {
        "id": "terminal",
        "label": "Mono",
        "en": "Roboto Mono",
        "ar": "IBM Plex Sans Arabic"
    }
] as const;
const AR_STYLE_LABELS=['حديث','هندسي / كوفي','ودود','واجهة كلاسيكية','قراءة','تحريري','أحادي المسافة'];
export function TypographyGallery({value,rtl,onApply}:{value:AppPreferences['chatStyle'];rtl:boolean;onApply:(style:NonNullable<AppPreferences['chatStyle']>)=>Promise<void>}):React.ReactElement {
 const[busy,setBusy]=React.useState(false),[error,setError]=React.useState('');
 const choose=async(style:typeof CHAT_STYLES[number])=>{if(busy)return;setBusy(true);setError('');try{const faces=await document.fonts.load('24px "MuxChat-'+style.id+'"',rtl?'موكس كود':'MuxCode');if(faces.length===0||faces.some(f=>f.status!=='loaded'))throw Error('FONT_UNAVAILABLE');await onApply(style.id);}catch{setError(rtl?'تعذر تطبيق الخط':'Could not apply typography');}finally{setBusy(false);}};
 return <fieldset className="typography-gallery"><legend>{rtl?'نمط نص المحادثة':'Chat typography'}</legend><div className="typography-options" role="group" aria-label={rtl?'الأنماط السبعة':'Seven typography styles'}>{CHAT_STYLES.map((style,i)=><button key={style.id} type="button" className="typography-option" aria-pressed={(value??'modern')===style.id} disabled={busy} onClick={()=>void choose(style)} title={(rtl?style.ar:style.en)}><span className="typography-specimen" lang={rtl?'ar':'en'} dir={rtl?'rtl':'ltr'} style={{fontFamily:'"MuxChat-'+style.id+'"'}}>{rtl?'موكس كود':'MuxCode'}</span><small>{i+1} · {rtl?AR_STYLE_LABELS[i]:style.label}</small><span className="typography-check" aria-hidden="true">{(value??'modern')===style.id?'✓':''}</span></button>)}</div>{error&&<p role="alert">{error}</p>}</fieldset>;
}
