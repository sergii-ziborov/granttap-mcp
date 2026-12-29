/**
 * What `claude -p --output-format stream-json` writes, one JSON object per line. Only the lines GrantTap acts on
 * are parsed and only the run's own answer is kept: the rest repeats the chat's transcript, whole tool results
 * and images included, and a run can go on for hours.
 */

/** Messages handed to a running process carry an id that begins so; the run's own prompt does not. */
const MESSAGE_ID = '67726e74';
export const messageIdFrom = (uuid: string): string => MESSAGE_ID + uuid.slice(8);

export type ClaudeRow = {
  type?: string; subtype?: string; uuid?: string; isReplay?: boolean; tasks?: unknown[];
  response?: { subtype?: string; request_id?: string; error?: string };
};

const WATCHED = ['"type":"result"', '"type":"system"', '"type":"control_response"', '"isReplay":true'];

const RAW_CHARS = 64 * 1024;

function parsed(line: string): ClaudeRow | undefined {
  try { return JSON.parse(line) as ClaudeRow; } catch { return undefined; }
}

export class ClaudeOutput {
  private partial = '';
  private streaming = false;
  private others = false;
  /** Output in no known form (an error in plain words, an older JSON object), kept until the stream shows itself. */
  private raw = '';
  /** The run's own answer: its last `result` line before a message handed to it began a turn of its own. */
  own = '';

  constructor(private readonly onRow: (row: ClaudeRow, line: string) => void = () => {}) {}

  take(chunk: string): void {
    const lines = (this.partial + chunk).split('\n');
    this.partial = lines.pop() ?? '';
    for (const line of lines) this.line(line);
  }

  private line(line: string): void {
    const row = WATCHED.some(mark => line.includes(mark)) ? parsed(line) : undefined;
    if (!row) {
      if (!this.streaming && this.raw.length < RAW_CHARS) this.raw += `${line}\n`;
      return;
    }
    this.streaming = true;
    this.raw = '';
    if (row.type === 'user' && row.isReplay && row.uuid?.startsWith(MESSAGE_ID)) this.others = true;
    // A message taken in the middle of the run's own turn shares that turn's one result.
    if (row.type === 'result' && (!this.others || !this.own)) this.own = line;
    this.onRow(row, line);
  }

  /** What to read the run's answer from: its `result` line, or whatever else it printed instead of a stream. */
  answer(): string { return this.own || (this.streaming ? '' : this.raw + this.partial); }
}

/** The run's own answer in everything it wrote, in either output format. */
export function ownAnswer(stdout: string): string {
  const output = new ClaudeOutput();
  output.take(stdout);
  return output.answer();
}
