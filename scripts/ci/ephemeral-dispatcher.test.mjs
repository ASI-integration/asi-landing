import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve, dirname} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  GOLD_BYTES, assessHost, authorize, classifyRuntime, pollQueue, readSpendLedger, recover, selectJob,
} from './ephemeral-dispatcher.mjs';
import {CONTRACT} from '../agent-os/check-demo-release.mjs';

const sha = 'a'.repeat(40);
const labels = ['self-hosted', 'linux', 'x64', 'asi-vps-onecom'];
const gold = {symlink:false, uid:0, mode:'0444', virtualBytes:GOLD_BYTES};
const job = (id, over = {}, runId = 10, attempt = 1) => {
  const name = over.name || 'source_validation';
  return {id, name, status:'queued', conclusion:null, labels:[`asi-${runId}-${attempt}-${name}`], ...over};
};
const admitted = (over = {}) => {
  const id = over.id ?? 10;
  const runAttempt = over.runAttempt ?? 1;
  return {
    id, runAttempt, name:'PR Validation', event:'pull_request', repository:'ASI-integration/asi-landing', fork:false,
    workflowFile:'.github/workflows/pr-validation.yml', workflowId:101, expectedWorkflowId:101,
    headSha:sha, exactHead:sha, admission:'owner-comment',
    jobs:[job(3, {}, id, runAttempt)], ...over,
  };
};

test('routine-source admits PR Validation without owner comment', () => {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const contract = JSON.parse(readFileSync(join(ROOT, CONTRACT), 'utf8'));
  const contractB64 = Buffer.from(JSON.stringify(contract)).toString('base64');
  const base = 'b'.repeat(40);
  const body = 'Release-Mode: development\n';
  const pages = {
    'repos/ASI-integration/asi-landing': {full_name:'ASI-integration/asi-landing'},
    'repos/ASI-integration/asi-landing/actions/workflows/pr-validation.yml': {id:101, name:'PR Validation', path:'.github/workflows/pr-validation.yml'},
    'repos/ASI-integration/asi-landing/actions/workflows/agent-intake-triage.yml': {id:202, name:'Agent Intake Triage', path:'.github/workflows/agent-intake-triage.yml'},
    'repos/ASI-integration/asi-landing/actions/runs?status=queued&per_page=20': {workflow_runs:[{
      id:90, workflow_id:101, event:'pull_request', head_sha:sha, run_attempt:1,
      head_repository:{full_name:'ASI-integration/asi-landing'}, pull_requests:[{number:690}],
    }]},
    'repos/ASI-integration/asi-landing/actions/runs?status=in_progress&per_page=20': {workflow_runs:[]},
    'repos/ASI-integration/asi-landing/actions/runs?status=pending&per_page=20': {workflow_runs:[]},
    'repos/ASI-integration/asi-landing/actions/runners?per_page=100': {total_count:0, runners:[]},
    'repos/ASI-integration/asi-landing/commits/main': {sha:base},
    'repos/ASI-integration/asi-landing/actions/runs/90/jobs?per_page=100': {jobs:[job(20, {}, 90)]},
    'repos/ASI-integration/asi-landing/pulls/690': {
      head:{sha, repo:{full_name:'ASI-integration/asi-landing'}},
      base:{ref:'main', sha:base},
      body,
    },
    [`repos/ASI-integration/asi-landing/compare/${base}...${sha}`]: {
      files:[{filename:'src/app/page.tsx'}],
    },
    [`repos/ASI-integration/asi-landing/contents/${CONTRACT}?ref=${base}`]: {
      encoding:'base64', content:contractB64,
    },
    'repos/ASI-integration/asi-landing/issues/690/comments?per_page=100&page=1': [],
  };
  const polled = pollQueue({get(path) {
    if (!(path in pages)) throw new Error(path);
    return pages[path];
  }});
  assert.equal(polled.runs.length, 1);
  assert.equal(polled.runs[0].admission, 'routine-source');
  const selected = selectJob(polled.runs);
  assert.equal(selected.boot, true);
  assert.equal(selected.job.jobId, 20);
  assert.equal(authorize({
    repository:'ASI-integration/asi-landing', jobId:20, runId:90, runAttempt:1, jobName:'source_validation',
    routeLabel:'asi-90-1-source_validation', workflowId:101,
    workflowFile:'.github/workflows/pr-validation.yml',
    headSha:sha, event:'pull_request', admission:'routine-source',
    labels:['asi-90-1-source_validation'],
  }, 20).reason, 'AUTHORIZED_JOB');
});

test('selectJob rejects routine-source outside PR Validation and authorize agrees', () => {
  const intakeRun = {
    id:88, runAttempt:1, name:'Agent Intake Triage', event:'pull_request',
    repository:'ASI-integration/asi-landing', fork:false,
    workflowFile:'.github/workflows/agent-intake-triage.yml', workflowId:202, expectedWorkflowId:202,
    headSha:sha, exactHead:sha, admission:'routine-source',
    jobs:[job(21, {name:'triage'}, 88)],
  };
  assert.equal(selectJob([intakeRun]).boot, false);
  assert.equal(authorize({
    repository:'ASI-integration/asi-landing', jobId:21, runId:88, runAttempt:1, jobName:'triage',
    routeLabel:'asi-88-1-triage', workflowId:202,
    workflowFile:'.github/workflows/agent-intake-triage.yml',
    headSha:sha, event:'pull_request', admission:'routine-source',
    labels:['asi-88-1-triage'],
  }, 21).reason, 'UNAUTHORIZED_JOB');
});

test('only an admitted queued job is selected', () => {
  const runs = [
    admitted({id:11, name:'Deploy to VPS', workflowFile:'.github/workflows/deploy.yml'}),
    admitted({id:9, name:'AI Reviewer Gate', event:'pull_request_target', admission:'owner-comment'}),
    admitted({id:8, fork:true, repository:'other/asi-landing'}),
    admitted({id:12, name:'Agent Intake Triage', event:'workflow_dispatch', admission:'default-branch', workflowFile:'.github/workflows/agent-intake-triage.yml', jobs:[job(4, {name:'triage'}, 12)]}),
    admitted({id:7, jobs:[job(2, {}, 7), job(5, {name:'validate', status:'completed', conclusion:'failure'}, 7)]}),
    admitted({id:6, admission:'missing'}),
    admitted(),
  ];
  const selected = selectJob(runs);
  assert.equal(selected.job.jobId, 2);
  assert.equal(selected.job.routeLabel, 'asi-7-1-source_validation');
  assert.equal(selectJob([admitted({jobs:[job(3, {labels})]})]).boot, false);
  assert.equal(selected.waiting, 3);
  assert.equal(selectJob(runs, null, [2, 4, 3]).reason, 'QUEUE_EMPTY');
  assert.equal(selectJob([admitted({headSha:'b'.repeat(40)})]).boot, false);
});

test('spend ledger is read from sqlite and json cap is ignored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'asi-ledger-'));
  const ledger = join(dir, 'spend.sqlite3');
  writeFileSync(ledger, '');
  const spawn = (_cmd, _args) => ({status:0, stdout:'0 0 1\n'});
  assert.equal(readSpendLedger(ledger, spawn).reason, 'PAID_CALLS_BLOCK');
  const host = assessHost({
    ledgerPath:ledger, paidCalls:'NO', capKopecks:0,
    runners:{total_count:0, runners:[]}, gold, memAvailableKb:8 * 1024 * 1024,
  }, () => ({status:0, stdout:'0 0 1\n'}));
  assert.equal(host.reason, 'PAID_CALLS_BLOCK');
  const ignored = assessHost({
    ledgerPath:ledger, paidCalls:'YES', capKopecks:99,
    runners:{total_count:0, runners:[]}, gold, memAvailableKb:8 * 1024 * 1024,
  }, () => ({status:0, stdout:'0 0 0\n'}));
  assert.equal(ignored.reason, 'HOST_READY');
  rmSync(dir, {recursive:true, force:true});
});

test('owner-comment queue entry survives neighbor compare API failure', () => {
  const base = 'b'.repeat(40);
  const pages = {
    'repos/ASI-integration/asi-landing': {full_name:'ASI-integration/asi-landing'},
    'repos/ASI-integration/asi-landing/actions/workflows/pr-validation.yml': {id:101, name:'PR Validation', path:'.github/workflows/pr-validation.yml'},
    'repos/ASI-integration/asi-landing/actions/workflows/agent-intake-triage.yml': {id:202, name:'Agent Intake Triage', path:'.github/workflows/agent-intake-triage.yml'},
    'repos/ASI-integration/asi-landing/actions/runs?status=queued&per_page=20': {workflow_runs:[{
      id:51, workflow_id:101, event:'pull_request', head_sha:sha, run_attempt:1,
      head_repository:{full_name:'ASI-integration/asi-landing'}, pull_requests:[{number:688}],
    }]},
    'repos/ASI-integration/asi-landing/actions/runs?status=in_progress&per_page=20': {workflow_runs:[{
      id:40, workflow_id:101, event:'pull_request', head_sha:sha, run_attempt:1,
      head_repository:{full_name:'ASI-integration/asi-landing'}, pull_requests:[{number:687}],
    }]},
    'repos/ASI-integration/asi-landing/actions/runs?status=pending&per_page=20': {workflow_runs:[]},
    'repos/ASI-integration/asi-landing/actions/runners?per_page=100': {total_count:0, runners:[]},
    'repos/ASI-integration/asi-landing/commits/main': {sha:base},
    'repos/ASI-integration/asi-landing/actions/runs/40/jobs?per_page=100': {jobs:[job(7, {}, 40)]},
    'repos/ASI-integration/asi-landing/actions/runs/51/jobs?per_page=100': {jobs:[job(11, {}, 51)]},
    'repos/ASI-integration/asi-landing/pulls/687': {head:{sha}, base:{ref:'main', sha:base}},
    'repos/ASI-integration/asi-landing/pulls/688': {head:{sha}, base:{ref:'main', sha:base}, body:'Release-Mode: development\n'},
    'repos/ASI-integration/asi-landing/issues/687/comments?per_page=100&page=1': [{
      user:{id:207600140, type:'User'}, author_association:'OWNER', performed_via_github_app:null,
      body:`ASI-OWNER-APPROVE:CONTRACT-CHANGE:687:${sha}`,
    }],
    'repos/ASI-integration/asi-landing/issues/688/comments?per_page=100&page=1': [],
  };
  const polled = pollQueue({get(path) {
    if (path.includes('/compare/')) throw Object.assign(new Error('COMPARE_DOWN'), {reason:'QUEUE_UNVERIFIED'});
    if (!(path in pages)) throw new Error(path);
    return pages[path];
  }});
  assert.equal(polled.reason, 'QUEUE_READ');
  assert.equal(polled.runs.length, 1);
  assert.equal(polled.runs[0].admission, 'owner-comment');
  assert.equal(polled.runs[0].prNumber, 687);
  const selected = selectJob(polled.runs);
  assert.equal(selected.boot, true);
  assert.equal(selected.job.jobId, 7);
});

test('read-only github poll checks repo, workflow, head, owner, labels and job id', () => {
  const pages = {
    'repos/ASI-integration/asi-landing': {full_name:'ASI-integration/asi-landing'},
    'repos/ASI-integration/asi-landing/actions/workflows/pr-validation.yml': {id:101, name:'PR Validation', path:'.github/workflows/pr-validation.yml'},
    'repos/ASI-integration/asi-landing/actions/workflows/agent-intake-triage.yml': {id:202, name:'Agent Intake Triage', path:'.github/workflows/agent-intake-triage.yml'},
    'repos/ASI-integration/asi-landing/actions/runs?status=queued&per_page=20': {workflow_runs:[{
      id:50, workflow_id:101, event:'pull_request', head_sha:sha, run_attempt:1,
      head_repository:{full_name:'ASI-integration/asi-landing'}, pull_requests:[{number:687}],
    }, {
      id:51, workflow_id:101, event:'pull_request', head_sha:sha, run_attempt:1,
      head_repository:{full_name:'ASI-integration/asi-landing'}, pull_requests:[{number:688}],
    }]},
    'repos/ASI-integration/asi-landing/actions/runs?status=in_progress&per_page=20': {workflow_runs:[{
      id:40, workflow_id:101, event:'pull_request', head_sha:sha, run_attempt:1,
      head_repository:{full_name:'ASI-integration/asi-landing'}, pull_requests:[{number:687}],
    }]},
    'repos/ASI-integration/asi-landing/actions/runs?status=pending&per_page=20': {workflow_runs:[]},
    'repos/ASI-integration/asi-landing/actions/runners?per_page=100': {total_count:1, runners:[{ephemeral:false, labels:['self-hosted','linux','x64']}]},
    'repos/ASI-integration/asi-landing/commits/main': {sha:'b'.repeat(40)},
    'repos/ASI-integration/asi-landing/actions/runs/40/jobs?per_page=100': {jobs:[job(7, {}, 40)]},
    'repos/ASI-integration/asi-landing/actions/runs/50/jobs?per_page=100': {jobs:[job(9, {}, 50)]},
    'repos/ASI-integration/asi-landing/actions/runs/51/jobs?per_page=100': {jobs:[job(11, {}, 51)]},
    'repos/ASI-integration/asi-landing/pulls/687': {head:{sha}},
    'repos/ASI-integration/asi-landing/pulls/688': {head:{sha}},
    'repos/ASI-integration/asi-landing/issues/687/comments?per_page=100&page=1': [{
      user:{id:207600140, type:'User'}, author_association:'OWNER', performed_via_github_app:null,
      body:`ASI-OWNER-APPROVE:CONTRACT-CHANGE:687:${sha}`,
    }],
    'repos/ASI-integration/asi-landing/issues/688/comments?per_page=100&page=1': [],
  };
  const calls = [];
  const polled = pollQueue({get(path) { calls.push(path); if (!(path in pages)) throw new Error(path); return pages[path]; }});
  const selected = selectJob(polled.runs);
  assert.equal(selected.job.jobId, 7);
  assert.equal(selected.job.routeLabel, 'asi-40-1-source_validation');
  assert.equal(calls.includes('repos/ASI-integration/asi-landing/actions/runs?status=in_progress&per_page=20'), true);
  assert.equal(calls.includes('repos/ASI-integration/asi-landing/actions/runs?status=pending&per_page=20'), true);
  const pendingOnly = {
    ...pages,
    'repos/ASI-integration/asi-landing/actions/runs?status=queued&per_page=20': {workflow_runs:[]},
    'repos/ASI-integration/asi-landing/actions/runs?status=in_progress&per_page=20': {workflow_runs:[]},
    'repos/ASI-integration/asi-landing/actions/runs?status=pending&per_page=20': {workflow_runs:[{
      id:60, workflow_id:101, event:'pull_request', head_sha:sha, run_attempt:1,
      head_repository:{full_name:'ASI-integration/asi-landing'}, pull_requests:[{number:687}],
    }]},
    'repos/ASI-integration/asi-landing/actions/runs/60/jobs?per_page=100': {jobs:[
      job(13, {}, 60),
      job(14, {name:'validate', status:'waiting'}, 60),
    ]},
  };
  const held = pollQueue({get(path) {
    if (!(path in pendingOnly)) throw new Error(path);
    return pendingOnly[path];
  }});
  assert.equal(selectJob(held.runs).job.jobId, 13);
  assert.equal(selectJob([admitted({id:60, jobs:[job(14, {name:'validate', status:'pending'}, 60)]})]).boot, false);
  assert.equal(calls.some(path => path.includes('registration-token')), false);
  assert.equal(authorize({
    repository:'ASI-integration/asi-landing', jobId:7, runId:40, runAttempt:1, jobName:'source_validation',
    routeLabel:'asi-40-1-source_validation', workflowId:101, headSha:sha,
    event:'pull_request', admission:'owner-comment', labels:['asi-40-1-source_validation'],
  }, 11).reason, 'UNAUTHORIZED_JOB');
  const blocked = pollQueue({get(path) {
    if (path.endsWith('/runners?per_page=100')) return {total_count:1, runners:[{ephemeral:false, labels}]};
    return pages[path];
  }});
  const ledgerDir = mkdtempSync(join(tmpdir(), 'asi-ledger-'));
  const ledger = join(ledgerDir, 'spend.sqlite3');
  writeFileSync(ledger, '');
  assert.equal(assessHost({
    ledgerPath:ledger, runners:blocked.runners, gold, memAvailableKb:8 * 1024 * 1024,
  }, () => ({status:0, stdout:'0 0 0\n'})).reason, 'PERSISTENT_RUNNER_BLOCK');
  rmSync(ledgerDir, {recursive:true, force:true});
});

test('hangs stop the guest and a failed job is not retried', () => {
  assert.equal(classifyRuntime({conclusion:'success', qemuAlive:true}).retry, false);
  assert.equal(classifyRuntime({seedDetached:true, qemuAgeMs:3300 * 1000}).reason, 'GUEST_JOB_HANG');
  assert.equal(classifyRuntime({timedOut:true}).reason, 'NO_RETRY');
  assert.equal(classifyRuntime({conclusion:'failure'}).retry, false);
});

test('reboot recovery keeps logs and never removes gold or a symlink target', () => {
  const result = recover({
    goldPath:'/var/cache/asi-landing-kvm/gold/image.qcow2',
    workDir:'/var/tmp/asi-ephemeral',
    qemuPids:[1, 4242],
    symlinks:['/var/tmp/asi-ephemeral/guest/evil.qcow2'],
    files:[
      '/var/cache/asi-landing-kvm/gold/image.qcow2',
      '/var/tmp/asi-ephemeral/guest/disk.qcow2',
      '/var/tmp/asi-ephemeral/guest/seed.iso',
      '/var/tmp/asi-ephemeral/guest/console.log',
      '/var/tmp/asi-ephemeral/guest/evil.qcow2',
    ],
  });
  assert.deepEqual(result.remove, [
    '/var/tmp/asi-ephemeral/guest/disk.qcow2',
    '/var/tmp/asi-ephemeral/guest/seed.iso',
  ]);
  assert.equal(result.keep.includes('/var/tmp/asi-ephemeral/guest/console.log'), true);
  assert.equal(result.keep.includes('/var/tmp/asi-ephemeral/guest/evil.qcow2'), true);
  assert.equal(result.rebuildGold, false);
});

test('installed dispatcher tree binds sbin to lib and rolls back a partial copy', () => {
  const source = readFileSync(new URL('./asi-ephemeral-dispatcher.service', import.meta.url), 'utf8');
  assert.equal(/^NoNewPrivileges=/m.test(source), false);
  assert.match(source, /sudo -n/);
  const dir = fileURLToPath(new URL('./prove-installed-dispatcher.sh', import.meta.url));
  if (process.platform === 'win32') {
    const script = `mkdir -p /mnt/hostc\nmountpoint -q /mnt/hostc || mount -t drvfs C: /mnt/hostc\nSTAGE=$(mktemp -d /tmp/asi-ci-prove.XXXXXX)\ncp -r /mnt/hostc/asi-landing/scripts/ci/. "$STAGE"\nfind "$STAGE" -type f -name '*.sh' -exec sed -i 's/\\r$//' {} +\nexport ASI_NODE=/root/node20/bin/node\nexport SRC="$STAGE"\nbash "$SRC/prove-installed-dispatcher.sh"\n`;
    const wrapped = spawnSync('wsl.exe', ['-d', 'ASI-Strigunov4-Restore', '-u', 'root', '--', 'bash', '-s'], {
      input:script, encoding:'utf8', timeout:120000,
    });
    assert.equal(wrapped.status, 0, `${wrapped.stdout || ''}${wrapped.stderr || ''}`);
    assert.match(`${wrapped.stdout || ''}`, /INSTALLED_DISPATCHER_PROVED/);
    return;
  }
  const proof = spawnSync('bash', [dir], {
    encoding:'utf8', timeout:120000,
    env:{...process.env, SRC:fileURLToPath(new URL('./', import.meta.url))},
  });
  assert.equal(proof.status, 0, `${proof.stdout || ''}${proof.stderr || ''}`);
  assert.match(proof.stdout || '', /INSTALLED_DISPATCHER_PROVED/);
});

test('real gold v33 run-one admits one routed job and refuses a foreign job', () => {
  const dir = fileURLToPath(new URL('./prove-gold-v33-run-one.sh', import.meta.url));
  if (process.platform === 'win32') {
    const script = `mkdir -p /mnt/hostc\nmountpoint -q /mnt/hostc || mount -t drvfs C: /mnt/hostc\nSTAGE=$(mktemp -d /tmp/asi-ci-prove.XXXXXX)\ncp -r /mnt/hostc/asi-landing/scripts/ci/. "$STAGE"\nfind "$STAGE" -type f -name '*.sh' -exec sed -i 's/\\r$//' {} +\nexport SRC="$STAGE"\nbash "$SRC/prove-gold-v33-run-one.sh"\n`;
    const wrapped = spawnSync('wsl.exe', ['-d', 'ASI-Strigunov4-Restore', '-u', 'root', '--', 'bash', '-s'], {
      input:script, encoding:'utf8', timeout:120000,
    });
    assert.equal(wrapped.status, 0, `${wrapped.stdout || ''}${wrapped.stderr || ''}`);
    assert.match(`${wrapped.stdout || ''}`, /GOLD_V33_RUN_ONE_PROVED/);
    return;
  }
  const proof = spawnSync('bash', [dir], {
    encoding:'utf8', timeout:120000,
    env:{...process.env, SRC:fileURLToPath(new URL('./', import.meta.url))},
  });
  assert.equal(proof.status, 0, `${proof.stdout || ''}${proof.stderr || ''}`);
  assert.match(proof.stdout || '', /GOLD_V33_RUN_ONE_PROVED/);
});
