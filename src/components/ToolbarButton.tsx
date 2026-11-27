import { useLayoutEffect, useState } from "react";
import { Button, Tooltip, type ButtonProps } from "@fluentui/react-components";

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
  const button = (
    <Button icon={icon} appearance={appearance} size={size} disabled={disabled} onClick={onClick}>
      {compact ? undefined : label}
    </Button>
  );
  return compact ? (
    <Tooltip content={label} relationship="label">
      {button}
    </Tooltip>
  ) : (
    button
  );
}
