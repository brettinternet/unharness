import type { ProblemDetails } from "@unharness/protocol";

export class UspApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem?: ProblemDetails;
  readonly retryAfterSeconds?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    problem?: ProblemDetails,
    retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = "UspApiError";
    this.status = status;
    this.code = code;
    this.problem = problem;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
