import { createRouter, createWebHashHistory } from 'vue-router';
import {
  getSetting,
  getSettingSync,
  hasCompletedOnboarding,
} from '@/lib/settings';
import { PAID_FEATURES_ENABLED } from '@/utils/paid-features';
import Settings from './pages/Settings.vue';
import Onboarding from './pages/Onboarding.vue';
import SettingsIndex from './pages/settings/Index.vue';
import SettingsAppearance from './pages/settings/Appearance.vue';
import SettingsShortcuts from './pages/settings/Shortcuts.vue';
import SettingsAbout from './pages/settings/About.vue';
import SettingsLabels from './pages/settings/Labels.vue';
import SettingsAccount from './pages/settings/Account.vue';
import SettingsTeamAdmin from './pages/settings/TeamAdmin.vue';
import JoinWorkspace from './pages/JoinWorkspace.vue';
import VerifyEmail from './pages/VerifyEmail.vue';
import ResetPassword from './pages/ResetPassword.vue';
import Home from './pages/Index.vue';
import Note from './pages/note/_id.vue';
import Folder from './pages/folder/_id.vue';

const APP_NAME = 'Beaver Notes';

const routeTitles = {
  Home: APP_NAME,
  Note: 'Note',
  Folder: 'Folder',
  Settings: `Settings - ${APP_NAME}`,
  'Settings-Appearance': `Appearance - ${APP_NAME}`,
  'Settings-Shortcuts': `Shortcuts - ${APP_NAME}`,
  'Settings-About': `About - ${APP_NAME}`,
  'Settings-Labels': `Labels - ${APP_NAME}`,
  'Settings-Workspace': `Team - ${APP_NAME}`,
  Onboarding: `Welcome - ${APP_NAME}`,
};

const routes = [
  {
    path: '/',
    name: 'Home',
    component: Home,
  },
  {
    path: '/onboarding',
    name: 'Onboarding',
    component: Onboarding,
  },
  {
    path: '/note/:id',
    name: 'Note',
    component: Note,
  },
  {
    path: '/folder/:id',
    name: 'Folder',
    component: Folder,
  },
  {
    path: '/settings',
    name: 'Settings',
    component: Settings,
    children: [
      {
        name: 'index',
        path: '',
        component: SettingsIndex,
      },
      {
        path: 'appearance',
        name: 'Settings-Appearance',
        component: SettingsAppearance,
      },
      // Account and workspace settings exist only in dev and duo builds.
      ...(PAID_FEATURES_ENABLED
        ? [
            {
              path: 'account',
              name: 'Settings-Account',
              component: SettingsAccount,
            },
            {
              path: 'workspace',
              name: 'Settings-Workspace',
              component: SettingsTeamAdmin,
            },
          ]
        : []),
      {
        path: 'shortcuts',
        name: 'Settings-Shortcuts',
        component: SettingsShortcuts,
      },
      {
        path: 'about',
        name: 'Settings-About',
        component: SettingsAbout,
      },
      {
        path: 'labels',
        name: 'Settings-Labels',
        component: SettingsLabels,
      },
    ],
  },
  {
    // Legacy invite-link URLs preserve entry: rewrite them into the
    // `?join=<token>` modal shape the Index page hosts.
    path: '/join/:token',
    redirect: (to) => ({ path: '/', query: { join: to.params.token } }),
  },
  {
    // The workspace counterpart of the link above: the team page copies
    // `beaver-notes://join-ws/<token>`, and that scheme can only be claimed by
    // one app on the machine, so the same join is reachable inside the app.
    path: '/join-ws/:token',
    name: 'JoinWorkspace',
    component: JoinWorkspace,
  },
  {
    path: '/verify-email',
    name: 'VerifyEmail',
    component: VerifyEmail,
    meta: { guest: true },
  },
  {
    path: '/verify-email/:token',
    name: 'VerifyEmailToken',
    component: VerifyEmail,
    meta: { guest: true },
  },
  {
    path: '/reset-password',
    name: 'ResetPassword',
    component: ResetPassword,
    meta: { guest: true },
  },
  {
    path: '/reset-password/:token',
    name: 'ResetPasswordToken',
    component: ResetPassword,
    meta: { guest: true },
  },
  {
    // Catch-all route for footnote links
    path: '/fn:*',
    name: 'Footnote',
    beforeEnter: (to, from, next) => {
      next(false);
    },
  },
  {
    // Catch-all route for any unmatched paths
    path: '/:pathMatch(.*)*',
    name: 'NotFound',
    beforeEnter: (to, from, next) => {
      next(false); // Prevents Vue Router from processing the route
    },
  },
];

const router = createRouter({
  routes,
  history: createWebHashHistory(),
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) return savedPosition;

    if (to.path !== from.path || to.fullPath !== from.fullPath) {
      return { top: 0, left: 0 };
    }

    return undefined;
  },
});

router.beforeEach(async (to) => {
  // A hung native IPC call must never block the first route. Bound the read,
  // then fall back to the synchronous mirror which is correct for returning users.
  let onboardingCompleted;
  try {
    onboardingCompleted = await Promise.race([
      getSetting('onboardingCompleted'),
      new Promise((resolve) => setTimeout(() => resolve(undefined), 1500)),
    ]);
  } catch {
    onboardingCompleted = undefined;
  }
  if (onboardingCompleted === undefined) {
    onboardingCompleted = getSettingSync('onboardingCompleted');
  }
  if (!onboardingCompleted && to.name !== 'Onboarding') {
    // A configured vault is also proof that setup ran: a corrupt or repaired
    // settings store must not bounce an existing user back to the wizard over
    // their own notes (C-65).
    try {
      onboardingCompleted = await Promise.race([
        hasCompletedOnboarding(),
        new Promise((resolve) => setTimeout(() => resolve(false), 1500)),
      ]);
    } catch {
      onboardingCompleted = false;
    }
  }
  if (!onboardingCompleted && to.name !== 'Onboarding') {
    // A device that already holds an account has completed setup: a lost flag
    // must not trap it in onboarding, where Settings and signing out are
    // unreachable. That happened live — authenticated with two accounts,
    // pinned on #/onboarding — so the account index, not the flag alone, is
    // the authority here.
    const { listAccounts } = await import('@/lib/accounts-index');
    if (listAccounts().length) return;
    return { name: 'Onboarding' };
  }
  // Symmetric guard: a completed user parked on the onboarding route (e.g. a
  // stale #/onboarding URL or a bounce from an older build) must not be stuck
  // there — nothing else routes away from onboarding once it is done.
  if (onboardingCompleted && to.name === 'Onboarding') {
    return { name: 'Home' };
  }
});

router.afterEach((to) => {
  const title = routeTitles[to.name] || APP_NAME;
  document.title = title;

  // Focus main content area after navigation for screen readers
  requestAnimationFrame(() => {
    const main = document.getElementById('app-main');
    if (main && !main.contains(document.activeElement)) {
      main.focus({ preventScroll: true });
    }
  });
});

export default router;
