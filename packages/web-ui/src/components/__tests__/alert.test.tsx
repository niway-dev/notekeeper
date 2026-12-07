import { render } from "@testing-library/react";
import { forwardRef } from "react";
import { describe, expect, it } from "vitest";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";

const rootClass = (node: React.ReactElement) => {
  const { container, unmount } = render(node);
  const className = (container.firstElementChild as HTMLElement).getAttribute("class") ?? "";
  unmount();
  return className;
};

const CheckIcon = () => <svg data-testid="icon" />;
// Shaped like a lucide icon: a forwardRef object with no `...Icon` name.
const CircleAlert = forwardRef<SVGSVGElement>((_props, ref) => <svg ref={ref} />);

describe("Alert icon layout", () => {
  const plainClass = rootClass(<Alert>Plain text</Alert>);

  it("does not switch to the icon layout for title and description children", () => {
    const withTextParts = rootClass(
      <Alert>
        <AlertTitle>Heads up</AlertTitle>
        <AlertDescription>Details</AlertDescription>
      </Alert>,
    );
    expect(withTextParts).toBe(plainClass);
  });

  it("switches to the icon layout for a direct svg child", () => {
    const withSvg = rootClass(
      <Alert>
        <svg />
        <AlertTitle>Heads up</AlertTitle>
      </Alert>,
    );
    expect(withSvg).not.toBe(plainClass);
  });

  it("switches to the icon layout for a component named like an icon", () => {
    const withIcon = rootClass(
      <Alert>
        <CheckIcon />
        <AlertTitle>Heads up</AlertTitle>
      </Alert>,
    );
    expect(withIcon).not.toBe(plainClass);
  });

  it("switches to the icon layout for a forwardRef icon such as lucide's", () => {
    const withLucideLike = rootClass(
      <Alert>
        <CircleAlert />
        <AlertTitle>Heads up</AlertTitle>
      </Alert>,
    );
    expect(withLucideLike).not.toBe(plainClass);
  });
});
