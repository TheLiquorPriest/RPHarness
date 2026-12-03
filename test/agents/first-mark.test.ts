// The mark of a first-only item for hosts: `rp-harness/helpers` gives `firstOff` and `FIRST_MARK`,
// and they strip a `given:` item's `first:` mark as the harness's own code does. Every name is invented.
import { expect, test } from "bun:test";
import * as inner from "../../src/agents/attachments";
import * as helpers from "../../src/helpers";

test("the helpers' firstOff and FIRST_MARK are the harness's own: an item's name without its first-only mark, any other name as it is", () => {
  expect(helpers.FIRST_MARK).toBe(inner.FIRST_MARK);
  for (const ref of ["first:lore:tide-table", "first:file:notes/ledge.md", "lore:tide-table", "briefing", "first:", "firstly:lore:x"]) expect(helpers.firstOff(ref)).toBe(inner.firstOff(ref));
  expect(helpers.firstOff(`${helpers.FIRST_MARK}window:harbour`)).toBe("window:harbour");
  expect(helpers.firstOff("window:harbour")).toBe("window:harbour");
});
