import { forwardRef } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { Group, Kbd, Tooltip } from "@mantine/core";
import type { FloatingPosition } from "@mantine/core";

export interface HintTooltipProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  label: string;
  shortcut?: string;
  side?: FloatingPosition;
  disabled?: boolean;
  children: ReactNode;
}

export const HintTooltip = forwardRef<HTMLSpanElement, HintTooltipProps>(function HintTooltip(
  { label, shortcut, side = "bottom", disabled, children, className, ...rest },
  ref,
) {
  return (
    <Tooltip
      position={side}
      disabled={disabled}
      label={
        <Group gap={6} wrap="nowrap">
          <span>{label}</span>
          {shortcut && <Kbd>{shortcut}</Kbd>}
        </Group>
      }
    >
      <span
        ref={ref}
        className={className ? `tooltip-trigger-wrap ${className}` : "tooltip-trigger-wrap"}
        {...rest}
      >
        {children}
      </span>
    </Tooltip>
  );
});
