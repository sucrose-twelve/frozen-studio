import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { registerAssetTools } from "./tools/assets"
import { registerEngineTools } from "./tools/engine"
import { registerJobTools } from "./tools/jobs"

const INSTRUCTIONS = `Frozen is a local media studio: it makes images, voice lines, cutouts and upscales with models on this PC (and on a rented GPU pod).
Jobs run one at a time in a worker, so creating one only queues it: call get_job with wait_seconds to wait for the result, then view_asset to look at an image or save_asset to copy a file out.
Call list_options before create_image or create_voice to pick exact model names. Reference images and recordings go in with upload_file.
Starting the GPU pod costs money by the hour: ask the user before switch_pod start, or before queueing a job with place "pod".`

/**
 * An MCP server with every tool Frozen offers, made fresh for each request: the endpoint is stateless.
 *
 * @param origin - Where the app answered this request, e.g. `http://localhost:8448`, for the URLs of results
 */
export function createMcpServer(origin: string) {
  const server = new McpServer(
    { name: "frozen", title: "Frozen", version: "1.0.0" },
    { instructions: INSTRUCTIONS }
  )

  registerEngineTools(server)
  registerJobTools(server, origin)
  registerAssetTools(server, origin)
  return server
}
