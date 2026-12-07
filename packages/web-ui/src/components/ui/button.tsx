"use client";

import type { Button as ButtonPrimitive } from "@base-ui/react/button";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { create, props as stylexProps } from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import type * as React from "react";

import { colors, radius } from "@/lib/tokens.stylex";
import { customClassName } from "@/lib/utils.stylex";

// Icon sizing is not set here: StyleX has no descendant selectors, so size the icon at
// the call site (for example with className="size-4").
const styles = create({
  base: {
    alignItems: "center",
    backgroundClip: "padding-box",
    borderRadius: radius.md,
    borderStyle: "none",
    borderWidth: 0,
    boxShadow: {
      ":focus-visible": `0 0 0 3px color-mix(in oklab, ${colors.ring} 50%, transparent)`,
      default: null,
    },
    cursor: {
      ":disabled": "not-allowed",
      default: "pointer",
    },
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "0.875rem",
    fontWeight: 500,
    justifyContent: "center",
    opacity: {
      ":disabled": 0.5,
      default: 1,
    },
    outline: "none",
    pointerEvents: {
      ":disabled": "none",
      default: null,
    },
    transform: {
      ":active": "translateY(1px)",
      default: null,
    },
    transitionDuration: "150ms",
    transitionProperty: "all",
    transitionTimingFunction: "cubic-bezier(0.4, 0, 0.2, 1)",
    userSelect: "none",
    whiteSpace: "nowrap",
  },
  default: {
    backgroundColor: {
      ":hover": `color-mix(in oklab, ${colors.primary} 80%, transparent)`,
      default: colors.primary,
    },
    color: colors.primaryForeground,
  },
  destructive: {
    backgroundColor: {
      ":hover": `color-mix(in oklab, ${colors.destructive} 20%, transparent)`,
      ":is(.dark, .dark *)": `color-mix(in oklab, ${colors.destructive} 20%, transparent)`,
      ":is(.dark, .dark *):hover": `color-mix(in oklab, ${colors.destructive} 30%, transparent)`,
      default: `color-mix(in oklab, ${colors.destructive} 10%, transparent)`,
    },
    boxShadow: {
      ":focus-visible": `0 0 0 3px color-mix(in oklab, ${colors.destructive} 20%, transparent)`,
      ":is(.dark, .dark *):focus-visible": `0 0 0 3px color-mix(in oklab, ${colors.destructive} 40%, transparent)`,
      default: null,
    },
    color: colors.destructive,
  },
  ghost: {
    backgroundColor: {
      ":hover": colors.muted,
      ":is(.dark, .dark *):hover": `color-mix(in oklab, ${colors.muted} 50%, transparent)`,
      default: "transparent",
    },
    color: {
      ":hover": colors.foreground,
      default: "inherit",
    },
  },
  link: {
    backgroundColor: "transparent",
    color: colors.primary,
    textDecorationLine: {
      ":hover": "underline",
      default: "none",
    },
    textUnderlineOffset: "4px",
  },
  outline: {
    backgroundColor: {
      ":hover": colors.muted,
      ":is(.dark, .dark *)": `color-mix(in oklab, ${colors.input} 30%, transparent)`,
      ":is(.dark, .dark *):hover": `color-mix(in oklab, ${colors.input} 50%, transparent)`,
      default: colors.background,
    },
    borderColor: {
      ":is(.dark, .dark *)": colors.input,
      default: colors.border,
    },
    borderStyle: "solid",
    borderWidth: "1px",
    color: {
      ":hover": colors.foreground,
      default: "inherit",
    },
  },
  secondary: {
    backgroundColor: {
      ":hover": `color-mix(in oklch, ${colors.secondary}, ${colors.foreground} 5%)`,
      default: colors.secondary,
    },
    color: colors.secondaryForeground,
  },
  sizeDefault: {
    gap: "0.375rem",
    height: "2rem",
    paddingInline: "0.625rem",
  },
  sizeIcon: {
    height: "2rem",
    paddingBlock: 0,
    paddingInline: 0,
    width: "2rem",
  },
  sizeIconLg: {
    height: "2.25rem",
    paddingBlock: 0,
    paddingInline: 0,
    width: "2.25rem",
  },
  sizeIconSm: {
    borderRadius: `min(${radius.md}, 12px)`,
    height: "1.75rem",
    paddingBlock: 0,
    paddingInline: 0,
    width: "1.75rem",
  },
  sizeIconXs: {
    borderRadius: `min(${radius.md}, 10px)`,
    height: "1.5rem",
    paddingBlock: 0,
    paddingInline: 0,
    width: "1.5rem",
  },
  sizeLg: {
    gap: "0.375rem",
    height: "2.25rem",
    paddingInline: "0.625rem",
  },
  sizeSm: {
    borderRadius: `min(${radius.md}, 12px)`,
    fontSize: "0.8rem",
    gap: "0.25rem",
    height: "1.75rem",
    paddingInline: "0.625rem",
  },
  sizeXs: {
    borderRadius: `min(${radius.md}, 10px)`,
    fontSize: "0.75rem",
    gap: "0.25rem",
    height: "1.5rem",
    paddingInline: "0.5rem",
  },
});

export type ButtonVariant = "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";

export type ButtonSize =
  | "default"
  | "xs"
  | "sm"
  | "lg"
  | "icon"
  | "icon-xs"
  | "icon-sm"
  | "icon-lg";

const variantStyles: Record<ButtonVariant, StyleXStyles> = {
  default: styles.default,
  destructive: styles.destructive,
  ghost: styles.ghost,
  link: styles.link,
  outline: styles.outline,
  secondary: styles.secondary,
};

const sizeStyles: Record<ButtonSize, StyleXStyles> = {
  default: styles.sizeDefault,
  icon: styles.sizeIcon,
  "icon-lg": styles.sizeIconLg,
  "icon-sm": styles.sizeIconSm,
  "icon-xs": styles.sizeIconXs,
  lg: styles.sizeLg,
  sm: styles.sizeSm,
  xs: styles.sizeXs,
};

export type ButtonProps = Omit<React.ComponentProps<"button">, "style"> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  style?: StyleXStyles;
  render?: ButtonPrimitive.Props["render"];
};

const Button = ({
  className,
  style,
  variant = "default",
  size = "default",
  render,
  ...restProps
}: ButtonProps) => {
  const styleProps = stylexProps(
    styles.base,
    variantStyles[variant],
    sizeStyles[size],
    customClassName(className),
    style,
  );

  return useRender({
    defaultTagName: "button",
    props: mergeProps(
      {
        className: styleProps.className,
        "data-size": size,
        "data-slot": "button",
        "data-variant": variant,
        style: styleProps.style,
      },
      restProps,
    ),
    render,
    state: {
      disabled: restProps.disabled ?? false,
      size,
      slot: "button" as const,
      variant,
    },
  });
};

export { Button, styles as buttonStyles };
