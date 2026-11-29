# Conformance kit

`checkAdapter(adapter, cases)` checks the seven laws and reports missing
coverage as `partial` or `skipped`. The `replays` option must be a positive safe
integer (default: 3); invalid counts throw `RangeError` before network probing,
compilation or replay. It does not invent a changed version
of your system. For L6, supply one or more behaviour changes per
trace/target pair:

```ts
await checkAdapter(adapter, [{
  trace,
  params: values,
  behaviourChanges: [{
    targetId: "node-test",
    // The real target replay, configured to run on a changed system.
    replay: changedAdapter.targets[0]!.replay,
    stepId: "s1",
    oracleId: "not-done-yet",
    proposal: { stepId: "s1", action: { kind: "add", title: "Something else" } },
  }],
}]);
```

This example uses the reference to-do vocabulary; other adapters supply
their own action. `params` are passed unchanged to the normal replay,
the changed-system replay and repair. Only the replay function changes:
the artifact is compiled by the original target, so an injection cannot
weaken its oracles by supplying a different compiler.

The baseline replay must first give what the trace recorded. The changed replay
must then fail at the named, previously passing oracle.
An invariant may be named at the step where it fails; omit `stepId` only
for an invariant failure outside a step. Supply a valid proposal for the
failing step (or an existing step for a failure outside one). The kit
then calls `repair`, which independently replays the artifact and must
refuse the proposal with `oracle_failed` for the same failure. A green
run, wrong failure, replay error or any other repair result fails L6.

L6 passes only with locality and behaviour checks for every trace/target
pair. Partial coverage remains `partial`. These supplied changes are
representative checks, not an exhaustive proof against every possible
mutation. A trace that already records the named oracle as a bug cannot
use that failure as a new behaviour change.

Run the reference report with `pnpm conformance`. It exercises a real
changed system where newly added items start ticked. The separate report
for a trace recorded on that buggy system retains partial L6 coverage
until it is given its own new behaviour-change cases.
