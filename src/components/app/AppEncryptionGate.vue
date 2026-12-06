<template>
  <div
    ref="trapRef"
    class="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm"
    role="dialog"
    aria-modal="true"
    :aria-describedby="error ? 'encryption-gate-error' : undefined"
  >
    <div
      class="w-full max-w-sm mx-4 rounded-xl bg-white dark:bg-neutral-900 p-6 shadow-2xl"
    >
      <h2
        class="text-xl font-bold tracking-tight text-neutral-800 dark:text-neutral-200"
      >
        {{
          setupMissing
            ? translations.settings?.vaultSetupMissingTitle ||
              'Vault key setup missing'
            : recovering
              ? translations.settings?.recoveryCode || 'Vault recovery code'
              : translations.settings?.unlockAppEncryptionTitle ||
                'Unlock to continue'
        }}
      </h2>

      <!-- The vault's key setup file is gone while its key is stored here:
           opening normally would show an empty workspace over notes that are on
           disk and encrypted. Nothing inside the app can rebuild that file —
           the piece that unwraps the notes is exactly what is missing — so say
           what happened, why the notes are out of reach, and let the user quit. -->
      <template v-if="setupMissing">
        <p
          id="app-encryption-gate-setup-missing"
          class="mt-2 text-sm text-neutral-500 dark:text-neutral-400"
        >
          {{
            translations.settings?.vaultSetupMissingBody ||
            'This device\'s vault key file is gone. Your notes are still here and still encrypted, but nothing on this device can open them without that file: restore it from a backup of this device, or from another device of the same vault.'
          }}
        </p>
        <div class="mt-4 flex flex-col gap-2">
          <ui-button class="w-full" @click="quit">
            {{ translations.common?.quit || 'Quit Beaver Notes' }}
          </ui-button>
        </div>
      </template>

      <template v-else-if="!keyNotStored && !recovering">
        <p class="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
          {{
            translations.settings?.unlockAppEncryptionBody ||
            'Your notes are encrypted. Enter your vault key to unlock the app.'
          }}
        </p>
        <p class="mt-1 text-xs text-neutral-400 dark:text-neutral-500">
          Encryption is always active: your notes and assets are protected at
          rest.
        </p>

        <ui-input
          id="app-encryption-gate-passphrase"
          ref="passwordInput"
          v-model="password"
          :password="true"
          :placeholder="
            translations.settings?.vaultKeyPlaceholder || 'Vault key'
          "
          class="mt-4 w-full"
          :disabled="busy"
          @keyup.enter="unlock"
        />
        <p
          v-if="error"
          id="encryption-gate-error"
          class="mt-2 text-xs text-red-500 dark:text-red-400 text-center"
          role="alert"
        >
          {{ error }}
        </p>

        <div class="mt-4 flex flex-col gap-2">
          <ui-button
            variant="primary"
            class="w-full"
            :loading="busy"
            :disabled="!password || busy"
            @click="unlock"
          >
            {{ translations.settings?.unlock || 'Unlock' }}
          </ui-button>
          <ui-button
            v-if="biometricAvailable"
            variant="secondary"
            class="w-full"
            :loading="biometricBusy"
            @click="unlockWithBiometrics"
          >
            {{ translations.settings?.unlockWithBiometrics || 'Unlock with Touch ID' }}
          </ui-button>
        </div>
        <div class="mt-3 flex flex-col gap-1.5">
          <button
            class="text-xs text-neutral-500 dark:text-neutral-400 hover:text-primary transition-colors"
            :disabled="busy"
            @click="startRecovery"
          >
            {{ translations.settings?.recoverWithCode || 'Recover with code' }}
          </button>
          <button
            class="text-xs text-neutral-400 dark:text-neutral-500 hover:text-primary transition-colors"
            @click="quit"
          >
            {{ translations.common?.quit || 'Quit Beaver Notes' }}
          </button>
        </div>
      </template>

      <!-- Recovery code entry: the same vault, a second key. Kept inside the
           gate so the code is entered, checked and corrected without leaving
           the only screen standing between the user and their notes. -->
      <template v-else-if="!keyNotStored">
        <p class="mt-2 text-sm text-neutral-500 dark:text-neutral-400">
          {{
            translations.settings?.recoveryCodeEntryBody ||
            'Enter the vault recovery code you saved when you set up this vault.'
          }}
        </p>
        <ui-input
          id="app-encryption-gate-recovery-code"
          ref="recoveryInput"
          v-model="code"
          class="mt-4 w-full font-mono text-xs"
          :placeholder="
            translations.settings?.recoveryCodePlaceholder ||
            '64-character vault recovery code'
          "
          :disabled="busy"
          @keyup.enter="submitCode"
        />
        <p
          v-if="error"
          id="encryption-gate-error"
          class="mt-2 text-xs text-red-500 dark:text-red-400 text-center"
          role="alert"
        >
          {{ error }}
        </p>

        <div class="mt-4 flex flex-col gap-2">
          <ui-button
            variant="primary"
            class="w-full"
            :loading="busy"
            :disabled="!code || busy"
            @click="submitCode"
          >
            {{ translations.settings?.restore || 'Restore' }}
          </ui-button>
          <ui-button
            class="w-full"
            :disabled="busy"
            @click="cancelRecovery"
          >
            {{ translations.common?.cancel || 'Cancel' }}
          </ui-button>
        </div>
        <div class="mt-3 flex flex-col gap-1.5">
          <button
            class="text-xs text-neutral-400 dark:text-neutral-500 hover:text-primary transition-colors"
            @click="quit"
          >
            {{ translations.common?.quit || 'Quit Beaver Notes' }}
          </button>
        </div>
      </template>

      <!-- Unlocked, but the keyring refused to remember the key: the next
           launch would ask again with no code stored, so say it now. -->
      <div
        v-else
        class="mt-4 rounded-lg bg-amber-100 dark:bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300"
        role="alert"
      >
        <p>
          {{
            translations.settings?.keyNotStoredWarning ||
            'This device could not save your vault key (OS key storage is unavailable), so you will be asked for it again next launch. While the app is open, generate a vault recovery code in Settings → Security.'
          }}
        </p>
        <ui-button
          variant="primary"
          class="mt-3 w-full"
          @click="continueAfterWarning"
        >
          {{ translations.common?.continue || 'Continue' }}
        </ui-button>
      </div>
    </div>
  </div>
</template>

<script>
import { ref, onMounted, nextTick } from 'vue';
import { verifyPassphrase, tryRestoreKeyFromSafeStorage, recoverWithRecoveryCode, isVaultSetupMissing } from '@/utils/crypto/encryption.js';
import { useTranslations } from '@/composable/useTranslations';
import { useFocusTrap } from '@/composable/useFocusTrap';
import { isBiometricAvailable, authenticateWithBiometrics } from '@/lib/native/biometric';
import { quitApp } from '@/lib/native/app';

const RECOVERY_CODE_LENGTH = 64;
const RECOVERY_CODE_PATTERN = /^[0-9a-f]+$/i;

export default {
  emits: ['unlocked'],
  setup(_, { emit }) {
    const { translations } = useTranslations();
    const password = ref('');
    const code = ref('');
    const error = ref('');
    const busy = ref(false);
    const biometricBusy = ref(false);
    const biometricAvailable = ref(false);
    // The gate has two faces: the vault key, and the recovery code that opens
    // the same vault when the key is gone.
    const recovering = ref(false);
    // True once the vault is unlocked but the keyring refused to remember the
    // key: the gate stays up to warn before this session ends, because the
    // next launch would ask again with no recovery code stored.
    const keyNotStored = ref(false);
    // True when this device holds a vault whose key setup file is missing: no
    // key or code can open it here, so the gate only explains and lets the
    // user quit instead of showing an empty workspace.
    const setupMissing = ref(isVaultSetupMissing());
    const trapRef = ref(null);
    const passwordInput = ref(null);
    const recoveryInput = ref(null);
    const { activate, deactivate } = useFocusTrap(trapRef);
    const t = () => translations.value || {};

    function focusField(field) {
      nextTick(() => {
        const input = field?.value;
        const el =
          input?.$el?.querySelector?.('input') ||
          input?.$el ||
          input;
        el?.focus?.();
      });
    }

    async function unlock() {
      if (!password.value || busy.value) return;
      busy.value = true;
      error.value = '';
      try {
        const res = await verifyPassphrase(password.value);
        if (res.ok) {
          password.value = '';
          deactivate();
          if (res.stored === false) {
            keyNotStored.value = true;
            return;
          }
          emit('unlocked');
        } else {
          error.value = res.error || 'Wrong vault key.';
        }
      } catch (e) {
        error.value = e?.message || 'Wrong vault key.';
      } finally {
        busy.value = false;
      }
    }

    function startRecovery() {
      recovering.value = true;
      error.value = '';
      code.value = '';
      focusField(recoveryInput);
    }

    function cancelRecovery() {
      recovering.value = false;
      error.value = '';
      code.value = '';
      focusField(passwordInput);
    }

    async function submitCode() {
      const entered = code.value.trim();
      if (!entered || busy.value) return;
      if (
        entered.length !== RECOVERY_CODE_LENGTH ||
        !RECOVERY_CODE_PATTERN.test(entered)
      ) {
        error.value =
          t().settings?.recoveryCodeInvalid ||
          'Vault recovery code must be 64 hex characters.';
        return;
      }
      busy.value = true;
      error.value = '';
      try {
        const result = await recoverWithRecoveryCode(entered);
        if (result.ok) {
          code.value = '';
          deactivate();
          emit('unlocked');
        } else {
          error.value = result.error || 'Invalid vault recovery code.';
        }
      } catch (e) {
        error.value = e?.message || 'Invalid vault recovery code.';
      } finally {
        busy.value = false;
      }
    }

    function continueAfterWarning() {
      deactivate();
      emit('unlocked');
    }

    async function unlockWithBiometrics() {
      biometricBusy.value = true;
      error.value = '';
      try {
        await authenticateWithBiometrics('Unlock Beaver Notes');
        const ok = await tryRestoreKeyFromSafeStorage();
        if (ok) {
          deactivate();
          emit('unlocked');
        } else {
          error.value = 'Failed to retrieve the stored vault key.';
        }
      } catch (e) {
        if (e?.message?.includes('userCancel') || e?.message?.includes('User canceled')) {
          return;
        }
        error.value = e?.message || 'Biometric authentication failed.';
      } finally {
        biometricBusy.value = false;
      }
    }

    function quit() {
      quitApp().catch(() => {});
    }

    onMounted(async () => {
      nextTick(() => activate());
      biometricAvailable.value = await isBiometricAvailable();
    });

    return {
      password, code, error, busy, unlock, translations, trapRef,
      passwordInput, recoveryInput, recovering, startRecovery,
      cancelRecovery, submitCode,
      biometricAvailable, biometricBusy, unlockWithBiometrics, quit,
      keyNotStored, continueAfterWarning, setupMissing,
    };
  },
};
</script>
