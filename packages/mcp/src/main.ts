/** Stdout belongs exclusively to MCP. This server opens no listening socket. */
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createFixtureMcpServer } from "./index.ts";

serveStdio(() => createFixtureMcpServer(), {
  onerror: () => { console.error("ECR MCP transport error"); },
});
