/** An error whose message is shown to the agent as-is: one sentence that says what to do next. */
export class ToolError extends Error {
  readonly data?: Record<string, unknown>;

  constructor(message: string, data?: Record<string, unknown>) {
    super(message);
    this.data = data;
  }
}

export function fail(message: string): never {
  throw new ToolError(message);
}
