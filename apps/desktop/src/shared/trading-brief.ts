/** Conservative conflict disclosure. It never rewrites owner-authored text. */
export function tradingBriefConflicts(text:string,symbol:string,environment:string):string[] {
  const conflicts:string[]=[];
  const symbols=[...new Set(text.toUpperCase().match(/\b(?:BTCUSDT|ETHUSDT|BNBUSDT)\b/g)??[])];
  if(symbols.some(s=>s!==symbol))conflicts.push('The brief names a different instrument. Clarify it or select the intended symbol before starting.');
  const modes=[...new Set(text.toUpperCase().match(/\b(?:PAPER|SPOT_TESTNET|TESTNET)\b/g)??[])].map(m=>m==='TESTNET'?'SPOT_TESTNET':m);
  if(modes.some(m=>m!==environment))conflicts.push('The brief names a different execution mode. Clarify it before starting; the visible mode remains authoritative.');
  return conflicts;
}
