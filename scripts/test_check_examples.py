"""Black-box checks for the Python JSON Schema example validator."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "check-examples.py"
EXAMPLE = ROOT / "packages/adapter-fixture/examples/anna-first-item.trace.json"


class CheckExamplesTest(unittest.TestCase):
    def run_check(self, *paths, cwd=None):
        return subprocess.run(
            [sys.executable, str(SCRIPT), *map(str, paths)],
            cwd=cwd, capture_output=True, text=True, check=False,
        )

    def test_default_checks_examples_from_another_working_directory(self):
        with tempfile.TemporaryDirectory() as directory:
            result = self.run_check(cwd=directory)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("anna-first-item-mobile.trace.json", result.stdout)
        self.assertIn("tiny-todo-first-task.trace.json", result.stdout)
        self.assertIn("anna-first-item.trace.json", result.stdout)

    def test_explicit_file_is_validated(self):
        result = self.run_check(EXAMPLE)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("anna-first-item.trace.json", result.stdout)
        self.assertNotIn("tiny-todo", result.stdout)

    def test_invalid_trace_fails_and_reports_the_property(self):
        trace = json.loads(EXAMPLE.read_text())
        trace["id"] = ""
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "invalid.trace.json"
            path.write_text(json.dumps(trace))
            result = self.run_check(path, EXAMPLE)
        self.assertEqual(result.returncode, 1)
        self.assertIn("$.id", result.stderr)
        # A bad input does not stop the remaining files from being checked.
        self.assertIn("anna-first-item.trace.json", result.stdout)

    def test_invalid_timestamp_is_rejected(self):
        trace = json.loads(EXAMPLE.read_text())
        trace["provenance"]["exploredAt"] = "not-a-date"
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "invalid.trace.json"
            path.write_text(json.dumps(trace))
            result = self.run_check(path)
        self.assertEqual(result.returncode, 1)
        self.assertIn("$.provenance.exploredAt", result.stderr)

    def test_unreadable_or_malformed_file_reports_a_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            bad = Path(directory) / "bad.json"
            bad.write_text("{")
            missing = Path(directory) / "missing.json"
            for path in [bad, missing]:
                with self.subTest(path=path.name):
                    result = self.run_check(path)
                    self.assertEqual(result.returncode, 1)
                    self.assertIn(path.name, result.stderr)
                    self.assertNotIn("Traceback", result.stderr)


if __name__ == "__main__":
    unittest.main()
