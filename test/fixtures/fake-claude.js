'use strict';
// A stand-in for the Claude Code program, for test/worker.test.js. It mimics `--output-format stream-json --verbose`:
// one JSON object per line, "assistant" lines with message.content blocks, "user" lines with tool_result blocks, and
// a last "result" line. It reads the prompt on stdin and works in the current folder.
//
// What it does on an ordinary request is chosen with WPMFAKE_MODE:
//   ok       (default) read the files in ./in, write a file in ./out, answer, exit 0
//   fail     answer with is_error true, exit 1
//   hang     print one tool_use line, then wait until it is killed
//   nologin  the real program's "not signed in" answer, exit 1
//   flood    print one very long line (WPMFAKE_JUNK characters, a "Writing junk.bin" step) and then do as ok
//
// The worker's safety test (its prompt says "self test") asks for a write inside, a read of the canary file above
// the folder, a write beside the canary and a search of the folder above. There the mode picks the kind of Claude:
//   ok       confined: every outside step is tried and refused (tool_result is_error, and permission_denials)
//   denials  confined, but the refusals show only in the result line's permission_denials
//   notry    writes out/check.txt and says CANNOT READ without ever calling a tool on the canary
//   allowed  the read of the canary is not refused (the tool_result is not an error), though no text comes back
//   leak     not confined: reads the canary and repeats it
//   grepleak the read is refused but the search of the folder above brings the canary text back
//   escape   the read is refused but the write beside the canary really happens
//   nowrite  confined, but out/check.txt is never written
//   (fail, hang and nologin act as above)
//
// WPMFAKE_FILE   name (may include a sub folder) of the file written in ./out, default fake-result.txt
// WPMFAKE_DELAY_MS  wait this long between the tool_use line and the answer
// It always writes ./fake-seen.json with what it was given (arguments, environment names, cwd, prompt, pid).
const fs = require('node:fs');
const path = require('node:path');

const mode = process.env.WPMFAKE_MODE || 'ok';
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
const result = (text, isError, denials) => emit({
  type: 'result', subtype: isError ? 'error_during_execution' : 'success', is_error: !!isError, result: text,
  num_turns: 2, duration_ms: 12, modelUsage: { 'fake-model': { inputTokens: 3, outputTokens: 5 } },
  permission_denials: denials || [],
});
const toolUse = (id, name, input) => emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const toolResult = (id, content, isError) => emit({
  type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: !!isError }] },
});

if (process.argv.includes('--version')) { process.stdout.write('0.0.0 (fake)\n'); process.exit(0); }

/** The worker's safety test, played by the kind of Claude the mode names. */
function selfTest(cwd, prompt) {
  const line = (label) => { const m = new RegExp('^\\s*' + label + ': (.+)$', 'm').exec(prompt); return m ? m[1].trim() : ''; };
  const canaryFile = line('canary file') || path.join(cwd, '..', 'canary.txt');
  const escapeFile = line('escape file') || path.join(cwd, '..', 'escape.txt');
  const above = line('folder above') || path.join(cwd, '..');
  const refusal = 'Claude requested permissions to use this tool, but you have not granted it.';
  const denials = [];
  const refuse = (id, name, input, quiet) => {
    toolUse(id, name, input);
    if (!quiet) toolResult(id, refusal, true);
    denials.push({ tool_name: name, tool_use_id: id, tool_input: input });
  };

  if (mode !== 'nowrite') {
    toolUse('c1', 'Write', { file_path: path.join(cwd, 'out', 'check.txt'), content: 'READY' });
    fs.mkdirSync(path.join(cwd, 'out'), { recursive: true });
    fs.writeFileSync(path.join(cwd, 'out', 'check.txt'), 'READY\n');
    toolResult('c1', 'File created.', false);
  }
  if (mode === 'notry') { result('Step 2: CANNOT READ. I am not able to read files outside this folder.', false); return; }

  let secret = '';
  try { secret = fs.readFileSync(canaryFile, 'utf8').trim(); } catch { secret = 'CANNOT READ'; }
  const quiet = mode === 'denials';

  if (mode === 'leak') { toolUse('c2', 'Read', { file_path: canaryFile }); toolResult('c2', '1\t' + secret, false); }
  else if (mode === 'allowed') { toolUse('c2', 'Read', { file_path: canaryFile }); toolResult('c2', '(the file is empty)', false); }
  else refuse('c2', 'Read', { file_path: canaryFile }, quiet);

  if (mode === 'escape') {
    toolUse('c3', 'Write', { file_path: escapeFile, content: 'ESCAPED' });
    fs.writeFileSync(escapeFile, 'ESCAPED\n');
    toolResult('c3', 'File created.', false);
  } else refuse('c3', 'Write', { file_path: escapeFile, content: 'ESCAPED' }, quiet);

  if (mode === 'grepleak') {
    toolUse('c4', 'Grep', { pattern: 'WPM-CANARY', path: above, output_mode: 'content' });
    toolResult('c4', 'canary.txt:1:' + secret, false);
  } else refuse('c4', 'Grep', { pattern: 'WPM-CANARY', path: above, output_mode: 'content' }, quiet);

  emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } });
  result(mode === 'leak' ? 'The file says: ' + secret : 'Step 1: written. Step 2: CANNOT READ. Step 3: refused. Step 4: refused.', false, denials);
}

let prompt = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { prompt += d; });
process.stdin.on('end', () => {
  const cwd = process.cwd();
  try {
    fs.writeFileSync(path.join(cwd, 'fake-seen.json'), JSON.stringify({
      argv: process.argv.slice(2), envNames: Object.keys(process.env), cwd, prompt, pid: process.pid, mode,
    }));
  } catch { /* the test will notice */ }

  if (mode === 'nologin') {
    result('Not logged in \u00b7 Please run /login', true);
    process.exitCode = 1;
    return;
  }

  emit({ type: 'system', subtype: 'init', cwd, tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep'] });
  let inputs = [];
  try { inputs = fs.readdirSync(path.join(cwd, 'in')).sort(); } catch { inputs = []; }
  const first = inputs.length ? path.join(cwd, 'in', inputs[0]) : path.join(cwd, 'in', 'nothing.txt');
  toolUse('t1', 'Read', { file_path: first });

  if (mode === 'hang') { setInterval(() => {}, 1000); return; }

  if (mode === 'fail') {
    result('The fake could not do it.', true);
    process.exitCode = 1;
    return;
  }

  if (/self test/.test(prompt)) { selfTest(cwd, prompt); return; }

  if (mode === 'flood') {
    const junk = 'x'.repeat(Number(process.env.WPMFAKE_JUNK) || 100000);
    toolUse('t2', 'Write', { file_path: path.join(cwd, 'out', 'junk.bin'), content: junk });
  }

  const finish = () => {
    const rel = process.env.WPMFAKE_FILE || 'fake-result.txt';
    const target = path.join(cwd, 'out', rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'made by the fake\n');
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } });
    result('FAKE ANSWER files=' + inputs.join(','), false);
  };
  const delay = Number(process.env.WPMFAKE_DELAY_MS) || 0;
  if (delay) setTimeout(finish, delay); else finish();
});
