/** First MCP slice: a single exploration of the in-memory reference adapter. */
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Param, Persona } from "../../../spec/schema.ts";
import type { TypedOracle } from "../../../spec/contract.ts";
import { createFixtureAdapter, actions, oracles, type TodoAction, type TodoOracle } from "../../adapter-fixture/src/adapter.ts";
import { parseTrace, record, resolveParams } from "../../core/src/index.ts";

const startSchema = z.strictObject({
  id: z.string().min(1),
  adapter: z.literal("fixture-todo"),
  persona: Persona,
  params: z.array(Param).default([]),
});
type Start = z.infer<typeof startSchema>;
type Reply = { content: { type: "text"; text: string }[]; isError?: boolean };
type Session = {
  input: Start;
  driver: ReturnType<typeof createFixtureAdapter>["driver"];
  steps: { id: string; action: TodoAction; intent?: string; checkpoints: TypedOracle<TodoOracle>[] }[];
  values: Record<string, string>;
  startedAt: Date;
};

/** Parameter values come only from ECR_PARAM_<NAME>, never from the trace. */
export function createFixtureMcpServer(env: NodeJS.ProcessEnv = process.env): McpServer {
  const server = new McpServer({ name: "ecr-fixture", version: "0.1.0" });
  let session: Session | undefined;
  let secrets: { name: string; value: string }[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  function redact(value: unknown): unknown {
    if (typeof value === "string") {
      return secrets.reduce((text, secret) => text.replaceAll(secret.value, () => "[redacted]"), value);
    }
    if (Array.isArray(value)) return value.map(redact);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redact(entry)]));
    }
    return value;
  }

  function containsSecret(value: unknown): boolean {
    if (typeof value === "string") return secrets.some((secret) => value.includes(secret.value));
    if (Array.isArray(value)) return value.some(containsSecret);
    return value !== null && typeof value === "object" &&
      Object.entries(value).some(([key, entry]) => containsSecret(key) || containsSecret(entry));
  }

  // MCP requests may arrive concurrently. Mutations must have the same order as the trace.
  function run(work: () => Promise<unknown>, redactResult = true): Promise<Reply> {
    const next = queue.then(async (): Promise<Reply> => {
      try {
        const result = await work();
        return { content: [{ type: "text", text: JSON.stringify(redactResult ? redact(result) : result) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: String(redact(error instanceof Error ? error.message : String(error))) }] };
      }
    });
    queue = next;
    return next;
  }

  function active(): Session {
    if (!session) throw new Error("Start an exploration first");
    return session;
  }

  async function discard(): Promise<void> {
    const old = session;
    session = undefined;
    await old?.driver.teardown();
  }

  server.server.onclose = () => { void queue.then(discard); };

  server.registerTool("start_exploration", {
    description: "Start one in-memory fixture-todo exploration. Declare parameter names; values are read from ECR_PARAM_<NAME> in the server environment.",
    inputSchema: startSchema,
  }, (input) => run(async () => {
    if (session) throw new Error("An exploration is already active; finish it first");
    const values: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const param of input.params) {
      if (param.name === "__proto__") throw new Error("Unsupported parameter name __proto__: the fixture target cannot replay it");
      if (Object.hasOwn(values, param.name)) throw new Error(`Duplicate parameter ${param.name}`);
      const value = env[`ECR_PARAM_${param.name}`];
      if (value === undefined) throw new Error(`Missing value for parameter ${param.name}`);
      values[param.name] = value;
    }
    secrets = input.params.filter((param) => param.secret && values[param.name] !== "").map((param) => ({ name: param.name, value: values[param.name]! })).sort((a, b) => b.value.length - a.value.length);
    const driver = createFixtureAdapter().driver;
    await driver.setup();
    session = { input, driver, steps: [], values, startedAt: new Date() };
    return { adapter: input.adapter, id: input.id, observation: await driver.observe() };
  }));

  server.registerTool("do_action", {
    description: "Execute and record one fixture action, with a unique step ID. Return the current observation with marked secrets redacted.",
    inputSchema: z.strictObject({ id: z.string().min(1), intent: z.string().optional(), action: actions }),
  }, (input) => run(async () => {
    const current = active();
    if (current.steps.some((step) => step.id === input.id)) throw new Error(`Duplicate step ${input.id}`);
    const action = resolveParams(input.action, current.values);
    try {
      await current.driver.execute(action);
      const observation = await current.driver.observe();
      if (!observation.stable) throw new Error("The reference fixture did not settle");
      current.steps.push({ id: input.id, action: input.action, ...(input.intent === undefined ? {} : { intent: input.intent }), checkpoints: [] });
      return observation;
    } catch (error) {
      // An action may have partially executed. Never pretend that the remaining session is replayable.
      await discard();
      throw error;
    }
  }));

  server.registerTool("check_oracle", {
    description: "Check and record an oracle after the most recent action. A failing check is recorded only with observed=failed; it becomes a known bug, never a weakened check.",
    inputSchema: z.strictObject({ id: z.string().min(1), check: oracles, observed: z.enum(["held", "failed"]).optional() }),
  }, (input) => run(async () => {
    const current = active();
    const step = current.steps.at(-1);
    if (!step) throw new Error("Execute an action first");
    if (current.steps.some((entry) => entry.checkpoints.some((oracle) => oracle.id === input.id))) throw new Error(`Duplicate oracle ${input.id}`);
    const verdict = await current.driver.verify(resolveParams(input.check, current.values));
    if (input.observed === "failed" && verdict.ok) throw new Error(`Oracle ${input.id} is declared as a bug, but it holds`);
    if (input.observed !== "failed" && !verdict.ok) throw new Error(`Oracle ${input.id} failed: ${verdict.message}`);
    step.checkpoints.push(input);
    return verdict;
  }));

  server.registerTool("finish_exploration", {
    description: "Finish and return the validated trace as JSON. Reconfirm it with core record on a fresh in-memory fixture; never replay live side effects or write files.",
    inputSchema: z.strictObject({}),
  }, () => run(async () => {
    const current = active();
    if (current.steps.length === 0) throw new Error("An exploration needs at least one action");
    await discard();
    // `record` is the authority for trace construction and oracle semantics. This
    // reconfirmation uses a separate in-memory system, not the live driver.
    const adapter = createFixtureAdapter();
    const trace = parseTrace(adapter, await record(adapter, {
      id: current.input.id,
      persona: current.input.persona,
      params: current.input.params,
      values: current.values,
      steps: current.steps,
      agent: "ecr-mcp",
      now: () => current.startedAt,
    }));
    if (containsSecret(trace)) throw new Error("A marked secret value would be stored in the trace; use a parameter reference instead");
    return { trace };
  }, false));

  return server;
}
