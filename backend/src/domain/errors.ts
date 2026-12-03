export class WorkbenchError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 400,
    readonly stage = "application",
  ) { super(message); this.name = "WorkbenchError"; }
}
