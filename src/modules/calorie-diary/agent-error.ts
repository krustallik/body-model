const messages: Record<string, string> = {
  validation_error: "The request is invalid; correct the details and try again.",
  invalid_idempotency_key: "The idempotency key is invalid; send a UUID key.",
  not_found: "The entry was not found; check the entry ID and try again.",
  idempotency_key_payload_mismatch: "The key was used with different data; use a new key.",
  idempotency_key_required: "The idempotency key is missing; send a UUID key.",
  internal_error: "The entry could not be saved; try again later.",
  unauthorized: "Authentication failed; check your key and try again.",
  rate_limited: "Too many requests; wait and try again.",
  payload_too_large: "The request is too large; send a smaller request.",
  origin_not_allowed: "The origin is not allowed; use a trusted origin.",
  key_name_taken: "That key name is already in use; choose another name.",
  sealing_unavailable: "Key storage is unavailable; try again later.",
  not_copyable: "This key cannot be copied; create a new key.",
  invalid_password: "The password is wrong; check it and try again.",
  unreadable: "This key cannot be read; create a new key.",
  method_not_allowed: "This method is not allowed; use POST.",
};

export function withAgentErrorMessage(body: unknown): unknown {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return body;
  const value = body as Record<string, unknown>;
  if (typeof value.error !== "string" || typeof value.message === "string") return body;
  return { ...value, message: messages[value.error] ?? "The request failed; check the error and try again." };
}

export async function agentErrorResponse(response: Response): Promise<Response> {
  const body: unknown = await response.json();
  return Response.json(withAgentErrorMessage(body), { status: response.status, headers: response.headers });
}
