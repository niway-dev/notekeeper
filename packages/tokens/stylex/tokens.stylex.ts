/*
 * Semantic design tokens for StyleX, generated from the approved design's
 * template-tokens.css. Literal values, light by default; `darkTheme` overrides
 * the color and shadow roles. Apply it with `stylex.props(darkTheme)` on the
 * surface root to switch.
 *
 * Change these values, not component styles, to rebrand a project.
 */

import * as stylex from "@stylexjs/stylex";

export const tokens = stylex.defineVars({
  // Color roles
  background: "#FFFFFF",
  surface: "#FFFFFF",
  surfaceMuted: "#F5F5F7",
  surfaceHover: "#F2F2F2",
  text: "#111111",
  textMuted: "#6E6E73",
  textDisabled: "#AEAEB2",
  textOnPrimary: "#FFFFFF",
  border: "#E5E5E5",
  borderStrong: "#D2D2D7",
  primary: "#6C2BFF",
  primaryHover: "#5A1FE0",
  primarySubtle: "#F4EFFF",
  danger: "#C62A2F",
  dangerFill: "#C62A2F",
  dangerHover: "#A81F24",
  dangerSubtle: "#FFEFEF",
  success: "#087A56",
  successSubtle: "#E7FAF3",
  warning: "#8A5A00",
  warningSubtle: "#FFF6E5",
  focus: "rgba(108, 43, 255, 0.20)",
  link: "#6C2BFF",

  // Elevation
  shadowCard: "0 1px 2px rgba(17,17,17,.04)",
  shadowPopover: "0 4px 16px rgba(17,17,17,.07)",
  shadowToast: "0 12px 32px rgba(17,17,17,.10), 0 2px 6px rgba(17,17,17,.04)",
  shadowDialog: "0 24px 64px rgba(17,17,17,.14), 0 2px 8px rgba(17,17,17,.06)",

  // Space scale (4px base)
  space1: "4px",
  space2: "8px",
  space3: "12px",
  space4: "16px",
  space5: "20px",
  space6: "24px",
  space7: "32px",
  space8: "40px",
  space9: "48px",
  space10: "64px",

  // Radius scale
  radiusControl: "8px",
  radiusCard: "12px",
  radiusOverlay: "16px",
  radiusPill: "999px",

  // Font families
  fontSans:
    '"Geist", "SF Pro Text", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
  fontMono: '"Geist Mono", "SF Mono", ui-monospace, Menlo, monospace',

  // Type scale: size and line-height
  fontSizeDisplay: "34px",
  lineHeightDisplay: "1.10",
  fontSizeTitle1: "26px",
  lineHeightTitle1: "1.18",
  fontSizeTitle2: "20px",
  lineHeightTitle2: "1.25",
  fontSizeTitle3: "17px",
  lineHeightTitle3: "1.35",
  fontSizeBody: "15px",
  lineHeightBody: "1.55",
  fontSizeBodySm: "14px",
  lineHeightBodySm: "1.50",
  fontSizeCaption: "13px",
  lineHeightCaption: "1.45",
  fontSizeMicro: "11px",
  lineHeightMicro: "1.30",

  // Font weights
  fontWeightRegular: "400",
  fontWeightMedium: "500",
  fontWeightSemibold: "600",
});

export const darkTheme = stylex.createTheme(tokens, {
  background: "#0B0B0D",
  surface: "#151518",
  surfaceMuted: "#1C1C21",
  surfaceHover: "#232329",
  text: "#F4F4F6",
  textMuted: "#A1A1AA",
  textDisabled: "#5A5A62",
  textOnPrimary: "#FFFFFF",
  border: "#2A2A30",
  borderStrong: "#3A3A42",
  primary: "#6C2BFF",
  primaryHover: "#8A5CFF",
  primarySubtle: "#1F1640",
  danger: "#FF8A8D",
  dangerFill: "#B42327",
  dangerHover: "#C62A2F",
  dangerSubtle: "#3A1517",
  success: "#34D399",
  successSubtle: "#0F2E24",
  warning: "#FCD34D",
  warningSubtle: "#332508",
  focus: "rgba(169, 139, 255, 0.35)",
  link: "#A98BFF",
  shadowCard: "none",
  shadowPopover: "0 8px 24px rgba(0, 0, 0, 0.5)",
  shadowToast: "0 12px 32px rgba(0, 0, 0, 0.55)",
  shadowDialog: "0 24px 64px rgba(0, 0, 0, 0.6)",
});
