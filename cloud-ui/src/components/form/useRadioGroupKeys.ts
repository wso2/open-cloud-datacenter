import { type KeyboardEvent, useRef } from 'react';

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

/**
 * Radio-button keyboard behaviour for clickable cards or rows inside a
 * role="radiogroup": the group is one Tab stop (the selected option, or the
 * first when none is), and the arrow keys, Home and End move the selection,
 * as with native radio buttons. Spread the returned props on each option:
 *
 *   const radio = useRadioGroupKeys(SIZES.map((s) => s.id), size, setSize);
 *   SIZES.map((s, i) => <CardActionArea {...radio(i)} onClick={() => setSize(s.id)}>…)
 */
export function useRadioGroupKeys<T>(
  options: readonly T[],
  selected: T | null | undefined,
  onSelect: (value: T) => void,
  isEqual: (a: T, b: T) => boolean = Object.is,
) {
  const refs = useRef<(HTMLElement | null)[]>([]);
  const selectedIndex = selected == null ? -1 : options.findIndex((o) => isEqual(o, selected));
  const tabStop = selectedIndex === -1 ? 0 : selectedIndex;

  return (index: number) => ({
    role: 'radio' as const,
    'aria-checked': index === selectedIndex,
    tabIndex: index === tabStop ? 0 : -1,
    ref: (el: HTMLElement | null) => {
      refs.current[index] = el;
    },
    onKeyDown: (e: KeyboardEvent) => {
      let to: number;
      if (e.key in STEP) to = (index + STEP[e.key] + options.length) % options.length;
      else if (e.key === 'Home') to = 0;
      else if (e.key === 'End') to = options.length - 1;
      else return;
      e.preventDefault();
      onSelect(options[to]);
      refs.current[to]?.focus();
    },
  });
}
