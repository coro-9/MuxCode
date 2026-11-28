// Container/tooltip/legend composition follows shadcn's MIT Chart pattern.
// Local tokens replace generated CSS; model data never configures styles.
import * as React from 'react';
import {useState} from 'react';
import {ResponsiveContainer,BarChart,LineChart,AreaChart,ScatterChart,PieChart,Bar,Line,Area,Scatter,Pie,Cell,XAxis,YAxis,CartesianGrid,Tooltip,Legend,ReferenceLine} from 'recharts';
import {parseChart} from './rich-chart-data.js';
import {proseDirection} from './bidi.js';
import {CodeBlock,CopyContent} from './rich-response.js';
import type {CodeProjection} from './rich-content.js';
const colors=['var(--accent)','var(--success)','var(--warning)','var(--danger)','var(--text-secondary)','var(--text)'];
export default function RichChart({block}:{block:CodeProjection}):React.ReactElement {
  const parsed=React.useMemo(()=>parseChart(block.source),[block.source]);
  const [table,setTable]=useState(false);
  if(parsed.error || !parsed.data)return <div><p role="status">{parsed.error}</p><CodeBlock block={block} streaming={false}/></div>;
  const c=parsed.data, Chart=c.type==='bar'?BarChart:c.type==='line'?LineChart:c.type==='area'?AreaChart:ScatterChart;
  const values=c.data.flatMap(row=>c.series.map(s=>row[s.key]).filter((v):v is number=>typeof v==='number'));
  const domain:[number,number]=[Math.min(0,...values),Math.max(0,...values)||1];
  const yDomain:[number|'auto',number|'auto']=c.type==='scatter'?['auto','auto']:domain;
  return <section className="mxw1 rich-chart" dir="auto" data-chart-kind={c.type} aria-label={c.title??'Chart'} data-block-id={block.id} data-provenance="model-text">
    <div className="msg-code-head" dir={proseDirection(c.title??'Chart')}><strong>{c.title??'Chart'}</strong><span className="rich-spacer"/><button type="button" aria-pressed={table} onClick={()=>setTable(!table)}>{table?'Chart':'Data table'}</button><CopyContent text={block.source} label="Copy data"/></div>
    <small className="muted">Response data · {c.yLabel??'Values'} · missing values are unavailable</small>
    {values.length === 0 && <p role="status">No numeric data supplied. Missing values remain unavailable.</p>}
    {table?<div className="rich-table-scroll" tabIndex={0} role="region" aria-label="Chart data"><table><thead><tr><th scope="col" dir="auto">{c.xLabel??c.xKey}</th>{c.series.map(s=><th scope="col" dir="auto" key={s.key}>{s.label}{c.yLabel?` (${c.yLabel})`:''}</th>)}</tr></thead><tbody>{c.data.map((row,i)=><tr key={i}><th scope="row" dir="auto">{row[c.xKey]}</th>{c.series.map(s=><td key={s.key}><bdi dir="ltr">{row[s.key]??'Unavailable'}</bdi></td>)}</tr>)}</tbody></table></div>:<div className="rich-chart-plot" dir="ltr"><ResponsiveContainer width="100%" height={260} minWidth={0} initialDimension={{width:500,height:260}}>
      {c.type==='pie'||c.type==='donut'?<PieChart accessibilityLayer><Tooltip contentStyle={{background:'var(--elevated)',borderColor:'var(--border)',color:'var(--text)'}}/><Legend/><Pie data={c.data} dataKey={c.series[0].key} nameKey={c.xKey} name={c.series[0].label} innerRadius={c.type==='donut'?'48%':0} outerRadius="82%" isAnimationActive={false}>{c.data.map((row,i)=><Cell key={String(row[c.xKey])} fill={colors[i%colors.length]}/>)}</Pie></PieChart>:<Chart data={c.data} accessibilityLayer margin={{top:14,right:16,bottom:24,left:8}}>
      <CartesianGrid stroke="var(--border)" vertical={false}/><XAxis type={c.type==='scatter'?'number':'category'} dataKey={c.xKey} tick={{fill:'var(--text-muted)',fontSize:11}} label={c.xLabel?{value:c.xLabel,position:'bottom',fill:'var(--text-muted)'}:undefined}/><YAxis domain={yDomain} includeHidden tick={{fill:'var(--text-muted)',fontSize:11}} label={c.yLabel?{value:c.yLabel,angle:-90,position:'insideLeft',fill:'var(--text-muted)'}:undefined}/>
      {c.type!=='scatter'&&<ReferenceLine y={0} stroke="var(--text-muted)"/>}
      <Tooltip contentStyle={{background:'var(--elevated)',borderColor:'var(--border)',color:'var(--text)'}}/><Legend/>
      {c.series.map((s,i)=>c.type==='bar'?<Bar key={s.key} dataKey={s.key} name={s.label} fill={colors[i]} isAnimationActive={false}/>:c.type==='line'?<Line key={s.key} dataKey={s.key} name={s.label} stroke={colors[i]} type="linear" connectNulls={false} dot={c.data.length<40} isAnimationActive={false}/>:c.type==='area'?<Area key={s.key} dataKey={s.key} name={s.label} stroke={colors[i]} fill={colors[i]} fillOpacity={.15} type="linear" connectNulls={false} isAnimationActive={false}/>:<Scatter key={s.key} dataKey={s.key} name={s.label} fill={colors[i]} isAnimationActive={false}/>) }
    </Chart>}</ResponsiveContainer></div>}
    <details><summary>View JSON source</summary><pre dir="ltr">{block.source}</pre></details>
  </section>;
}
