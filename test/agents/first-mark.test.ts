// The marks of a `given:` item for hosts: `rp-harness/helpers` gives `firstOff` and `FIRST_MARK`, and
// `marksOff` and `AT_HAND_MARK`, and they strip an item's `first:` and `at-hand:` marks as the
// harness's own code does. Every name is invented.
import { expect, test } from "bun:test";
import * as inner from "../../src/agents/attachments";
import * as helpers from "../../src/helpers";

test("the helpers' firstOff and FIRST_MARK are the harness's own: an item's name without its first-only mark, any other name as it is", () => {
  expect(helpers.FIRST_MARK).toBe(inner.FIRST_MARK);
  for (const ref of ["first:lore:tide-table", "first:file:notes/ledge.md", "lore:tide-table", "briefing", "first:", "firstly:lore:x"]) expect(helpers.firstOff(ref)).toBe(inner.firstOff(ref));
  expect(helpers.firstOff(`${helpers.FIRST_MARK}window:harbour`)).toBe("window:harbour");
  expect(helpers.firstOff("window:harbour")).toBe("window:harbour");
});

test("the helpers' marksOff and AT_HAND_MARK are the harness's own: an item's name with neither its first-only nor its at-hand mark, any other name as it is", () => {
  expect(helpers.AT_HAND_MARK).toBe(inner.AT_HAND_MARK);
  for (const ref of ["at-hand:prompt:kind(style)", "first:at-hand:file:notes/ledge.md", "first:lore:tide-table", "at-hand:", "at-handy:lore:x", "lore:tide-table"]) expect(helpers.marksOff(ref)).toBe(inner.marksOff(ref));
  expect(helpers.marksOff(`${helpers.FIRST_MARK}${helpers.AT_HAND_MARK}window:harbour`)).toBe("window:harbour");
  expect(helpers.marksOff(`${helpers.AT_HAND_MARK}window:harbour`)).toBe("window:harbour");
  expect(helpers.marksOff("at-handy:lore:x")).toBe("at-handy:lore:x");
});
