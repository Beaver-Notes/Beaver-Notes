import { textInputRule } from '@tiptap/core';
import Typography from '@tiptap/extension-typography';

/**
 * Typography with one narrower smart-dash rule.
 *
 * Its built-in `--` → `—` rule also matches the tail of `---`, so a whole
 * chunk delivered as one input (automation, autocomplete, an IME commit)
 * became an em dash instead of the divider HorizontalRule's rule expects
 * (E-3). Double hyphens still become an em dash while typing normally; a
 * triple hyphen is left for the horizontal-rule input rule.
 */
const BeaverTypography = Typography.extend({
  addInputRules() {
    const rules = this.parent?.() ?? [];
    rules.unshift(
      textInputRule({ find: /(?<!-)--$/, replace: '—' })
    );
    return rules;
  },
}).configure({ emDash: false });

export default BeaverTypography;
