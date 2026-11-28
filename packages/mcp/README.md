# ECR MCP server: reference adapter

A first slice of [#8](https://github.com/pierridotite/explore-compile-replay/issues/8):
an MCP client explores the in-memory to-do system and receives a valid ECR
trace. No model is called. The server uses the official MCP TypeScript SDK
v2 over stdio, and supports only the `fixture-todo` adapter. It opens no HTTP
listener and writes no files.

From the repository root, install dependencies with `pnpm install`, then run:

```sh
pnpm -s mcp
```

For an MCP host, use the absolute path to Node 22.18 or later as `command`
and the absolute path to `packages/mcp/src/main.ts` as its sole argument.
For example (replace both paths with your own):

```json
{
  "mcpServers": {
    "ecr": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/explore-compile-replay/packages/mcp/src/main.ts"],
      "env": { "ECR_PARAM_ITEM_TITLE": "Buy bread" }
    }
  }
}
```

## Four tools

1. `start_exploration`: supply `id`, `adapter: "fixture-todo"`, a `persona`
   (`id`, `profile`, `goal`) and optional `params` declarations. Every declared
   parameter needs an `ECR_PARAM_<NAME>` value in the server environment.
   The name `__proto__` is rejected because the fixture compiler cannot safely
   emit its binding.
2. `do_action`: supply a unique step `id`, optional `intent`, and a fixture
   `action`: `add`, `toggle`, `toggleAt` or `remove`. Text may be a literal or
   `{ "param": "ITEM_TITLE" }`. The result is the current observation.
3. `check_oracle`: after an action, supply a unique oracle `id` and a fixture
   `check`: `count`, `has` or `done`. It is attached to the latest step. A check
   must hold unless explicitly marked `observed: "failed"`; a marked bug must
   actually fail. Errors do not add a checkpoint or weaken a check.
4. `finish_exploration`: no arguments. Return `{ "trace": ... }`, with parameter
   references intact. The caller can save it and use ordinary `ecr validate`,
   `ecr compile` and `ecr replay` commands with the fixture adapter.

The action and check vocabularies are included in MCP tool discovery. One
exploration is active per connection. Calls are serialized; duplicate IDs,
undeclared parameter references and invalid tool arguments are rejected.
Finish the current exploration before starting another; restart the server
to abandon it. An action that fails discards the session because its state
may have changed. Finishing an empty exploration leaves it open for actions.

Marked secret values are redacted from observations and handler-generated
errors. A trace containing one in a string value or object key is refused
before serialization; a validated trace is returned unchanged. SDK schema
validation can echo invalid field names, so supply secret text through
parameter references rather than literals. Values are held only in memory.

## Recording and validation

Actions execute through the reference adapter's live driver. On finish,
core `record` reconfirms the sequence on a **separate fresh in-memory fixture**
and constructs the trace; `parseTrace` validates it. It does not execute
the actions again on the live driver. This reconfirmation is intentionally
limited to the deterministic fixture and must not be generalized to a real
app with side effects. Other adapters, invariants, persistent sessions and
artifact writing are outside this first slice.

`pnpm check` includes real stdio client tests that discover the tools, explore,
validate and compile the returned trace, and replay the compiled Node test.
They also exercise parameters, secret handling, lifecycle failures, concurrent
calls and an explicitly recorded bug that replays as `known_bug`.
