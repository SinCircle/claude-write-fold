"""Exercise the shipped Windows setup using a disposable profile and a copy of a native Claude binary."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile


def sha256(path):
    checksum = hashlib.sha256()
    with path.open('rb') as source:
        for block in iter(lambda: source.read(1024 * 1024), b''):
            checksum.update(block)
    return checksum.hexdigest()


def check(setup, original, root):
    setup = Path(shutil.copy2(setup, root))
    profile = root / '用户 #1 %'
    local = profile / 'AppData/Local'
    temp = local / 'Temp'
    temp.mkdir(parents=True)
    env = dict(os.environ, USERPROFILE=str(profile), LOCALAPPDATA=str(local),
               APPDATA=str(profile / 'AppData/Roaming'), CLAUDE_CONFIG_DIR=str(profile / '.claude'),
               TEMP=str(temp), TMP=str(temp),
               PATH=str(Path(os.environ['WINDIR']) / 'System32'))

    def run(*args, success=True):
        result = subprocess.run([str(setup), *map(str, args)], env=env, cwd=root,
                                input=b'\n', stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=240)
        if (result.returncode == 0) != success:
            raise RuntimeError(result.stdout.decode('utf8', errors='replace'))
        assert not list(temp.glob('ClaudeWriteFold-*')), 'Setup left its extracted runtime behind.'
        return result.stdout

    run('--help')
    assert b'Cannot find' in run(success=False)
    unknown = root / 'unsupported.exe'
    unknown.write_bytes(b'unsupported')
    run('--install', '--source', unknown, success=False)
    assert unknown.read_bytes() == b'unsupported'

    installed = profile / '.local/bin/claude.exe'
    installed.parent.mkdir(parents=True)
    shutil.copyfile(original, installed)
    before = sha256(original)
    run('--check', '--source', installed)
    assert sha256(installed) == before
    run()
    state_dir = local / 'Claude Write Fold'
    state = json.loads((state_dir / 'install.json').read_text(encoding='utf8'))
    assert sha256(installed) == state['patchedSha256'] != before
    assert sha256(state_dir / state['originalBackup']) == state['originalSha256'] == before
    assert b'Already current' in run('--install')
    run('--restore')
    assert sha256(installed) == before
    run('--install')

    # Existing portable users keep the executable beside the previous install record.
    portable = root / 'portable'
    state_dir.rename(portable)
    setup = Path(shutil.copy2(setup, portable))
    run('--restore')
    assert sha256(installed) == before
    assert not state_dir.exists(), 'Setup should have used the portable install record.'
    assert sha256(original) == before
    print('PASS: missing and unsupported installs, check, double-click install, backup, repeat install, portable restore.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--setup', type=Path, required=True)
    parser.add_argument('--source', type=Path, required=True, help='An unmodified Windows x64 Claude executable')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='wf-test-') as work:
        check(args.setup.resolve(), args.source.resolve(), Path(work))
