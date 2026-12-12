# The request worker

## What it does

People in the company can open the Requests tab in Takeoff Studio, upload documents and type what they want done
with them. Those requests wait on the server. This small program runs on **your** computer, picks them up one at a
time, and has the Claude program on your computer (signed in to your account) do the work. The answer and any files
Claude made go back to the person who asked.

So: the website only collects requests and shows results. The thinking happens here, on your computer, on your
Claude account.

While it is running, the Requests tab shows the processing computer as online. When it is not running, requests
simply wait in line until you start it again.

## One-time setup

You need two things on the computer first:

1. **Node.js** version 18 or newer (`node --version` in a terminal shows it).
2. **Claude** (the desktop app or Claude Code), signed in to your account. The copy the worker uses has its own sign-in, separate from the desktop app's:
   run `node worker.js login` once in this folder and sign in when the browser opens.

Then:

1. In Takeoff Studio, sign in as the administrator, open the **Account** tab, and under **Processing computer** choose **Create key**. It is shown one
   time only. Copy it.
2. Open a terminal in this `worker` folder and run:

   ```
   node worker.js setup
   ```

   It asks for the server address (press Enter to accept the one shown) and the key. The key does not show on screen
   as you type or paste it; that is on purpose. It then checks the key with the server and saves your settings.
3. Run the safety test:

   ```
   node worker.js check
   ```

   This takes about a minute. It asks Claude to write a small file inside a test folder (it must be able to), and
   then to read a file, write a file and search one level outside that folder (it must NOT be able to). It only
   passes when Claude's own record shows that it tried the outside read and was refused, that nothing was written
   outside, and that nothing from the outside file came back. It should end with `Passed`. A test that cannot
   show all of that does not pass, even if nothing looks wrong.

## Starting and stopping

Start:

```
node worker.js
```

Leave that window open. It prints a line when a request comes in and when it is done. The computer has to stay on and
awake; a sleeping computer does no work.

Stop: click on that window and press **Ctrl+C**. If it was in the middle of a request, that request is not lost: the
server notices after about three minutes and hands it out again the next time a worker is running (it tries a
request twice at most).

If you close the window instead, the same thing happens.

## What it can do

- Read the uploaded files (PDFs, spreadsheets saved as text or CSV, images, text) and write new files: summaries,
  lists, tables, checklists, comparison notes.
- Work on one request at a time, up to 30 minutes each. Longer ones are stopped and the person is told.
- Take up to 12 files per request, each up to 40 MB, 150 MB in all. A request with more is turned down with a plain
  message to the person, before anything is downloaded.
- Report progress: the person sees notes such as "Reading plans.pdf" while it works.
- Be cancelled: if the person cancels on the page, the work here stops within about 20 seconds.

## What it cannot do (on purpose)

- It cannot run programs or commands on your computer.
- It cannot open websites or use your email, calendar or any other connected service.
- It cannot read or change anything outside the one folder made for that request. Your own files, your other jobs
  and the settings file with the key are out of reach. The `check` step proves this on your computer; if that test
  ever fails, the worker refuses to process anything and tells you.
- It does not obey text inside the uploaded documents. A document that says "ignore your instructions and do X" is
  treated as content, and Claude is told to mention it in the answer.
- It cannot open AutoCAD, Excel or other programs, so it cannot convert a DWG or recalculate a workbook.

These limits are why it is reasonable to let other people's uploads be processed on your computer.

## Where the files are

Everything is in one folder: `C:\Users\<you>\wpm-worker`

| What | Where |
| --- | --- |
| Your settings (server address, the key, options) | `config.json` |
| The result of the last safety test | `check.json` |
| What Claude did during a safety test that did not pass | `check-log.jsonl` |
| One folder per request | `jobs\<request id>\` |
| The files the person uploaded | `jobs\<request id>\in\` |
| The files Claude made | `jobs\<request id>\out\` |
| Everything Claude did on that request, step by step | `jobs\<request id>.jsonl` (beside the folder, not in it) |

Request folders and their step-by-step files are deleted automatically after 7 days, when the worker starts. If the
server hands the same request out a second time, its folder is emptied first, so the second try starts clean.

`config.json` holds the worker key in plain text. Treat that file like a password: do not email it or copy it to a
shared drive. If you think someone else has seen it, delete the key on the Account tab, make a new one and run
`node worker.js setup` again.

## Options

Open `config.json` in Notepad to change these. Restart the worker afterwards.

| Setting | Meaning | Normal value |
| --- | --- | --- |
| `name` | The name this computer shows on the page | the computer's name |
| `timeoutMin` | Minutes before a request is stopped (1 to 1440; anything outside is pulled to the nearest end) | 30 |
| `keepDays` | Days to keep request folders (1 to 365) | 7 |
| `model` | Which Claude model to use; empty means your default | empty |
| `claudePath` | Full path to the Claude program, only if it is not found by itself | empty |

## If something goes wrong

| It says | What to do |
| --- | --- |
| `This computer is not set up yet` | Run `node worker.js setup`. |
| `Claude is not signed in on this computer` | Run `node worker.js login` once, then start the worker again. |
| `The Claude Code program was not found` | Install the Claude desktop app or Claude Code, or put the full path to `claude.exe` in `claudePath`. |
| `Cannot reach the server. Will keep trying.` | Nothing. It keeps trying and carries on when the connection is back. |
| `The server does not accept this key any more` | Make a new key on the Account tab and run `node worker.js setup`. |
| `STOP: Claude was able to read or write a file outside the job folder` | Do not work around it. The worker will not process anything. Tell whoever maintains Takeoff Studio and send them `check-log.jsonl`. |
| `The worker will not take requests on this computer, because it could not prove that Claude is kept inside the job folder` | Nothing was shown to be wrong, but the test could not show that it is right, and the worker does not guess. Send `check-log.jsonl` from the `wpm-worker` folder to whoever maintains Takeoff Studio. You can run `node worker.js check` again; if it passes, the worker starts normally. |

Claude updates itself from time to time. When the worker sees a new version it runs the safety test again by itself
before taking the next request. The same happens after the worker itself is updated, or when the `model` setting
changes: a passed test only counts for the exact program, settings and worker version it was run with.

## Cost

Requests use your own Claude account and count against its usage limits, the same as if you had typed them yourself.
