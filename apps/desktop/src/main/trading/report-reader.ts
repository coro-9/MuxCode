import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {MuxBotData} from '../muxbot/store.js';
import type {TradingData} from './service.js';
import {projectTradingReport} from './report.js';

/** Committed file projection only. No JsonStore load/preflight/migration or adapters. */
export function createProjectTradingReportReader(profileRoot: string, read = (p:string) => readFile(p,'utf8')) {
  return async (projectId: string, jobId?:string) => {
    if (typeof projectId !== 'string' || !/^[\w-]{1,128}$/.test(projectId)) throw Error('REPORT_SCOPE_INVALID');
    const paths=['muxbot.json','trading-studio.json'].map(p=>join(profileRoot,p));
    const boundedRead=async(p:string)=>{const text=await read(p);if(Buffer.byteLength(text)>64*1024*1024)throw Error('REPORT_TOO_LARGE');return text;};
    for(let attempt=0;attempt<2;attempt++) {
      const before=await Promise.all(paths.map(boundedRead));
      const after=await Promise.all(paths.map(boundedRead));
      if(before.some((v,i)=>v!==after[i]))continue;
      const envelope=JSON.parse(after[0]!) as {version:number;data:MuxBotData};
      const trading=JSON.parse(after[1]!) as TradingData;
      if(envelope.version!==1 || trading.version!==1 || !Array.isArray(envelope.data?.projects) || !Array.isArray(trading.sessions))throw Error('REPORT_UNAVAILABLE');
      if(!envelope.data.projects.some(p=>p.id===projectId&&p.templateId==='trading'))throw Error('REPORT_PROJECT_UNAVAILABLE');
      if(jobId && !envelope.data.jobs.some(j=>j.id===jobId&&j.projectId===projectId))throw Error('REPORT_JOB_UNAVAILABLE');
      return projectTradingReport(jobId?{...trading,sessions:trading.sessions.filter(s=>s.jobId===jobId&&s.projectId===projectId)}:trading,envelope.data,projectId,new Date().toISOString(),3);
    }
    throw Error('REPORT_SNAPSHOT_CHANGING');
  };
}
