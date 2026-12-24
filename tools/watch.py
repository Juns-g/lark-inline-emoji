#!/usr/bin/env python3
"""Optional update watcher & LaunchAgent manager for lark-inline-emoji (macOS).

Detects when Lark / Feishu Desktop replaces lark-api.asar (auto-update or manual
update) and checks whether lark-inline-emoji (and coexisting lark-emoji-kit, if
installed) are still present.

IMPORTANT (Safety Default):
  Background auto-reinject is DISABLED by default (notify-only). Modern macOS
  `syspolicyd` performs a full bundle integrity scan on the FIRST launch of
  every newly updated Lark.app build even without `com.apple.quarantine`. If a
  background watcher patches `lark-api.asar` before the user launches the new
  Lark build once, Gatekeeper rejects launch with "Lark is damaged".

  Users should let each updated Lark.app open once normally, then re-run
  `lark-reinject` (or ask their AI agent to re-inject). Background
  auto-reinject is strictly opt-in via `--auto-reinject`.

Zero dependencies: Python 3 stdlib only.
"""
import argparse
import json
import os
import plistlib
import subprocess
import sys
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(SCRIPT_DIR)
sys.path.insert(0, SCRIPT_DIR)

import asar_patch
import catalog_builder

WATCHER_LABEL = 'com.juns.lark-inline-emoji.watcher'
PLIST_PATH = os.path.expanduser('~/Library/LaunchAgents/%s.plist' % WATCHER_LABEL)


def expected_plugins(lek_home=None):
    lek = os.path.expanduser(lek_home or '~/.lark-emoji-kit')
    out = ['lark-inline-emoji']
    if os.path.isfile(os.path.join(lek, 'app/tools/patch.py')):
        out.insert(0, 'lark-emoji-kit')
    return out


def missing_plugins(status, expected):
    missing = []
    if 'lark-emoji-kit' in expected and 'lark-emoji-kit' not in status.get('coexistingPlugins', []):
        missing.append('lark-emoji-kit')
    if 'lark-inline-emoji' in expected and (
        not status.get('patched')
        or status.get('oversized')
        or (status.get('patched') and status.get('quarantinePresent'))
    ):
        missing.append('lark-inline-emoji')
    return missing


def load_state(kit_home):
    p = os.path.join(kit_home, 'watcher-state.json')
    if not os.path.isfile(p):
        return {}
    try:
        with open(p, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


def save_state(kit_home, state):
    os.makedirs(kit_home, exist_ok=True)
    p = os.path.join(kit_home, 'watcher-state.json')
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(state, f, ensure_ascii=False, indent=2)


def send_macos_notification(title, message):
    script = 'display notification %s with title %s' % (json.dumps(message), json.dumps(title))
    try:
        subprocess.run(['osascript', '-e', script], capture_output=True, timeout=5)
    except Exception:
        pass


def check_and_recover(app, kit_home, lek_home=None, notify=True, auto_reinject=False, dry_run=False):
    status = asar_patch.inspect_status(app, kit_home=kit_home)
    expected = expected_plugins(lek_home)
    missing = missing_plugins(status, expected)
    app_key, _, _ = asar_patch.app_identity(app, status['version'])
    state = load_state(kit_home)

    if not missing:
        if state.get('lastNotifiedKey') or state.get('lastStatus') != 'ok':
            state['lastStatus'] = 'ok'
            state['lastCheckedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
            state['lastBuildKey'] = app_key
            state.pop('lastNotifiedKey', None)
            save_state(kit_home, state)
        return {
            'ok': True,
            'action': 'none',
            'version': status['version'],
            'buildKey': app_key,
            'expected': expected,
            'missing': [],
        }

    result = {
        'ok': False,
        'action': 'needs-reinject',
        'version': status['version'],
        'buildKey': app_key,
        'expected': expected,
        'missing': missing,
    }

    if auto_reinject and not dry_run:
        install_py = os.path.join(SCRIPT_DIR, 'install.py')
        cmd = [
            sys.executable,
            install_py,
            '--app', app,
            '--kit-home', kit_home,
            '--reapply-all',
            '--no-network',
            '--no-restart',
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True)
        if proc.returncode == 0:
            state['lastStatus'] = 'auto-reinjected'
            state['lastBuildKey'] = app_key
            state['lastCheckedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
            state.pop('lastNotifiedKey', None)
            save_state(kit_home, state)
            if notify:
                send_macos_notification(
                    'Lark 插件已自动恢复',
                    '飞书 %s 已自动重新注入（%s），重启飞书后生效。' % (status['version'], ' + '.join(expected)),
                )
            result['ok'] = True
            result['action'] = 'auto-reinjected'
            return result
        err_text = ((proc.stderr or '') + '\n' + (proc.stdout or '')).strip()
        result['error'] = err_text[-400:] if err_text else ('exit %d' % proc.returncode)
        result['tccBlocked'] = ('Operation not permitted' in err_text) or ('Permission denied' in err_text)
        result['quarantineBlocked'] = 'com.apple.quarantine' in err_text

    # Notify at most once per Lark build key so the user opens the updated Lark
    # once normally before re-injecting manually (or asking their AI agent).
    if notify and state.get('lastNotifiedKey') != app_key:
        if result.get('quarantineBlocked'):
            send_macos_notification(
                '飞书带有系统隔离属性，需终端恢复',
                '飞书 %s 含 com.apple.quarantine，请在终端执行：lark-reinject' % status['version'],
            )
        else:
            send_macos_notification(
                '飞书已更新，请先打开一次原版再重新注入',
                '飞书 %s 缺少 %s。请先正常打开一次原版飞书完成系统校验，再执行 lark-reinject 或让 AI 重新注入。'
                % (status['version'], ' + '.join(missing)),
            )
        state['lastNotifiedKey'] = app_key
        result['notified'] = True
    else:
        result['notified'] = False

    state['lastStatus'] = 'needs-reinject'
    state['lastBuildKey'] = app_key
    state['lastCheckedAt'] = time.strftime('%Y-%m-%d %H:%M:%S')
    save_state(kit_home, state)
    return result


def discover_authorized_python(tcc_lines=None, fallback=None):
    """Prefer an existing Python 3 executable already listed in macOS App Management TCC."""
    lines = tcc_lines
    if lines is None:
        try:
            res = subprocess.run(
                ['tccutil', 'list', '-s', 'SystemPolicyAppBundles'],
                capture_output=True,
                text=True,
                timeout=5,
            )
            lines = res.stdout.splitlines() if res.returncode == 0 else []
        except Exception:
            lines = []
    for raw in lines:
        cand = raw.strip()
        if not cand.startswith('/'):
            continue
        base = os.path.basename(cand)
        if not (base == 'python3' or base.startswith('python3.')):
            continue
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    return fallback or sys.executable


def build_launch_agent_plist(app, kit_home, python_exe=None, auto_reinject=False):
    py = python_exe or (discover_authorized_python() if auto_reinject else sys.executable)
    watch_script = os.path.join(kit_home, 'app', 'tools', 'watch.py')
    log_path = os.path.join(kit_home, 'watcher.log')
    prog_args = [py, watch_script, '--app', app, '--kit-home', kit_home]
    if auto_reinject:
        prog_args.append('--auto-reinject')
    return {
        'Label': WATCHER_LABEL,
        'ProgramArguments': prog_args,
        'EnvironmentVariables': {
            'LIE_KIT_HOME': kit_home,
        },
        'WatchPaths': [
            os.path.join(app, 'Contents/Info.plist'),
            os.path.join(app, 'Contents/Frameworks/Lark Framework.framework/Versions'),
        ],
        'StartInterval': 300,
        'RunAtLoad': True,
        'Nice': 10,
        'ProcessType': 'Background',
        'StandardOutPath': log_path,
        'StandardErrorPath': log_path,
    }


def install_watcher(app, kit_home, python_exe=None, auto_reinject=False):
    os.makedirs(os.path.dirname(PLIST_PATH), exist_ok=True)
    plist_data = build_launch_agent_plist(app, kit_home, python_exe=python_exe, auto_reinject=auto_reinject)
    with open(PLIST_PATH, 'wb') as f:
        plistlib.dump(plist_data, f, fmt=plistlib.FMT_XML)
    uid = str(os.getuid())
    subprocess.run(['launchctl', 'bootout', 'gui/%s/%s' % (uid, WATCHER_LABEL)], capture_output=True)
    res = subprocess.run(['launchctl', 'bootstrap', 'gui/%s' % uid, PLIST_PATH], capture_output=True, text=True)
    return {
        'plist': PLIST_PATH,
        'label': WATCHER_LABEL,
        'python': plist_data['ProgramArguments'][0],
        'autoReinject': bool(auto_reinject),
        'mode': 'auto-reinject' if auto_reinject else 'notify-only',
        'loaded': res.returncode == 0,
        'stderr': res.stderr.strip(),
    }


def uninstall_watcher():
    uid = str(os.getuid())
    subprocess.run(['launchctl', 'bootout', 'gui/%s/%s' % (uid, WATCHER_LABEL)], capture_output=True)
    removed = False
    if os.path.isfile(PLIST_PATH):
        os.remove(PLIST_PATH)
        removed = True
    return {'plist': PLIST_PATH, 'label': WATCHER_LABEL, 'removed': removed}


def main():
    ap = argparse.ArgumentParser(description='Watch Lark.app updates and notify (or opt-in recover) emoji plugins.')
    ap.add_argument('--app', default='/Applications/Lark.app')
    ap.add_argument('--kit-home', default=catalog_builder.default_kit_home())
    ap.add_argument('--run', action='store_true', help='Legacy flag kept for compatibility; notify-only unless --auto-reinject is also passed')
    ap.add_argument(
        '--auto-reinject',
        action='store_true',
        help='OPT-IN (experimental): write lark-api.asar in background. Known issue: can race macOS Gatekeeper first-launch scan on updated Lark builds.',
    )
    ap.add_argument('--check-quiet', action='store_true', help='Print 1-line reminder only when plugins are missing; no auto-write')
    ap.add_argument('--install-watcher', action='store_true', help='Install & load optional macOS LaunchAgent watcher (notify-only by default)')
    ap.add_argument('--uninstall-watcher', action='store_true', help='Unload & remove macOS LaunchAgent watcher')
    ap.add_argument('--no-notify', action='store_true')
    args = ap.parse_args()

    kit_home = os.path.expanduser(args.kit_home)
    if args.install_watcher:
        print(json.dumps(install_watcher(args.app, kit_home, auto_reinject=args.auto_reinject), ensure_ascii=False, indent=2))
        return
    if args.uninstall_watcher:
        print(json.dumps(uninstall_watcher(), ensure_ascii=False, indent=2))
        return
    if args.check_quiet:
        status = asar_patch.inspect_status(args.app, kit_home=kit_home)
        missing = missing_plugins(status, expected_plugins())
        if missing:
            print('[lark-inline-emoji] Lark %s missing %s — launch Lark once normally, then run: lark-reinject' % (status['version'], ' + '.join(missing)))
            raise SystemExit(2)
        return

    res = check_and_recover(args.app, kit_home, notify=not args.no_notify, auto_reinject=bool(args.auto_reinject))
    print(json.dumps(res, ensure_ascii=False))


if __name__ == '__main__':
    main()
