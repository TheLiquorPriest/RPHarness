export const CODEMODE_WORDS = {
  "codemode.modelCallsAtOnce": { name: "Model calls a script makes at once", about: "Drawings and classifier questions one script may have under way at the same time; more wait their turn. Each connection's own bound on calls at once holds as well." },
  "codemode.scriptSeconds": { name: "Longest a script runs", about: "Seconds one script may run, its tool calls and its waits on you included, where its own first line sets no time. None: no bound; stopping the turn or the job ends a script at once." },
  "codemode.heapBytes": { name: "Memory a script may use", about: "Bytes of memory one script may use; a script that asks for more fails. None: no bound, and a script that keeps taking memory can bring the whole application down.", below: "With so little, most scripts that handle a tool's answer fail." },
  "codemode.outputChars": { name: "Most a script prints", about: "Characters one script may print, pictures counted as their base64 text; a script that prints more fails." },
  "codemode.outputItems": { name: "Most prints of a script", about: "Calls of text(), image() and console one script may make; a script that makes more fails." },
  "codemode.outputTokens": { name: "Output of a script its agent reads", about: "Tokens of a script's output that come back to its agent, where the script's own first line sets none; a longer output keeps its start and its end, and its middle is left out. None: the whole output comes back, and a long one is kept and laid as any long answer of a tool is." },
  "codemode.listedTokens": { name: "Declarations an agent is told for its scripts", about: "Tokens of declarations, of the tools that give a script data, told to an agent that holds code mode; past it the rest are named in one line with how each is read. None: every one is told." },
  "codemode.storeValueChars": { name: "Largest value a script keeps", about: "Characters of JSON one value kept with store() may be; a script that keeps a larger one fails." },
  "codemode.storeChars": { name: "All that scripts keep", about: "Characters of JSON, keys included, that the scripts of one conversation may keep with store(); a store past it fails." },
};
