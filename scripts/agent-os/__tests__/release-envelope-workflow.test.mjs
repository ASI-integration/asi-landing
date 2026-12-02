import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

function offlineSuite(args){
  const env={...process.env};
  for(const key of Object.keys(env)){
    if(key.startsWith('NODE_TEST')||key.startsWith('NODE_CHANNEL')) delete env[key];
  }
  return spawnSync(process.execPath,args,{
    cwd:fileURLToPath(new URL('../../..',import.meta.url)),
    encoding:'utf8',timeout:90000,execArgv:[],env,
  });
}

const workflow=readFileSync(new URL('../../../.github/workflows/pr-validation.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
const jobs=Object.fromEntries([...workflow.split('\njobs:\n')[1].matchAll(/^  ([a-z_-]+):\n([\s\S]*?)(?=^  [a-z_-]+:\n|$(?![\s\S]))/gm)]
  .map(m=>[m[1],m[2]]));

test('required validate remains aggregate admission, never a source-only green check',()=>{
  assert.deepEqual(Object.keys(jobs).sort(),['channel-manager-recovery-postgres','source_validation','validate']);
  assert.match(jobs.validate,/needs: \[source_validation, channel-manager-recovery-postgres\]/);
  assert.match(jobs.validate,/if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(jobs.validate,/SOURCE_RESULT: \$\{\{ needs.source_validation.result \}\}/);
  assert.match(jobs.validate,/RECOVERY_RESULT: \$\{\{ needs.channel-manager-recovery-postgres.result \}\}/);
  assert.equal((jobs.validate.match(/node scripts\/agent-os\/check-demo-release.mjs --ci/g)||[]).length,1);
  assert.doesNotMatch(jobs.source_validation,/check-demo-release.mjs --ci/);
  assert.doesNotMatch(jobs.validate,/continue-on-error|\|\| true/);
  assert.match(jobs.source_validation,/timeout-minutes: 45\n/);
  assert.match(jobs.validate, /timeout-minutes: 5\n/);
  assert.match(jobs['channel-manager-recovery-postgres'], /timeout-minutes: 20\n/);
  assert.match(jobs.source_validation, /name: source_validation\n    runs-on: ubuntu-24\.04\n/);
  assert.match(jobs.validate, /name: validate\n/);
  assert.match(jobs.validate, /runs-on: ubuntu-24\.04\n/);
  assert.match(jobs['channel-manager-recovery-postgres'], /name: channel-manager-recovery-postgres\n    runs-on: ubuntu-24\.04\n/);
  assert.doesNotMatch(workflow, /github\.job/);
  assert.doesNotMatch(workflow, /runs-on:.*self-hosted|runs-on:.*asi-|pull_request_target|secrets\./);
  assert.doesNotMatch(workflow, /^    environment:/m);
  assert.match(jobs.source_validation, /test "\$RUNNER_ENVIRONMENT" = github-hosted/);
  assert.match(jobs.validate, /test "\$RUNNER_ENVIRONMENT" = github-hosted/);
  assert.match(jobs['channel-manager-recovery-postgres'], /test "\$RUNNER_ENVIRONMENT" = github-hosted/);
  assert.match(jobs['channel-manager-recovery-postgres'], /permissions: \{\}/);
});

test('third-party fork pull requests stay unexecuted and cannot turn skipped jobs into a green validate',()=>{
  const gate="github.event_name == 'workflow_dispatch' || (github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.head.repo.fork == false)";
  for(const id of ['source_validation','channel-manager-recovery-postgres']){
    assert.match(jobs[id],new RegExp(`if: \\$\\{\\{ ${gate.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')} \\}\\}`));
  }
  assert.match(jobs.validate,/if: \$\{\{ !cancelled\(\) \}\}/);
  assert.doesNotMatch(jobs.validate,/head\.repo|workflow_dispatch/);
  assert.match(jobs.validate,/test "\$SOURCE_RESULT" = success/);
  assert.match(jobs.validate,/test "\$RECOVERY_RESULT" = success/);
  const admit=(eventName,repo)=>eventName==='workflow_dispatch'||(repo?.full_name==='ASI-integration/asi-landing'&&repo?.fork===false);
  assert.equal(admit('workflow_dispatch',null),true);
  assert.equal(admit('pull_request',{full_name:'ASI-integration/asi-landing',fork:false}),true);
  assert.equal(admit('pull_request',{full_name:'other/asi-landing',fork:true}),false);
  assert.equal(admit('pull_request',{full_name:'other/asi-landing',fork:false}),false);
  assert.equal(admit('pull_request',{full_name:'ASI-integration/asi-landing',fork:true}),false);
});

test('v0 scope check runs only after source success and checkout',()=>{
  const marker='- name: Validate demo release milestones and PR scope\n';
  const step=jobs.validate.split(marker)[1];
  assert.ok(step);
  assert.match(step,/if: \$\{\{ success\(\) \}\}/);
  assert.doesNotMatch(step.split('\n      - name:')[0],/!cancelled\(\)/);
  assert.match(jobs.validate,/if: \$\{\{ !cancelled\(\) \}\}/);
  assert.match(jobs.validate,/test "\$SOURCE_RESULT" = success/);
});

test('aggregate dependency guard rejects failure, cancellation, skipped and unknown results',()=>{
  const script=jobs.validate.match(/name: Require successful source jobs\n[\s\S]*?run: \|\n([\s\S]*?)(?=      - name:)/)[1]
    .split('\n').map(s=>s.replace(/^          /,'')).join('\n');
  for(const source of ['success','failure','cancelled','skipped','']){
    for(const recovery of ['success','failure','cancelled','skipped','']){
      const result=spawnSync('bash',['--noprofile','--norc','-eo','pipefail','-c',script],
        {env:{PATH:process.env.PATH,SOURCE_RESULT:source,RECOVERY_RESULT:recovery}});
      assert.equal(result.status===0,source==='success'&&recovery==='success',`${source}/${recovery}`);
    }
  }
});

test('admission keeps v0 token/command and full history without persisted credentials',()=>{
  assert.match(jobs.validate,/fetch-depth: 0\n          persist-credentials: false/);
  assert.match(jobs.validate,/GITHUB_TOKEN: \$\{\{ github.token \}\}/);
  assert.match(jobs.validate,/node scripts\/agent-os\/check-demo-release.mjs --ci/);
  assert.doesNotMatch(jobs.validate,/readAndAssessProtectedGateProposal|AUTHORIZED|skip[-_]gate/i);
});

test('trusted boundary executes protected base only and retains independent v0 admission',()=>{
  const trusted=readFileSync(new URL('../../../.github/workflows/asi-release-governance.yml',import.meta.url),'utf8');
  assert.match(trusted,/ref: \$\{\{ github.event.pull_request.base.sha \}\}/);
  assert.match(trusted,/run: node scripts\/agent-os\/check-demo-release.mjs --ci/);
  assert.doesNotMatch(trusted,/continue-on-error|readAndAssessProtectedGateProposal/);
});

test('reviewer no-spend negatives stay in the offline suite',()=>{
  const result=offlineSuite(['--test','scripts/agent-os/__tests__/reviewer-permit.test.mjs']);
  assert.equal(result.status,0,(result.stdout||'')+(result.stderr||''));
  assert.match(result.stdout||'',/# pass 5|ℹ pass 5/);
});

test('ephemeral dispatcher decisions stay in the offline suite',()=>{
  const result=offlineSuite(['--test','scripts/ci/ephemeral-dispatcher.test.mjs']);
  assert.equal(result.status,0,(result.stdout||'')+(result.stderr||''));
  assert.match(result.stdout||'',/# fail 0|ℹ fail 0/);
  assert.match(result.stdout||'',/installed dispatcher tree/);
});
