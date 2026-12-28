/**
 * Source for a Claude Code stand-in: `prompt` is what the run was asked. GrantTap writes it to the run's input,
 * which stays open (`reply/open-run`), so one line is read; a command such as `/compact` is still an argument.
 */
export const CLAUDE_PROMPT = String.raw`const prompt = (() => {
  if (!process.argv.includes('--input-format')) return process.argv.at(-1);
  const { readSync } = process.getBuiltinModule('node:fs'), byte = Buffer.alloc(65536);
  let text = '';
  while (!text.includes('\n')) {
    try {
      const read = readSync(0, byte);
      if (read === 0) break;
      text += byte.toString('utf8', 0, read);
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  return JSON.parse(text.split('\n')[0]).message.content;
})();`;
