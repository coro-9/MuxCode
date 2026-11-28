import { execFileSync } from 'node:child_process';
const ps = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'electron.exe' } | Select-Object ProcessId,CommandLine | ConvertTo-Json`;
const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { maxBuffer: 16 * 1024 * 1024 }).toString();
const arr = JSON.parse(out);
const list = Array.isArray(arr) ? arr : [arr];
for (const p of list) console.log(p.ProcessId, '|', (p.CommandLine || '').replace(/\s+/g, ' ').slice(0, 160));
console.log('debug-port procs:', list.filter((p) => /remote-debugging/.test(p.CommandLine || '')).length);
