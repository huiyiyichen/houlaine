const PUBLIC_EXTRA_KEYS = new Set(["risk"]);

export class AppError extends Error {
  constructor(code, message, status = 400, extra = null) {
    super(message);
    this.code = code;
    this.status = status;
    if (extra && typeof extra === "object" && !Array.isArray(extra)) {
      for (const [key, value] of Object.entries(extra)) {
        if (PUBLIC_EXTRA_KEYS.has(key) && value !== undefined) {
          this[key] = value;
        }
      }
    }
  }
}

function isTimeoutOrAbort(error) {
  if (!error || typeof error !== "object") return false;
  return (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    error.code === "ABORT_ERR" ||
    error.cause?.name === "TimeoutError" ||
    error.cause?.name === "AbortError"
  );
}

export function publicError(error) {
  if (error instanceof AppError) return error;
  if (isTimeoutOrAbort(error)) {
    return new AppError("TIMEOUT", "看山找得有点久了，请稍后再试，或先看准备好的路口。", 504);
  }
  return new AppError("SERVER_ERROR", "这次没能完成，请稍后再试。", 500);
}
