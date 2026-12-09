export const CODEMODE_WORDS = {
  "codemode.modelCallsAtOnce": { name: "Model calls at once in a script", about: "Pictures and classifier questions one script may have in flight at the same time; more wait for a place. Each connection's own calls at once hold too." },
  "codemode.scriptSeconds": { name: "Time a script may take", about: "Seconds one script may run, its tool calls and its waits included, where its own first line sets none. None: no deadline; stopping the turn or the job ends it." },
  "codemode.heapBytes": { name: "Memory of a script", about: "Bytes of memory one script may use; past them its allocation fails inside the script. None: no bound, and a script that keeps allocating can take the whole application down with it.", below: "So little memory fails most scripts that handle a tool's answer." },
  "codemode.outputChars": { name: "Output of a script", about: "Characters, of text and of pictures as base64, one script may print; past them the script fails." },
  "codemode.outputItems": { name: "Prints of a script", about: "Calls of text(), image() and console one script may make; past them the script fails." },
  "codemode.outputTokens": { name: "Output budget of a script", about: "Tokens of a script's output laid in its answer, where its own first line sets none; past them its start and end are laid and the middle left out. None: the whole output is its answer, which the door holds as it holds every answer." },
  "codemode.listedTokens": { name: "Declarations listed for scripts", about: "Tokens of the declarations of the tools a script can call that give data, laid where the agent is told of code mode; past them the rest are named in one line with how each is read. None: every one is listed." },
  "codemode.storeValueChars": { name: "One value a script keeps", about: "Characters of JSON of one value a script keeps with store(); a larger one fails in the script." },
  "codemode.storeChars": { name: "All a script keeps", about: "Characters of JSON of every value scripts of one session keep with store(), keys included; past them a store fails in the script." },
};
