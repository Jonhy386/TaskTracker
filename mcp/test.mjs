// Smoke test: starts the connector like Claude does and calls read-only tools.
// Usage: node test.mjs            (read-only)
//        node test.mjs <tool> '<json args>'   (call one tool)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const client = new Client({ name: 'smoke-test', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(here, 'server.mjs')] }));

const call = async (name, args = {}) => {
  const res = await client.callTool({ name, arguments: args });
  const text = res.content.map((c) => c.text).join('\n');
  console.log(`--- ${name} ${res.isError ? 'ERROR' : 'ok'}\n${text.slice(0, 1500)}`);
  return res;
};

const [, , tool, json] = process.argv;
if (tool) {
  await call(tool, json ? JSON.parse(json) : {});
} else {
  const { tools } = await client.listTools();
  console.log('tools:', tools.map((t) => t.name).join(', '));
  await call('list_projects');
  await call('list_tasks');
  await call('list_ideas');
}
await client.close();
