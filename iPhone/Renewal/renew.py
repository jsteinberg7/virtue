#!/usr/bin/python3
"""User LaunchAgent for development installs. Runs from a private copy of the signed build's sources."""
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
STATE = ROOT / 'state.json'
APP = ROOT / 'DerivedData/Build/Products/Debug-iphoneos/VirtueIdeas.app'
BUNDLE = 'com.local.virtue.ideas'
HOUR = 3600
WINDOW = 48 * HOUR


def run(*args, timeout=35):
    return subprocess.run(args, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          timeout=timeout, check=True).stdout


def verify(app, config):
    run('/usr/bin/codesign', '--verify', '--deep', '--strict', app)
    profile = plistlib.loads(run('/usr/bin/security', 'cms', '-D', '-i', app/'embedded.mobileprovision'))
    info = plistlib.loads((app/'Info.plist').read_bytes())
    team = config['team']
    if (profile['Entitlements']['application-identifier'] != team + '.' + BUNDLE or
            config['udid'] not in profile['ProvisionedDevices'] or team not in profile['TeamIdentifier'] or
            info['CFBundleIdentifier'] != BUNDLE or info['CFBundleVersion'] != config['build'] or
            info['CFBundleShortVersionString'] != config['version']):
        raise ValueError('Unexpected development build')
    return profile['ExpirationDate'].replace(tzinfo=dt.timezone.utc).timestamp()


def save(state):
    tmp = STATE.with_suffix('.tmp')
    tmp.write_text(json.dumps(state, indent=2))
    tmp.replace(STATE)


def device(config, *args, timeout=20):
    with tempfile.TemporaryDirectory(dir=ROOT) as directory:
        path = Path(directory)/'device.json'
        run('/usr/bin/xcrun', 'devicectl', 'device', *args, '--device', config['device'],
            '--timeout', str(timeout), '--json-output', path, timeout=timeout+15)
        data = json.loads(path.read_bytes())
        if data['info']['outcome'] != 'success':
            raise ValueError('Device operation failed')
        result = data['result']
        if result.get('deviceIdentifier', config['device']) != config['device']:
            raise ValueError('Different phone')
        return result


def build(config):
    run('/usr/bin/xcodebuild', '-quiet', '-project', 'iPhone/VirtueIdeas.xcodeproj',
        '-scheme', 'VirtueIdeas', '-configuration', 'Debug', '-derivedDataPath', ROOT/'DerivedData',
        '-destination', 'generic/platform=iOS', '-allowProvisioningUpdates',
        'DEVELOPMENT_TEAM=' + config['team'], 'CODE_SIGN_STYLE=Automatic',
        'CODE_SIGN_IDENTITY=Apple Development', 'build', timeout=480)
    return verify(APP, config)


def installed(config):
    rows = device(config, 'info', 'apps', '--bundle-id', BUNDLE)['apps']
    return (len(rows) == 1 and rows[0]['bundleIdentifier'] == BUNDLE and
            rows[0]['builtByDeveloper'] and rows[0]['bundleVersion'] == config['build'] and
            rows[0]['version'] == config['version'])


def ready(config):
    if device(config, 'info', 'lockState').get('passcodeRequired') is not False:
        return 'Unlock your iPhone near your Mac to finish refreshing Virtue Ideas.'
    if not installed(config):
        return 'Install changed'
    if device(config, 'info', 'processes', '--search', 'VirtueIdeas')['runningProcesses']:
        return 'Finish your draft and close Virtue Ideas on your iPhone so it can refresh.'


def notify(message):
    run('/usr/bin/osascript', '-e', 'on run argv', '-e',
        'display notification (item 1 of argv) with title "Virtue Ideas renewal"',
        '-e', 'end run', message)


def check(config, state):
    now = time.time()
    remaining = state['expiry'] - now
    if remaining > WINDOW or state.get('status') == 'Install changed':
        return

    def defer(reason):
        state['status'] = reason
        save(state)
        if reason != 'Install changed' and remaining <= 24*HOUR and now-state.get('alert',0) >= 24*HOUR:
            notify(reason)
            state['alert'] = now
            save(state)

    # Keep a newer signed build ready even while the phone is away.
    minimum = max(state['expiry'], now + WINDOW)
    try:
        expiry = verify(APP, config) if APP.exists() else 0
    except (OSError, KeyError, ValueError, subprocess.SubprocessError, plistlib.InvalidFileException):
        expiry = 0
    if expiry <= minimum:
        if now-state.get('attempt',0) < (HOUR if remaining > 0 else HOUR/2):
            return
        state['attempt'] = now
        save(state)
        try:
            expiry = build(config)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError, plistlib.InvalidFileException):
            return defer('Open Xcode and check your Apple Account sign-in to refresh Virtue Ideas.')
        if expiry <= minimum:
            return defer('Waiting for Xcode to issue a newer profile for Virtue Ideas.')
    try:
        reason = ready(config)
        if reason:
            return defer(reason)
        # In-place updates only. Never remove the app or launch it in the background.
        device(config, 'install', 'app', APP, timeout=90)
        if not installed(config):
            return defer('Couldn’t verify Virtue Ideas after the update. Check your iPhone.')
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        return defer('Connect your unlocked iPhone to this Mac to refresh Virtue Ideas.')
    save(dict(expiry=expiry, status='Renewed', updated=time.time()))


def main():
    os.umask(0o077)
    with (ROOT/'lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        config = json.loads((ROOT/'config.json').read_bytes())
        state = json.loads(STATE.read_bytes())
        if sys.argv[1:] == ['--verify-setup']:
            if not installed(config) or build(config) < state['expiry']:
                raise RuntimeError('Check the installed version and development profile')
            print('Signed build validated for the installed iPhone app.')
        elif len(sys.argv) == 1:
            check(config, state)


if __name__ == '__main__':
    main()
