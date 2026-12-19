const SHOW_DELAY_MS = 200;
const MIN_VISIBLE_MS = 330;

/** Multiple consumers share one visibility window. Each release is safe to call twice. */
export function createLoadingChannel() {
  const active = new Map<symbol, string>();
  const subscribers = new Set<() => void>();
  let visible: string | null = null;
  let shownAt = 0;
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  function publish(value: string | null) {
    if (value === visible) return;
    visible = value;
    subscribers.forEach((notify) => notify());
  }

  function currentLabel() {
    let label: string | null = null;
    for (const value of active.values()) label = value;
    return label;
  }

  return {
    subscribe(notify: () => void) {
      subscribers.add(notify);
      return () => { subscribers.delete(notify); };
    },
    getSnapshot: () => visible,
    begin(label = "Loading…") {
      const id = Symbol();
      active.set(id, label);
      clearTimeout(hideTimer);
      if (visible !== null) {
        publish(label);
      } else if (showTimer === undefined) {
        showTimer = setTimeout(() => {
          showTimer = undefined;
          if (!active.size) return;
          shownAt = performance.now();
          publish(currentLabel());
        }, SHOW_DELAY_MS);
      }

      return () => {
        if (!active.delete(id)) return;
        if (active.size) {
          if (visible !== null) publish(currentLabel());
          return;
        }
        clearTimeout(showTimer);
        showTimer = undefined;
        if (visible !== null) {
          const remaining = MIN_VISIBLE_MS - (performance.now() - shownAt);
          if (remaining > 0) hideTimer = setTimeout(() => { if (!active.size) publish(null); }, remaining);
          else publish(null);
        }
      };
    },
  };
}

export const requestLoading = createLoadingChannel();
export const fullscreenLoading = createLoadingChannel();
