// MuxCode-managed bundled skill staging (MUX-04 connected-provider repair).
//
// Enablement state for first-party bundled skills lives HERE, not in user
// globals: enabling a skill materializes its exact manifest SKILL.md under
// <userData>/muxcode-skills/<provider>/<skill-id>/SKILL.md; disabling
// removes it. Nothing is ever written to project .agents directories,
// ~/.codex, ~/.copilot, or personal skill locations, and no global config
// is mutated. A skill whose staged bytes differ from the manifest is
// treated as disabled (fail-closed integrity).
//
// Electron-free: plain node:fs over an injected root, fully unit-testable.

import {
  mkdirSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  bundledSkillsFor,
  findBundledSkill,
  parseSkillFrontmatter,
  type BundledDispatchState,
  type BundledSkillTarget,
  type ProviderSkillsReport,
  type ProviderSkillView,
} from '@muse-code-desktop/shared-contracts';
import { ProviderFault } from './core.js';
import { ownedPath } from './owned-path.js';
import { createHash } from 'node:crypto';

/**
 * Selected-version registration is verified by the MUX-05 native probes.
 * Registration and typed input are distinct from live model skill use.
 */
export const CODEX_DISPATCH: {
  readonly state: BundledDispatchState;
  readonly detail: string;
} = {
  state: 'supported',
  detail:
    'Explicit skill items use the exact verified MuxCode SKILL.md path on Codex 0.153.4. Live skill execution requires a submitted turn.',
};

export const COPILOT_DISPATCH: {
  readonly state: BundledDispatchState;
  readonly detail: string;
} = {
  state: 'supported',
  detail:
    'Enabled skills are registered through official session skill directories. Changes apply before the next submitted turn; previous instructions can remain in history. Start a new conversation for fresh context. Live skill use requires a submitted turn.',
};

function dispatchFor(provider: BundledSkillTarget): {
  readonly state: BundledDispatchState;
  readonly detail: string;
} {
  return provider === 'muse' ? {state:'supported',detail:'MuxCode Skills use the official native Muse installation and native slash invocation. Changes apply to new sessions; previous instructions may remain in history.'} : provider === 'codex' ? CODEX_DISPATCH : provider === 'copilot' ? COPILOT_DISPATCH : provider === 'kimi' ? {state:'unverified' as const,detail:'Enabled skills are staged into the private KIMI_CODE_HOME skills directory the official runtime scans. Changes apply to new sessions; previous instructions can remain in history.'} : {state:'unverified' as const,detail:'Enabled skills are staged into the private GROK_HOME skills directory the official runtime scans. Changes apply to new sessions; previous instructions can remain in history.'};
}

export class BundledSkillStore {
  constructor(private readonly stateDir: string) {}

  private intents():Partial<Record<BundledSkillTarget,string[]>>{
    const file=ownedPath(this.stateDir,join(this.stateDir,'bundled-skill-enablement.json'));
    if(!existsSync(file))return {};
    try {
      const data=JSON.parse(readFileSync(file,'utf8'));
      if(data.version!==1||!data.providers||typeof data.providers!=='object'||Array.isArray(data.providers))throw Error();
      for(const [provider,ids]of Object.entries(data.providers))if(!['muse','codex','copilot','kimi','grok'].includes(provider)||!Array.isArray(ids)||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||findBundledSkill(id)?.provider!==provider))throw Error();
      return data.providers;
    }catch{throw new ProviderFault('invalid-input','Bundled skill enablement needs attention. Its existing metadata is preserved.');}
  }

  private dirFor(provider: BundledSkillTarget): string {
    return ownedPath(this.stateDir, join(this.stateDir, 'muxcode-skills', provider));
  }

  /** Staged file for an enabled skill; null unless bytes match the manifest. */
  enabledPath(provider: BundledSkillTarget, id: string): string | null {
    const def = findBundledSkill(id);
    if (!def || def.provider !== provider) return null;
    const file = ownedPath(this.stateDir, join(this.dirFor(provider), def.id, 'SKILL.md'));
    let bytes: string;
    try {
      bytes = readFileSync(file, 'utf8');
    } catch {
      return null;
    }
    return bytes === def.skmd && createHash('sha256').update(bytes).digest('hex') === def.sha256 ? file : null;
  }

  enabledIds(provider: BundledSkillTarget): string[] {
    const declared=this.intents()[provider];
    if(declared){for(const id of declared)if(!this.enabledPath(provider,id))throw new ProviderFault('invalid-input','An enabled skill is missing or changed. Review Skills and enable it again before sending.');return declared;}
    return bundledSkillsFor(provider)
      .filter((d) => this.enabledPath(provider, d.id) !== null)
      .map((d) => d.id);
  }

  list(provider: BundledSkillTarget): ProviderSkillsReport {
    const dispatch = dispatchFor(provider);
    const skills: ProviderSkillView[] = bundledSkillsFor(provider).map(
      (d) => ({
        id: d.id,
        description: parseSkillFrontmatter(d.skmd)?.description ?? null,
        source: d.source,
        scope: d.scope,
        version: d.version,
        enabled: provider!=='muse'&&this.enabledPath(provider, d.id) !== null,
      }),
    );
    return {
      provider,
      skills,
      dispatch: dispatch.state,
      dispatchDetail: dispatch.detail,
      unavailable: null,
      fetchedAt: new Date().toISOString(),
    };
  }

  setEnabled(
    provider: BundledSkillTarget,
    id: string,
    enabled: boolean,
  ): ProviderSkillsReport {
    if(provider==='muse')throw new ProviderFault('invalid-input','Meta activation belongs to its scoped native Skill service.');
    const def = findBundledSkill(id);
    if (!def || def.provider !== provider)
      throw new ProviderFault('invalid-input', 'Unknown bundled skill.');
    const intents=this.intents(),current=intents[provider]??bundledSkillsFor(provider).filter(d=>this.enabledPath(provider,d.id)).map(d=>d.id);
    const dir = ownedPath(this.stateDir, join(this.dirFor(provider), def.id));
    ownedPath(this.stateDir, join(dir,'SKILL.md'));
    if (enabled) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'SKILL.md'), def.skmd, 'utf8');
    } else {
      rmSync(dir, { recursive: true, force: true });
    }
    const file=ownedPath(this.stateDir,join(this.stateDir,'bundled-skill-enablement.json'));
    const temp=ownedPath(this.stateDir,file+'.staging');mkdirSync(this.stateDir,{recursive:true});
    writeFileSync(temp,JSON.stringify({version:1,providers:{...intents,[provider]:enabled?[...new Set([...current,id])]:current.filter(x=>x!==id)}}));renameSync(temp,file);
    return this.list(provider);
  }
  registration(provider: BundledSkillTarget): {skillDirectories: string[]; disabledSkills: string[]; enabled: string[]} {
    const enabled=this.enabledIds(provider);
    if(enabled.length){
      for(const entry of readdirSync(this.dirFor(provider),{withFileTypes:true})){
        const def=findBundledSkill(entry.name),dir=ownedPath(this.stateDir,join(this.dirFor(provider),entry.name));
        if(!def||def.provider!==provider||!entry.isDirectory()||!this.enabledPath(provider,entry.name))throw new ProviderFault('invalid-input','An unexpected or tampered skill is present in the managed registration directory.');
        const files=readdirSync(dir);
        if(files.length!==1||files[0]!=='SKILL.md')throw new ProviderFault('invalid-input','Unexpected files in a managed skill directory.');
      }
    }
    return {skillDirectories:enabled.length?[this.dirFor(provider)]:[],disabledSkills:bundledSkillsFor(provider).filter(s=>!enabled.includes(s.id)).map(s=>s.id),enabled};
  }
  /** Meta content staging has no enablement semantics. Its one canonical toggle
   * authority is the scoped native installation ledger in MuseBundledSkills. */
  stageMuse(id:string):string{
    const def=findBundledSkill(id);if(def?.provider!=='muse')throw new ProviderFault('invalid-input');
    const dir=ownedPath(this.stateDir,join(this.dirFor('muse'),id));mkdirSync(dir,{recursive:true});
    const file=ownedPath(this.stateDir,join(dir,'SKILL.md'));writeFileSync(file,def.skmd);return file;
  }

  /**
   * Remove staged ids that are not current-manifest skills of this
   * provider (renamed/retired or foreign content). Never touches the
   * user's own files: only this provider's managed directory.
   */
  prune(provider: BundledSkillTarget): void {
    let names: string[] = [];
    try {
      names = readdirSync(this.dirFor(provider), { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      return;
    }
    for (const name of names) {
      const def = findBundledSkill(name);
      if (!def || def.provider !== provider)
        rmSync(ownedPath(this.stateDir, join(this.dirFor(provider), name)), {
          recursive: true,
          force: true,
        });
    }
  }

  /** Enabled ids that are also named by $mentions in turn text. */
  resolveMentions(
    provider: BundledSkillTarget,
    mentions: readonly string[],
  ): string[] {
    const enabled = new Set(this.enabledIds(provider));
    return mentions.filter((m) => enabled.has(m));
  }
}
