const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function requireLoopbackHttpOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("BODYCAST_QA_BASE_URL must be a valid loopback HTTP origin.");
  }

  if (url.protocol !== "http:"
    || !LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase())
    || url.username !== ""
    || url.password !== ""
    || url.pathname !== "/"
    || url.search !== ""
    || url.hash !== "") {
    throw new Error("BODYCAST_QA_BASE_URL must be a loopback HTTP origin (localhost, 127.0.0.1, or ::1) without credentials or a path.");
  }

  return url.origin;
}
