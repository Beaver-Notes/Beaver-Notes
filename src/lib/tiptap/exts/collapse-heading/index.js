import Heading from '@tiptap/extension-heading';
import {
  findParentNode,
  mergeAttributes,
  textblockTypeInputRule,
} from '@tiptap/vue-3';
import { Plugin } from '@tiptap/pm/state';
import { mergeCollapsedFootnotes } from '../footnote-block/utils';
import { collectEmptyHeadingPositions } from './utils';

function createArrowSVG() {
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('xmlns', svgNS);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'currentColor');

  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute(
    'd',
    'M13.1717 12.0007L8.22192 7.05093L9.63614 5.63672L16.0001 12.0007L9.63614 18.3646L8.22192 16.9504L13.1717 12.0007Z'
  );

  svg.appendChild(path);
  return svg;
}

// reference: https://github.com/bangle-io/bangle-editor/blob/dev/components/base-components/src/heading.ts#L468
function findCollapseFragment(matchNode, doc) {
  let start = undefined;
  let end = undefined;
  let isDone = false;

  const breakCriteria = (node) => {
    if (node.type !== matchNode.type) {
      return false;
    }

    if (node.attrs['level'] <= matchNode.attrs['level']) {
      return true;
    }

    return false;
  };

  doc.forEach((node, offset, index) => {
    if (isDone) {
      return;
    }

    if (node === matchNode) {
      start = { index, offset, node };
      return;
    }

    if (start) {
      if (breakCriteria(node)) {
        isDone = true;
        return;
      }

      // Skip footnotes list - don't include it in the collapsed content
      if (node.type.name === 'footnotes') {
        return;
      }

      end = { index, offset, node };
    }
  });

  if (!end) {
    return null;
  }

  // We are not adding parents position (doc will be parent always) to
  // the offsets since it will be 0
  const slice = doc.slice(
    start.offset + start.node.nodeSize,
    // @ts-ignore end was incorrectly inferred as "never" here
    end.offset + end.node.nodeSize
  );

  return {
    fragment: slice.content,
    start: start.offset,
    // @ts-ignore end was incorrectly inferred as "never" here
    end: end.offset + end.node.nodeSize,
  };
}

export function findAllNodesInRange(fragment, name) {
  if (!fragment) {
    return [];
  }
  if (!Array.isArray(fragment)) {
    return findAllNodesInRange(fragment.content, name);
  }
  const nodes = [];
  for (const n of fragment) {
    if (n.type.name === name) {
      nodes.push(n);
      continue;
    }
    nodes.push(...findAllNodesInRange(n.content, name));
  }
  return nodes;
}

function getCollapsedFootnote(result, state) {
  const references = findAllNodesInRange(
    result.fragment.content,
    'footnoteReference'
  );
  const footnotes = findAllNodesInRange(state.doc, 'footnotes');
  const footnotesMap = footnotes.reduce((acc, cur) => {
    for (const child of cur.content.content) {
      acc[child.attrs['data-id']] = child;
    }
    return acc;
  }, {});
  const matchList = [];
  for (const ref of references) {
    if (ref.attrs['data-id'] in footnotesMap) {
      matchList.push(footnotesMap[ref.attrs['data-id']]);
    }
  }
  return matchList;
}

function parseJSON(obj) {
  try {
    return JSON.parse(obj);
  } catch {
    return [];
  }
}

function jsonRaw(obj) {
  try {
    return JSON.parse(JSON.stringify(obj));
  } catch {
    return [];
  }
}

export default Heading.extend({
  addInputRules() {
    return this.options.levels.map((level) => {
      return textblockTypeInputRule({
        find: new RegExp(`^(#{1,${level}}) $`), // <-- Notice the trailing space only
        type: this.type,
        getAttributes: {
          level,
        },
      });
    });
  },

  addOptions() {
    return {
      levels: [1, 2, 3, 4, 5, 6],
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (transactions, _oldState, newState) => {
          if (transactions.some((t) => t.getMeta('headingDelete'))) return null;
          const tr = newState.tr;
          let modified = false;
          const starts = collectEmptyHeadingPositions(
            newState.doc,
            transactions
          );
          // Insert from the end so earlier inserts don't shift later positions
          for (const start of starts.sort((a, b) => b - a)) {
            tr.insertText(' ', start + 1);
            modified = true;
          }
          return modified ? tr : null;
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      Backspace: ({ editor }) => {
        const { state, commands } = editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const $pos = selection.$from;
        if (
          $pos.parent.type.name === 'heading' &&
          $pos.parent.content.size <= 2 &&
          $pos.parentOffset === $pos.parent.content.size
        ) {
          return commands.command(({ tr }) => {
            const from = $pos.before();
            const to = $pos.after();
            // Don't delete the last block in the document
            if (from === 0 && to >= state.doc.content.size) {
              tr.delete($pos.start(), $pos.start() + 1);
            } else {
              tr.delete(from, to);
            }
            tr.setMeta('headingDelete', true);
            return true;
          });
        }
        return false;
      },
      Delete: ({ editor }) => {
        const { state, commands } = editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const $pos = selection.$from;
        if (
          $pos.parent.type.name === 'heading' &&
          $pos.parent.content.size <= 2 &&
          $pos.parentOffset === $pos.parent.content.size
        ) {
          return commands.command(({ tr }) => {
            const from = $pos.before();
            const to = $pos.after();
            if (from === 0 && to >= state.doc.content.size) {
              tr.delete($pos.start(), $pos.start() + 1);
            } else {
              tr.delete(from, to);
            }
            tr.setMeta('headingDelete', true);
            return true;
          });
        }
        return false;
      },
    };
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      open: {
        default: true,
        parseHTML: (element) => {
          return !element.hasAttribute('data-hide');
        },
        renderHTML: (attributes) => {
          // Legacy compatible: resolve collapsedContent from JSON string
          const collapsedContent =
            typeof attributes.collapsedContent === 'string'
              ? attributes.collapsedContent === ''
                ? null
                : parseJSON(attributes.collapsedContent)
              : attributes.collapsedContent;
          // Compute open value without mutating the original attributes
          const open = collapsedContent == null;
          return !open ? {} : { open: '' };
        },
      },
      collapsedFootnotes: {
        default: null,
        rendered: false,
      },
      collapsedContent: {
        default: null,
        rendered: false,
      },
    };
  },

  renderHTML({ HTMLAttributes }) {
    const { level = 1, ...rest } = HTMLAttributes;
    return [`h${level}`, mergeAttributes(rest), 0];
  },

  parseHTML() {
    return this.options.levels.map((level) => ({
      tag: `h${level}`,
      attrs: { level },
    }));
  },

  addCommands() {
    return {
      ...this.parent?.(),
      collapsedHeading: () => (e) => {
        const { state, chain } = e;
        const { selection } = state;
        const currentPos = findParentNode((f) => f.type === this.type)(
          selection
        );

        if (!currentPos || !currentPos.node.attrs.open) {
          return false;
        }

        // Find the range of content that would be collapsed
        const result = findCollapseFragment(currentPos.node, state.doc);
        if (!result) {
          chain()
            .updateAttributes(this.type, {
              ...currentPos.node.attrs,
              open: false,
              collapsedContent: [],
              collapsedFootnotes: [],
            })
            .run();
          return true;
        }

        let footnoteListPositions = [];

        state.doc.nodesBetween(result.start, result.end, (node, pos) => {
          if (node.type.name === 'footnotes') {
            footnoteListPositions.push({ pos, node });
          }
        });

        // If there are footnote lists in the section to be collapsed,
        // we need to exclude them from the collapse
        if (footnoteListPositions.length > 0) {
          let modifiedFragment = result.fragment;
          let newEnd = result.end;

          // Exclude footnote lists from the collapsed content
          footnoteListPositions.forEach(({ pos, node }) => {
            if (pos >= result.start && pos <= result.end) {
              const nodeSize = node.nodeSize;
              const relativePos = pos - result.start;

              const beforeList = result.fragment.cut(0, relativePos);
              const afterList = result.fragment.cut(relativePos + nodeSize);

              modifiedFragment = beforeList.append(afterList);
              newEnd = newEnd - nodeSize;
            }
          });

          const currentNode = currentPos.node.toJSON();
          currentNode.attrs.collapsedContent = jsonRaw(
            modifiedFragment.toJSON()
          );
          currentNode.attrs.open = false;

          chain()
            .insertContentAt({ from: result.start, to: newEnd }, currentNode)
            .run();

          return true;
        }

        const currentNode = currentPos.node.toJSON();
        currentNode.attrs.collapsedContent = jsonRaw(result.fragment.toJSON());
        currentNode.attrs.collapsedFootnotes = jsonRaw(
          getCollapsedFootnote(result, state)
        );
        currentNode.attrs.open = false;

        chain()
          .insertContentAt({ from: result.start, to: result.end }, currentNode)
          .run();

        return true;
      },

      unCollapsedHeading: () => (e) => {
        const { state, chain } = e;
        const { selection } = state;
        const currentPos = findParentNode((f) => f.type === this.type)(
          selection
        );
        if (!currentPos) {
          return false;
        }
        if (currentPos.node.attrs.open) {
          return false;
        }
        const currentNode = currentPos.node.toJSON();
        const collapsedContent = currentNode.attrs.collapsedContent;
        const footnotes = currentNode.attrs.collapsedFootnotes;
        const footnoteMap = (footnotes ?? []).reduce((acc, item) => {
          acc[item.attrs['data-id']] = item;
          return acc;
        }, {});
        mergeCollapsedFootnotes(jsonRaw(footnoteMap));
        currentNode.attrs.collapsedFootnotes = null;
        currentNode.attrs.collapsedContent = null;
        currentNode.attrs.open = true;
        chain()
          .insertContentAt(
            {
              from: currentPos.pos,
              to: currentPos.pos + currentPos.node.content.size + 1,
            },
            [currentNode, ...collapsedContent]
          )
          .setTextSelection(currentPos.start)
          .focus(undefined, { scollIntoView: false })
          .run();
        return true;
      },
    };
  },

  addNodeView() {
    return ({ node, editor }) => {
      const container = document.createElement('div');
      container.style.position = 'relative';

      let content = document.createElement(`h${node.attrs.level}`);
      content.style.marginLeft = '30px';
      content.style.position = 'relative';

      const indicator = createArrowSVG();
      indicator.classList.add('collapse-indicator');

      indicator.style.position = 'absolute';
      indicator.style.left = '0';
      indicator.style.top = '50%';
      indicator.style.transform = 'translateY(-50%)';
      indicator.style.transition = 'transform 0.3s';

      const updateIndicator = () => {
        if (node.attrs.open) {
          indicator.style.transform = 'translateY(-50%) rotate(0deg)';
        } else {
          indicator.style.transform = 'translateY(-50%) rotate(90deg)';
        }
      };

      updateIndicator();

      indicator.addEventListener('click', () => {
        if (node.attrs.open) {
          editor.commands.collapsedHeading();
        } else {
          editor.commands.unCollapsedHeading();
        }
        updateIndicator();
      });

      container.appendChild(indicator);
      container.appendChild(content);

      return {
        dom: container,
        contentDOM: content,
        ignoreMutation(e) {
          return e.type === 'selection'
            ? false
            : !container.contains(e.target) || container === e.target;
        },
        update: (r) => {
          // Keep the same node view across level / selection / `open` changes:
          // rebuilding it detaches contentDOM and leaves the heading untypeable.
          // Only the heading tag itself needs replacing when the level changes.
          if (r.type !== this.type) return false;
          if (r.attrs.level !== node.attrs.level) {
            const replacement = document.createElement(`h${r.attrs.level}`);
            replacement.style.marginLeft = '30px';
            replacement.style.position = 'relative';
            container.replaceChild(replacement, content);
            content = replacement;
          }
          node = r;
          return true;
        },
      };
    };
  },
});
