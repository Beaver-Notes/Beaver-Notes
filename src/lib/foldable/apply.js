/**
 * Publishes a fold layout on a document root. Pure DOM: no Tauri, no store.
 * Components read the variables, never the plugin.
 */
export function applyFoldLayout(layout, root = document.documentElement) {
  const crease = layout?.crease;
  root.classList.toggle('runtime-foldable', layout?.source !== 'none');
  // Folded = the outer display (native reports no crease, fallback infers one)
  // or a native crease whose region is active. A flat-open inner display
  // reports an inactive region, so it is foldable but not folded.
  root.classList.toggle('runtime-folded', !!layout?.folded);
  root.style.setProperty('--fold-segment-width', `${layout?.segmentWidth ?? 0}px`);
  root.style.setProperty('--fold-crease-left', `${crease?.left ?? 0}px`);
  root.style.setProperty('--fold-crease-width', `${crease?.width ?? 0}px`);
  root.style.setProperty('--fold-orientation', layout?.orientation ?? 'none');
}
