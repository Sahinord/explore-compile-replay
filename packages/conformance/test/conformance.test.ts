import assert from "node:assert/strict";
import { test } from "node:test";
import type { Adapter, Target } from "../../../spec/contract.ts";
import type { Todo } from "../../adapter-fixture/src/todo.ts";
import { createFixtureAdapter, type TodoAction, type TodoOracle, type TodoTrace } from "../../adapter-fixture/src/adapter.ts";
import { bugExploration, exampleExploration, exampleValues } from "../../adapter-fixture/src/example.ts";
import { record } from "../../core/src/index.ts";
import { checkAdapter, conforms, formatReport, type BehaviourChange, type LawId, type LawResult } from "../src/index.ts";

type Fixture = Adapter<Todo[], TodoAction, TodoOracle>;

async function exampleTrace(): Promise<TodoTrace> {
  return record(createFixtureAdapter(), exampleExploration);
}

function status(results: readonly LawResult[], law: LawId): string {
  return results.find((entry) => entry.law === law)!.status;
}

/** The fixture with one piece replaced by a faulty one. */
function broken(change: (adapter: Fixture) => Partial<Fixture>): Fixture {
  const adapter = createFixtureAdapter();
  return { ...adapter, ...change(adapter) };
}

test("the reference adapter obeys every law the kit can check", async () => {
  const results = await checkAdapter(createFixtureAdapter(), [{ trace: await exampleTrace(), params: exampleValues }]);
  assert.equal(conforms(results), true, formatReport(results));
  assert.deepEqual(
    results.map((entry) => `${entry.law} ${entry.status}`),
    ["L1 pass", "L2 pass", "L3 pass", "L4 partial", "L5 pass", "L6 partial", "L7 pass"],
  );
});

test("invalid replay counts are rejected before probing or compiling", async () => {
  const trace = await exampleTrace();
  const guarded = broken((fixture) => ({
    targets: fixture.targets.map((target) => ({ ...target, compile: () => { throw new Error("Compilation must not run"); } })),
  }));
  const invalid = [0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, null, "2"];
  for (const value of invalid) {
    await assert.rejects(checkAdapter(guarded, [{ trace, params: exampleValues }], {
      replays: value as number,
      networkClosed: true,
      probe: async () => { throw new Error("Network probing must not run"); },
    }), { name: "RangeError", message: "replays must be a positive safe integer" }, String(value));
  }
});

test("valid replay counts preserve the default and execute the requested number of real replays", async () => {
  const trace = await exampleTrace();
  for (const [replays, expected] of [[undefined, 3], [1, 1], [2, 2]] as const) {
    const fixture = createFixtureAdapter();
    let calls = 0;
    const adapter = { ...fixture, targets: fixture.targets.map((target) => ({
      ...target,
      replay: async (...args: Parameters<typeof target.replay>) => {
        calls += 1;
        return target.replay(...args);
      },
    })) };
    const results = await checkAdapter(adapter, [{ trace, params: exampleValues }], replays === undefined ? {} : { replays });
    assert.equal(status(results, "L1"), "pass", formatReport(results));
    assert.equal(calls, expected);
  }
});

test("L1 fails when two compilations differ", async () => {
  let calls = 0;
  const adapter = broken((fixture) => ({
    targets: fixture.targets.map((target) => ({
      ...target,
      compile: (trace: TodoTrace) => {
        const artifact = target.compile(trace);
        calls += 1;
        return { ...artifact, content: `// build ${calls}\n${artifact.content}` };
      },
    })),
  }));
  const results = await checkAdapter(adapter, [{ trace: await exampleTrace(), params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L1"), "fail");
  assert.equal(conforms(results), false);
});

test("L2 fails when a recorded trace does not replay green", async () => {
  const drifted = createFixtureAdapter({ system: new URL("../../adapter-fixture/test/systems/behaviour-change.ts", import.meta.url).href });
  const results = await checkAdapter(drifted, [{ trace: await exampleTrace(), params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L2"), "fail");
});

test("L2 holds for a trace that records a bug, as long as the replay stops on that bug", async () => {
  const system = new URL("../../adapter-fixture/test/systems/behaviour-change.ts", import.meta.url).href;
  const { TodoApp } = (await import(system)) as typeof import("../../adapter-fixture/test/systems/behaviour-change.ts");
  const buggy = createFixtureAdapter({ system, create: () => new TodoApp() });
  const trace = await record(buggy, bugExploration);

  const same = await checkAdapter(buggy, [{ trace }], { replays: 2 });
  assert.equal(status(same, "L1"), "pass");
  assert.equal(status(same, "L2"), "pass");
  assert.equal(conforms(same), true, formatReport(same));

  // On a system without the bug, the replay is green: it is not what was recorded.
  const other = await checkAdapter(createFixtureAdapter(), [{ trace }], { replays: 1 });
  assert.equal(status(other, "L2"), "fail");
});

test("L2 fails when the compiled file drops a check, adds an action or changes their order", async () => {
  const cases = [{ trace: await exampleTrace(), params: exampleValues }];
  const edited = (edit: (lines: string[]) => string[]): Fixture =>
    broken((fixture) => ({
      targets: fixture.targets.map((target) => ({
        ...target,
        compile: (trace: TodoTrace) => {
          const artifact = target.compile(trace);
          // The edit keeps the number of lines, so the source map still holds.
          return { ...artifact, content: edit(artifact.content.split("\n")).join("\n") };
        },
      })),
    }));
  const detail = async (adapter: Fixture): Promise<string> => {
    const results = await checkAdapter(adapter, cases, { replays: 1 });
    assert.equal(status(results, "L2"), "fail");
    return results.find((entry) => entry.law === "L2")!.detail;
  };

  // The test still passes without this check: only the instrumented system sees that it is gone.
  const dropped = edited((lines) => lines.map((line) => (line.includes("assert.equal(app.state().length, 2)") ? "    // (check removed)" : line)));
  assert.match(await detail(dropped), /the system did not receive|the trace plans an oracle, the system received an action/);

  const added = edited((lines) => lines.map((line) => (line.includes("assert.equal(app.state().length, 2)") ? `${line} app.toggleAt(1); app.toggleAt(1);` : line)));
  assert.match(await detail(added), /the system received an action/);

  const steps = (lines: string[], id: string): number => lines.findIndex((line) => line.includes(`"kind":"step","stepId":"${id}"`)) + 1;
  const swapped = edited((lines) => {
    const copy = [...lines];
    const [s3, s4] = [steps(lines, "s3"), steps(lines, "s4")];
    [copy[s3], copy[s4]] = [lines[s4]!, lines[s3]!];
    return copy;
  });
  assert.match(await detail(swapped), /did not give what the trace records|the trace plans/);
});

test("L2 is partial, not passed, when no target replays against an instrumented system", async () => {
  const adapter = broken((fixture) => ({
    targets: fixture.targets.map(({ replayInstrumented: _unused, ...target }) => target),
  }));
  const results = await checkAdapter(adapter, [{ trace: await exampleTrace(), params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L2"), "partial");
});

test("L3 fails when two steps share a range", async () => {
  const adapter = broken((fixture) => ({
    targets: fixture.targets.map((target) => ({
      ...target,
      compile: (trace: TodoTrace) => {
        const artifact = target.compile(trace);
        const first = artifact.sourceMap[0]!;
        return { ...artifact, sourceMap: artifact.sourceMap.map((range) => ({ ...range, startLine: first.startLine })) };
      },
    })),
  }));
  const results = await checkAdapter(adapter, [{ trace: await exampleTrace(), params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L3"), "fail");
});

test("L4 fails when the artifact imports a model SDK", async () => {
  const adapter = broken((fixture) => ({
    targets: fixture.targets.map((target) => ({
      ...target,
      compile: (trace: TodoTrace) => {
        const artifact = target.compile(trace);
        return { ...artifact, content: `${artifact.content}// import OpenAI from "openai";\nawait import("openai").catch(() => {});\n` };
      },
    })),
  }));
  const results = await checkAdapter(adapter, [{ trace: await exampleTrace(), params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L4"), "fail");
});

test("L4 passes only when the network is closed, and fails when it was declared closed but is open", async () => {
  const cases = [{ trace: await exampleTrace(), params: exampleValues }];
  const closed = await checkAdapter(createFixtureAdapter(), cases, { replays: 1, networkClosed: true, probe: async () => undefined });
  assert.equal(status(closed, "L4"), "pass");
  const open = await checkAdapter(createFixtureAdapter(), cases, { replays: 1, networkClosed: true, probe: async () => "1.1.1.1:443" });
  assert.equal(status(open, "L4"), "fail");
  assert.equal(conforms(open), false);
});

test("L5 fails when restore does not bring the state back, and is skipped when not declared", async () => {
  const trace = await exampleTrace();
  const forgetful = broken((fixture) => ({ driver: { ...fixture.driver, restore: async () => {} } }));
  assert.equal(status(await checkAdapter(forgetful, [{ trace, params: exampleValues }], { replays: 1 }), "L5"), "fail");

  const without = broken((fixture) => ({ driver: { ...fixture.driver, capabilities: { snapshot: false } } }));
  assert.equal(status(await checkAdapter(without, [{ trace, params: exampleValues }], { replays: 1 }), "L5"), "skipped");
});

test("L6 fails when a new action for one step changes the text of another", async () => {
  // A target that writes, in every step, how many "add" actions the whole trace has.
  const adapter = broken((fixture) => ({
    targets: fixture.targets.map((target) => ({
      ...target,
      compile: (trace: TodoTrace) => {
        const artifact = target.compile(trace);
        const adds = trace.steps.filter((step) => step.action.kind === "add").length;
        const lines = artifact.content.split("\n");
        for (const range of artifact.sourceMap) lines[range.startLine - 1] += ` (${adds} adds in this trace)`;
        return { ...artifact, content: lines.join("\n") };
      },
    })),
  }));
  const results = await checkAdapter(adapter, [{ trace: await exampleTrace(), params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L6"), "fail");
  assert.equal(status(results, "L3"), "pass");
});

/** Replay the original artifact on a system whose new items start checked. */
function behaviourChange(): BehaviourChange<TodoAction, TodoOracle> {
  const changed = createFixtureAdapter({ system: new URL("../../adapter-fixture/test/systems/behaviour-change.ts", import.meta.url).href });
  return {
    targetId: "node-test",
    replay: changed.targets[0]!.replay,
    stepId: "s1",
    oracleId: "not-done-yet",
    proposal: { stepId: "s1", action: { kind: "add", title: "Something else" } },
  };
}

test("L6 passes when an injected behaviour change fails its oracle and repair refuses it", async () => {
  const trace = await exampleTrace();
  const before = JSON.stringify(trace);
  const change = behaviourChange();
  const results = await checkAdapter(createFixtureAdapter(), [{ trace, params: exampleValues, behaviourChanges: [change] }], { replays: 1 });
  assert.equal(status(results, "L6"), "pass", formatReport(results));
  assert.equal(status(results, "L2"), "pass");
  assert.equal(JSON.stringify(trace), before, "repair must leave the trace and its oracles unchanged");
});

test("L6 fails when the supplied behaviour change does not fail the expected oracle", async () => {
  const trace = await exampleTrace();
  const fixture = createFixtureAdapter();
  const change = behaviourChange();
  // An unchanged system is not a successful behaviour-change check.
  const unchanged = { ...change, replay: fixture.targets[0]!.replay };
  const green = await checkAdapter(fixture, [{ trace, params: exampleValues, behaviourChanges: [unchanged] }], { replays: 1 });
  assert.equal(status(green, "L6"), "fail");

  // A different oracle failing must not count as evidence for the requested one.
  const wrong = await checkAdapter(fixture, [{ trace, params: exampleValues, behaviourChanges: [{ ...change, oracleId: "one-item" }] }], { replays: 1 });
  assert.equal(status(wrong, "L6"), "fail");
});

test("L6 fails when a behaviour-change replay reports an action failure or cannot run", async () => {
  const trace = await exampleTrace();
  const change = behaviourChange();
  const misclassified: BehaviourChange<TodoAction, TodoOracle> = {
    ...change,
    replay: async (artifact, options) => {
      const actual = await change.replay(artifact, options);
      return { ...actual, divergences: [{ type: "target_not_found", stepId: "s1" }] };
    },
  };
  const wrong = await checkAdapter(createFixtureAdapter(), [{ trace, params: exampleValues, behaviourChanges: [misclassified] }], { replays: 1 });
  assert.equal(status(wrong, "L6"), "fail");
  const unavailable = { ...change, replay: async () => { throw new Error("changed system unavailable"); } };
  const errored = await checkAdapter(createFixtureAdapter(), [{ trace, params: exampleValues, behaviourChanges: [unavailable] }], { replays: 1 });
  assert.equal(status(errored, "L6"), "fail");
});

test("L6 fails when the original system already has the claimed behaviour change", async () => {
  const trace = await exampleTrace();
  const drifted = createFixtureAdapter({ system: new URL("../../adapter-fixture/test/systems/behaviour-change.ts", import.meta.url).href });
  const results = await checkAdapter(drifted, [{ trace, params: exampleValues, behaviourChanges: [behaviourChange()] }], { replays: 1 });
  assert.equal(status(results, "L6"), "fail", formatReport(results));
});

test("L6 cannot pass without a baseline replay", async () => {
  await assert.rejects(
    checkAdapter(createFixtureAdapter(), [{ trace: await exampleTrace(), params: exampleValues, behaviourChanges: [behaviourChange()] }], { replays: 0 }),
    { name: "RangeError", message: "replays must be a positive safe integer" },
  );
});

test("L6 supports targets whose compiler is a prototype method using its receiver", async () => {
  const fixture = createFixtureAdapter();
  class ClassTarget implements Target<TodoAction, TodoOracle> {
    id = "node-test";
    original = fixture.targets[0]!;
    compile(trace: TodoTrace) { return this.original.compile(trace); }
    replay = this.original.replay;
    replayInstrumented = this.original.replayInstrumented!;
  }
  const adapter = { ...fixture, targets: [new ClassTarget()] };
  const results = await checkAdapter(adapter, [{ trace: await exampleTrace(), params: exampleValues, behaviourChanges: [behaviourChange()] }], { replays: 1 });
  assert.equal(status(results, "L6"), "pass", formatReport(results));
});

test("L6 requires the oracle failure to survive repair's independent replay", async () => {
  const trace = await exampleTrace();
  const fixture = createFixtureAdapter();
  const change = behaviourChange();
  let first = true;
  const unstable: BehaviourChange<TodoAction, TodoOracle> = {
    ...change,
    replay: (artifact, options) => {
      const replay = first ? change.replay : fixture.targets[0]!.replay;
      first = false;
      return replay(artifact, options);
    },
  };
  const results = await checkAdapter(fixture, [{ trace, params: exampleValues, behaviourChanges: [unstable] }], { replays: 1 });
  assert.equal(status(results, "L6"), "fail", formatReport(results));
});

test("L6 fails if the compiler drops the oracle that would detect a behaviour change", async () => {
  const trace = await exampleTrace();
  const adapter = broken((fixture) => ({
    targets: fixture.targets.map((target) => ({
      ...target,
      compile: (trace: TodoTrace) => {
        const artifact = target.compile(trace);
        return {
          ...artifact,
          content: artifact.content.split("\n").map((line) => line.includes("?.done, false)") ? "    // dropped oracle" : line).join("\n"),
        };
      },
    })),
  }));
  const results = await checkAdapter(adapter, [{ trace, params: exampleValues, behaviourChanges: [behaviourChange()] }], { replays: 1 });
  assert.equal(status(results, "L6"), "fail");
});

test("L6 remains partial when behaviour is checked but locality cannot be exercised", async () => {
  const trace = await record(createFixtureAdapter(), { ...exampleExploration, steps: exampleExploration.steps.slice(0, 1) });
  const results = await checkAdapter(createFixtureAdapter(), [{ trace, params: exampleValues, behaviourChanges: [behaviourChange()] }], { replays: 1 });
  assert.equal(status(results, "L6"), "partial");
});

test("L6 does not pass from behaviour changes for only some traces or targets", async () => {
  const fixture = createFixtureAdapter();
  const trace = await exampleTrace();
  const covered = { trace, params: exampleValues, behaviourChanges: [behaviourChange()] };
  const uncovered = { trace: { ...trace, id: "uncovered" }, params: exampleValues };
  assert.equal(status(await checkAdapter(fixture, [covered, uncovered], { replays: 1 }), "L6"), "partial");
  const twoTargets = { ...fixture, targets: [...fixture.targets, { ...fixture.targets[0]!, id: "second-target" }] };
  assert.equal(status(await checkAdapter(twoTargets, [covered], { replays: 1 }), "L6"), "partial");
});

test("L6 rejects behaviour cases that name an unknown target, oracle or proposal step", async () => {
  const trace = await exampleTrace();
  const change = behaviourChange();
  for (const invalid of [
    { ...change, targetId: "missing" },
    { ...change, oracleId: "missing" },
    { ...change, proposal: { ...change.proposal, stepId: "missing" } },
  ]) {
    const results = await checkAdapter(createFixtureAdapter(), [{ trace, params: exampleValues, behaviourChanges: [invalid] }], { replays: 1 });
    assert.equal(status(results, "L6"), "fail", JSON.stringify(invalid));
  }
});

test("L6 is skipped, not passed, when no trace has two different actions", async () => {
  const one = await record(createFixtureAdapter(), { ...exampleExploration, steps: exampleExploration.steps.slice(0, 1) });
  const results = await checkAdapter(createFixtureAdapter(), [{ trace: one, params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L6"), "skipped");
});

test("L7 fails when a secret value is written in the trace", async () => {
  const trace = await exampleTrace();
  const leaked: TodoTrace = {
    ...trace,
    steps: trace.steps.map((step) =>
      step.id === "s2" ? { ...step, action: { kind: "add", title: exampleValues.PRIVATE_NOTE } } : step,
    ),
  };
  // The leaked trace no longer replays green either: only L7 is under test here.
  const results = await checkAdapter(createFixtureAdapter(), [{ trace: leaked, params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L7"), "fail");
});

test("L7 is skipped, not passed, when no trace declares a secret", async () => {
  const trace = await exampleTrace();
  const open: TodoTrace = { ...trace, params: trace.params.map((param) => ({ ...param, secret: false })) };
  const results = await checkAdapter(createFixtureAdapter(), [{ trace: open, params: exampleValues }], { replays: 1 });
  assert.equal(status(results, "L7"), "skipped");
});
