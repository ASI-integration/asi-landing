"""Protected G2 only. Read-only forced command and owner login attestation."""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from beget_g2_operator_witness import Block, require, unique
from protected_c4_unit_apply import IP, HOST_KEY, WITNESS_USER

REPO = 'ASI-integration/asi-landing'
OWNER = 207600140
HEX = r'[a-f0-9]{64}'


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def validate(raw, sha):
    value = json.loads(raw, object_pairs_hook=unique)
    require(type(value) is dict and set(value) == {
        'release', 'artifactSha256', 'unitHash', 'pid', 'invocation', 'sourcePr'}, 'MANIFEST')
    require(re.fullmatch('[a-f0-9]{40}', sha) and value['release'] == sha, 'RELEASE')
    for key in ('unitHash', 'artifactSha256'):
        require(re.fullmatch(HEX, value[key]) and value[key] != '0' * 64, 'HASH')
    require(re.fullmatch('[a-f0-9]{32}', value['invocation']), 'INVOCATION')
    require(type(value['pid']) is int and value['pid'] > 1 and
            type(value['sourcePr']) is int and value['sourcePr'] > 0, 'IDENTITY')
    return value


def receipt(raw, plan):
    value = json.loads(raw, object_pairs_hook=unique)
    expected = {key: plan[key] for key in ('release', 'unitHash', 'invocation', 'pid')}
    expected.update(schema='asi.beget.g2.operator.v1', status='OPERATOR_FLAGS_OBSERVED',
                    effectiveLists=2, effectiveFlags=7, humanLogin='NOT_PROVEN')
    require(type(value) is dict and value == expected and
            all(type(value[k]) is type(v) for k, v in expected.items()), 'WITNESS')
    return digest(value)


def observe(plan, account, key):
    require(re.fullmatch(r'[a-z][a-z0-9_-]{1,30}', account) and
            account not in ('root', 'asi-staging', WITNESS_USER) and key.strip(), 'CHANNEL')
    with tempfile.TemporaryDirectory() as folder:
        identity, known = Path(folder) / 'identity', Path(folder) / 'known'
        identity.write_text(key.strip() + '\n', encoding='ascii')
        identity.chmod(0o600)
        known.write_text(IP + ' ssh-ed25519 ' + HOST_KEY + '\n', encoding='ascii')
        # No remote command, no agent, no provider token or user configuration.
        proc = subprocess.run([
            '/usr/bin/ssh', '-F', '/dev/null', '-T', '-a', '-x', '-i', str(identity),
            '-oBatchMode=yes', '-oConnectTimeout=8', '-oClearAllForwardings=yes',
            '-oIdentitiesOnly=yes', '-oIdentityAgent=none', '-oStrictHostKeyChecking=yes',
            '-oPreferredAuthentications=publickey', '-oGlobalKnownHostsFile=/dev/null',
            '-oUserKnownHostsFile=' + str(known), '-oUpdateHostKeys=no', account + '@' + IP],
            env={'PATH': '/usr/bin:/bin'}, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=20, check=True)
        require(len(proc.stdout) <= 1024, 'SIZE')
        return receipt(proc.stdout, plan)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def comments(number, token):
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    for page in range(1, 11):
        url = f'https://api.github.com/repos/{REPO}/issues/{number}/comments?per_page=100&page={page}'
        request = urllib.request.Request(url, headers={'Authorization': 'Bearer ' + token,
            'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'})
        with client.open(request, timeout=8) as result:
            data = json.load(result, object_pairs_hook=unique)
        require(type(data) is list and len(data) <= 100, 'COMMENTS')
        yield from data
        if len(data) < 100:
            return
    raise Block('PAGINATION')


def evidence(comment, challenge, pr):
    user = comment.get('user') or {}
    if not (type(comment.get('id')) is int and comment['id'] > 0 and user.get('id') == OWNER
            and user.get('type') == 'User' and comment.get('author_association') == 'OWNER'
            and comment.get('performed_via_github_app', False) is None and
            comment.get('created_at') and comment['created_at'] == comment.get('updated_at') and
            comment.get('html_url') == f"https://github.com/{REPO}/pull/{pr}#issuecomment-{comment['id']}"):
        return None
    match = re.fullmatch(re.escape(challenge) + ':ANON401_GOOGLE_CRM_OPS_OK:(' + HEX + ')',
                         comment.get('body') or '')
    return match[1] if match and match[1] != '0' * 64 else None


def run(env):
    require(env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_REF'] == 'refs/heads/main' and
            env['GITHUB_REF_PROTECTED'] == 'true' and env['GITHUB_EVENT_NAME'] == 'workflow_dispatch'
            and env['GITHUB_RUN_ATTEMPT'] == '1' and env['GITHUB_ACTOR_ID'] == str(OWNER)
            and env['GITHUB_ACTOR'] == env['GITHUB_TRIGGERING_ACTOR']
            and re.fullmatch('[1-9][0-9]*', env['GITHUB_RUN_ID']), 'PROVENANCE')
    sha = env['GITHUB_SHA']
    plan = validate(env['REVIEWED'], sha)
    require(digest(plan) == env['APPROVED_MANIFEST'], 'UNREVIEWED_MANIFEST')
    require(subprocess.check_output(['/usr/bin/git', 'rev-parse', 'HEAD'], cwd=ROOT,
            env={'PATH': '/usr/bin:/bin'}).decode().strip() == sha, 'CHECKOUT')
    before = observe(plan, env['G2_ACCOUNT'], env['G2_KEY'])
    challenge = ':'.join(['ASI-G2-LOGIN', env['GITHUB_RUN_ID'], sha, digest(plan), before, secrets.token_hex(16)])
    stop = time.monotonic() + 300
    print('Only AFTER approved Firefox login and both checks, owner on PR', plan['sourcePr'],
          challenge + ':ANON401_GOOGLE_CRM_OPS_OK:<sha256>', flush=True)
    while time.monotonic() < stop:
        matches = [(c['id'], h) for c in comments(plan['sourcePr'], env['READ_TOKEN'])
                   if (h := evidence(c, challenge, plan['sourcePr']))]
        if matches:
            require(len(matches) == 1 and time.monotonic() < stop, 'HUMAN_WINDOW')
            after = observe(plan, env['G2_ACCOUNT'], env['G2_KEY'])
            require(after == before and time.monotonic() < stop, 'INTERVAL')
            print('G2_STABLE OWNER_ATTESTED', before, *matches[0])
            return
        time.sleep(10)
    raise Block('HUMAN_TIMEOUT')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        run(os.environ)
    except Exception as error:
        print('BLOCKED', str(error) if type(error) is Block else 'CHANNEL_OR_INPUT')
        sys.exit(2)
