import {pmId,pmObject,PersonalValidationError} from '../../personal/contracts.js';
import type {StudioReportContextRef} from '../../personal/notices.js';
export function parseReportContext(value:unknown):StudioReportContextRef|undefined {
  if(value===undefined)return undefined;
  const v=pmObject(value,'reportContext');
  const keys=['messageId','projectId','officeId','jobId','reportVersion','routeId','sourceHash'] as const;
  if(Object.keys(v).length!==keys.length||Object.keys(v).some(k=>!keys.includes(k as typeof keys[number])))throw new PersonalValidationError('invalid-input','Invalid selected report.');
  const result=Object.fromEntries(keys.map(k=>[k,pmId(v[k],k)])) as unknown as StudioReportContextRef;
  if(!/^[a-f0-9]{64}$/.test(result.sourceHash))throw new PersonalValidationError('invalid-input','Invalid report source version.');
  return result;
}
