// The count (release 3.2.2's means, section 2.2): a connection's ratio of characters to tokens is
// taken from its provider's reports of its last calls, as many as `tokens.ratioCalls` says, each
// user's and each connection's apart; one that has reported nothing has none, and the setting stands.
import { expect, test } from "bun:test";
import { Ratios, ratioOn } from "../../src/model/ratio";

test("a connection's ratio is taken from its last calls alone, as many as the setting keeps, and from no other user's or connection's", () => {
  const ratios = new Ratios();
  ratios.heard("fixture-user", "fixture-line", 1_000, 1_000, 2);
  ratios.heard("fixture-user", "fixture-line", 4_000, 1_000, 2);
  ratios.heard("fixture-user", "fixture-line", 2_000, 1_000, 2);
  // The first call has fallen out: (4,000 + 2,000) characters over 2,000 tokens.
  expect(ratios.of("fixture-user", "fixture-line")).toBe(3);
  expect(ratios.of("fixture-other-user", "fixture-line")).toBeUndefined();
  expect(ratios.of("fixture-user", "fixture-other-line")).toBeUndefined();

  const own = ratios.forUser("fixture-user", () => 2);
  expect(ratioOn({ charsPerToken: 3.2, ratios: own }, "fixture-line")).toBe(3);
  expect(ratioOn({ charsPerToken: 3.2, ratios: own }, "fixture-other-line")).toBe(3.2);
});
