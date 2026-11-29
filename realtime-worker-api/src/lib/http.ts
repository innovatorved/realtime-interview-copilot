/** Shared HTTP helper — JSON response factory. */

const jsonHeaders = {
  "content-type": "application/json",
};

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: jsonHeaders });
}
