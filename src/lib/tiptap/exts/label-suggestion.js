import Suggestion from './suggestion';
import { useLabelStore } from '@/store/label';
import { VueRenderer } from '@tiptap/vue-3';
import LabelNodeView from './label-suggestion/LabelNodeView.vue';

const props = {
  showAdd: true,
  onAdd: (query, command) => {
    const labelStore = useLabelStore();

    labelStore.add(query).then((name) => {
      command({ id: name });
    });
  },
  onSelect: ({ item, command }) => {
    command({ id: item });
  },
};

// addNodeView must live on the node DEFINITION, so it is passed through the
// factory's `configure` param (spread into Node.create). TipTap's
// `.configure()` below only merges into options and would silently drop it.
const LabelSuggestion = Suggestion({
  name: 'noteLabel',
  props,
  configure: {
    addNodeView() {
      return ({ node }) => {
        const component = new VueRenderer(LabelNodeView, {
          props: { node },
          editor: this.editor,
        });
        return {
          dom: component.element,
          destroy: () => component.destroy(),
        };
      };
    },
  },
}).configure({
  HTMLAttributes: {
    class: 'mention',
  },
  suggestion: {
    char: '#',
    // Only open when # starts a block. Mid-line hashes are plain text, and
    // a leading `# ` must stay free for the heading input rule to match.
    startOfLine: true,
    // A space ends the query so `# ` can become a heading instead of a menu.
    allowSpaces: false,
    // A leading # has no text before it in the block, so the default
    // `allowedPrefixes: [' ']` rejects it.
    allowedPrefixes: null,
    items: ({ query }) => {
      const labelStore = useLabelStore();

      return labelStore.data
        .filter((item) => item.toLowerCase().startsWith(query.toLowerCase()))
        .slice(0, 7);
    },
  },
});

export default LabelSuggestion;
