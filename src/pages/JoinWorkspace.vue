<template>
  <div class="container py-12 max-w-md">
    <h1 class="text-2xl font-bold mb-3">
      {{ title }}
    </h1>
    <p class="text-sm text-neutral-600 dark:text-neutral-300 mb-5">
      {{ message }}
    </p>
    <ui-button v-if="canRetry" variant="primary" class="rounded-full" @click="join">
      {{ retryLabel }}
    </ui-button>
  </div>
</template>

<script>
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAccountStore } from '@/store/account';
import { useCloudWorkspaces } from '@/composable/useCloudWorkspaces';
import { useTranslations } from '@/composable/useTranslations';

// An invite link the team page hands out is `beaver-notes://join-ws/<token>`,
// and that scheme can only be claimed by one app on the machine: with a second
// instance installed (or the sender's own app winning the hand-off) the link went
// nowhere. This route is the same join reached inside the app, so a pasted link
// works whatever the OS decided to open.
export default {
  name: 'JoinWorkspace',
  setup() {
    const route = useRoute();
    const router = useRouter();
    const accountStore = useAccountStore();
    const { translations } = useTranslations();
    const tr = computed(() => translations.value?.teamAdmin || {});

    const state = ref('joining');
    const error = ref('');
    const { joinWorkspace } = useCloudWorkspaces();
    let joined = null;

    function join() {
      const token = String(route.params?.token || '');
      error.value = '';
      if (!token) {
        state.value = 'error';
        error.value = tr.value.inviteMissing || 'This invite link is incomplete.';
        return;
      }
      if (!accountStore.isAuthenticated) {
        state.value = 'error';
        error.value =
          tr.value.signInToJoin || 'Sign in first, then open this link again.';
        return;
      }
      state.value = 'joining';
      joinWorkspace(token)
        .then((result) => {
          joined = result;
          if (result?.pending) {
            state.value = 'pending';
            return;
          }
          state.value = 'joined';
          router.replace('/');
        })
        .catch((err) => {
          state.value = 'error';
          error.value = err?.message || 'Could not join this workspace.';
        });
    }

    const title = computed(() => {
      if (state.value === 'joined') return tr.value.joined || 'Joined';
      if (state.value === 'pending') return tr.value.pending || 'Waiting for approval';
      if (state.value === 'error') return tr.value.joinFailed || 'Could not join';
      return tr.value.joining || 'Joining workspace…';
    });

    const message = computed(() => {
      if (state.value === 'joined') return joined?.workspaceId || '';
      if (state.value === 'pending') {
        return (
          tr.value.pendingHint ||
          'An owner has to approve this request before the workspace appears.'
        );
      }
      if (state.value === 'error') return error.value;
      return '';
    });

    const canRetry = computed(() => state.value === 'error');
    const retryLabel = computed(() => tr.value.retry || 'Try again');

    onMounted(join);

    return { title, message, canRetry, retryLabel, join };
  },
};
</script>
