// Focused test for card c6b99f1e-f72b-47a1-9cf7-faa850ca84d7 (WP-11):
// the fold removed the store-level per-owner default of 3, so an unset
// board orchestration falls back to the documented default of 1, while an
// explicit maxActivePerOwner is preserved.
import { describe, expect, it } from "vitest";
import { workboardBoardOwnerSlotLimit } from "./store-constants.js";

describe("workboardBoardOwnerSlotLimit", () => {
  it("falls back to the documented default of 1 when orchestration is unset or empty", () => {
    expect(workboardBoardOwnerSlotLimit(undefined)).toBe(1);
    expect(workboardBoardOwnerSlotLimit({})).toBe(1);
    expect(workboardBoardOwnerSlotLimit({ orchestration: undefined })).toBe(1);
    expect(workboardBoardOwnerSlotLimit({ orchestration: {} })).toBe(1);
  });

  it("keeps an explicit maxActivePerOwner, including 3", () => {
    expect(workboardBoardOwnerSlotLimit({ orchestration: { maxActivePerOwner: 1 } })).toBe(1);
    expect(workboardBoardOwnerSlotLimit({ orchestration: { maxActivePerOwner: 3 } })).toBe(3);
    expect(workboardBoardOwnerSlotLimit({ orchestration: { maxActivePerOwner: 7 } })).toBe(7);
  });
});
