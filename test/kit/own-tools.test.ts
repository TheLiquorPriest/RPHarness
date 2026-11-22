// The kit's list of RPH's own tools is the tools RPH registers: a host's tests read the list to tell
// RPH's tools from their own, and a host tool that takes one of these names is left out.

import { expect, test } from "bun:test";
import { BASE_TOOL_NAMES } from "../../src/testing/kit/index";
import { request, stage } from "../harness/support";

test("the kit names every tool RPH registers as its own, and no other", async () => {
  const s = await stage({ files: {}, answers: [] });
  try {
    const own = (await s.harness.definitions.tools(request("t1").scope)).filter((tool) => tool.from === "rph").map((tool) => tool.name);
    expect([...BASE_TOOL_NAMES].sort()).toEqual([...own].sort());
  } finally {
    await s.close();
  }
});
