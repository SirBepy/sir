import { describe, it, expect } from "vitest";
import { BACKGROUND_READS } from "../src/shared/connection-state.ts";

// The header's 60 s poll re-reads the Google accounts' figures with get_provider_usage; a slow
// answer must never raise the "Waiting for your PC" strip on the phone.
describe("polled-only reads", () => {
  it("lists get_provider_usage so a slow usage poll draws no strip", () => {
    expect(BACKGROUND_READS.has("get_provider_usage")).toBe(true);
  });
});
