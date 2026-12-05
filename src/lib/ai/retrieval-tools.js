import { commands } from '@/lib/tauri/bindings';

const METHOD_LIST = 'tools/list';
const METHOD_CALL = 'tools/call';

async function mcp(method, params) {
  const response = await commands.mcpDispatch(method, params);
  if (response.status === 'error') throw response.error;
  return response.data;
}

export async function listTools() {
  const { result, error } = await mcp(METHOD_LIST, {});
  if (error) throw new Error(`mcp ${error.code}: ${error.message}`);
  return result.tools;
}

export async function callTool(name, args) {
  const { result, error } = await mcp(METHOD_CALL, { name, arguments: args });
  if (error) throw new Error(`mcp ${error.code}: ${error.message}`);
  return JSON.parse(result.content[0].text);
}
