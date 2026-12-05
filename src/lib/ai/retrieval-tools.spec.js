import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mcpDispatchMock } = vi.hoisted(() => ({
  mcpDispatchMock: vi.fn(),
}));

vi.mock('@/lib/tauri/bindings', () => ({
  commands: { mcpDispatch: mcpDispatchMock },
}));

import { callTool, listTools } from '@/lib/ai/retrieval-tools';

const ok = (data) => ({ status: 'ok', data });

beforeEach(() => {
  vi.mocked(mcpDispatchMock).mockReset();
});

describe('listTools', () => {
  it('returns both tools with correct schemas', async () => {
    mcpDispatchMock.mockResolvedValue(ok({
      jsonrpc: '2.0',
      id: 1,
      result: {
        tools: [
          {
            name: 'search_notes',
            description: 'Search indexed notes by prefix query.',
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string' },
                limit: { type: 'integer', maximum: 100 },
              },
              required: ['query'],
            },
          },
          {
            name: 'get_note',
            description: 'Get a single indexed note by id.',
            inputSchema: {
              type: 'object',
              properties: { id: { type: 'string' } },
              required: ['id'],
            },
          },
        ],
      },
      error: null,
    }));

    const tools = await listTools();

    expect(mcpDispatchMock).toHaveBeenCalledWith('tools/list', {});
    expect(tools).toHaveLength(2);
    expect(tools[0]).toMatchObject({ name: 'search_notes' });
    expect(tools[0].inputSchema.properties.query).toBeDefined();
    expect(tools[0].inputSchema.required).toContain('query');
    expect(tools[1]).toMatchObject({ name: 'get_note' });
    expect(tools[1].inputSchema.properties.id).toBeDefined();
    expect(tools[1].inputSchema.required).toContain('id');
  });
});

describe('callTool', () => {
  it('search_notes calls dispatch and returns parsed result', async () => {
    const args = { query: 'beck', limit: 5 };
    mcpDispatchMock.mockResolvedValue(ok({
      jsonrpc: '2.0',
      id: 2,
      result: { content: [{ text: JSON.stringify({ hits: [{ id: 'n1' }] }) }] },
      error: null,
    }));

    const result = await callTool('search_notes', args);

    expect(mcpDispatchMock).toHaveBeenCalledWith('tools/call', {
      name: 'search_notes',
      arguments: args,
    });
    expect(result).toEqual({ hits: [{ id: 'n1' }] });
  });

  it('get_note calls dispatch and returns parsed result', async () => {
    mcpDispatchMock.mockResolvedValue(ok({
      jsonrpc: '2.0',
      id: 3,
      result: { content: [{ text: JSON.stringify({ id: 'n1', title: 'First note' }) }] },
      error: null,
    }));

    const result = await callTool('get_note', { id: 'n1' });

    expect(mcpDispatchMock).toHaveBeenCalledWith('tools/call', {
      name: 'get_note',
      arguments: { id: 'n1' },
    });
    expect(result).toEqual({ id: 'n1', title: 'First note' });
  });

  it('throws on JSON-RPC error envelope', async () => {
    mcpDispatchMock.mockResolvedValue({
      status: 'ok',
      data: { jsonrpc: '2.0', id: 4, error: { code: -32602, message: 'note not found' } },
    });

    await expect(callTool('get_note', { id: 'missing' })).rejects.toThrow('note not found');
  });

  it('throws for unknown tool name', async () => {
    mcpDispatchMock.mockResolvedValue({
      status: 'ok',
      data: { jsonrpc: '2.0', id: 5, error: { code: -32601, message: 'method not found' } },
    });

    await expect(callTool('unknown_tool', {})).rejects.toThrow('method not found');
  });
});
