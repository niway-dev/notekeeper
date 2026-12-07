import { describe, expect, it } from "vitest";
import { darkTheme, tokens } from "../stylex/tokens.stylex";

const COLOR_ROLES = [
  "background",
  "surface",
  "surfaceMuted",
  "surfaceHover",
  "text",
  "textMuted",
  "textDisabled",
  "textOnPrimary",
  "border",
  "borderStrong",
  "primary",
  "primaryHover",
  "primarySubtle",
  "danger",
  "dangerFill",
  "dangerHover",
  "dangerSubtle",
  "success",
  "successSubtle",
  "warning",
  "warningSubtle",
  "focus",
  "link",
] as const;

const SCALE_KEYS = [
  "space1",
  "space2",
  "space3",
  "space4",
  "space5",
  "space6",
  "space7",
  "space8",
  "space9",
  "space10",
  "radiusControl",
  "radiusCard",
  "radiusOverlay",
  "radiusPill",
  "fontSans",
  "fontMono",
  "fontSizeDisplay",
  "lineHeightDisplay",
  "fontSizeTitle1",
  "lineHeightTitle1",
  "fontSizeTitle2",
  "lineHeightTitle2",
  "fontSizeTitle3",
  "lineHeightTitle3",
  "fontSizeBody",
  "lineHeightBody",
  "fontSizeBodySm",
  "lineHeightBodySm",
  "fontSizeCaption",
  "lineHeightCaption",
  "fontSizeMicro",
  "lineHeightMicro",
  "fontWeightRegular",
  "fontWeightMedium",
  "fontWeightSemibold",
  "shadowCard",
  "shadowPopover",
  "shadowToast",
  "shadowDialog",
] as const;

describe("StyleX semantic tokens", () => {
  it("defines every semantic color role from the design", () => {
    for (const role of COLOR_ROLES) {
      expect(tokens).toHaveProperty(role);
    }
  });

  it("exposes the space, radius, font, type, weight and shadow tokens from the design", () => {
    for (const key of SCALE_KEYS) {
      expect(tokens).toHaveProperty(key);
    }
  });

  it("exports a dark theme created from the token set", () => {
    expect(darkTheme).toBeDefined();
  });
});
