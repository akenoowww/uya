import { cloneElement, type ReactElement, type ReactNode } from "react";
import { Kbd, Tooltip, type FloatingPosition } from "@mantine/core";

interface HintProps {
  label: ReactNode;
  shortcut?: string;
  side?: FloatingPosition;
  children: ReactElement<{ className?: string }>;
  className?: string;
  "aria-expanded"?: boolean;
}

// Menu.Target and Popover.Target pass their ref and handlers through to the actual control.
export function HintTooltip({ label, shortcut, side = "bottom", children, className, ...targetProps }: HintProps) {
  const child = cloneElement(children, {
    ...targetProps,
    className: [children.props.className, className].filter(Boolean).join(" ") || undefined,
  });
  return (
    <Tooltip position={side} multiline disabled={targetProps["aria-expanded"] === true}
      events={{ hover: true, focus: true, touch: false }}
      label={<span className="uya-hint">{label}{shortcut && <Kbd>{shortcut}</Kbd>}</span>}>
      {child}
    </Tooltip>
  );
}
