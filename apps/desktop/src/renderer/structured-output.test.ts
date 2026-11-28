import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {parseChart,diagramSourceError} from './rich-chart-data.js';
const example={version:1,type:'bar',xKey:'name',series:[{key:'n',label:'Count'}],data:[{name:'A',n:12},{name:'B',n:null},{name:'C'}]};
describe('bounded structured output',()=>{
  it('supports all chart kinds and preserves missing data as gaps',()=>{for(const type of ['bar','line','area']){const result=parseChart(JSON.stringify({...example,type}));assert.equal(result.data?.type,type);assert.equal(result.data?.data[2].n,null);}});
  it('rejects executable config, bad keys, non-finite values and oversized data',()=>{
    for(const value of [{...example,callback:'alert(1)'},{...example,xKey:'constructor'},{...example,data:Array(201).fill({name:'A',n:1})},{...example,series:[{key:'n',label:'N',color:'url(x)'}]},{...example,data:[{name:'a',n:'12'}]}])assert.ok(parseChart(JSON.stringify(value)).error);
    assert.ok(parseChart('{"version":1,"__proto__":{}}').error);assert.ok(parseChart(JSON.stringify(example).replace('12','1e400')).error);
  });
  it('allows bounded flow and sequence syntax, blocks directives and resources',()=>{
    assert.equal(diagramSourceError('flowchart LR\n A[Start] --> B[Done]'),null);
    assert.equal(diagramSourceError('sequenceDiagram\n participant A\n participant B\n A->>B: Hello\n B-->>A: Reply'),null);
    for(const source of ['graph TD\n A-->B\n click A "https://x"','graph TD\n %%{init:{}}%%','graph TD\n A[<img src=x>]','pie\n "A": 2','graph TD\n'+('A-->B\n'.repeat(200))])assert.ok(diagramSourceError(source));
  });
});
