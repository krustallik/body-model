import { errorDiagnosticFields, logEvent, noteErrorQuietly } from "@/lib/logger";

/** Writes to the log why a request failed: the error's kind and place in the code, never its text or request data. */
export function reportInternalError(error: unknown, route: string): void {
  logEvent("error", "api_internal_error", { route, ...errorDiagnosticFields(error) });
}

/** Same as above for the MCP connector, which never writes to the log because its address holds the key. */
export function reportInternalErrorQuietly(error: unknown, operation: string): void {
  noteErrorQuietly("api_internal_error", { route: operation, ...errorDiagnosticFields(error) });
}

export function internalErrorResponse(error: unknown, route: string, headers?: HeadersInit): Response {
  reportInternalError(error, route);
  return Response.json({ error: "internal_error" }, { status: 500, ...(headers === undefined ? {} : { headers }) });
}
