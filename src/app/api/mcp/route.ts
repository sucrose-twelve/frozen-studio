import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"

import { createMcpServer } from "./server"

/**
 * The names this machine goes by. The app listens on localhost only; checking the names as well keeps a web
 * page from reaching the endpoint through a hostname that resolves here (DNS rebinding), since a browser
 * sends its own page's origin and the name it looked up.
 */
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"])

function isLocalHost(value: string | null, withScheme: boolean) {
  if (value === null) return true

  try {
    return LOCAL_HOSTNAMES.has(new URL(withScheme ? value : `http://${value}`).hostname)
  } catch {
    return false
  }
}

/**
 * The MCP endpoint (Streamable HTTP, stateless): it lets an agent such as Claude Code queue jobs, wait for
 * them, and look at and copy out results, with the same actions the studio's forms call. Chat and Caption
 * aren't offered.
 *
 * Each request gets a server of its own and answers with plain JSON, so nothing is kept between requests.
 * Only clients on this machine are answered: a request whose `Host` or `Origin` names another is refused.
 */
async function handleMcp(request: Request) {
  if (
    !isLocalHost(request.headers.get("host"), false) ||
    !isLocalHost(request.headers.get("origin"), true)
  ) {
    return new Response(null, { status: 403 })
  }

  const server = createMcpServer(new URL(request.url).origin)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })
  await server.connect(transport)
  // A client that hangs up (or times out) ends what its call was doing, e.g. `get_job` waiting for a job
  request.signal.addEventListener("abort", () => void server.close(), { once: true })

  try {
    return await transport.handleRequest(request)
  } finally {
    await server.close()
  }
}

export const GET = handleMcp
export const POST = handleMcp
export const DELETE = handleMcp
