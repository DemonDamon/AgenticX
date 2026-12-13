/**
 * Windowed message list: only mount rows in/near the viewport.
 *
 * Author: Damon Li
 */

import { useVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

type Props = {
  scrollRef: RefObject<HTMLElement | null>;
  count: number;
  renderItem: (index: number) => ReactNode;
  getItemKey?: (index: number) => string | number;
  estimateSize?: number;
  overscan?: number;
  className?: string;
};

export function VirtualizedMessageList({
  scrollRef,
  count,
  renderItem,
  getItemKey,
  estimateSize = 96,
  overscan = 8,
  className,
}: Props) {
  const [scrollEl, setScrollEl] = useState<HTMLElement | null>(null);
  const scrollElMirrorRef = useRef<HTMLElement | null>(null);
  // Re-sync on EVERY commit, not just mount: the ref object is stable for the
  // parent's lifetime, but the DOM node behind it can be replaced while this
  // instance survives (pane layout switches). A mount-only sync leaves the
  // virtualizer listening to a detached node forever — its range then freezes
  // on the initial rows no matter how the real container scrolls.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (scrollElMirrorRef.current !== el) {
      scrollElMirrorRef.current = el;
      setScrollEl(el);
    }
  });

  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollEl,
    estimateSize: () => estimateSize,
    overscan,
    getItemKey: (index) => getItemKey?.(index) ?? index,
    // jsdom / first paint: avoid empty range until ResizeObserver fires
    initialRect: { width: 800, height: 600 },
  });

  // The parent may scroll to the bottom during the same commit in which this
  // list mounts (messages already in store, e.g. switching into split panes
  // remounts the pane). That assignment happens BEFORE the virtualizer's
  // scroll listener attaches, so its internal offset stays 0: it keeps
  // mounting the top rows while the viewport sits at the bottom showing
  // blank spacer. Re-sync its offset from the element once it attaches.
  const syncedScrollElRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!scrollEl || syncedScrollElRef.current === scrollEl) return;
    syncedScrollElRef.current = scrollEl;
    if (scrollEl.scrollTop > 0) {
      virtualizer.scrollToOffset(scrollEl.scrollTop, { behavior: "auto" });
    }
  }, [scrollEl, virtualizer]);

  const items = virtualizer.getVirtualItems();

  return (
    <div
      className={className}
      style={{
        height: `${virtualizer.getTotalSize()}px`,
        width: "100%",
        position: "relative",
      }}
    >
      {items.map((virtualRow) => (
        <div
          key={virtualRow.key}
          data-index={virtualRow.index}
          data-virtual-message-row="1"
          data-virtual-last={virtualRow.index === count - 1 ? "true" : undefined}
          ref={virtualizer.measureElement}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            transform: `translateY(${virtualRow.start}px)`,
          }}
        >
          {renderItem(virtualRow.index)}
        </div>
      ))}
    </div>
  );
}
