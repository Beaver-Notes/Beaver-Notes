// Shared visual primitives for the NoteDock shell and its modules.

export const DOCK_SURFACE_BASE =
  'overflow-hidden rounded-full border border-neutral-200 bg-white shadow-xl backdrop-blur-xl dark:border-neutral-800 dark:bg-neutral-900';

export const DOCK_SURFACE_PADDED = 'py-1 px-1.5';

export const DOCK_BUTTON_CLASS =
  'shrink-0 w-11 h-11 rounded-full border-0 bg-transparent cursor-pointer ' +
  'flex items-center justify-center ' +
  'text-neutral-500 dark:text-neutral-400 ' +
  'hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ' +
  'hover:text-neutral-800 dark:hover:text-white ' +
  'active:scale-[0.97] active:bg-black/[0.08] dark:active:bg-white/[0.10] ' +
  'transition-[transform,scale,background-color] duration-150 select-none touch-manipulation motion-reduce:transition-none';

export const DOCK_CHIP_CLASS =
  'shrink-0 h-9 min-w-9 px-2.5 rounded-full border-0 bg-transparent cursor-pointer ' +
  'text-xs font-semibold flex items-center justify-center ' +
  'text-neutral-500 dark:text-neutral-400 ' +
  'hover:bg-black/[0.06] dark:hover:bg-white/[0.08] ' +
  'hover:text-neutral-800 dark:hover:text-white ' +
  'active:scale-[0.97] active:bg-black/[0.08] ' +
  'transition-[transform,scale,background-color] duration-150 select-none touch-manipulation motion-reduce:transition-none';


