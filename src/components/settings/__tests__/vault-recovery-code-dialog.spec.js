import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

const { copyToClipboard } = vi.hoisted(() => ({ copyToClipboard: vi.fn() }));

vi.mock('@/composable/clipboard', () => ({
  useClipboard: () => ({ copyState: 0, copyToClipboard }),
}));

vi.mock('@/composable/useTranslations', async () => {
  const { ref } = await import('vue');
  return {
    useTranslations: () => ({
      translations: ref({
        settings: {
          recoveryCode: 'Vault recovery code',
          recoveryCodeBody: 'Keep this code somewhere safe.',
          whatUnlocksWhat: 'Account password: sign in\nVault key: decrypt notes\nVault recovery code: restore the key',
        },
        common: { close: 'Done', copy: 'Copy' },
      }),
    }),
  };
});

import VaultRecoveryCodeDialog from '@/components/settings/VaultRecoveryCodeDialog.vue';

function mountDialog(props = {}) {
  return mount(VaultRecoveryCodeDialog, {
    props: { show: true, code: 'abc123', ...props },
    global: {
      stubs: {
        'ui-modal': { template: '<div><slot /></div>' },
        'ui-card': { template: '<div><slot /></div>' },
        'ui-button': {
          emits: ['click'],
          template: `<button @click="$emit('click')"><slot /></button>`,
        },
        'v-remixicon': { template: '<span />' },
      },
    },
  });
}

function buttonByText(wrapper, label) {
  return wrapper
    .findAll('button')
    .find(
      (button) =>
        button.text() === label || button.attributes('aria-label') === label
    );
}

describe('VaultRecoveryCodeDialog', () => {
  beforeEach(() => copyToClipboard.mockClear());

  it('shows the code, copies it, and closes on Done', async () => {
    const wrapper = mountDialog();

    expect(wrapper.find('[data-testid="vault-code"]').text()).toBe('abc123');

    await buttonByText(wrapper, 'Copy').trigger('click');
    expect(copyToClipboard).toHaveBeenCalledWith('abc123');

    await buttonByText(wrapper, 'Done').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
  });
});
