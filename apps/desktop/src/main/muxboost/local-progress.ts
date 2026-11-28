export type LocalProgressState='INTAKE_READY'|'PLAN_READY'|'MUTATION_REQUESTED'|'MUTATION_APPLIED'|'TEST_RUN'|'REPAIR'|'VERIFIED'|'FINAL';
/** Observations only. Never supplies code, requests a mutation, or changes tool authority. */
export class LocalCodingProgress {
  readonly records: Array<{kind:'progress';state:LocalProgressState;detail?:string}>=[];
  mutationRequested=false; mutationApplied=false; readsWithoutMutation=0;
  constructor(readonly coding:boolean,readonly publish:(record:unknown)=>void=()=>{}){}
  mark(state:LocalProgressState,detail?:string){
    if(state==='MUTATION_REQUESTED'){this.mutationRequested=true;this.readsWithoutMutation=0;}
    if(state==='MUTATION_APPLIED')this.mutationApplied=true;
    const record={kind:'progress' as const,state,...(detail?{detail}: {})};this.records.push(record);this.publish(record);
  }
  discovery(){return this.coding&&!this.mutationRequested&&++this.readsWithoutMutation>=3;}
}
