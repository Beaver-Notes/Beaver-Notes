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

function makePasteHarness({
  html = '',
  text = '',
  files = [],
  editor = { commands: { insertContent: vi.fn() } },
} = {}) {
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

async function makeRealEditor() {
  const { Editor } = await import('@tiptap/core');
  const Doc = (await import('@tiptap/extension-document')).default;
  const Paragraph = (await import('@tiptap/extension-paragraph')).default;
  const Text = (await import('@tiptap/extension-text')).default;
  return new Editor({ extensions: [Doc, Paragraph, Text], content: '<p></p>' });
}

function insertedRawText(calls) {
  return calls
    .map(([node]) => {
      if (typeof node === 'string') return node;
      if (node?.content) return node.content.map((child) => child.text || '').join('');
      return '';
    })
    .join('');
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
    expect(editor.commands.insertContent).toHaveBeenCalledWith({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    });
  });

  it('falls back to raw text when HTML sanitizing throws', () => {
    const { editor, handler, event, view } = makePasteHarness({
      html: '<p>Hello <b>world</b></p>',
      text: 'Hello world',
    });

    const handled = handler(view, event);

    expect(handled).toBe(true);
    expect(editor.commands.insertContent).toHaveBeenCalledWith({
      type: 'paragraph',
      content: [{ type: 'text', text: 'Hello world' }],
    });
  });

  it('inserts HTML-looking fallback text literally', async () => {
    const text = '<div>A<script>B</script>C</div>';
    vi.spyOn(MarkdownIt.prototype, 'render').mockImplementation(() => {
      throw new Error('render failed');
    });
    const editor = await makeRealEditor();
    try {
      const { handler, event, view } = makePasteHarness({ text, editor });

      const handled = handler(view, event);

      expect(handled).toBe(true);
      expect(editor.getText()).toBe(text);
    } finally {
      editor.destroy();
    }
  });

  it('inserts clipboard markup as text when HTML has no text counterpart', async () => {
    const editor = await makeRealEditor();
    try {
      const { handler, event, view } = makePasteHarness({
        html: '<hr>',
        text: '',
        editor,
      });

      const handled = handler(view, event);

      expect(handled).toBe(true);
      expect(editor.getText()).toBe('<hr>');
    } finally {
      editor.destroy();
    }
  });

  it('inserts a paragraph for whitespace-only large paste', () => {
    const text = ' '.repeat(40001);
    const { editor, handler, event, view } = makePasteHarness({ text });

    const handled = handler(view, event);

    expect(handled).toBe(true);
    expect(editor.commands.insertContent).toHaveBeenCalledWith({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    });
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
      const inserted = insertedRawText(editor.commands.insertContent.mock.calls);
      expect(inserted).toContain('MARKER_A');
      expect(inserted).toContain('MARKER_B');
      expect(inserted).toContain('MARKER_C');
      expect(inserted).toHaveLength(text.length - 1);
    });
  });
});
