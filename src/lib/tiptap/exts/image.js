import Image from '@tiptap/extension-image';
import { Plugin, PluginKey } from 'prosemirror-state';
import { useStore } from '@/store';
import copyImage from '@/utils/assets/storage.js';
import { writeImageFile } from '@/utils/assets/storage.js';
import { displayAssetSource } from '@/utils/assets/display.js';
import {
  isAllowedContentMediaSrc,
  sanitizeImageSource,
} from '@/utils/note/contentSecurity.js';
import mime from 'mime';
import { parseStrokes, serializeStrokes } from './paper-block/ink/stroke-model.js';
import { mountImageMarkup } from './paper-block/imageMarkup.js';

const HANDLE_SIDES = ['left', 'right'];
const IMAGE_LAYOUTS = new Set(['block', 'wrap-left', 'wrap-right']);

function clampWidth(width, limits = {}) {
  const minWidth = Number.isFinite(limits.minWidth) ? limits.minWidth : 96;
  const maxWidth = Number.isFinite(limits.maxWidth) ? limits.maxWidth : null;

  let clampedWidth = Math.max(minWidth, width);

  if (maxWidth !== null) {
    clampedWidth = Math.min(clampedWidth, maxWidth);
  }

  return clampedWidth;
}

function extractWidthFromStyle(style = '') {
  const width = style.match(/width:\s*([0-9.]+)px/);
  return width ? Number(width[1]) : null;
}

function extractWidthValue(attrs = {}) {
  const numericWidth = Number(attrs.width);

  if (Number.isFinite(numericWidth) && numericWidth > 0) {
    return `${numericWidth}px`;
  }

  if (!attrs.containerStyle) {
    return null;
  }

  const width = attrs.containerStyle.match(/width:\s*([^;]+)/);
  return width ? width[1].trim() : null;
}

function getLayoutModeFromWrapperStyle(style = '', fallback = 'block') {
  if (style.includes('float: left')) return 'wrap-left';
  if (style.includes('float: right')) return 'wrap-right';
  if (style.includes('display: block')) return 'block';

  return fallback;
}

function resolveImageLayout(attrs = {}) {
  if (IMAGE_LAYOUTS.has(attrs.layout)) {
    return attrs.layout;
  }

  return getLayoutModeFromWrapperStyle(attrs.wrapperStyle);
}

function applyImageAttributes(nodeAttrs, imgElement) {
  Object.entries(nodeAttrs).forEach(([key, value]) => {
    if (['containerStyle', 'wrapperStyle', 'layout', 'markup'].includes(key)) return;

    if (value === undefined || value === null) {
      imgElement.removeAttribute(key);
      return;
    }

    if (key === 'src') {
      // Render-sink gate (SC-4-02 round 2): live-Yjs attrs bypass parseHTML
      // getAttrs, so unsafe schemes are refused here and never reach the DOM.
      // Empty src (pending optimistic insert) still renders as before.
      if (value && !isAllowedContentMediaSrc(value)) {
        imgElement.removeAttribute('src');
        return;
      }
      // Stored refs stay `assets://`; Windows/Android only reach the custom
      // protocol as `http://assets.localhost/…` (issue #479).
      imgElement.setAttribute('src', displayAssetSource(value));
      return;
    }


    if (key === 'width') {
      imgElement.setAttribute('width', String(value));
      return;
    }

    imgElement.setAttribute(key, value);
  });
}

export class ImageNodeView {
  constructor({ node, editor, getPos, resizeLimits }) {
    this.node = node;
    this.editor = editor;
    this.getPos = getPos;
    this.resizeLimits = resizeLimits;
    this.resizeState = null;

    this.wrapper = document.createElement('div');
    this.wrapper.className = 'bn-image-node';
    this.wrapper.draggable = false;
    this.dom = this.wrapper;

    this.container = document.createElement('div');
    this.container.className = 'bn-image-frame';
    this.container.draggable = false;

    this.img = document.createElement('img');
    this.img.draggable = false;

    this.wrapper.appendChild(this.container);
    this.container.appendChild(this.img);

    this.handleDocumentMouseMove = this.handleDocumentMouseMove.bind(this);
    this.handleDocumentMouseUp = this.handleDocumentMouseUp.bind(this);
    this.handleDocumentTouchMove = this.handleDocumentTouchMove.bind(this);
    this.handleDocumentTouchEnd = this.handleDocumentTouchEnd.bind(this);

    this.markupCtrl = null;
    this.markupHost = null;
    this.createAnnotateToggle();

    this.setupDOM();
    this.createResizeHandles();
  }

  createAnnotateToggle() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bn-image-annotate';
    button.setAttribute('aria-label', 'Annotate');
    button.title = 'Annotate';
    button.textContent = '✎';
    button.style.display = 'none';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleAnnotate();
    });
    this.annotateBtn = button;
  }

  toggleAnnotate() {
    if (this.markupCtrl) {
      this.exitAnnotate();
      return;
    }

    this.markupHost = document.createElement('div');
    this.markupHost.className = 'bn-image-markup-host';

    const appHost = document.createElement('div');
    appHost.className = 'bn-image-markup-app';
    this.markupHost.appendChild(appHost);

    const exit = document.createElement('button');
    exit.type = 'button';
    exit.className = 'bn-image-markup-exit';
    exit.textContent = 'Done';
    exit.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.exitAnnotate();
    });
    this.markupHost.appendChild(exit);

    this.container.appendChild(this.markupHost);
    this.markupCtrl = mountImageMarkup({
      host: appHost,
      strokes: this.node.attrs.markup || [],
      nodeKey: `img-${Date.now().toString(36)}`,
      height: this.container.clientHeight || 200,
      onCommit: (next) => this.commitMarkup(next),
      onUpdateStrokes: (next) => this.commitMarkup(next),
    });
  }

  exitAnnotate() {
    if (this.markupCtrl) {
      this.markupCtrl.destroy();
      this.markupCtrl = null;
    }
    if (this.markupHost) {
      this.markupHost.remove();
      this.markupHost = null;
    }
  }

  commitMarkup(nextStrokes) {
    if (typeof this.getPos !== 'function') return;
    const pos = this.getPos();
    if (typeof pos !== 'number') return;
    const { view } = this.editor;
    if (!view) return;
    view.dispatch(
      view.state.tr.setNodeMarkup(pos, null, {
        ...this.node.attrs,
        markup: nextStrokes,
      }),
    );
  }

  setupDOM() {
    const layout = resolveImageLayout(this.node.attrs);
    const widthValue = extractWidthValue(this.node.attrs);

    this.wrapper.removeAttribute('style');
    this.wrapper.dataset.layout = layout;
    this.container.removeAttribute('style');
    this.container.classList.toggle('has-explicit-width', Boolean(widthValue));
    this.container.style.position = 'relative';

    applyImageAttributes(this.node.attrs, this.img);

    if (widthValue) {
      this.container.style.width = widthValue;
    }

    this.applyResizeLimits();
    this.container.appendChild(this.annotateBtn);
  }

  getEditorWidth() {
    const width =
      this.wrapper.parentElement?.clientWidth ||
      this.wrapper.parentElement?.getBoundingClientRect?.().width ||
      0;

    return width;
  }

  getActiveMaxWidth() {
    const editorWidth = this.getEditorWidth();
    const layout = this.wrapper.dataset.layout || 'block';
    let maxWidth = Number.isFinite(this.resizeLimits.maxWidth)
      ? this.resizeLimits.maxWidth
      : null;

    if (editorWidth > 0) {
      const responsiveMax =
        layout === 'block' || editorWidth <= 720
          ? editorWidth
          : Math.floor(editorWidth * 0.62);

      maxWidth =
        maxWidth === null ? responsiveMax : Math.min(maxWidth, responsiveMax);
    }

    return maxWidth;
  }

  createResizeHandles() {
    HANDLE_SIDES.forEach((side) => {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = `bn-image-resize-handle bn-image-resize-handle--${side}`;
      handle.setAttribute('aria-label', `Resize image from the ${side}`);

      handle.addEventListener('mousedown', (event) => {
        this.startResize(event.clientX, side);
        event.preventDefault();
        event.stopPropagation();
      });

      handle.addEventListener(
        'touchstart',
        (event) => {
          this.startResize(event.touches[0].clientX, side);
          event.preventDefault();
          event.stopPropagation();
        },
        { passive: false },
      );

      handle.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
      });

      this.container.appendChild(handle);
    });
  }

  startResize(startX, side) {
    this.resizeState = {
      side,
      startX,
      startWidth: this.container.offsetWidth,
    };

    this.wrapper.classList.add('is-resizing');

    document.addEventListener('mousemove', this.handleDocumentMouseMove);
    document.addEventListener('mouseup', this.handleDocumentMouseUp);
    document.addEventListener('touchmove', this.handleDocumentTouchMove, {
      passive: false,
    });
    document.addEventListener('touchend', this.handleDocumentTouchEnd);
    document.addEventListener('touchcancel', this.handleDocumentTouchEnd);
  }

  handleDocumentMouseMove(event) {
    this.applyResizeFromPointer(event.clientX);
  }

  handleDocumentMouseUp() {
    this.finishResize();
  }

  handleDocumentTouchMove(event) {
    this.applyResizeFromPointer(event.touches[0].clientX);
    event.preventDefault();
  }

  handleDocumentTouchEnd() {
    this.finishResize();
  }

  applyResizeFromPointer(pointerX) {
    if (!this.resizeState) return;

    const deltaX = pointerX - this.resizeState.startX;
    const widthDelta = this.resizeState.side === 'left' ? -deltaX : deltaX;

    this.applyWidth(this.resizeState.startWidth + widthDelta);
  }

  applyWidth(width) {
    const nextWidth = clampWidth(width, {
      ...this.resizeLimits,
      maxWidth: this.getActiveMaxWidth(),
    });
    const nextWidthPx = `${nextWidth}px`;

    this.container.classList.add('has-explicit-width');
    this.container.style.width = nextWidthPx;
    this.img.setAttribute('width', String(nextWidth));
  }

  applyResizeLimits() {
    const styledWidth = extractWidthFromStyle(this.container.style.cssText);

    if (styledWidth === null) return;

    this.applyWidth(styledWidth);
  }

  finishResize() {
    if (!this.resizeState) return;

    this.resizeState = null;
    this.wrapper.classList.remove('is-resizing');
    this.persistAttributes();
    this.removeDocumentListeners();
  }

  persistAttributes() {
    if (typeof this.getPos !== 'function') return;

    const width = extractWidthFromStyle(this.container.style.cssText);
    const nextAttrs = {
      ...this.node.attrs,
      width: width ?? this.node.attrs.width,
      layout: resolveImageLayout(this.node.attrs),
      containerStyle: null,
      wrapperStyle: null,
    };

    this.editor.commands.command(({ state, dispatch }) => {
      let tr = state.tr.setNodeMarkup(this.getPos(), null, nextAttrs);

      if (width) {
        const newWidth = parseFloat(width);
        if (Number.isFinite(newWidth) && newWidth > 0) {
          const imagePos = this.getPos();
          const $pos = state.doc.resolve(imagePos);

          for (let d = $pos.depth; d > 0; d--) {
            const node = $pos.node(d);
            if (node.type.name === 'column') {
              const colPos = $pos.before(d);
              const parentColumn = this.wrapper.closest('[data-type="column"]');
              const columnContainer = parentColumn?.closest(
                '[data-type="column-container"]',
              );

              if (parentColumn && columnContainer) {
                const containerWidth =
                  columnContainer.getBoundingClientRect().width;
                const currentColWidth =
                  parentColumn.getBoundingClientRect().width;
                const padding = 24;
                const targetColWidth = Math.min(
                  newWidth + padding,
                  containerWidth * 0.9,
                );

                if (currentColWidth > 0 && containerWidth > 0) {
                  const ratio = targetColWidth / currentColWidth;
                  const currentFlex = node.attrs.flexGrow || 1;
                  const newFlex = Math.max(0.5, currentFlex * ratio);

                  tr = tr.setNodeMarkup(colPos, null, {
                    ...node.attrs,
                    flexGrow: newFlex,
                  });
                }
              }
              break;
            }
          }
        }
      }

      if (dispatch) dispatch(tr);
      return true;
    });
  }

  removeDocumentListeners() {
    document.removeEventListener('mousemove', this.handleDocumentMouseMove);
    document.removeEventListener('mouseup', this.handleDocumentMouseUp);
    document.removeEventListener('touchmove', this.handleDocumentTouchMove);
    document.removeEventListener('touchend', this.handleDocumentTouchEnd);
  }

  selectNode() {
    this.wrapper.classList.add('is-selected');
    this.annotateBtn.style.display = '';
  }

  deselectNode() {
    this.wrapper.classList.remove('is-selected');
    this.wrapper.classList.remove('is-resizing');
    this.resizeState = null;
    this.removeDocumentListeners();
    this.annotateBtn.style.display = 'none';
  }

  update(node) {
    if (node.type.name !== this.node.type.name) return false;

    this.node = node;
    this.setupDOM();
    if (this.markupCtrl) {
      this.markupCtrl.setStrokes(node.attrs.markup || []);
    }

    return true;
  }

  destroy() {
    this.exitAnnotate();
    this.removeDocumentListeners();
  }
}

export function swapImageSrc(view, tempSrc, finalSrc) {
  let pos = null;
  let node = null;
  view.state.doc.descendants((n, p) => {
    if (n.type.name === 'image' && n.attrs.src === tempSrc) {
      pos = p;
      node = n;
      return false;
    }
    return true;
  });
  if (pos == null || !node) return;
  view.dispatch(
    view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: finalSrc }),
  );
}

export async function insertImages(files, callback, swap) {
  const store = useStore();

  for (const file of files) {
    // Filename mime fallback mirrors drop-file's outer predicate: in the
    // Tauri/WebKit drop path a File can carry an empty `type`, and skipping it
    // here drops the file on the floor entirely (drop-file already selected it).
    const isImage =
      (file.type || mime.getType(file.name) || '').startsWith('image/') &&
      file instanceof File;

    if (!isImage) {
      continue;
    }

    const noteId = store.activeNoteId;
    const name = file.name;
    const timestamp = Date.now();

    if (file.path) {
      const { fileName } = await copyImage(file.path, noteId, timestamp);
      callback(`assets://${noteId}/${fileName}`, name);
    } else if (swap) {
      // Optimistic: show the image instantly, encrypt in the background.
      const tempSrc = URL.createObjectURL(file);
      callback(tempSrc, name);
      writeImageFile(file, noteId, timestamp).then(
        ({ fileName }) => {
          URL.revokeObjectURL(tempSrc);
          const finalSrc = `assets://${noteId}/${fileName}`;
          swap(tempSrc, finalSrc);
        },
        (err) => {
          console.error('Background image save failed:', err?.cause ?? err);
        },
      );
    } else {
      const { fileName } = await writeImageFile(file, noteId, timestamp);
      callback(`assets://${noteId}/${fileName}`, name);
    }
  }
}

const handleImagePaste = new Plugin({
  key: new PluginKey('handlePasteLink'),
  props: {
    handleDOMEvents: {
      paste: (view, event) => {
        const clipboardData =
          event.clipboardData || event.originalEvent?.clipboardData;
        if (!clipboardData) return false;

        const items = Array.from(clipboardData.items);
        const files = items
          .filter((item) => item.kind === 'file')
          .map((item) => item.getAsFile())
          .filter(Boolean);

        if (files.length === 0) {
          return false;
        }

        const urls = items.filter(
          (item) => item.kind === 'string' && item.type === 'text/plain',
        );

        if (files.length > 0) {
          event.preventDefault();
          insertImages(
            files,
            (src, alt) => {
              const { tr, schema } = view.state;
              const imageNode = schema.nodes.image.create({ src, alt });
              view.dispatch(tr.replaceSelectionWith(imageNode));
            },
            (tempSrc, finalSrc) => swapImageSrc(view, tempSrc, finalSrc),
          ).catch((err) => {
            console.error('Image paste failed:', err?.cause ?? err);
          });
        }

        if (urls.length > 0) {
          urls.forEach((urlItem) => {
            urlItem.getAsString((url) => {
              if (url.match(/\.(jpeg|jpg|gif|png)$/i)) {
                const { tr } = view.state;
                view.dispatch(tr.insertText(url, view.state.selection.from));
              }
            });
          });
        }

        return files.length > 0;
      },
    },
  },
});

export default Image.extend({
  name: 'image',
  draggable: false,

  addOptions() {
    return {
      ...this.parent?.(),
      inline: false,
      minWidth: 160,
      maxWidth: undefined,
    };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      layout: {
        default: 'block',
        rendered: false,
        parseHTML: (element) => {
          const layout = element.getAttribute('data-layout');
          return IMAGE_LAYOUTS.has(layout)
            ? layout
            : getLayoutModeFromWrapperStyle(
                element.getAttribute('wrapperstyle') || '',
                'block',
              );
        },
      },
      containerStyle: {
        default: null,
        rendered: false,
        parseHTML: (element) => {
          const containerStyle = element.getAttribute('containerstyle');

          if (containerStyle) {
            return containerStyle;
          }

          return element.style.cssText || null;
        },
      },
      wrapperStyle: {
        default: null,
        rendered: false,
        parseHTML: (element) => element.getAttribute('wrapperstyle'),
      },
      markup: {
        default: [],
        parseHTML: (element) => parseStrokes(element.getAttribute('data-markup')),
        renderHTML: (attrs) =>
          attrs.markup?.length
            ? { 'data-markup': serializeStrokes(attrs.markup) }
            : {},
      },
    };
  },

  addNodeView() {
    return ({ node, editor, getPos }) =>
      new ImageNodeView({
        node,
        editor,
        getPos: typeof getPos === 'function' ? getPos : undefined,
        resizeLimits: {
          minWidth: this.options.minWidth,
          maxWidth: this.options.maxWidth,
        },
      });
  },

  parseHTML() {
    return [
      {
        tag: 'img[src]',
        getAttrs: (el) => {
          // Schema-level src gate (SC-4-02): unsafe schemes never become image
          // nodes. Empty src is kept (matches pre-guard behavior for pending
          // optimistic inserts); only non-empty unsafe values are dropped.
          const raw = el.getAttribute('src') || '';
          const src = sanitizeImageSource(raw);
          if (raw && !src) return false;
          return {
            src,
            alt: el.getAttribute('alt') || el.getAttribute('title') || 'image',
            title: el.getAttribute('title'),
          };
        },
      },
    ];
  },

  addProseMirrorPlugins() {
    return [handleImagePaste];
  },
});
