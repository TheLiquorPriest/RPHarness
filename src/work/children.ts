import type { AssignmentChild, Environment, RunScope } from "../contract";
import { custody } from "../harness/stock-producer";
import { same } from "./records";
import { Refusal } from "./waits";

function requireChild(value: unknown): asserts value {
  if (!value) throw new Refusal("forbidden");
}

export function runScope({ user, chat, session, turn }: RunScope): RunScope {
  return chat === undefined ? { user, chat, session } : { user, chat, session, ...(turn !== undefined && { turn }) };
}

export type ChildPin = AssignmentChild & {
  readonly custody: string;
  /** Private comparison on the existing saved member. Never part of the host locator. */
  readonly brief?: Readonly<{ from: number; task: string; frame: string }>;
};

function immutable(child: AssignmentChild): AssignmentChild {
  const { run, parent, call, task, slot, session, role, conversation, kept, fork } = child;
  return Object.freeze({ run, parent, call, task, slot, session, role, conversation, kept, fork,
    agent: Object.freeze({ ...child.agent }), scope: Object.freeze(runScope(child.scope)) });
}

// The launch is a comparison against the host's enrollment. Only the host
// can enter the child issuer. Never keep a runner made by an invalid capture.
export function workChildren(env: Environment) {
  const port = env.work?.assignments;
  if (!port) return;
  const { child, saved } = port;
  const authority = env.authority;
  const producer = authority?.producer;
  const current = () => env.authority === authority && authority?.producer === producer &&
    env.work?.assignments === port && port.child === child && port.saved === saved;
  return {
    enabled: !!child && !!producer,
    capture() {
      return child && producer?.capture();
    },
    async members<T>(scope: RunScope, run: string, conversation: number, read: () => Promise<T>) {
      if (!current() || !child || !authority) return;
      const lease = await authority.acquire();
      if (!lease) return;
      try {
        const { origin, use, actor, agent } = lease;
        const record = producer?.record();
        const matches = lease.current() && current() && lease.run === run && same(runScope(lease.scope), runScope(scope)) &&
          Object.hasOwn(lease.scope, "chat") && agent?.id === actor && record && use.kind === "evidence" && use.action === "record" &&
          origin.assignment && origin.run === run && origin.session === scope.session &&
          origin.attempt === lease.scope.path.attempt && origin.job === agent.job &&
          (origin.conversation === String(conversation) ||
            record.role === "lead" && use.target.kind === "talk" && origin.talk === scope.session)
          && Number.isSafeInteger(lease.limits.scan) && lease.limits.scan > 0;
        if (!matches) return;
        const rows = await read();
        if (lease.current() && current()) return { rows, actor, scan: lease.limits.scan };
      } finally { lease.release(); }
    },
    async bind<T>(input: AssignmentChild, capture: (pin: ChildPin) => T): Promise<T> {
      requireChild(current() && child && producer && authority);
      const facts = immutable(input);
      const prior = "custody" in input ? input.custody : undefined;
      let open = true;
      let calls = 0;
      let captured: ReturnType<typeof producer.capture>;
      try {
        await child.call(port, facts, () => {
          requireChild(++calls === 1 && open && current());
          const record = producer.record();
          const issuer = producer.capture();
          requireChild(issuer && record?.session === facts.session && record.role === facts.role);
          captured = issuer;
        });
      } finally { open = false; }
      requireChild(current() && captured && calls === 1);
      let result: { value: T } | undefined;
      await captured(async () => {
        const lease = await authority.acquire();
        requireChild(lease);
        try {
          const { agent, actor, origin, run, scope, use } = lease;
          const record = producer.record();
          requireChild(!result && use.kind === "evidence" && use.action === "record" && actor === facts.agent.id &&
            same(agent, facts.agent) && run === facts.run && Object.hasOwn(scope, "chat") &&
            same(runScope(scope), facts.scope) && origin.assignment && origin.run === run &&
            origin.attempt === scope.path.attempt && origin.job === agent?.job && origin.session === scope.session &&
            origin.conversation === String(facts.conversation) && record?.session === facts.session &&
            record.role === facts.role && lease.current() && current());
          const stamp = custody(lease);
          requireChild(prior === undefined || prior === stamp);
          result = { value: capture(Object.freeze({ ...facts, custody: stamp })) };
          requireChild(lease.current());
        } finally { lease.release(); }
      });
      requireChild(result && calls === 1 && current());
      return result.value;
    },
    async saved(facts: AssignmentChild) {
      requireChild(current());
      await saved?.call(port, immutable(facts));
    }
  };
}
