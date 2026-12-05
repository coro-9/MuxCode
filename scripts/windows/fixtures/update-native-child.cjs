'use strict';
// Fixed subprocess outcomes used to qualify update-native-process.ts.
switch (process.argv[2]) {
  case 'heartbeat': setTimeout(() => process.stdout.write('completed'), 100); break;
  case 'redacted': process.stderr.write('synthetic-private-detail'); process.exitCode = 2; break;
  case 'timeout': setTimeout(() => {}, 10000); break;
  case 'overflow': process.stdout.write('x'.repeat(4096)); break;
  case 'stdin': process.stdin.pipe(process.stdout); break;
  case 'recognized':
    process.stderr.write('synthetic-private-detail\nMUXCODE-STAGING:set-acl-access-denied\n');
    process.exitCode = 7; break;
  case 'unknown': process.stderr.write('MUXCODE-STAGING:unknown\n'); process.exitCode = 2; break;
  case 'ambiguous': process.stderr.write('MUXCODE-STAGING:set-acl-access-denied\n'.repeat(2)); process.exitCode = 2; break;
  case 'failure': process.exitCode = 2; break;
  case 'success': process.stdout.write('ok'); break;
  default: throw Error('Unknown update-native test fixture');
}
