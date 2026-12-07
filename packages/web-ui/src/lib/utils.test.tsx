import { describe, expect, it } from "vitest";
import { cn } from "./utils";

describe("cn", () => {
  it("joins the truthy class names with a space", () => {
    expect(cn("markdown-content", "extra")).toBe("markdown-content extra");
  });

  it("skips false, null and undefined inputs", () => {
    expect(cn("base", false, null, undefined, "last")).toBe("base last");
  });
});
