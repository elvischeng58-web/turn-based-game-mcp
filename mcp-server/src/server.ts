
#!/usr/bin/env node

import { createServer } from 'node:http'

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'

import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'

// Import handlers
import { listResources, readResource } from './handlers/resource-handlers.js'

import {
  TOOL_DEFINITIONS,
  handleToolCall,
  type ServerWithElicit,
} from './handlers/tool-handlers.js'

import { listPrompts, getPrompt } from './handlers/prompt-handlers.js'

// ==========================================
// 1. Create MCP Server
// ==========================================

function createMcpServer(): Server {
  const server = new Server(
    {
      name: 'turn-based-games-mcp',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
    }
  )

  // Resource handlers
  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    return await listResources()
  })

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    const { uri } = request.params
    return await readResource(uri)
  })

  // Prompt handlers
  server.setRequestHandler(ListPromptsRequestSchema, async () => {
    return await listPrompts()
  })

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: args } = request.params
    return await getPrompt(name, args)
  })

  // List available tools
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: TOOL_DEFINITIONS,
    }
  })

  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params

    try {
      const result = await handleToolCall(
        name,
        args ?? {},
        server as unknown as ServerWithElicit
      )

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(result),
          },
        ],
      }
    } catch (error) {
      return {
        content: [
          {
            type: 'text' as const,
            text: `Error: ${
              error instanceof Error ? error.message : 'Unknown error'
            }`,
          },
        ],
        isError: true,
      }
    }
  })

  return server
}

// ==========================================
// 2. STDIO Transport
// ==========================================

async function startStdioServer(): Promise<void> {
  console.error('Starting Turn-based Games MCP server using STDIO...')

  const server = createMcpServer()
  const transport = new StdioServerTransport()

  await server.connect(transport)

  console.error('Turn-based Games MCP server running on STDIO')
}

// ==========================================
// 3. Read HTTP Request Body
// ==========================================

async function readRequestBody(req: AsyncIterable<Buffer>): Promise<unknown> {
  const chunks: Buffer[] = []

  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }

  if (chunks.length === 0) {
    return undefined
  }

  const rawBody = Buffer.concat(chunks).toString('utf8')

  try {
    return JSON.parse(rawBody)
  } catch {
    throw new Error('Invalid JSON request body')
  }
}

// ==========================================
// 4. Streamable HTTP Transport
// ==========================================

async function startHttpServer(): Promise<void> {
  const port = Number(process.env.PORT ?? 3000)

  const httpServer = createServer(async (req, res) => {
    const url = new URL(
      req.url ?? '/',
      `http://${req.headers.host ?? 'localhost'}`
    )

    // Health check
    if (url.pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
      })

      res.end(
        JSON.stringify({
          status: 'ok',
          server: 'turn-based-games-mcp',
        })
      )

      return
    }

    // MCP endpoint
    if (url.pathname !== '/mcp') {
      res.writeHead(404, {
        'Content-Type': 'application/json',
      })

      res.end(JSON.stringify({ error: 'Not Found' }))
      return
    }

    if (!['GET', 'POST', 'DELETE'].includes(req.method ?? '')) {
      res.writeHead(405, {
        Allow: 'GET, POST, DELETE',
      })

      res.end('Method Not Allowed')
      return
    }

    let server: Server | undefined
    let transport: StreamableHTTPServerTransport | undefined

    try {
      // Read the JSON body before passing the request to MCP.
      const body =
        req.method === 'POST'
          ? await readRequestBody(req)
          : undefined

      // Create a fresh server and transport for each HTTP request.
      // This uses stateless Streamable HTTP mode.
      server = createMcpServer()

      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      })

      await server.connect(transport)

      await transport.handleRequest(req, res, body)
    } catch (error) {
      console.error('MCP HTTP request error:', error)

      if (!res.headersSent) {
        res.writeHead(500, {
          'Content-Type': 'application/json',
        })

        res.end(
          JSON.stringify({
            error: 'Internal Server Error',
          })
        )
      }
    } finally {
      if (transport) {
        try {
          await transport.close()
        } catch (error) {
          console.error('Transport cleanup error:', error)
        }
      }

      if (server) {
        try {
          await server.close()
        } catch (error) {
          console.error('Server cleanup error:', error)
        }
      }
    }
  })

  httpServer.listen(port, '0.0.0.0', () => {
    console.log('======================================')
    console.log('Turn-based Games MCP Server')
    console.log('======================================')
    console.log(`HTTP Server: http://localhost:${port}`)
    console.log(`MCP Endpoint: http://localhost:${port}/mcp`)
    console.log(`Health Check: http://localhost:${port}/health`)
    console.log('Transport: Streamable HTTP')
    console.log('======================================')
  })
}

// ==========================================
// 5. Main Entry Point
// ==========================================

async function main(): Promise<void> {
  const mode = process.env.MCP_TRANSPORT ?? 'http'

  if (mode === 'stdio') {
    await startStdioServer()
  } else if (mode === 'http') {
    await startHttpServer()
  } else {
    throw new Error(
      `Unsupported MCP_TRANSPORT: ${mode}. Use "stdio" or "http".`
    )
  }
}

main().catch((error) => {
  console.error('MCP Server startup error:', error)
  process.exit(1)
})

