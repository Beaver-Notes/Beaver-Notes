import { computed } from 'vue';
import { useSettingsStore } from '@/store/settings';
import { toolbarRegistry } from '@/utils/ui/toolbarRegistry.js';

// Every toolbar mutation is a read-modify-write of the same stored value. The
// settings store updates `values` only after persistence resolves, so deriving
// `next` before the previous write settles would overwrite it. One queue
// shared by all callers serializes the whole operation; each step reads
// `config.value` again once the previous step has settled.
let mutationQueue = Promise.resolve();

function enqueueMutation(operation) {
  const run = mutationQueue.then(operation);
  mutationQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function useToolbarConfig() {
  const settings = useSettingsStore();

  function buildDefault() {
    return toolbarRegistry.all().map(({ id, defaultVisible }) => ({
      id,
      visible: defaultVisible !== false,
    }));
  }

  function mergeWithRegistry(saved) {
    if (!saved) return buildDefault();
    const all = toolbarRegistry.all();
    const savedOrder = saved.map((s) => s.id);
    return [
      ...savedOrder
        .filter((id) => toolbarRegistry.has(id))
        .map((id) => ({ id, visible: saved.find((s) => s.id === id).visible })),
      ...all
        .filter(({ id }) => !savedOrder.includes(id))
        .map(({ id }) => ({ id, visible: true })),
    ];
  }

  const config = computed(() => mergeWithRegistry(settings.values.toolbarConfig));

  // Persist through the settings store immediately; no debounce timer. State
  // updates only after the write succeeds, so the computed view never drifts.
  function persist(next) {
    return settings.set('toolbarConfig', next).catch((err) => {
      console.warn('[toolbar] write failed:', err?.message || err);
    });
  }

  const allItems = computed(() =>
    config.value.map((c) => ({ ...c, meta: toolbarRegistry.get(c.id) }))
  );

  const visibleItems = computed(() => allItems.value.filter((c) => c.visible));

  const visibleCount = computed(
    () => allItems.value.filter((c) => c.visible && !c.meta?.isDivider).length
  );

  const totalCount = computed(
    () => toolbarRegistry.all().filter((i) => !i.isDivider).length
  );

  function toggleItem(id) {
    return enqueueMutation(async () => {
      const next = config.value.map((item) =>
        item.id === id ? { ...item, visible: !item.visible } : { ...item }
      );
      await persist(next);
    });
  }

  function reorder(fromIndex, toIndex) {
    if (fromIndex === toIndex) return Promise.resolve();
    return enqueueMutation(async () => {
      const arr = config.value.map((item) => ({ ...item }));
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= arr.length ||
        toIndex >= arr.length
      ) {
        return;
      }
      const [moved] = arr.splice(fromIndex, 1);
      arr.splice(toIndex, 0, moved);
      await persist(arr);
    });
  }

  function reset() {
    return enqueueMutation(() => persist(buildDefault()));
  }

  return {
    config,
    allItems,
    visibleItems,
    visibleCount,
    totalCount,
    toggleItem,
    reorder,
    reset,
  };
}
