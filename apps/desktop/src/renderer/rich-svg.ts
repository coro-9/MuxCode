import DOMPurify from 'dompurify';
/** Sanitize SVG before insertion; generated styles/fonts never enter the DOM. */
export function sanitizeDiagramSvg(source:string,prefix:string):string {
  if(source.length>500000)throw Error('Diagram output is too large.');
  const clean=DOMPurify.sanitize(source,{USE_PROFILES:{svg:true,svgFilters:false},FORBID_TAGS:['style','script','foreignObject','image','use','a','animate','animateTransform','set','filter'],FORBID_ATTR:['style','href','xlink:href'],ALLOW_DATA_ATTR:false});
  const doc=new DOMParser().parseFromString(clean,'image/svg+xml');
  if(doc.querySelector('parsererror')||doc.documentElement.localName!=='svg')throw Error('Invalid diagram SVG.');
  const elements=[doc.documentElement,...Array.from(doc.documentElement.querySelectorAll('*'))];
  if(elements.length>4000)throw Error('Diagram contains too many elements.');
  const ids=new Map<string,string>();
  for(const el of elements)if(el.id){const id=`${prefix}-${ids.size}`;ids.set(el.id,id);el.id=id;}
  for(const el of elements)for(const attribute of Array.from(el.attributes)){
    const {name,value}=attribute;
    if(/^on/i.test(name)||/(?:https?:|data:|javascript:|file:|@import)/i.test(value)){el.removeAttribute(name);continue;}
    if(/url\s*\(/i.test(value)){
      const ref=/^url\(#([\w-]+)\)$/.exec(value),mapped=ref&&ids.get(ref[1]);
      if(mapped)el.setAttribute(name,`url(#${mapped})`);else el.removeAttribute(name);
    }
  }
  return new XMLSerializer().serializeToString(doc.documentElement);
}
