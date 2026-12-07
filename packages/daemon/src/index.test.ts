import { describe, expect, it } from "vitest";
import { DAEMON_NAME, DAEMON_VERSION } from "./index";

describe("@notekeeper/daemon", () => {
  it("exports daemon metadata constants", () => {
    expect(DAEMON_NAME).toBe("@notekeeper/daemon");
    expect(DAEMON_VERSION).toBe("0.0.1");
  });
});
