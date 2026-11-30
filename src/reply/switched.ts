// The channel of the turn's one writer (RPH 1.2.1.3.05): the writer serves the whole turn, and each
// stretch of its work goes where its call asks, a part of the draft (nothing shown, as `SilentReply`)
// or a live reply (`MessageReply`). The channel its runner holds stays one; what it hands each piece
// to is set as each stretch begins.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ChannelMarks, TextChannel } from "../loop/channel";

export class SwitchedReply implements TextChannel {
  #to: TextChannel;

  constructor(to: TextChannel) {
    this.#to = to;
  }

  /** Where the pieces go from the next stretch on. */
  set to(channel: TextChannel) {
    this.#to = channel;
  }

  get marks(): ChannelMarks {
    return this.#to.marks;
  }

  get reply(): string {
    return this.#to.reply;
  }

  get shown(): string {
    return this.#to.shown;
  }

  begin(): void {
    this.#to.begin();
  }

  write(piece: string): void {
    this.#to.write(piece);
  }

  release(): void {
    this.#to.release();
  }

  cut(): string {
    return this.#to.cut();
  }

  end(message: AssistantMessage): void {
    this.#to.end(message);
  }

  tail(): string {
    return this.#to.tail();
  }

  calling(): void {
    this.#to.calling?.();
  }

  answers(): string[] {
    return this.#to.answers?.() ?? [];
  }

  async settled(): Promise<void> {
    await this.#to.settled?.();
  }
}
