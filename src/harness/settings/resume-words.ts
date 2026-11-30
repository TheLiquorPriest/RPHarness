export const RESUME_WORDS = {
  "resume.turns": { name: "Turns can be gone on with", about: "A turn's run that ended without finishing (its model call failed after its tries, it was stopped, it reached one of the turn's limits, or a restart cut it off) is kept so that it can be gone on with from where it stood, on your press: nothing it finished is done again. Off: such a turn can only be played again." },
  "resume.keepHours": { name: "Keep a turn to go on with for", about: "Hours a turn's run that ended unfinished can still be gone on with. Without it, until the session's next run, or until the turn is swiped away or deleted. Letting it go deletes nothing." },
  "resume.fromRebuilt": { name: "Go on without the thinking", about: "Where no session database holds a run's work, it can still be gone on with from the session file: its calls, their answers and its text as they were, its thinking lost. Off: such a run can only be played again." },
};
