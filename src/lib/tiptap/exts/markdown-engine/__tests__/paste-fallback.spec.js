import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import MarkdownIt from 'markdown-it';
import '@/lib/tiptap';
import { Paste } from '../paste.js';

vi.mock(import('@/utils/note/contentSecurity.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sanitizeImportedHtml: () => { throw new Error('sanitize failed'); },
  };
});

function makePasteHarness({ html = '', text = '', files = [] } = {}) {
  const editor = { commands: { insertContent: vi.fn() } };
  const plugins = Paste.config.addProseMirrorPlugins.call({ editor });
  const handler = plugins[0].props.handleDOMEvents.paste;
  const event = {
    clipboardData: {
      getData: (type) => {
        if (type === 'text/html') return html;
        if (type === 'text/plain') return text;
        return '';
      },
      files,
    },
    preventDefault: vi.fn(),
  };
  const view = {
    state: {
      selection: { $from: { parent: { type: { name: 'paragraph' } } } },
    },
  };
  return { editor, handler, event, view };
}

describe('paste never loses content', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('inserts formatted nodes for plain Markdown paste', () => {
    const text = '# **Rome City Trip 🇮🇹**\n\n**Dates: September 12–14**';
    const { editor, handler, event, view } = makePasteHarness({ text });

    const handled = handler(view, event);

    expect(handled).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    const inserted = editor.commands.insertContent.mock.calls[0][0];
    expect(inserted.type).toBe('doc');
    expect(inserted.content[0].type).toBe('heading');
    expect(JSON.stringify(inserted)).toContain('"type":"bold"');
  });

  it('falls back to raw text when Markdown rendering throws', () => {
    const text = '# Rome City Trip 🇮🇹';
    vi.spyOn(MarkdownIt.prototype, 'render').mockImplementation(() => {
      throw new Error('render failed');
    });
    const { editor, handler, event, view } = makePasteHarness({ text });

    const handled = handler(view, event);

    expect(handled).toBe(true);
    expect(editor.commands.insertContent).toHaveBeenCalledWith(text);
  });

  it('falls back to raw text when HTML sanitizing throws', () => {
    const { editor, handler, event, view } = makePasteHarness({
      html: '<p>Hello <b>world</b></p>',
      text: 'Hello world',
    });

    const handled = handler(view, event);

    expect(handled).toBe(true);
    expect(editor.commands.insertContent).toHaveBeenCalledWith('Hello world');
  });

  it('defers image-only paste before preventDefault', () => {
    const { editor, handler, event, view } = makePasteHarness({
      html: '<p><img src="rome.png"></p>',
      files: [{ type: 'image/png' }],
    });

    const handled = handler(view, event);

    expect(handled).toBe(false);
    expect(editor.commands.insertContent).not.toHaveBeenCalled();
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('keeps every streamed chunk when Markdown rendering throws', async () => {
    const text = ['MARKER_A', 'x'.repeat(20000), 'MARKER_B', 'x'.repeat(20000), 'MARKER_C'].join('\n\n');
    vi.spyOn(MarkdownIt.prototype, 'render').mockImplementation(() => {
      throw new Error('render failed');
    });
    const { editor, handler, event, view } = makePasteHarness({ text });

    const handled = handler(view, event);

    expect(handled).toBe(true);
    await vi.waitFor(() => {
      const inserted = editor.commands.insertContent.mock.calls.map((call) => call[0]).join('');
      expect(inserted).toContain('MARKER_A');
      expect(inserted).toContain('MARKER_B');
      expect(inserted).toContain('MARKER_C');
    });
  });
});
