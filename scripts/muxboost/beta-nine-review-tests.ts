import './pass-five-review-tests.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {MuxBoostService} from '../../apps/desktop/src/main/muxboost/service.js';
import {atomicJson} from '../../apps/desktop/src/main/muxboost/owned-paths.js';
for(const master of [true,false])test('beta.8 explicit master '+master+' survives beta.9 review upgrade',async()=>{const root=resolve('scripts/muxboost/.build/beta9/upgrade-'+randomUUID());await atomicJson(root,'preferences.json',{master,eco:{enabled:false,gpu:true},high:{enabled:false,gpu:false},localChat:{high:{gpu:true},ecoReviewer:{enabled:false,gpu:true}}});await atomicJson(root,'review-first-use.json',{version:'0.1.0-beta.8-review'});const s=new MuxBoostService(root,async()=>root,true);s.downloads.verify=async()=>false;await s.init();assert.equal(s.preferences.master,master);assert.equal(s.preferences.localChat?.high.gpu,true);assert.equal(s.preferences.eco.gpu,true);assert.equal(s.entitlement.expiresAt,'2026-10-01T00:00:00Z');await s.dispose();});
