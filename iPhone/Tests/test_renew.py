import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, call

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "Renewal"))
import renew

NOW = 1900000000
WEEK = 7 * 24 * renew.HOUR


class RenewalTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        for name, path in [('APP', 'Test.app'), ('STATE', 'state.json')]:
            stub = patch.object(renew, name, Path(folder.name)/path)
            stub.start()
            self.addCleanup(stub.stop)
        clock = patch.object(renew.time, 'time', return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)
        self.config = dict(build='1', version='1.0')
        self.state = dict(expiry=NOW + renew.HOUR)
        self.apps = {'apps':[dict(bundleIdentifier=renew.BUNDLE, bundleVersion='1', version='1.0',
                                  builtByDeveloper=True)]}
        self.ready = [{'passcodeRequired':False}, self.apps, {'runningProcesses':[]}]
        for name in ['device','build','notify','verify']:
            stub = patch.object(renew, name)
            setattr(self, name, stub.start())
            self.addCleanup(stub.stop)
        self.build.return_value = self.verify.return_value = NOW+WEEK

    def test_current_is_quiet(self):
        renew.check(self.config, dict(expiry=NOW+WEEK))
        self.build.assert_not_called()
        self.device.assert_not_called()
        self.notify.assert_not_called()

    def test_same_profile_wait_and_throttle(self):
        self.build.return_value = self.state['expiry']
        for i in range(2):
            renew.check(self.config, self.state)
        self.build.assert_called_once()
        self.notify.assert_called_once()
        self.device.assert_not_called()

    def test_defer_when_locked_running_or_missing(self):
        for answers in [[{'passcodeRequired': True}], self.ready[:2]+[{'runningProcesses':[{}]}],
                        [self.ready[0], {'apps':[]}]]:
            self.device.reset_mock()
            self.device.side_effect = answers
            renew.check(self.config, dict(self.state))
            self.assertEqual(len(answers), self.device.call_count)

    def test_no_downgrade_and_no_reinstall_after_removal(self):
        self.apps['apps'][0]['bundleVersion']='2'
        self.device.side_effect=self.ready[:2]
        renew.check(self.config, self.state)
        renew.check(self.config, self.state)
        self.assertEqual(self.device.call_count, 2)
        self.assertEqual(self.state['status'], 'Install changed')

    def test_retry_offline_and_expired(self):
        self.state['expiry'] = NOW-1
        self.device.side_effect = subprocess.TimeoutExpired('device',20)
        renew.check(self.config,self.state)
        self.assertEqual(self.state['expiry'],NOW-1)
        self.notify.assert_called_once()

    def test_failed_update_preserves_expiry(self):
        self.device.side_effect = self.ready + [OSError('offline')]
        renew.check(self.config,self.state)
        self.assertEqual(self.state['expiry'],NOW+renew.HOUR)
        self.notify.assert_called_once()

    def test_successful_in_place_refresh_and_verify(self):
        renew.APP.mkdir()
        self.device.side_effect = self.ready + [{},self.apps]
        renew.check(self.config,self.state)
        self.build.assert_not_called()
        self.assertEqual(self.device.call_args_list[-2:], [
            call(self.config,'install','app',renew.APP,timeout=90),
            call(self.config,'info','apps','--bundle-id',renew.BUNDLE)])
        self.assertEqual(self.device.call_count,5)
        self.assertEqual(renew.json.loads(renew.STATE.read_text())['expiry'],NOW+WEEK)

if __name__ == '__main__':
    unittest.main()
