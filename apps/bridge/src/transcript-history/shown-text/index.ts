import { redactSecrets } from "../../sessions/telemetry/command-preview";

/** The most of one recorded text a phone shows. */
export const SHOWN_TEXT_LENGTH = 16_384;
/** Removing secrets shortens a text, so twice the shown length is searched. */
const SEARCHED_LENGTH = SHOWN_TEXT_LENGTH * 2;
/** A secret cut by the end of the searched part may go unrecognised, so its last stretch is never shown. */
const UNCERTAIN_END = 4_096;

/**
 * The beginning of a recorded text, secrets removed. Only the part that can be shown is searched: one chat
 * holds many megabytes of command output, and searching all of it stops the whole monitor for seconds.
 */
export function shownText(raw: string): { text: string; truncated: boolean } {
  if (raw.length <= SEARCHED_LENGTH) {
    const clean = redactSecrets(raw);
    return { text: clean.slice(0, SHOWN_TEXT_LENGTH), truncated: clean.length > SHOWN_TEXT_LENGTH };
  }
  // The added quotes close a quoted secret whose own closing quote lies beyond the cut.
  const clean = redactSecrets(`${raw.slice(0, SEARCHED_LENGTH)}"'`);
  return { text: clean.slice(0, Math.min(SHOWN_TEXT_LENGTH, Math.max(0, clean.length - UNCERTAIN_END))), truncated: true };
}
