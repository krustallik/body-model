import { handleMcpRequest, mcpMethodNotAllowed, mcpPreflight } from "@/modules/calorie-diary/mcp-calorie.http";

// MCP over Streamable HTTP for the calorie diary, stateless. The agent key in the path authenticates the caller
// (resolveCalorieAgentKey, inside handleMcpRequest) exactly like the Agent API's bearer key, and revoking the key stops it.
// This route never logs the request URL: the path holds the key.
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ agentKey: string }> };

export function OPTIONS(): Response {
  return mcpPreflight();
}

export async function POST(request: Request, context: Context): Promise<Response> {
  const { agentKey } = await context.params;
  return handleMcpRequest(request, agentKey);
}

export function GET(): Response {
  return mcpMethodNotAllowed();
}

export function DELETE(): Response {
  return mcpMethodNotAllowed();
}
