// A host-owned scope, never populated by a request, tool result or model.
// resolveTool has fewer routing fields than a model request. An ambiguous
// turn is deliberately refused instead of guessing its provider.
const blocked = () => { throw Error("outbound_binding_mismatch"); };
const key = (route) => JSON.stringify(
  Object.keys(route).sort().map(k => {
    const v = route[k];
    if (!(typeof v === "string" && v.length) && !Number.isSafeInteger(v)) blocked();
    return [k, v];
  }),
);

export function bindJuscite(entries) {
  const routes = new Map(), tools = new Map();
  for (const { route, session, turnId, channels } of entries) {
    for (const k of ["model", "provider", "api", "baseUrl"]) {
      if (typeof route[k] !== "string" || !route[k]) blocked();
    }
    const recipient = key(route);
    if (routes.has(recipient) || !channels?.length) blocked();
    routes.set(recipient, { session, allowed: new Set(channels) });
    if (turnId !== undefined) {
      if (!turnId || !route.threadId || !channels.includes("pi")) blocked();
      const turn = key({ threadId: route.threadId, model: route.model, turnId });
      if (tools.has(turn)) blocked();
      tools.set(turn, session);
    }
  }
  function resolveOutbound(route) {
    const id = key(route);
    const delivery = routes.get(id);
    if (!delivery) blocked();
    return async input => {
      if (!delivery.allowed.has(input.channel) || routes.get(id) !== delivery) blocked();
      return delivery.session.prepareOutbound(input);
    };
  }
  function resolveTool(input) {
    const { threadId, turnId, model } = input;
    const session = tools.get(key({ threadId, turnId, model }));
    if (!session) blocked();
    return session.resolveTool(input);
  }
  function revoke() {
    for (const { session } of routes.values()) session.revoke();
    routes.clear();
    tools.clear();
  }
  return { resolveOutbound, resolveTool, revoke };
}

// Only for explicitly tool-free work, e.g. reading an attached receipt.
// Pi declares tools both in context and in system history deltas. Do not
// remove user messages, tool results or local declarations in the agent.
export function withoutModelTools(context) {
  const messages = context.messages.map(({ toolsAdded, toolsRemoved, ...message }) => message);
  const { tools, ...rest } = context;
  return { ...rest, messages };
}
