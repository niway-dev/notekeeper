// Adds the jest-dom matchers to vitest's expect and keeps them in the tsconfig program, and
// unmounts rendered trees after each test (vitest runs without globals, so RTL cannot hook in).
import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(cleanup);
