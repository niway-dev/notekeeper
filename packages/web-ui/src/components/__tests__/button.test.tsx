import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "../ui/button";

describe("Button", () => {
  it("renders its children as an accessible button", () => {
    render(<Button>Save</Button>);
    // getByRole with the accessible name reflects what a user actually sees.
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("reflects the disabled state", () => {
    render(<Button disabled>Nope</Button>);
    expect(screen.getByRole("button", { name: "Nope" })).toBeDisabled();
  });

  it("styles itself with StyleX classes", () => {
    const { container } = render(<Button>Save</Button>);
    const className = within(container).getByRole("button").getAttribute("class") ?? "";
    expect(className).not.toBe("");
  });

  it("gives each variant its own class set", () => {
    const defaultView = render(<Button variant="default">A</Button>);
    const defaultClass =
      within(defaultView.container).getByRole("button").getAttribute("class") ?? "";
    const destructiveView = render(<Button variant="destructive">B</Button>);
    const destructiveClass =
      within(destructiveView.container).getByRole("button").getAttribute("class") ?? "";
    expect(destructiveClass).not.toBe(defaultClass);
  });

  it("gives each size its own class set", () => {
    const smallView = render(<Button size="sm">A</Button>);
    const smallClass = within(smallView.container).getByRole("button").getAttribute("class") ?? "";
    const largeView = render(<Button size="lg">B</Button>);
    const largeClass = within(largeView.container).getByRole("button").getAttribute("class") ?? "";
    expect(largeClass).not.toBe(smallClass);
  });

  it("keeps a consumer className alongside its own styles", () => {
    render(<Button className="w-full">Wide</Button>);
    const button = screen.getByRole("button", { name: "Wide" });
    expect(button).toHaveClass("w-full");
    expect(button.getAttribute("class")).not.toBe("w-full");
  });
});
