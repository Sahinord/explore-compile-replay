# The seven laws

Status: draft. The wording will change before 0.1.

An adapter is correct when it obeys these laws. Each law has an identifier, a statement, and the way the conformance kit checks it. A first slice of the kit is in [`packages/conformance`](../packages/conformance/src/index.ts): it covers L1 to L5 and L7, and checks L6 with caller-supplied behaviour changes. The checks below are its specification.

Words used here are defined in [`schema.ts`](schema.ts) (trace, step, oracle, artifact, divergence) and in [`contract.ts`](contract.ts) (driver, target).

## L1. Determinism

The same trace compiles to the same bytes. The same artifact, run against the same system state, gives the same verdict.

**Check.** Compile each example trace twice and compare the bytes. Replay each artifact several times from a fresh setup and compare the verdicts.

## L2. Fidelity

The artifact runs the actions of the trace and checks its oracles, in the same order. It adds none and drops none.

An oracle recorded as a bug (`observed: "failed"`) is checked like any other. On the system where it was recorded, the replay stops on that oracle and on nothing before it.

**Check.** Replay the artifact against an instrumented system and compare the sequence it receives with the sequence in the trace.

A target offers this with `replayInstrumented` (see [`contract.ts`](contract.ts)). Without it, the kit can only check that a recorded trace replays as observed, and reports L2 as partial.

## L3. Traceability

Each step of the trace maps to one distinct range of the artifact, through the source map. Ranges do not overlap.

**Check.** Validate the source map of each artifact: every step has a range, every range is inside the file, no two ranges overlap.

## L4. No model

Compiling and replaying call no model.

**Check.** Run compile and replay with the network closed, and verify that the core and the targets import no LLM SDK.

The kit does not close the network itself. The caller closes it (a network namespace, a firewall) and says so with `--network-closed`. The kit then checks that no public address can be reached before it runs anything. Without that flag, L4 is reported as partial.

## L5. State

When a driver declares the `snapshot` capability, `restore(snapshot())` brings the system back to a state that is observed as identical.

**Check.** Observe, take a snapshot, execute actions, restore, observe again, and compare the two observations. Skipped when the capability is not declared.

## L6. Safe repair

A repair patch stays inside the range of the step that diverged. It removes no oracle and weakens none. A failed oracle is never repaired: it is a regression or an intended change, and a person decides.

A patch is one step and one new action. It is accepted only if the replay of the patched artifact gives what the trace recorded. ECR proposes no patch: an agent or a person does.

**Check.** Inject each kind of divergence, run the repair, and verify that the patch touches only the range of the failing step and that the set of oracles is unchanged. Inject a behaviour change and verify that no patch is accepted.

The kit checks locality on compiled files: it gives each step the action of another step and verifies that the text of every other step is unchanged.

For the behaviour check, a `ConformanceCase` can supply `behaviourChanges` (see [`packages/conformance`](../packages/conformance/README.md)). Each names a target, a replay function that runs the unchanged artifact on a changed system, the previously passing oracle that must fail, and a valid action proposal. The kit checks the failure, then calls the real repair function and requires an `oracle_failed` refusal for the same step and oracle. The reference report supplies a system where new items start ticked.

L6 passes only when both checks cover every trace/target pair. Missing behaviour checks or unexercised locality are reported as partial; a failed check fails the law. Supplied cases are representative injections, not an exhaustive proof over every possible change.

## L7. No secret

Neither the trace nor the artifact contains a secret value. A secret appears by name only, and its value is supplied at replay time.

**Check.** Explore with marked secret values, then search the trace and the artifact for them.
