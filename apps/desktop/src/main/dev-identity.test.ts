import {test} from 'node:test';import assert from 'node:assert/strict';
import {desktopAppVersion} from './dev-identity.js';
test('unpackaged MAIN reports its compiled package identity rather than Electron',()=>assert.equal(desktopAppVersion('33.2.1',false,true,'0.1.0-beta.13.19-review'),'0.1.0-beta.13.19-review'));
test('packaged identity stays the installed app version',()=>assert.equal(desktopAppVersion('2.0.1',true,true,'dev-other'),'2.0.1'));
test('an unqualified runtime cannot claim an internal compiled DEV identity',()=>assert.equal(desktopAppVersion('33.2.1',false,false,'dev-other'),'33.2.1'));
