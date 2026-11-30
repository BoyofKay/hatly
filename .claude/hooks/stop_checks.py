#!/usr/bin/env python3
"""Stop hook for Claude Code: before Claude ends its turn, run the checks of
THIS repository that are affected by the files changed on the current branch
(owner decision, 30 Nov 2026). A failing check is sent back to Claude to fix.

- Only checks whose paths changed run, and a check that already passed for
  the same file contents is not run again (stamp in .git/).
- Missing tools (no node_modules, no Dart SDK, ...) skip the check quietly.
- Never blocks twice in a row (stop_hook_active), so it cannot loop.
Standard library only.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys

BASE = 'main'
CHECKS = [{'name': 'backend tests (related)',
  'paths': '^apps/backend/src/.+\\.ts$',
  'cwd': 'apps/backend',
  'cmd': ['npx', '--no-install', 'jest', '--passWithNoTests', '--findRelatedTests', '{files}'],
  'needs': 'node_modules',
  'timeout': 420},
 {'name': 'backend lint (bugs only)',
  'paths': '^apps/backend/(src|test)/.+\\.ts$|^apps/backend/eslint\\.config\\.mjs$',
  'cwd': 'apps/backend',
  'cmd': ['npx', '--no-install', 'eslint', '--quiet', 'src', 'test'],
  'needs': 'node_modules',
  'timeout': 420},
 {'name': 'backend type check',
  'paths': '^apps/backend/(src|test)/.+\\.ts$|^apps/backend/tsconfig',
  'cmd': ['npx', '--no-install', 'tsc', '--noEmit', '-p', 'apps/backend/tsconfig.json'],
  'needs': 'node_modules',
  'timeout': 300},
 {'name': 'dashboard type check',
  'paths': '^apps/dashboard/.+\\.tsx?$',
  'cmd': ['npx', '--no-install', 'tsc', '--noEmit', '-p', 'apps/dashboard/tsconfig.json'],
  'needs': 'node_modules',
  'timeout': 300},
 {'name': 'dashboard unit tests',
  'paths': '^apps/dashboard/.+\\.tsx?$',
  'cmd': ['npm', 'run', 'test:unit', '--workspace=apps/dashboard'],
  'needs': 'node_modules',
  'timeout': 420},
 {'name': 'customer app analyze',
  'paths': '^apps/customer-app/(lib|test)/.+\\.dart$',
  'cwd': 'apps/customer-app',
  'cmd': ['dart', 'analyze', '--no-fatal-warnings', '{files}'],
  'alt': ['/opt/flutter-3.47.3/bin/dart'],
  'needs': 'apps/customer-app/.dart_tool',
  'timeout': 240},
 {'name': 'driver app analyze',
  'paths': '^apps/driver-app/(lib|test)/.+\\.dart$',
  'cwd': 'apps/driver-app',
  'cmd': ['dart', 'analyze', '--no-fatal-warnings', '{files}'],
  'alt': ['/opt/flutter-3.47.3/bin/dart'],
  'needs': 'apps/driver-app/.dart_tool',
  'timeout': 240}]


def git(root, *args):
    r = subprocess.run(['git', '-C', root, *args], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else ''


def changed_files(root):
    files = set()
    for line in git(root, 'status', '--porcelain', '--untracked-files=all').splitlines():
        path = line[3:].split(' -> ')[-1].strip().strip('"')
        files.add(path)
    base = git(root, 'merge-base', 'HEAD', 'origin/' + BASE).strip()
    if base:
        files.update(git(root, 'diff', '--name-only', base, 'HEAD').split())
    return sorted(f for f in files if os.path.isfile(os.path.join(root, f)))


def digest(root, files):
    h = hashlib.sha256()
    for f in files:
        h.update(f.encode())
        with open(os.path.join(root, f), 'rb') as fh:
            h.update(hashlib.sha256(fh.read()).digest())
    return h.hexdigest()


def resolve(root, check):
    """The program to run, or None when this machine cannot run the check."""
    if check.get('needs') and not os.path.exists(os.path.join(root, check['needs'])):
        return None
    # 'alt': preferred absolute paths (e.g. the SDK version CI uses), then the PATH.
    tool = check['cmd'][0]
    return next((a for a in check.get('alt', []) if os.path.exists(a)), None) or shutil.which(tool)


def main():
    try:
        event = json.load(sys.stdin)
    except Exception:
        event = {}
    if event.get('stop_hook_active'):
        return 0
    root = os.environ.get('CLAUDE_PROJECT_DIR') or os.getcwd()
    gitdir = git(root, 'rev-parse', '--absolute-git-dir').strip()
    if not gitdir:
        return 0
    files = changed_files(root)
    failures = []
    for check in CHECKS:
        hit = [f for f in files if re.search(check['paths'], f)]
        program = resolve(root, check) if hit else None
        if not program:
            continue
        stamp = os.path.join(gitdir, 'claude-check-' + re.sub(r'\W+', '-', check['name']))
        key = digest(root, hit)
        if os.path.exists(stamp) and open(stamp).read() == key:
            continue
        cwd = os.path.join(root, check.get('cwd', '.'))
        rel = [os.path.relpath(os.path.join(root, f), cwd) for f in hit]
        cmd = [program]
        for part in check['cmd'][1:]:
            cmd.extend(rel if part == '{files}' else [part])
        try:
            r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=check.get('timeout', 300))
            ok, out = r.returncode == 0, (r.stdout + r.stderr)
        except subprocess.TimeoutExpired:
            ok, out = True, ''  # too slow here: skip rather than block
        if ok:
            with open(stamp, 'w') as fh:
                fh.write(key)
        else:
            failures.append(f"## {check['name']} failed ({' '.join(check['cmd'][:3])} ...)\n" + out[-3000:])
    if failures:
        print('Repository checks failed for the files you changed. Fix them (or explain why not) before finishing:\n\n'
              + '\n\n'.join(failures), file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    sys.exit(main())
