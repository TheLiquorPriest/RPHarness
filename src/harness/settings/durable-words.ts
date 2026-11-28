export const DURABLE_WORDS = {
  "durable.idleSeconds": { name: "A session's database kept open", about: "Seconds a session's database stays open after its last work ends, so its next turn opens nothing again. A session that is closed and has nothing at work is let go at once. None keeps every database open while RPH runs." },
  "durable.restartLimit": { name: "Restarts a task may be cut off by", about: "How many times in a row a piece of stored work (a run, a tool call, a job) may be cut off by RPH stopping before it ends as failed instead of going on. A job that stops RPH each time it goes on would otherwise keep RPH from ever starting. None never ends one for it." },
  "durable.resumeJobs": { name: "Jobs go on after a restart", about: "Whether a job at work when RPH stopped goes on by itself when RPH starts again. Off, it is listed as interrupted, with Resume." },
  "durable.resumeTurns": { name: "Turns go on after a restart", about: "Whether a turn at work when RPH stopped goes on when RPH starts again. Off, the turn ends as interrupted, as before." },
  "durable.progressMs": { name: "Pace of what is stored as it comes", about: "Milliseconds between two stored pieces of an answer being written, or of a tool's output, as they come." },
  "durable.persistWithinMs": { name: "Longest an answer waits to be stored", about: "Milliseconds a piece of an answer being written may wait in memory before it is stored: about this much of an answer is what a crash may lose." },
};
