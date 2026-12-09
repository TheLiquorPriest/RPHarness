export const FILES_WORDS = {
  "files.watch": { name: "Watch the guidance files", about: "Whether RPH watches the files guidance is loaded from, so that a change is noticed as it is made. Off, they are read again before each of an agent's requests." },
  "files.watchIdleSeconds": { name: "A chat's watch kept after its last run", about: "Seconds a chat's watch on its files is kept after its last run ends, so that its next run sets none again. None keeps it while RPH runs." },
  "files.watchPolling": { name: "Watch where the disk can only be looked at", about: "Whether a watch is kept where it can only look at the files again and again, as on a network disk or on Windows, which costs a look at every file it covers each time. Off, such files are read again before each of an agent's requests." },
};
