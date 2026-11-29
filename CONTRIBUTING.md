# Contributing

Thanks for helping. Open an issue before you start, to say what you want to build: two people won't work on the same thing, and we can agree on the shape before you write code. Small pull requests get merged faster than big ones.

The most useful thing you can do today costs no code: read the [contract](spec/contract.ts) and the [seven laws](spec/laws.md) with your own system in mind, and [say what would not fit](https://github.com/pierridotite/explore-compile-replay/issues/new).

## Before you open a pull request

- Run `pnpm check`: types, generated schemas, examples, links, tests and the conformance report. You need Node 22.18 or later and pnpm. Nothing needs a phone, a browser or a key.
- Compiling and replaying call no model, and CI runs the conformance kit with the network closed. Keep it so.
- A trace and a compiled file never hold a secret value. A text that was typed is stored by its name.
- [`spec/`](spec/) is the specification: the trace format, the adapter contract, the laws. A change there changes what every adapter must do, so it starts with an issue that says which system it does not fit, and why.
- When you change a vocabulary or the trace format, run `pnpm schema` and commit the generated JSON Schema.
- Say how you tested. For an adapter, paste its conformance report.

## Two large pieces that are open

Both are planned and not started. Each one can be built in slices, and the first slice of each is small.

### A web adapter, compiled to Playwright tests

A new package, `packages/adapter-web`, next to [`packages/adapter-maestro`](packages/adapter-maestro/README.md), which is the model to follow: about 400 lines.

- **A vocabulary**, with zod: actions such as `goto`, `click`, `fill`, `press`, and oracles such as `visible`, `hasText`, `hasUrl`. A target is found by role and name first, then by test id, then by a CSS selector: the same order of preference as the mobile adapter, which goes from a name to an id to a point.
- **A compiler** to a plain `@playwright/test` file that runs without ECR. A text that was typed stays a name in the file and takes its value from the environment. Each step maps to one range of lines (law L3), and the same trace compiles to the same bytes (law L1).
- **A replay** that runs the file with `npx playwright test` and turns a failure into a divergence: which step, or which oracle, and its type.

A first slice is the vocabulary, the compiler and two example traces with their compiled files, checked by `pnpm check`. The replay and the conformance report come next. A driver, which lets an agent explore through ECR, can wait for the MCP server.

### An MCP server, so that your own agent explores through ECR

The [first MCP slice](packages/mcp/README.md) exposes four stdio tools over
the reference adapter: start, act, check and finish. It uses core `record`
to construct the trace and tests it through real MCP discovery, exploration
and compiled replay. Run it with `pnpm -s mcp`.

Support for additional adapters needs live incremental recording rather
than reconfirming actions on a fresh system: the first slice does so only
on the in-memory fixture. Discuss that next step in #8 before extending it.

## Smaller tasks to start with

- **More keys in the mobile vocabulary.** `pressKey` knows Enter, Backspace, Home and Back. Maestro knows more (Tab, Delete, volume keys, Lock). They are one enum and one test in [`packages/adapter-maestro/src/adapter.ts`](packages/adapter-maestro/src/adapter.ts).
- **A parameter in a selector is read as a regular expression.** Maestro matches a text as a regular expression. A literal text is escaped when it is compiled, but the value of a parameter is not, so a typed text with a `(` or a `+` in it may not be found again. See `matchedText` in the same file.
- **Behaviour-change cases for law L6.** The kit checks locality and caller-supplied behaviour changes. Add representative changed-system replays for more adapters: see [`packages/conformance`](packages/conformance/README.md).
- **The mobile adapter on iOS.** It was only run on an Android emulator. Replay the [device examples](packages/adapter-maestro/device/) on a simulator and report what differs.
- **Validate a trace outside TypeScript.** The format is published as a [JSON Schema](spec/trace.schema.json). A short script in another language that validates the example traces with it would show where the schema says less than the TypeScript does.
- **An adapter for an HTTP API.** A third kind of system, after an app in memory and a mobile app: a handful of actions (a request) and oracles (a status, a field of the answer), compiled to a file a standard tool runs, such as a [Hurl](https://hurl.dev) file. It is a good way to challenge the contract.

## Validate example traces with Python

The published `spec/trace.schema.json` can be consumed without TypeScript.
With Python 3.9 or later, from the repository root:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r scripts/requirements-schema.txt
.venv/bin/python scripts/check-examples.py
.venv/bin/python -m unittest discover -s scripts -p 'test_check_examples.py'
```

The validator checks all trace files under `spec/examples/` and each
adapter's `examples/` and `device/` directories. To check your own files,
pass their paths as arguments. It checks every file and exits nonzero if
any fails; messages include the file and the JSON path of invalid data.
Timestamp formats are checked as well as the structure; the script fails with
an installation hint if its required date-time checker is missing.

This validates what the JSON Schema expresses, not all of `ecr validate`:
the generic schema does not enforce adapter vocabularies or semantic
checks such as unique step IDs and declared parameter references. Python
validation does not fill in defaults or modify the files. It is optional;
`pnpm check` still needs only Node and pnpm.

## How a change to the specification is decided

In the open, in an issue. The format carries its version (`ecr.trace/0`), and while it is a draft it can change without notice: what changed is written in the [changelog](CHANGELOG.md). An adapter that passes the conformance kit conforms, whoever wrote it.
