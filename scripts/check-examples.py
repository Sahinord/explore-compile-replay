"""Validate trace examples with the published JSON Schema, without TypeScript.

    python3 scripts/check-examples.py                 # all shipped examples
    python3 scripts/check-examples.py path/to/trace.json

Requires jsonschema; see scripts/requirements-schema.txt.
"""
import argparse
import json
from pathlib import Path
import sys

try:
    from jsonschema import Draft202012Validator, FormatChecker
except ImportError:
    print("Install the validator: python3 -m pip install -r scripts/requirements-schema.txt", file=sys.stderr)
    sys.exit(1)

ROOT = Path(__file__).resolve().parents[1]


def reject_constant(value):
    raise ValueError(f"{value} is not a valid JSON number")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("traces", nargs="*", type=Path, help="Trace files; default: all shipped examples")
    args = parser.parse_args()
    paths = args.traces or sorted({
        path
        for pattern in ("spec/examples/*.trace.json", "packages/*/examples/*.trace.json", "packages/*/device/*.trace.json")
        for path in ROOT.glob(pattern)
    })
    if not paths:
        print("FAIL  no example traces found", file=sys.stderr)
        return 1

    schema = json.loads((ROOT / "spec/trace.schema.json").read_text(encoding="utf-8"))
    Draft202012Validator.check_schema(schema)
    checker = FormatChecker()
    if "date-time" not in checker.checkers:
        print("Missing date-time checker. Install: python3 -m pip install -r scripts/requirements-schema.txt", file=sys.stderr)
        return 1
    validator = Draft202012Validator(schema, format_checker=checker)
    failed = False
    for path in paths:
        try:
            trace = json.loads(path.read_text(encoding="utf-8"), parse_constant=reject_constant)
        except (OSError, ValueError) as error:
            print(f"FAIL  {path}: {error}", file=sys.stderr)
            failed = True
            continue
        errors = sorted(validator.iter_errors(trace), key=lambda error: error.json_path)
        if errors:
            failed = True
            print(f"FAIL  {path}", file=sys.stderr)
            for error in errors:
                print(f"      {error.json_path}: {error.message}", file=sys.stderr)
        else:
            print(f"ok    {path}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
