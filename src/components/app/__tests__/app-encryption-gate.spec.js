import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mount } from '@vue/test-utils';

const mocks = vi.hoisted(() => ({
  verifyPassphrase: vi.fn(),
  tryRestoreKeyFromSafeStorage: vi.fn(),
  recoverWithRecoveryCode: vi.fn(),
  isVaultSetupMissing: vi.fn(() => false),
  quitApp: vi.fn(() => Promise.resolve()),
}));

vi.mock('@/utils/crypto/encryption.js', () => ({
  verifyPassphrase: mocks.verifyPassphrase,
  tryRestoreKeyFromSafeStorage: mocks.tryRestoreKeyFromSafeStorage,
  recoverWithRecoveryCode: mocks.recoverWithRecoveryCode,
  isVaultSetupMissing: mocks.isVaultSetupMissing,
}));

vi.mock('@/lib/native/app', () => ({
  quitApp: mocks.quitApp,
}));

vi.mock('@/lib/native/biometric', () => ({
  isBiometricAvailable: vi.fn(() => Promise.resolve(false)),
  authenticateWithBiometrics: vi.fn(),
}));

vi.mock('@/composable/useTranslations', async () => {
  const { ref } = await import('vue');
  return {
    useTranslations: () => ({ translations: ref({ settings: {}, common: {} }) }),
  };
});

vi.mock('@/composable/useFocusTrap', () => ({
  useFocusTrap: () => ({ activate: vi.fn(), deactivate: vi.fn() }),
}));

import AppEncryptionGate from '@/components/app/AppEncryptionGate.vue';

function mountGate() {
  return mount(AppEncryptionGate, {
    global: {
      stubs: {
        'ui-input': {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          template:
            '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
        'ui-button': {
          emits: ['click'],
          template: '<button @click="$emit(\'click\')"><slot /></button>',
        },
      },
    },
  });
}

function buttonByText(wrapper, label) {
  return wrapper.findAll('button').find((b) => b.text() === label);
}

async function enterKey(wrapper, key) {
  await wrapper.find('input').setValue(key);
}

// Issue #478: the gate blocked the whole app with no way out, and its only
// 64-character path was a recovery code the user had no way to obtain.
describe('AppEncryptionGate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isVaultSetupMissing.mockReturnValue(false);
  });

  it('offers Quit instead of trapping the user in the app', async () => {
    const wrapper = mountGate();

    await buttonByText(wrapper, 'Quit Beaver Notes').trigger('click');

    expect(mocks.quitApp).toHaveBeenCalled();
  });

  // Issue #478 follow-up: with the vault's setup file deleted the app opened an
  // empty workspace over the notes still on disk. The gate must explain that
  // the setup is missing instead of asking for a key that cannot work.
  it('stops with an explanation when the vault setup file is missing', async () => {
    mocks.isVaultSetupMissing.mockReturnValue(true);
    const wrapper = mountGate();

    expect(wrapper.text()).toContain('Vault key setup missing');
    expect(wrapper.text()).toContain('from a backup');
    expect(wrapper.find('#app-encryption-gate-passphrase').exists()).toBe(false);
    expect(buttonByText(wrapper, 'Recover with code')).toBeUndefined();

    await buttonByText(wrapper, 'Quit Beaver Notes').trigger('click');
    expect(mocks.quitApp).toHaveBeenCalled();
    expect(mocks.verifyPassphrase).not.toHaveBeenCalled();
  });

  // Nothing inside the app can rebuild the missing file, so the face says why
  // the notes are out of reach and offers only Quit.
  it('explains why the notes are unreachable and offers only Quit', async () => {
    mocks.isVaultSetupMissing.mockReturnValue(true);
    const wrapper = mountGate();

    expect(wrapper.text()).toContain('This device\'s vault key file is gone');
    expect(wrapper.text()).toContain('still encrypted');
    expect(wrapper.text()).toContain('restore it from a backup');
    // One way out and no way in: no key field, no recovery code, no picker.
    expect(wrapper.findAll('button')).toHaveLength(1);
    expect(wrapper.find('#app-encryption-gate-passphrase').exists()).toBe(false);
    expect(wrapper.find('input').exists()).toBe(false);

    await buttonByText(wrapper, 'Quit Beaver Notes').trigger('click');
    expect(mocks.quitApp).toHaveBeenCalled();
    expect(wrapper.emitted('unlocked')).toBeUndefined();
  });

  it('emits unlocked after a correct vault key', async () => {
    mocks.verifyPassphrase.mockResolvedValue({ ok: true, stored: true });
    const wrapper = mountGate();

    await enterKey(wrapper, 'my-vault-key');
    await buttonByText(wrapper, 'Unlock').trigger('click');

    expect(mocks.verifyPassphrase).toHaveBeenCalledWith('my-vault-key');
    expect(wrapper.emitted('unlocked')).toHaveLength(1);
  });

  it('shows an error after a wrong vault key', async () => {
    mocks.verifyPassphrase.mockResolvedValue({ ok: false, error: 'Wrong vault key.' });
    const wrapper = mountGate();

    await enterKey(wrapper, 'nope');
    await buttonByText(wrapper, 'Unlock').trigger('click');

    expect(wrapper.find('#encryption-gate-error').text()).toBe('Wrong vault key.');
    expect(wrapper.emitted('unlocked')).toBeUndefined();
  });

  it('holds the app open to warn when the key could not be remembered', async () => {
    mocks.verifyPassphrase.mockResolvedValue({ ok: true, stored: false });
    const wrapper = mountGate();

    await enterKey(wrapper, 'my-vault-key');
    await buttonByText(wrapper, 'Unlock').trigger('click');

    // The gate stays up: this is the last moment to tell the user that the
    // next launch will ask again and a recovery code should be stored now.
    expect(wrapper.emitted('unlocked')).toBeUndefined();
    const alert = wrapper.find('[role="alert"]');
    expect(alert.text()).toContain('could not save your vault key');

    await buttonByText(wrapper, 'Continue').trigger('click');
    expect(wrapper.emitted('unlocked')).toHaveLength(1);
  });

  // The recovery code is entered on the gate itself, not through a browser
  // prompt: a wrong code must stay in that form, with the code still there.
  it('opens a recovery-code form inside the gate', async () => {
    const wrapper = mountGate();

    await buttonByText(wrapper, 'Recover with code').trigger('click');

    expect(wrapper.find('#app-encryption-gate-recovery-code').exists()).toBe(true);
    expect(wrapper.find('#app-encryption-gate-passphrase').exists()).toBe(false);
  });

  it('rejects a code of the wrong length without calling native', async () => {
    const wrapper = mountGate();
    await buttonByText(wrapper, 'Recover with code').trigger('click');

    await wrapper.find('input').setValue('a'.repeat(63));
    await buttonByText(wrapper, 'Restore').trigger('click');

    expect(wrapper.find('#encryption-gate-error').text()).toContain('64 hex');
    expect(mocks.recoverWithRecoveryCode).not.toHaveBeenCalled();
  });

  it('rejects a 64-character code that is not hex', async () => {
    const wrapper = mountGate();
    await buttonByText(wrapper, 'Recover with code').trigger('click');

    await wrapper.find('input').setValue('z'.repeat(64));
    await buttonByText(wrapper, 'Restore').trigger('click');

    expect(wrapper.find('#encryption-gate-error').text()).toContain('64 hex');
    expect(mocks.recoverWithRecoveryCode).not.toHaveBeenCalled();
  });

  it('unlocks with a valid recovery code', async () => {
    mocks.recoverWithRecoveryCode.mockResolvedValue({ ok: true });
    const wrapper = mountGate();
    await buttonByText(wrapper, 'Recover with code').trigger('click');

    await wrapper.find('input').setValue('A'.repeat(64));
    await buttonByText(wrapper, 'Restore').trigger('click');

    expect(mocks.recoverWithRecoveryCode).toHaveBeenCalledWith('A'.repeat(64));
    expect(wrapper.emitted('unlocked')).toHaveLength(1);
  });

  it('keeps a rejected code in the form and returns to the key on cancel', async () => {
    mocks.recoverWithRecoveryCode.mockResolvedValue({
      ok: false,
      error: 'Invalid vault recovery code.',
    });
    const wrapper = mountGate();
    await buttonByText(wrapper, 'Recover with code').trigger('click');

    await wrapper.find('input').setValue('b'.repeat(64));
    await buttonByText(wrapper, 'Restore').trigger('click');
    expect(wrapper.find('#encryption-gate-error').text()).toBe(
      'Invalid vault recovery code.'
    );
    expect(wrapper.find('#app-encryption-gate-recovery-code').exists()).toBe(true);

    await buttonByText(wrapper, 'Cancel').trigger('click');
    expect(wrapper.find('#app-encryption-gate-passphrase').exists()).toBe(true);
    expect(wrapper.emitted('unlocked')).toBeUndefined();
  });
});