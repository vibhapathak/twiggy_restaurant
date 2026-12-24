/** An expected failure with a stable code, so assistants and tests can react to it. */
export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
    public status = 400,
  ) {
    super(message);
  }
}
