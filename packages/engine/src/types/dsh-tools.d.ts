// Minimal ambient typing for the DSH host-provided shim package. The dsh
// layer (the ONLY layer allowed to touch host-side pieces) lazy-imports it at
// apply() time; the host stages the shim junction into the plugin's
// node_modules at mount. A plain `npm i` of this package never resolves it
// (peerDependenciesMeta.optional=true) — exactly the release-face contract.

declare module "@deepseek-ai/dsh-tools" {
  /** Author-DSL tool definition; the host translator consumes it verbatim. */
  export interface DshToolDefinition {
    name: string;
    description: string;
    parameters?: Record<
      string,
      { type: string; required?: boolean; description?: string; [key: string]: unknown }
    >;
    output?: unknown;
    execute: (args: Record<string, unknown>, ctx?: unknown) => unknown;
  }
  export function defineTool(definition: DshToolDefinition): unknown;
}
