// Importing this registers an afterEach that stops the page's global stream.
// A mounted ChatDashboard opens it, and its reconnect timer would otherwise fire
// after jsdom is torn down ("ReferenceError: location is not defined" at
// connectGlobalStream), which fails a whole vitest run that has every test green.
// ensureGlobalStream clears the stopped flag, so a later test in the file can open it again.
import { afterEach } from "vitest";

afterEach(async () => {
  const { teardownGlobalStream } = await import("../../src/shared/global-stream.ts");
  teardownGlobalStream();
});
