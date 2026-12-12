import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Button, Tooltip, type ButtonProps } from "@fluentui/react-components";
import { useLang } from "../i18n";

/**
 * True when a wrapping flex row has pushed some of its items onto a second line. Items of
 * different heights (a thin divider next to buttons) sit at different offsets when centred,
 * so an item only counts as wrapped if it starts below the bottom of the first line.
 */
function isWrapped(el: HTMLElement): boolean {
  const items = Array.from(el.children).filter((c) => (c as HTMLElement).offsetParent !== null) as HTMLElement[];
  if (items.length < 2) return false;
  const firstLineBottom = Math.min(...items.map((c) => c.offsetTop + c.offsetHeight));
  return items.some((c) => c.offsetTop >= firstLineBottom);
}

/**
 * Picks how compact a toolbar must be to fit on one line: 0 = all labels, higher = more
 * buttons collapsed to icons, up to `maxLevel`. Instead of fixed pixel thresholds (which go
 * wrong whenever buttons are added or the panes are resized) it checks whether the row
 * actually wraps and steps up until it doesn't. It steps back down only once the toolbar is
 * wider than where that level last failed, so it never flips back and forth.
 * Returns a callback ref for the toolbar (a wrapping flex container) and the level.
 */
export function useFitLevel<T extends HTMLElement>(maxLevel: number): [(el: T | null) => void, number] {
  const [element, setElement] = useState<T | null>(null);
  const [level, setLevel] = useState(0);
  const lang = useLang();
  // failedAt[l] = toolbar width at which level l did not fit.
  const failedAt = useRef<number[]>([]);

  const evaluate = useCallback(
    (el: HTMLElement) => {
      const width = el.clientWidth;
      if (width <= 0) return;
      setLevel((current) => {
        if (isWrapped(el)) {
          if (current >= maxLevel) return current; // already as compact as it gets
          failedAt.current[current] = width;
          return current + 1;
        }
        if (current > 0 && width > (failedAt.current[current - 1] ?? 0) + 8) return current - 1;
        return current;
      });
    },
    [maxLevel]
  );

  // Reset thresholds when the UI language changes (shorter/longer button labels).
  useLayoutEffect(() => {
    failedAt.current = [];
    setLevel(0);
  }, [lang]);

  // Re-evaluate only when the element, language, or compact level changes (not on every
  // keystroke in ComposePane/MailView).
  useLayoutEffect(() => {
    if (element) evaluate(element);
  }, [element, level, lang, evaluate]);

  useLayoutEffect(() => {
    if (!element) return;
    const resize = new ResizeObserver(() => evaluate(element));
    resize.observe(element);
    // Catch buttons being added/removed inside the toolbar without running on unrelated keystrokes.
    const mutation = new MutationObserver(() => evaluate(element));
    mutation.observe(element, { childList: true });
    return () => {
      resize.disconnect();
      mutation.disconnect();
    };
  }, [element, evaluate]);

  return [setElement, level];
}

/**
 * Width of an element, kept up to date with a ResizeObserver. Toolbars use it to switch
 * buttons to icon-only before they would be pushed out of a narrow pane.
 * Returns a callback ref (works for elements that mount later, e.g. conditional toolbars).
 */
export function useElementWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => setWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width];
}

interface ToolbarButtonProps {
  label: string;
  /** Icon only, with the label as tooltip and accessible name. */
  compact: boolean;
  icon: ButtonProps["icon"];
  appearance?: ButtonProps["appearance"];
  size?: ButtonProps["size"];
  disabled?: boolean;
  onClick?: () => void;
}

/** A toolbar button that shows its label when there is room and collapses to its icon when not. */
export function ToolbarButton({ label, compact, icon, appearance, size, disabled, onClick }: ToolbarButtonProps) {
  const [tipVisible, setTipVisible] = useState(false);
  return (
    <Tooltip
      content={label}
      relationship="label"
      visible={compact && tipVisible}
      onVisibleChange={(_, data) => setTipVisible(data.visible)}
    >
      <Button
        icon={icon}
        appearance={appearance}
        size={size}
        disabled={disabled}
        onClick={onClick}
        aria-label={compact ? label : undefined}
      >
        {compact ? undefined : label}
      </Button>
    </Tooltip>
  );
}
