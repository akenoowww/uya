import { Combobox, createTheme, defaultVariantColorsResolver, Select, TextInput } from "@mantine/core";
import type { CSSVariablesResolver, MantineColorsTuple, VariantColorsResolver } from "@mantine/core";

// The new-chat composer sits near the middle of the window. Limit floating content
// to the remaining space on its chosen side, including when the window is resized.
const fitToWindow = {
  flip: { padding: 10 },
  shift: { padding: 10 },
  size: { padding: 10 },
};

/**
 * Pure neutral charcoal ramp calibrated to Mantine's dark-mode semantic slots:
 * 0: primary text, 1: secondary text, 2: dimmed, 3: placeholder,
 * 4: default border, 5: hover surface, 6: elevated card/control,
 * 7: main canvas body, 8: sidebar recessed, 9: deepest code/terminal.
 */
const graphite: MantineColorsTuple = [
  "#f0f1f4",
  "#cacbd2",
  "#a6aabc",
  "#9398ad",
  "#353744",
  "#303244",
  "#21222c",
  "#15161c",
  "#1b1c24",
  "#101118",
];

/** Pure achromatic neutral ramp (zero purple/blue cast). */
const neutral: MantineColorsTuple = [
  "#f4f4f6",
  "#e4e5e9",
  "#cfd1d8",
  "#b0b2bc",
  "#8e909a",
  "#6d7079",
  "#50525c",
  "#383a42",
  "#27282e",
  "#18191d",
];

/** Indigo ramp for actions and active controls. */
const brand: MantineColorsTuple = [
  "#f0f2ff",
  "#e2e6ff",
  "#cbd0ff",
  "#b2bbff",
  "#98a3ff",
  "#8794ff",
  "#4856cb",
  "#3d48b7",
  "#303998",
  "#252d73",
];

/** High-contrast neutral CTA ramp (ink[5] off-white for dark mode, ink[6] charcoal for light mode). */
const ink: MantineColorsTuple = [
  "#ffffff",
  "#fafafa",
  "#f4f4f6",
  "#ededf0",
  "#e4e5ea",
  "#f5f5f7",
  "#181a1f",
  "#2c2f38",
  "#3e424e",
  "#121316",
];

const semanticSurfaceVars = {
  "--mantine-color-body": "var(--uya-bg-canvas)",
  "--mantine-color-text": "var(--uya-text-primary)",
  "--mantine-color-dimmed": "var(--uya-text-muted)",
  "--mantine-color-placeholder": "var(--uya-text-subtle)",
  "--mantine-color-anchor": "var(--uya-accent-text)",
  "--mantine-color-default": "var(--uya-bg-control)",
  "--mantine-color-default-hover": "var(--uya-bg-hover)",
  "--mantine-color-default-color": "var(--uya-text-primary)",
  "--mantine-color-default-border": "var(--uya-border-default)",
  "--mantine-color-disabled": "var(--uya-bg-elevated)",
  "--mantine-color-disabled-color": "var(--uya-text-subtle)",
  "--mantine-color-disabled-border": "var(--uya-border-subtle)",
  "--mantine-color-ink-filled": "var(--uya-action-bg)",
  "--mantine-color-ink-filled-hover": "var(--uya-action-bg-hover)",
  "--mantine-color-ink-contrast": "var(--uya-action-fg)",
};

export const uyaCssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {
    "--mantine-font-family": "var(--uya-font-sans)",
    "--mantine-font-family-monospace": "var(--uya-font-mono)",
    "--mantine-font-family-headings": "var(--uya-font-sans)",
    "--mantine-heading-font-weight": "600",
    "--mantine-line-height": "var(--uya-lh-body)",
  },
  light: semanticSurfaceVars,
  dark: semanticSurfaceVars,
});

const uyaVariantColorResolver: VariantColorsResolver = (input) => {
  const defaultResolved = defaultVariantColorsResolver(input);
  if (input.variant === "subtle" && (!input.color || input.color === "gray")) {
    return {
      ...defaultResolved,
      hover: "var(--uya-bg-hover)",
      hoverColor: "var(--uya-text-primary)",
    };
  }
  if (input.color === "ink") {
    if (input.variant === "outline" || input.variant === "transparent") {
      return {
        ...defaultResolved,
        color: "var(--uya-accent-text)",
        hoverColor: "var(--uya-text-primary)",
        border: input.variant === "outline" ? "1px solid var(--uya-accent-border)" : "1px solid transparent",
      };
    }
    if (input.variant === "filled") {
      return {
        ...defaultResolved,
        background: "var(--uya-action-bg)",
        hover: "var(--uya-action-bg-hover)",
        color: "var(--uya-action-fg)",
        border: "1px solid transparent",
      };
    }
    if (input.variant === "light") {
      return {
        ...defaultResolved,
        background: "var(--uya-bg-active)",
        hover: "var(--uya-bg-hover)",
        color: "var(--uya-text-primary)",
        border: "1px solid var(--uya-border-default)",
      };
    }
  }
  return defaultResolved;
};

export const uyaTheme = createTheme({
  primaryColor: "brand",
  primaryShade: { dark: 5, light: 6 },
  autoContrast: true,
  luminanceThreshold: 0.35,
  variantColorResolver: uyaVariantColorResolver,
  white: "#f4f4f6",
  black: "#121214",
  defaultRadius: "md",
  cursorType: "pointer",
  focusRing: "never",
  fontSmoothing: true,
  fontFamily: "var(--uya-font-sans)",
  fontFamilyMonospace: "var(--uya-font-mono)",
  headings: {
    fontFamily: "var(--uya-font-sans)",
    fontWeight: "600",
    textWrap: "balance",
  },
  fontSizes: {
    xs: "0.75rem",
    sm: "0.8125rem",
    md: "0.875rem",
    lg: "1rem",
    xl: "1.25rem",
  },
  lineHeights: {
    xs: "1.4",
    sm: "1.45",
    md: "1.55",
    lg: "1.5",
    xl: "1.35",
  },
  radius: {
    xs: "0.25rem",
    sm: "0.375rem",
    md: "0.5rem",
    lg: "0.75rem",
    xl: "1rem",
  },
  colors: {
    dark: graphite,
    gray: neutral,
    brand,
    ink,
  },
  components: {
    Button: {
      defaultProps: {
        size: "xs",
        radius: "md",
        variant: "outline",
      },
      styles: {
        root: {
          fontWeight: 500,
        },
      },
    },
    ActionIcon: {
      defaultProps: {
        size: "sm",
        radius: "md",
        variant: "subtle",
        color: "gray",
      },
    },
    Loader: {
      defaultProps: {
        color: "gray",
      },
    },
    Badge: {
      defaultProps: {
        radius: "sm",
      },
      styles: {
        root: {
          fontWeight: 500,
          textTransform: "none",
        },
      },
    },
    Code: {
      styles: {
        root: {
          backgroundColor: "var(--uya-bg-control)",
          color: "var(--uya-text-primary)",
          fontFamily: "var(--uya-font-mono)",
        },
      },
    },
    Paper: {
      defaultProps: {
        radius: "md",
      },
    },
    ScrollArea: {
      defaultProps: {
        scrollbarSize: 8,
      },
    },
    Checkbox: {
      defaultProps: {
        color: "ink",
        radius: "xs",
      },
      styles: {
        input: {
          borderColor: "var(--uya-border-strong)",
        },
        icon: {
          color: "var(--uya-action-fg)",
        },
      },
    },
    Switch: {
      defaultProps: {
        color: "ink",
      },
      styles: {
        track: {
          borderColor: "var(--uya-border-default)",
        },
      },
    },
    Menu: {
      defaultProps: {
        radius: "md",
        shadow: "lg",
        withinPortal: true,
        middlewares: fitToWindow,
        preventPositionChangeWhenVisible: false,
      },
      styles: {
        dropdown: {
          overflowY: "auto",
          overscrollBehavior: "contain",
          scrollbarWidth: "thin",
          backgroundColor: "var(--uya-bg-elevated)",
          borderColor: "var(--uya-border-default)",
          boxShadow: "var(--uya-shadow-popover)",
          padding: "4px",
        },
        label: {
          fontSize: "var(--uya-text-2xs)",
          fontWeight: 600,
          color: "var(--uya-text-subtle)",
        },
        item: {
          fontSize: "var(--uya-text-xs)",
          borderRadius: "var(--uya-radius-sm)",
        },
        divider: {
          borderColor: "var(--uya-border-subtle)",
        },
      },
    },
    SegmentedControl: {
      defaultProps: {
        size: "xs",
        radius: "md",
      },
      styles: {
        root: {
          backgroundColor: "transparent",
          border: "1px solid var(--uya-border-subtle)",
        },
        indicator: {
          backgroundColor: "transparent",
          boxShadow: "inset 0 -2px var(--uya-accent-text)",
          borderRadius: 0,
        },
      },
    },
    Tooltip: {
      defaultProps: {
        openDelay: 340,
        closeDelay: 80,
        middlewares: { flip: { padding: 8, fallbackAxisSideDirection: "start" } },
        withArrow: false,
        offset: 6,
      },
      styles: {
        tooltip: {
          backgroundColor: "var(--uya-bg-elevated)",
          border: "1px solid var(--uya-border-subtle)",
          color: "var(--uya-text-primary)",
          fontSize: "var(--uya-text-xs)",
          padding: "5px 9px",
          borderRadius: "7px",
          width: "max-content",
          maxWidth: "min(22rem, calc(100vw - 20px))",
          overflowWrap: "anywhere",
          boxShadow: "var(--uya-shadow-tooltip)",
        },
      },
    },
    Kbd: {
      defaultProps: {
        size: "xs",
      },
      styles: {
        root: {
          backgroundColor: "var(--uya-bg-control)",
          borderColor: "var(--uya-border-default)",
          color: "var(--uya-text-muted)",
          fontSize: "var(--uya-text-2xs)",
          padding: "1px 5px",
          lineHeight: 1.3,
        },
      },
    },
    Modal: {
      defaultProps: {
        centered: true,
        radius: "lg",
        overlayProps: {
          backgroundOpacity: 0.62,
          blur: 2,
        },
      },
      styles: {
        content: {
          backgroundColor: "var(--uya-bg-elevated)",
          border: "1px solid var(--uya-border-default)",
          boxShadow: "var(--uya-shadow-modal)",
        },
        header: {
          backgroundColor: "var(--uya-bg-elevated)",
          borderBottom: "1px solid var(--uya-border-subtle)",
          padding: "14px 18px",
        },
        title: {
          fontSize: "var(--uya-text-md)",
          fontWeight: 600,
          color: "var(--uya-text-primary)",
        },
      },
    },
    HoverCard: {
      defaultProps: { middlewares: fitToWindow, preventPositionChangeWhenVisible: false },
    },
    Popover: {
      defaultProps: {
        radius: "md",
        shadow: "lg",
      },
      styles: {
        dropdown: {
          backgroundColor: "var(--uya-bg-elevated)",
          border: "1px solid var(--uya-border-default)",
          boxShadow: "var(--uya-shadow-popover)",
        },
      },
    },
    Combobox: Combobox.extend({
      defaultProps: { radius: "md", shadow: "sm" },
      classNames: { option: "uya-choice-option" },
    }),
    Select: Select.extend({
      classNames: { option: "uya-choice-option" },
      defaultProps: {
        size: "sm",
        radius: "md",
        allowDeselect: false,
        checkIconPosition: "right",
      },
    }),
    TextInput: TextInput.extend({
      defaultProps: {
        size: "xs",
        radius: "md",
      },
    }),
    Tabs: {
      defaultProps: {
        color: "brand",
      },
    },
  },
});
