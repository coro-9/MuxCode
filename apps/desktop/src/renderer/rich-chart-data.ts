export interface ChartData {
  version: 1; type: 'bar'|'line'|'area'|'scatter'|'pie'|'donut'; title?: string; xKey: string; xLabel?: string; yLabel?: string;
  series: {key:string;label:string}[]; data: Record<string,string|number|null>[];
}
const forbidden = new Set(['__proto__','prototype','constructor']);
const key = (v:unknown):v is string => typeof v==='string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(v) && !forbidden.has(v);
const label = (v:unknown):v is string => typeof v==='string' && v.length<=200;
const record = (v:unknown):v is Record<string,unknown> => !!v && typeof v==='object' && !Array.isArray(v);
export function parseChart(source:string): {data:ChartData;error?:never}|{error:string;data?:never} {
  try {
    if(source.length>80000)throw Error('Chart source exceeds 80,000 characters.');
    const v:unknown=JSON.parse(source,(k,value)=>{if(forbidden.has(k))throw Error('Unsafe chart key.');return value;});
    if(!record(v)||Object.keys(v).some(k=>!['version','type','title','xKey','xLabel','yLabel','series','data'].includes(k))||v.version!==1||!['bar','line','area','scatter','pie','donut'].includes(String(v.type))||!key(v.xKey))throw Error('Expected a version 1 bar, line, area, scatter, pie, or donut chart.');
    for(const name of ['title','xLabel','yLabel'])if(v[name]!==undefined&&!label(v[name]))throw Error('Chart labels must be short text.');
    if(!Array.isArray(v.series)||v.series.length<1||v.series.length>6)throw Error('Use 1–6 series.');
    const series=v.series.map(s=>{if(!record(s)||Object.keys(s).some(k=>!['key','label'].includes(k))||!key(s.key)||s.key===v.xKey||!label(s.label))throw Error('Invalid series.');return {key:s.key,label:s.label};});
    if(new Set(series.map(s=>s.key)).size!==series.length)throw Error('Series keys must be unique.');
    if((v.type==='pie'||v.type==='donut')&&series.length!==1)throw Error('Pie and donut charts need exactly one non-negative series.');
    if(!Array.isArray(v.data)||v.data.length<1||v.data.length>200)throw Error('Use 1–200 data rows.');
    const xKey=v.xKey, keys=new Set([xKey,...series.map(s=>s.key)]);
    const data=v.data.map(row=>{
      if(!record(row)||Object.keys(row).some(k=>!keys.has(k)))throw Error('Unknown data field.');
      const x=row[xKey];if(!(typeof x==='string'&&x.length<=128)&&!(typeof x==='number'&&Number.isFinite(x)))throw Error('Each row needs a finite number or short text for its x label.');
      if(v.type==='scatter'&&!(typeof x==='number'&&Number.isFinite(x)))throw Error('Scatter chart x values must be finite numbers.');
      const result:Record<string,string|number|null>={[xKey]:x as string|number};
      for(const s of series){const n=row[s.key];if(n!==null&&n!==undefined&&!(typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=1e15))throw Error('Values must be finite numbers or null.');if(v.type==='scatter'&&n!==null&&n!==undefined&&typeof n!=='number')throw Error('Scatter chart y values must be finite numbers or null.');if((v.type==='pie'||v.type==='donut')&&(typeof n!=='number'||n<0))throw Error('Pie and donut values must be known non-negative numbers.');result[s.key]=n===undefined?null:n as number|null;}
      return result;
    });
    return {data:{version:1,type:v.type as ChartData['type'],title:v.title as string|undefined,xKey,xLabel:v.xLabel as string|undefined,yLabel:v.yLabel as string|undefined,series,data}};
  }catch(e){return {error:e instanceof SyntaxError?'Incomplete or invalid chart JSON.':e instanceof Error?e.message:'Invalid chart.'};}
}
export function diagramSourceError(source:string):string|null {
  if(source.length>12000 || source.split(/\r?\n/).length>100 || (source.match(/--|->|=>|;/g)?.length??0)>160)return 'Diagram exceeds the compact rendering limit.';
  if(!/^\s*(?:flowchart\s+(?:TD|TB|LR|RL|BT)|graph\s+(?:TD|TB|LR|RL|BT)|sequenceDiagram)\b/.test(source))return 'This viewer supports flowcharts and sequence diagrams.';
  if(/%%\{|^\s*---|\b(?:click|style|classDef|linkStyle)\s|:::|<|>|https?:|javascript:|data:|file:/im.test(source.replace(/<-->|-->>|->>|-->|->|--\)|-\)/g,'')))return 'Diagram directives, HTML, and external resources are not allowed.';
  return null;
}
