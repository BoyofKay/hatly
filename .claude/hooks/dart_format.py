#!/usr/bin/env python3
"""PostToolUse: format a Dart file right after Claude edits it (dart format), with
the Dart SDK this repository's CI uses (owner decision, 30 Nov 2026: the code was
formatted once, see .git-blame-ignore-revs). Silent no-op when no SDK is found."""
import json
import os
import shutil
import subprocess
import sys

# Flutter 3.47.3 (Hatly ci.yml) first, then any dart on the PATH.
DARTS = ['/opt/flutter-3.47.3/bin/dart']


def main():
    try:
        data = (json.load(sys.stdin).get('tool_input') or {})
    except Exception:
        return 0
    path = data.get('file_path') or ''
    if not path.endswith('.dart') or not os.path.exists(path):
        return 0
    dart = next((d for d in DARTS if os.path.exists(d)), None) or shutil.which('dart')
    if not dart:
        return 0
    try:
        subprocess.run([dart, 'format', '--output=write', path], capture_output=True, timeout=60)
    except Exception:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main())
