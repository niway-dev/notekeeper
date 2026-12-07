import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * `css/theme.css` maps the Niway StyleX tokens onto the shadcn CSS variables
 * that the shadcn-cssinjs components read. Every variable the registry
 * components reference must be defined for both `:root` (light) and `.dark`.
 */
const css = readFileSync(new URL("../css/theme.css", import.meta.url), "utf8");

const REQUIRED = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--border",
  "--input",
  "--ring",
  "--radius",
  "--sidebar",
  "--sidebar-foreground",
  "--sidebar-primary",
  "--sidebar-primary-foreground",
  "--sidebar-accent",
  "--sidebar-accent-foreground",
  "--sidebar-border",
  "--sidebar-ring",
];

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) return "";
  return css.slice(start, css.indexOf("}", start));
}

function valueOf(scope: string, name: string): string | undefined {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(scope);
  return match?.[1]?.trim().toLowerCase();
}

describe("theme.css", () => {
  const light = block(":root");
  const dark = block(".dark");

  it.each(REQUIRED)("defines %s in :root and .dark", (name) => {
    expect(valueOf(light, name), `${name} in :root`).toBeDefined();
    expect(valueOf(dark, name), `${name} in .dark`).toBeDefined();
  });

  it("takes light and dark values from the Niway tokens", () => {
    expect(valueOf(light, "--background")).toBe("#ffffff");
    expect(valueOf(light, "--foreground")).toBe("#111111");
    expect(valueOf(light, "--destructive")).toBe("#c62a2f");
    expect(valueOf(light, "--radius")).toBe("8px");
    expect(valueOf(dark, "--background")).toBe("#0b0b0d");
    expect(valueOf(dark, "--foreground")).toBe("#f4f4f6");
  });

  it("uses the text-safe danger color for dark --destructive", () => {
    // web-ui reads --destructive as text color (alerts, field errors), so dark
    // mode needs the readable `danger` token, not the darker `dangerFill` fill.
    expect(valueOf(dark, "--destructive")).toBe("#ff8a8d");
  });
});
