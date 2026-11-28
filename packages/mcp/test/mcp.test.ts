import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";
import { createFixtureAdapter } from "../../adapter-fixture/src/adapter.ts";
import { outcomeOf, parseTrace } from "../../core/src/index.ts";

const entry = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const persona = { id: "anna", profile: "A new user", goal: "Add an item" };
const values = { TITLE: "Milk (2)?", PRIVATE: "private-door-code-4821" };

async function connect(t: TestContext, extraEnv: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [entry],
    env: { ...getDefaultEnvironment(), ECR_PARAM_TITLE: values.TITLE, ECR_PARAM_PRIVATE: values.PRIVATE, ...extraEnv },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (chunk) => { stderr += String(chunk); });
  const client = new Client({ name: "ecr-test", version: "0.1.0" });
  t.after(async () => { await client.close(); });
  await client.connect(transport);
  return { client, stderr: () => stderr };
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.notEqual(result.isError, true, JSON.stringify(result));
  const text = result.content.find((part) => part.type === "text");
  assert.equal(text?.type, "text");
  return JSON.parse(text.text) as Record<string, unknown>;
}

async function fails(client: Client, name: string, args: Record<string, unknown>, pattern: RegExp) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, true, JSON.stringify(result));
  assert.match(JSON.stringify(result.content), pattern);
}

const start = (client: Client, extra: Record<string, unknown> = {}) => call(client, "start_exploration", {
  id: "mcp-example", adapter: "fixture-todo", persona, ...extra,
});

test("stdio discovery, exploration, trace validation, compilation and real replay", async (t) => {
  const { client, stderr } = await connect(t);
  const tools = await client.listTools();
  assert.deepEqual(tools.tools.map((tool) => tool.name).sort(), ["check_oracle", "do_action", "finish_exploration", "start_exploration"]);
  await start(client, { params: [{ name: "TITLE", secret: false }, { name: "PRIVATE", secret: true }] });
  await call(client, "do_action", { id: "s1", action: { kind: "add", title: { param: "TITLE" } } });
  await call(client, "check_oracle", { id: "one-item", check: { kind: "count", equals: 1 } });
  const seen = await call(client, "do_action", { id: "s2", action: { kind: "add", title: { param: "PRIVATE" } } });
  assert.equal(JSON.stringify(seen).includes(values.PRIVATE), false, "observations redact marked secrets");
  await call(client, "check_oracle", { id: "two-items", check: { kind: "count", equals: 2 } });
  const finished = await call(client, "finish_exploration");
  const adapter = createFixtureAdapter();
  const trace = parseTrace(adapter, finished.trace);
  assert.deepEqual(trace.steps.map((step) => step.id), ["s1", "s2"]);
  assert.equal(JSON.stringify(trace).includes(values.PRIVATE), false);
  const target = adapter.targets[0]!;
  const artifact = target.compile(trace);
  assert.equal(artifact.content.includes(values.PRIVATE), false);
  assert.equal((await target.replay(artifact, { params: values })).verdict, "pass");
  assert.equal(stderr(), "", "stdout is only MCP and stderr stays clean");
});

test("session order, duplicate IDs, missing parameters and unsupported adapters", async (t) => {
  const { client } = await connect(t);
  await fails(client, "do_action", { id: "s1", action: { kind: "add", title: "Bread" } }, /Start an exploration/);
  await fails(client, "finish_exploration", {}, /Start an exploration/);
  await fails(client, "start_exploration", { id: "x", adapter: "mobile-maestro", persona }, /fixture-todo/);
  await fails(client, "start_exploration", { id: "x", adapter: "fixture-todo", persona, params: [{ name: "MISSING" }] }, /Missing value/);
  await fails(client, "start_exploration", { id: "x", adapter: "fixture-todo", persona, params: [{ name: "TITLE" }, { name: "TITLE" }] }, /Duplicate parameter/);
  await start(client);
  await fails(client, "do_action", { id: "bad", action: { kind: "add", title: { param: "UNDECLARED" } } }, /Missing value/);
  await fails(client, "do_action", { id: "bad", action: { kind: "toggleAt", index: -1 } }, /Invalid|invalid|>=0|Too small/);
  await fails(client, "start_exploration", { id: "second", adapter: "fixture-todo", persona }, /already active/);
  await fails(client, "finish_exploration", {}, /at least one action/);
  await fails(client, "check_oracle", { id: "c1", check: { kind: "count", equals: 0 } }, /action first/);
  await call(client, "do_action", { id: "s1", action: { kind: "add", title: "Bread" } });
  await fails(client, "do_action", { id: "s1", action: { kind: "add", title: "Milk" } }, /Duplicate step/);
  await call(client, "check_oracle", { id: "c1", check: { kind: "count", equals: 1 } });
  await fails(client, "check_oracle", { id: "c1", check: { kind: "count", equals: 1 } }, /Duplicate oracle/);
  const finished = await call(client, "finish_exploration");
  const trace = parseTrace(createFixtureAdapter(), finished.trace);
  assert.equal(trace.steps.length, 1);
  assert.equal(trace.steps[0]!.checkpoints.length, 1);
  await fails(client, "finish_exploration", {}, /Start an exploration/);
  await start(client, { id: "next" });
});

test("a discovered bug must be explicitly recorded as failed and replays as a known bug", async (t) => {
  const { client } = await connect(t);
  await start(client);
  await call(client, "do_action", { id: "s1", action: { kind: "add", title: "Bread" } });
  await fails(client, "check_oracle", { id: "wrong", check: { kind: "count", equals: 2 } }, /failed/);
  await fails(client, "check_oracle", { id: "false-bug", check: { kind: "count", equals: 1 }, observed: "failed" }, /holds/);
  await call(client, "check_oracle", { id: "bug", check: { kind: "count", equals: 2 }, observed: "failed" });
  const finished = await call(client, "finish_exploration");
  const adapter = createFixtureAdapter();
  const trace = parseTrace(adapter, finished.trace);
  assert.deepEqual(trace.steps[0]!.checkpoints.map((check) => check.id), ["bug"]);
  const target = adapter.targets[0]!;
  assert.equal(outcomeOf(trace, await target.replay(target.compile(trace))), "known_bug");
});

test("concurrent tool calls are serialized into the same exploration", async (t) => {
  const { client } = await connect(t);
  await start(client);
  await Promise.all(["s1", "s2", "s3"].map((id) => call(client, "do_action", { id, action: { kind: "add", title: id } })));
  await call(client, "check_oracle", { id: "three", check: { kind: "count", equals: 3 } });
  const finished = await call(client, "finish_exploration");
  const trace = parseTrace(createFixtureAdapter(), finished.trace);
  assert.deepEqual(trace.steps.map((step) => step.id), ["s1", "s2", "s3"]);
});

test("failed actions discard the session, and secrets cannot be returned in a trace", async (t) => {
  const { client } = await connect(t);
  await start(client);
  await fails(client, "do_action", { id: "bad", action: { kind: "remove", title: "missing" } }, /not found|No item|No todo|no item|no todo/);
  await fails(client, "finish_exploration", {}, /Start an exploration/);
  await start(client, { params: [{ name: "PRIVATE", secret: true }] });
  await call(client, "do_action", { id: "s1", action: { kind: "add", title: values.PRIVATE } });
  const result = await client.callTool({ name: "finish_exploration", arguments: {} });
  assert.equal(result.isError, true);
  assert.equal(JSON.stringify(result).includes(values.PRIVATE), false);
  await start(client, { id: "fresh" });
});


test("escaped secret literals and secret object keys are refused before returning a trace", async (t) => {
  for (const secret of ['quote"inside', "slash\\inside", "line\nbreak"]) {
    for (const place of ["title", "context key"]) {
      await t.test(`${place}: ${JSON.stringify(secret)}`, async (t) => {
        const { client } = await connect(t, { ECR_PARAM_PRIVATE: secret });
        await start(client, {
          params: [{ name: "PRIVATE", secret: true }],
          ...(place === "context key" ? { persona: { ...persona, context: { [secret]: "metadata" } } } : {}),
        });
        await call(client, "do_action", { id: "s1", action: { kind: "add", title: place === "title" ? secret : "Bread" } });
        await fails(client, "finish_exploration", {}, /marked secret/);
      });
    }
  }
});

test("secret redaction never expands replacement tokens in parameter names", async (t) => {
  const secret = "redaction-victim-4821";
  const { client } = await connect(t, { "ECR_PARAM_$&": secret });
  await start(client, { params: [{ name: "$&", secret: true }] });
  const seen = await call(client, "do_action", { id: "s1", action: { kind: "add", title: { param: "$&" } } });
  assert.equal(JSON.stringify(seen).includes(secret), false);
  const finished = await call(client, "finish_exploration");
  const adapter = createFixtureAdapter();
  const trace = parseTrace(adapter, finished.trace);
  const target = adapter.targets[0]!;
  assert.equal((await target.replay(target.compile(trace), { params: { "$&": secret } })).verdict, "pass");
});

test("parameter names with special object-literal semantics are rejected before exploration", async (t) => {
  const { client } = await connect(t, { ECR_PARAM___proto__: "Bread" });
  await fails(client, "start_exploration", { id: "proto", adapter: "fixture-todo", persona, params: [{ name: "__proto__" }] }, /Unsupported parameter name/);
  await start(client, { id: "valid-after-error" });
});
