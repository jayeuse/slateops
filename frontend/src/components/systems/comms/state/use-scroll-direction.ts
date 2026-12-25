"use client";

import {
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type TouchEvent,
  type UIEvent,
  type WheelEvent,
} from "react";

type Direction = "older" | "newer";

const KEYS: Record<string, Direction> = {
  ArrowUp: "older",
  PageUp: "older",
  Home: "older",
  ArrowDown: "newer",
  PageDown: "newer",
  End: "newer",
};

/**
 * Which way the reader last scrolled a message list. The list keeps two pages
 * and drops the far one, so only the end that the reader moves to may load by
 * itself: with both open, two short pages would replace each other for ever.
 */
export function useScrollDirection(listKey: string, onScrolled?: () => void) {
  const [scrolled, setScrolled] = useState<{
    listKey: string;
    direction: Direction;
  } | null>(null);
  const touchY = useRef<number | null>(null);
  const dragTop = useRef<number | null>(null);
  const move = (direction: Direction) => {
    setScrolled((current) =>
      current?.listKey === listKey && current.direction === direction
        ? current
        : { listKey, direction },
    );
    onScrolled?.();
  };
  return {
    direction: scrolled?.listKey === listKey ? scrolled.direction : null,
    handlers: {
      onWheel: (event: WheelEvent) => {
        if (event.deltaY !== 0) move(event.deltaY < 0 ? "older" : "newer");
      },
      onTouchStart: (event: TouchEvent) => {
        touchY.current = event.touches[0]?.clientY ?? null;
      },
      onTouchMove: (event: TouchEvent) => {
        const y = event.touches[0]?.clientY;
        if (y === undefined || y === touchY.current) return;
        const from = touchY.current;
        touchY.current = y;
        if (from !== null) move(y > from ? "older" : "newer");
      },
      // A drag of the scrollbar: its first move gives the direction.
      onPointerDown: (event: PointerEvent) => {
        if (event.target !== event.currentTarget) return;
        dragTop.current = event.currentTarget.scrollTop;
        onScrolled?.();
      },
      onKeyDown: (event: KeyboardEvent) => {
        const direction = KEYS[event.key];
        if (direction) move(direction);
      },
      onScroll: (event: UIEvent) => {
        const from = dragTop.current;
        const top = event.currentTarget.scrollTop;
        if (from === null || from === top) return;
        dragTop.current = null;
        move(top < from ? "older" : "newer");
      },
    },
  };
}
