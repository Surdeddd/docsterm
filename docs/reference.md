# docsterm reference

Русская версия: [reference.ru.md](./reference.ru.md) · Back to the [README](../README.md)

Everything beyond installing and a first terminal: backends, the AI layer, the control API and the widget options.

## Contents

- [Backends](#backends)
- [The terminal](#the-terminal)
- [AI providers](#ai-providers)
- [Control API](#control-api)
- [Run buttons](#run-buttons)
- [React](#react)
- [Vue](#vue)
- [Svelte](#svelte)
- [Solid](#solid)
- [Preact](#preact)
- [Angular](#angular)
- [The `<docs-terminal>` element](#the-docs-terminal-element)
- [Widget options](#widget-options)
- [Writing a backend](#writing-a-backend)
- [Content-Security-Policy](#content-security-policy)
- [Languages and themes](#languages-and-themes)

## Backends

A backend turns a command line into output and an exit code. Six ship with the package; [Writing a backend](#writing-a-backend) describes the contract for your own.

### Capability matrix

| | shell | javascript | pyodide | wasi | websocket | mock |
| --- | --- | --- | --- | --- | --- | --- |
| Runs in | the page | Web Worker | Web Worker | Web Worker (the page only with `worker: false`) | your server | the page |
| Output streams | yes | yes | yes | yes | yes | no |
| Ctrl+C | stops the command | stops a command that waits on a promise, variables stay; a loop restarts the runtime | `KeyboardInterrupt`; see [Python](#docstermpyodide) | stops the program | v1: `cancel`; v2 pty: SIGINT, a second press sends `cancel` | returns the prompt |
| Time limit | none | 10 s, exit 124 | none | 30 s, exit 124 | v1: 120 s without output; v2 pty: the server's | — |
| Tab completion | commands, paths, `~`, `$VAR` | — | — | — | — | — |
| Multi-line input | `'> '` prompt | `'... '` prompt | `'... '` prompt | `'> '` prompt | `'> '` prompt | — |
| State between commands | files, cwd, variables, `$?` | variables, functions, classes | variables, imports, packages, files | none (fresh instance) | whatever the server keeps | none |
| Reads input | from pipes and files | — | `input()` raises `EOFError` | the fixed `stdin` option | v2 pty: yes | — |
| Full-screen programs | `less`, `more` | — | — | — | v2 pty: yes | — |
| CSP needs | — | `worker-src blob:`, `'unsafe-eval'` | `worker-src blob:`, CDN, `'wasm-unsafe-eval'` | `worker-src blob:`, `'wasm-unsafe-eval'` | `connect-src` for the server | — |

Details for each column are in the sections below and in [Content-Security-Policy](#content-security-policy).

### `docsterm/shell`

A shell over a virtual file system, with your own CLI as a command. It runs on the page itself and needs no network.

```ts
import { createShellBackend, type ShellCommand } from 'docsterm/shell'

const orbit: ShellCommand = async (ctx) => {
  if (ctx.argv[1] !== 'deploy') {
    return { stderr: `orbit: unknown command '${ctx.argv[1] ?? ''}'\n`, exitCode: 2 }
  }
  ctx.write?.('uploading build...\n')
  await new Promise((resolve) => setTimeout(resolve, 500))
  if (ctx.signal?.aborted) return { exitCode: 130 }
  return 'Deployed to https://demo.orbit.app\n'
}

export const backend = createShellBackend({
  cwd: '/project',
  env: { PROJECT: 'orbit' },
  files: {
    project: {
      'README.md': '# demo app\n',
      'regions.csv': 'name,region\nalpha,eu\nbeta,us\n',
      src: { 'index.ts': 'export const answer = 42\n' },
    },
  },
  commands: { orbit },
})
```

Readers can then run `ls`, `cd src`, `grep eu regions.csv | wc -l`, `echo "Deploying $PROJECT" > notes.txt && cat notes.txt`, `find / -name "*.ts"` or `orbit deploy`, with real exit codes for `explain`.

Options:

| Option | Default | Meaning |
| --- | --- | --- |
| `files` | `{}` | File tree rooted at `/`: a string is a file, an object is a directory; a key may hold `/` (`'src/index.ts'`), and a path given as both a file and a directory throws an `EEXIST` error; an entry at `dev/null`, `dev/stdin`, `dev/stdout` or `dev/stderr`, or inside one of them, is ignored and the device stays |
| `cwd` | `/` | Start directory, created if missing |
| `env` | `HOME=/`, `SHELL=docsterm` | Environment variables (`PWD` follows `cd`) |
| `commands` | `{}` | Your commands, by name; they win over builtins with the same name |
| `prompt` | `(cwd) => cwd + ' $ '` | A string or `(cwd) => string` |
| `banner` | none | Printed once at start |
| `colors` | `true` | `ls` colours directories when its output goes to the terminal |

A command receives `ctx` with `argv` (`argv[0]` is the name), `stdin` (piped or redirected input), `cwd`, `env` (a plain copy you can clone or post to a worker; what the command changes in it reaches the shell when the command finishes, unless the run was stopped), `fs` (the virtual file system), `setCwd()`, `write()`/`writeError()` (stream to the terminal, or into the pipe or file the command writes to), `signal` (aborts on Ctrl+C), `isTTY`, `colors`, `columns`, `commands`, `customCommands` (the names you registered in `commands`), `lastStatus`, `locale` and `exec(argv, { env, stdin })`, which runs another command of the shell (builtin or yours) with the same output, cwd and, by default, environment, with empty stdin unless given, and resolves to its exit status; `argv` is not expanded again, and an interactive program is refused as in a pipeline. It returns a string (stdout), `{ stdout, stderr, exitCode }`, an [`InteractiveRun`](#interactive-programs) for a full-screen program, or a promise of one of these. Returned text is printed after anything the command streamed. `undefined` counts as success; `exitCode` wraps like a process status (`& 255`, fractions truncated, `NaN` and `Infinity` become 1); a thrown error prints `<name>: <message>` and exits 1.

**Syntax.** The reference is POSIX `sh` as `bash --posix` implements it, with GNU coreutils behaviour in a UTF-8 locale:

- pipelines `|` and `|&`, lists `&&`, `||`, `;` and newlines, negation `!`;
- redirects `>`, `>>`, `<`, `>|`, `2>`, `2>&1`, `>&2`, `&>`, `&>>`, `n>&-`, and `/dev/null`, `/dev/stdin`, `/dev/stdout`, `/dev/stderr`, `/dev/fd/N`; `>&file` sends stdout and stderr to `file`, as in bash;
- single quotes, double quotes (with `$` expansion and `\` escapes) and backslashes;
- `$VAR`, `${VAR}`, `${VAR:-default}` and the other `-`, `=`, `?`, `+` forms with and without `:`, `${#VAR}`, `${VAR#pattern}`, `##`, `%`, `%%`, `$?`, `$$`, `$#`, `$0`, `$(command)` and backticks;
- `~`, brace expansion `{a,b}` and `{1..3}`, field splitting of unquoted expansions;
- globs `*`, `?`, `[abc]`, `[!abc]` and POSIX classes such as `[[:alpha:]]`; dotfiles match only when the pattern starts with `.`;
- assignments `NAME=value` and per-command `NAME=value command`;
- `#` comments;
- a trailing `\`, an unclosed quote or a trailing `|`, `&&`, `||` continues the command on a new line with the `'> '` prompt.

**Builtins:** `basename cat cd clear cp dirname echo env export false find grep head help less ls mkdir more mv printf pwd rm sleep sort tail tee touch true type uniq unset wc which`. Unknown options exit 2. `grep` supports basic (`\|`), extended (`-E`), fixed (`-F`) and `-P`, which uses JavaScript regular expressions plus `\K` outside groups and a leading `(?i)`, takes a single pattern as GNU does, and refuses other Perl-only escapes such as `\Q`. `env NAME=value command` runs a command with variables the shell does not keep; like GNU `env`, it cannot run the builtins `cd`, `export`, `unset`, `type` or `help`, but it runs your own command of such a name. Builtins read `/dev/stdin` like `-` and write `/dev/stdout` and `/dev/stderr` to their own streams; these device files and `/dev/null` live under `/dev`, which the root listing (`ls /`, `find /`) omits while it holds only them. Tab completes commands in command position (also inside `$( )` and backticks), variable names after `$` and `${`, and paths elsewhere, including the value of `NAME=value` and paths under `~` or a leading `$VAR/`; it understands quotes, escapes spaces, single-quotes names that contain a newline and offers only directories after `cd`.

`less` and `more` are real pagers on the alternate screen: space/`f`/PgDn and `b`/PgUp page, `j`/Down/Enter and `k`/Up scroll, `d`/`u` move half a page, `g`/Home and `G`/End jump, `q`, `Q`, `ZZ` or Ctrl+C quit, `+G` starts at the end. They can read a pipe (`cat log | less`), and when their output is not the terminal (a pipe, a file, `/dev/null`, `$( )`) they copy like `cat`, as GNU `less` does: `less log | head -2`.

**Limits.**

- Not supported: subshells `( )`, command groups `{ }`, functions, loops, `if`/`case`, here-documents and here-strings, background jobs `&`, `time`, arithmetic `$(( ))`, process substitution and `$'…'`. Such a line prints `docsterm: unsupported syntax: …`, exits 2 and runs nothing.
- `IFS` is fixed and the positional parameters are empty.
- Sorting (`ls`, globs, `sort`) uses ICU collation: punctuation and dotfiles sort before letters.
- `head -c`, `tail -c`, `printf '\xHH'` and `printf` field widths work on characters, not bytes. `uniq -i` folds the case of every letter that has a one-character lowercase form and treats `ς` as `σ`, where GNU folds only ASCII.
- `ls missing` exits 1, as on BSD; GNU exits 2.
- When the working directory stops existing (removed, moved away, or a parent removed), the shell moves to its nearest existing parent and says so, where a real shell would stay where it was. The notice is the shell's own line, so a redirect on the command (`2>/dev/null`) does not hide it.
- Error messages quote an empty name as `''` but print other names as given, where GNU also quotes names with spaces or special characters.
- Brace expansion stops at 10 000 words and 256 nesting levels.
- A `printf` field width or precision above 1 000 000 fails with `Numerical result out of range`. `printf` reads numbers as doubles, while GNU reads long doubles, so the last digits of `%.20f` can differ.
- `grep -E` and `grep -P` run JavaScript regular expressions on the page's main thread with no time limit: a pattern with catastrophic backtracking freezes the tab.
- Missing: pager `/` search, `grep -f`, the `total` line of `ls -l`.
- The shell runs on the page's main thread: a custom command that computes synchronously for a long time blocks the page. Ctrl+C reaches commands through `ctx.signal`.

### `docsterm/javascript`

A JavaScript REPL in a Web Worker, modelled on the Node.js REPL.

```ts
import { createJavaScriptBackend } from 'docsterm/javascript'

const backend = createJavaScriptBackend({
  globals: { apiBase: 'https://api.example.com', users: ['ada', 'grace', 'linus'] },
  timeoutMs: 5000,
})
```

- The value of the last expression prints with Node-like formatting (`Map(1) { 'a' => 1 }`, `[ 1, 2 ]`, quoted strings) and is cut: 100 items of an array, map or set, 10000 characters of a string or an error message, 1000 properties of an object. Browser objects (`Response`, `URL`, `Blob`, `Event`…) show the values of their built-in getters, and `Headers`, `URLSearchParams` and `FormData` list their entries (`Headers { 'a' => '1' }`). A returned `Promise` is awaited; when the command is stopped before it settles (Ctrl+C or `timeoutMs`), `Promise { <pending> }` prints, the command ends with exit 130 or with exit 124 and `timed out after … s`, and the variables stay; with `timeoutMs: 0` it waits until Ctrl+C. Other thenables print as objects, so showing a query builder never runs it. A thrown value, a rejected `await` and a syntax error print as `Uncaught …` (exit 1), as in the Node.js REPL and DevTools.
- `const`, `let`, `class` and `function` declarations persist between commands, also with top-level `await`; running `const x = …` twice is allowed, as in DevTools. Assigning to a `const` throws `TypeError: Assignment to constant variable.`, and reading a `let`, `const` or `class` before its declaration in the same command throws `ReferenceError`. A name an earlier command declared keeps its value until the new declaration runs, and keeps it when that declaration fails or is stopped, as in DevTools. These bindings live on the worker's global object as non-enumerable properties, so `'x' in globalThis` is `true` and `let JSON = …` replaces the global `JSON`.
- `console.log`, `info`, `warn`, `error`, `debug`, `table`, `dir`, `assert`, `count`, `countReset`, `time`, `timeEnd`, `group`, `groupEnd`, `trace` and the `%s %d %i %f %o %O %c` specifiers print to the terminal as they happen; `console.dir(value, { depth })` takes the depth, `null` for every level.
- Incomplete code continues with the `'... '` prompt (parsed with acorn, which loads when the backend starts). A multi-line block from a paste, a Run button or `run()` runs one top-level statement at a time; statements that share a line run together, and a block with a `'use strict'` prologue, or where a statement uses a function or `var` declared further down, runs whole. When the last statement is unfinished, the statements before it run, then the last one continues with the `'... '` prompt, or `run()` ends with exit 2, unless the whole block waits for its end, by the rules above or because the unfinished statement declares, with `function` or `var` anywhere inside it, a name an earlier statement uses; a statement directly followed by an unterminated comment also waits with the unfinished one. In a block with a syntax error, rather than only an unfinished end, nothing runs and one error prints.
- There is no DOM. Relative URLs (`/`, `./`, `../`) resolve against the page in `fetch`, `Request`, `XMLHttpRequest`, `importScripts`, `new URL()` (also with `location` or `location.href` as the base, which stays the worker's `blob:` URL), `EventSource`, `WebSocket` (`http` becomes `ws`) and a nested `Worker`; dynamic `import()` needs an absolute URL.
- Ctrl+C (exit 130) and a command that runs longer than `timeoutMs` (exit 124, `timed out after … s`) stop a command that waits on a promise and keep the variables; the abandoned promise goes on in the background. A command that has not yet told the page it is waiting cannot be stopped softly: one still in its synchronous part, such as a loop, and one that already awaits while the terminal is still drawing what it printed before its first await. For such a command the worker is terminated at once and a fresh one starts (`runtime restarted, variables were reset`); a command that awaited and then got stuck is terminated when it has not answered within 0.3 s. A command typed meanwhile runs on the fresh runtime, after the notice. `close()` restarts the runtime the same way, at once.
- A line that starts with `#` is a syntax error here: pasted or `run()` lines go to the backend, see [The terminal](#the-terminal).

| Option | Default | Meaning |
| --- | --- | --- |
| `timeoutMs` | `10000` | Wall-clock limit per command; `0`, a negative or a non-finite value disables it |
| `initTimeoutMs` | `10000` | How long the worker may take to report ready |
| `outputLimit` | `1048576` | Characters of output per command, the printed value and the error included; the rest is dropped with a note, but the first line of an error always shows, cut at the room left or at 200 characters, whichever is more. Output of timers between commands has a budget of the same size, renewed by each command |
| `globals` | none | Values defined in the worker; copied once with `structuredClone`, so functions and DOM objects are refused |
| `baseURL` | `document.baseURI` at each worker start | Base for relative URLs |
| `prompt` | `'> '` | Prompt |
| `banner` | none | Printed once the worker is ready |
| `createWorker` | a `blob:` worker running `WORKER_SOURCE` | Your own worker |

A custom `createWorker` must speak the 0.9 protocol: the host posts `{ type: 'init', globals, baseURL, token }` and then `{ type: 'run', id, code, declarations, lets, consts, async, columns, outputLimit }` (`lets` and `consts` name the top-level lexical bindings, `async` marks code that returns `{ value }` from an async wrapper) and, on Ctrl+C or the time limit of a command that waits on a promise, `{ type: 'cancel', id }`; the worker answers `{ type: 'ready', evalBlocked }`, `{ type: 'log', id, text }`, `{ type: 'waiting', id }` once the synchronous part of the code has returned and the command waits on a promise (a command that never sent it is stopped by terminating the worker at once), `{ type: 'result', id, value?, error?, cancelled? }` and, when code calls `close()`, `{ type: 'closing' }`, after which the host restarts the worker; every one of them carries the `token` of `init`. The one exception: before it accepts `init`, `WORKER_SOURCE` answers an untrusted `init` with `{ type: 'untrusted' }`, without a token, and the host, which has not had an answer yet, fails at once with the reason below. A worker that does not answer a cancel within 0.3 s is terminated (types `HostMessage` and `WorkerMessage`). The host ignores messages without the token, and a worker whose first answer lacks it (a 0.8 worker) fails at once with `the JavaScript worker answered without the token of init, …`. `WORKER_SOURCE` takes what it uses on this path (`postMessage`, the `data` getter of `MessageEvent`, `Object.defineProperty` and the like) before any REPL code runs, registers its `message` listener first and as a capture listener, so no listener added later sees or stops the host's messages (checked in Chromium, Firefox and WebKit), builds its property descriptors without a prototype, and acts only on trusted `message` events (a shim that runs it outside a browser must give each one an own `isTrusted` property set to `true`, as browsers do; one inherited from a prototype does not count; otherwise `init` fails at once with `the JavaScript worker ignored its start message because the event was not trusted: …`). That protects the session from accidents and from the obvious tricks, such as a tutorial's `onmessage` and `postMessage` or most patched built-in prototypes (see the limits below). It is not a security boundary: the worker shares one global with the code typed into the REPL, and such code can still disturb the runtime on purpose. The simplest custom worker runs the exported `WORKER_SOURCE`, for example served as a file from your origin instead of a `blob:` URL; a worker loaded from a URL follows the CSP of its own HTTP response. The worker type is the shared, DOM-free `WorkerLike`, so a real `Worker` fits without a cast.

**Limits.**

- REPL code that replaces `Promise.prototype.constructor` or `Promise[Symbol.species]` stops the runtime from answering until the time limit restarts it, and an `Object.prototype.then` makes every command that contains `await` wait until `timeoutMs`, as in the Node.js REPL.

### `docsterm/pyodide`

CPython compiled to WebAssembly ([Pyodide](https://pyodide.org)), running in a module Web Worker, so a busy loop never freezes the page and Python cannot reach the page's DOM or `localStorage`.

```ts
import { createPyodideBackend } from 'docsterm/pyodide'

const backend = createPyodideBackend({ packages: ['micropip', 'numpy'] })
```

- The banner shows the real versions (`Python 3.x (pyodide 314.0.7)`); expression results print with `repr()`, and `_` holds the last one. As in the CPython REPL, the last top-level statement of a command is echoed, also when it ends with `;` and for expressions inside a top-level `for`, `if` or `with`.
- Blocks continue with the `'... '` prompt and end with an empty line. When a line at column 0 follows a block, the lines run together once that last statement is complete: a simple statement runs them at once, a compound one after its own empty line. Top-level `await` works.
- A pasted block, a Run button's code and a `run()` argument are dedented and cut into top-level statements (`split`), so a class with blank lines between its methods runs whole; `pip` lines stay commands of their own. When the last statement is unfinished (`for i in range(2):` without a body), the statements before it run and it continues on `'... '` lines, as in the Python REPL; through `run()` it ends with exit 2, or with exit 1 and Python's `SyntaxError` when its last line ends with a backslash.
- Imports of packages that ship with Pyodide (numpy, pandas…) load automatically.
- `pip install <package>` (also `%pip`, `!pip`, `pip3` and `!pip3`; `-q`, `--pre`, `--no-deps` and `-U` are accepted, `--user`, `--no-cache-dir` and `--disable-pip-version-check` are ignored with a note, a `# comment` is dropped) installs pure-Python wheels from PyPI and Pyodide packages through micropip. `pip list`, `pip show <package>` and `pip uninstall <package>` work on the same packages.
- `input()` prints its prompt and raises `EOFError: reading input is not supported in this terminal`.
- `exit()`, `quit()` and `sys.exit(n)` end the command with status `n & 0xFF` (`True` is 1; a non-integer code is printed and gives 1).
- When the runtime itself dies, the command ends and the runtime restarts: `os._exit(n)` ends with status `n & 0xFF`, and a fatal error such as a JavaScript stack overflow inside Python prints `Python runtime crashed: RangeError: Maximum call stack size exceeded` and ends with 1.
- Files live in Pyodide's in-memory file system and disappear on reload or restart.
- After Ctrl+C the terminal shows `^C` and no traceback, and records the command with exit 130, as with the other backends. The running code receives one interrupt: `KeyboardInterrupt` where it computes or sleeps, `asyncio.CancelledError` where it awaits (see the table below). What the program prints while it handles it, in an `except` or `finally` block and also after an `await` there, appears above the prompt. The backend's own `run()` resolves with the exit code the program ends with: 0 when it handled the interrupt, 130 when it did not.
- For production, self-host the runtime with `indexURL`: from the CDN the files load without an integrity check.

What Ctrl+C does depends on cross-origin isolation, that is, whether the page is served with `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` (every cross-origin resource the page loads then needs CORS or `Cross-Origin-Resource-Policy`):

| Running code | Cross-origin isolated | Not isolated |
| --- | --- | --- |
| A busy loop | `KeyboardInterrupt`, variables kept | the runtime restarts after 0.5 s and variables are lost |
| `await`, asyncio tasks | cancelled in place (`asyncio.CancelledError`), variables kept | cancelled in place (`asyncio.CancelledError`), variables kept |
| `time.sleep()` | `KeyboardInterrupt`, variables kept | `KeyboardInterrupt` in place where the browser supports JSPI (Chromium); elsewhere it restarts like a busy loop |

If a command has not stopped 0.5 s after Ctrl+C (3 s when isolated), the runtime restarts and prints `runtime restarted, variables, installed packages and files were reset`. A bare `run_sync(promise)` cannot be cancelled and always ends this way. Output printed by background tasks of an earlier command appears in whichever command runs at the time, and a partial line printed between commands appears at the end of the next one.

| Option | Default | Meaning |
| --- | --- | --- |
| `indexURL` | `https://cdn.jsdelivr.net/pyodide/v314.0.7/full/` | Where the runtime loads from. A relative value resolves against `document.baseURI`. A self-hosted folder needs `pyodide.mjs`, `pyodide.asm.mjs`, `pyodide.asm.wasm`, `python_stdlib.zip`, `pyodide-lock.json` and the wheels you use |
| `packages` | `['micropip']` | Loaded at start; a list replaces the default; failures do not stop the start |
| `prompt` | `'>>> '` | Prompt |
| `outputLimit` | `1048576` | Characters of output per command, and for background tasks between two commands; after a note the rest is dropped while the code keeps running |
| `initTimeoutMs` | `90000` | How long the runtime and `packages` may take to load; then the start fails with `the Python runtime did not start within … s` and the next `init()` tries again. `0`, negative or non-finite disables it |
| `createWorker` | a `blob:` module worker | `(source) => WorkerLike`; for example a module worker served from your origin with `PYODIDE_WORKER_SOURCE` when the CSP forbids `blob:` workers. The worker global must support `addEventListener` for `error` and `unhandledrejection` (every browser worker does) |

Other exports: `DEFAULT_PYODIDE_VERSION` (`'314.0.7'`, also as `PYODIDE_VERSION`), `PYODIDE_WORKER_SOURCE`, the `PyodideWorker` type and `formatPythonError`, which the backend no longer uses.

### `docsterm/wasi`

Runs one program compiled to `wasm32-wasi` with docsterm's own WASI preview1 host.

```bash
cargo build --release --target wasm32-wasip1     # Rust
zig build-exe -target wasm32-wasi main.zig       # Zig
GOOS=wasip1 GOARCH=wasm go build -o greet.wasm    # Go
```

```ts
import { createWasiBackend } from 'docsterm/wasi'

const backend = createWasiBackend({
  url: '/greet.wasm',
  program: 'greet',
  usage: 'greet <name>',
  env: { RUST_LOG: 'info' },
})
```

The reader types `greet "Ada Lovelace"`. Supported: arguments, environment, stdout and stderr (in order and streamed), exit codes, clocks, sleep and random numbers. Standard input is the fixed `stdin` option: what the reader types never reaches the program, and stdin is not a terminal (`isatty(0)` is false, as for `program < file`), while stdout and stderr are. Every other WASI call (files, sockets…) returns `ENOSYS`, so the program starts and takes its own error path: Rust's `std::fs` returns an error, Go's `os.ReadFile` fails, a hello world, argument parsing and `thread::sleep` work. A call whose buffer lies outside the program's memory returns `EFAULT`, as in wasmtime.

- One program per line. Quotes, backslash escapes and `#` comments work; a trailing `\` or an open quote continues with the `'> '` prompt; blank and comment-only lines are allowed.
- Pipes, redirects, `&&`, `;`, variables, `$'…'` and `$"…"` quoting, backticks, parentheses or a second command on another line print `pipes, redirects and variables are not supported in this terminal` (exit 2). Another program name prints `name: command not found (this terminal runs greet)` (exit 127).
- Each command gets a fresh instance, so one run cannot corrupt the next. WASI calls from the module's start section are not supported: the run ends with `the module calls WASI from its start section, which this host does not support` (exit 1).
- Programs run in a Web Worker: Ctrl+C stops them (exit 130) and `timeoutMs` ends runaway loops (exit 124); a trap (a Rust panic, an `unreachable`, a memory fault) prints `program aborted (wasm trap: …)` and exits 134, as wasmtime does. On a page that is not cross-origin isolated, `sleep` busy-waits inside the worker, which keeps one CPU core busy but not the page.
- There is no silent fallback. When the worker cannot start (a CSP that blocks `blob:` workers, no `Worker` in the environment, a failing custom worker, or no ready message within `initTimeoutMs`), `init()` rejects or the commands fail with exit 1 and a localized reason such as `blocked by the page Content-Security-Policy (needs worker-src blob:)`. Chromium reports a blocked `blob:` worker late, so the reason may appear at the first command instead of at start.
- Programs run on the page only with `worker: false` or a custom `instantiate`. Then the page is blocked while a program runs, Ctrl+C cannot stop it, the time limit is checked only at system calls, `sleep` busy-waits, and a pure compute loop freezes the tab.

| Option | Default | Meaning |
| --- | --- | --- |
| `url`, `bytes`, `instantiate` | — | Where the module comes from (one is required). `url` is downloaded and compiled once at start; an HTTP error or an HTML page fails the start (`cannot download …: HTTP 404`, `not a WebAssembly module: …`), and so does a module that imports anything but WASI preview1 functions (`the module imports env.print, which a WASI preview1 host does not provide`, typical of Emscripten or wasm-bindgen output) or its memory (`build it without --import-memory`). A WASI preview 2 component is named as such (`build it with --target wasm32-wasip1`) |
| `program` | `main` | The command name readers type |
| `args` | `[]` | Arguments inserted before the reader's |
| `env` | `{}` | Environment variables |
| `stdin` | `''` | Fixed standard input of every run |
| `usage` | none | Usage line shown by `help` and given to the AI |
| `prompt` | `'$ '` | Prompt |
| `banner` | none | Printed once at start |
| `timeoutMs` | `30000` | Limit per command; `0`, negative or non-finite disables it |
| `initTimeoutMs` | `10000` | How long the worker may take to start; then commands fail with `the WebAssembly worker did not start within … s` |
| `outputLimit` | `1048576` | Characters of output per command; after a note the rest is dropped while the program keeps running |
| `worker` | `true` | `false` runs programs on the page (see above) |
| `createWorker` | a `blob:` worker | `(source) => WorkerLike`, for example a file served from your origin with `WASI_WORKER_SOURCE` |

Exit codes: the program's status `& 255`; 1 for a crashed worker or a JavaScript error such as a stack overflow; 134 for a trap (128 + SIGABRT, as wasmtime and a native abort give); 2 for a rejected command line; 124 for the time limit; 127 for another program name; 130 for Ctrl+C. Other exports: `createWasiHost`, `splitCommandLine` (throws `CommandLineError`), `isCompleteCommandLine`, `WASI_WORKER_SOURCE`.

### `docsterm/websocket`

Sends commands to a server you run. The [reference server](../examples/websocket-server/README.md) gives every reader one disposable Docker container and a real pseudo-terminal; read its security section before you deploy anything.

```ts
import { createWebSocketBackend } from 'docsterm/websocket'

const backend = createWebSocketBackend({
  url: 'wss://sandbox.example.com/',
  prompt: 'sandbox:~$ ',
  description: 'An Alpine Linux container with git and curl.',
})
```

| Option | Default | Meaning |
| --- | --- | --- |
| `url` | — | Server URL (`wss://` on HTTPS pages) |
| `protocols` | none | WebSocket subprotocols |
| `prompt` | `'$ '` | Prompt until the server sends its own (feature `prompt`) |
| `banner` | none | Printed on the first connection |
| `description` | none | Text for `help` and the AI |
| `token` | none | Sent as `{"type":"auth","token":…}`, the first message on every new socket |
| `timeoutMs` | `120000` | Protocol v1 only: a command that prints nothing for this long is cancelled (exit 124); `0` disables it |
| `connectTimeoutMs` | `15000` | Limit for opening the socket |
| `readyTimeoutMs` | `1500` | How long `init()` waits for `ready` after the socket opens |
| `createSocket` | `new WebSocket(url, protocols)` | Your own socket; a DOM `WebSocket` fits `SocketLike` without a cast |

**Protocol v1** (every server). All frames are JSON text.

| Direction | Message | Meaning |
| --- | --- | --- |
| client → server | `{"type":"run","id":1,"command":"ls -l","locale":"en"}` | run a command; the optional `locale` (`en` or `ru`) lets the server localize its own notices, and servers that do not know it ignore it |
| client → server | `{"type":"cancel","id":1}` | stop command 1 (Ctrl+C, the time limit) |
| client → server | `{"type":"auth","token":"…"}` | first message, only with the `token` option |
| server → client | `{"type":"ready","banner":"…"}` | the session is open; `banner` is optional |
| server → client | `{"type":"output","id":1,"chunk":"…"}` | output of command 1 |
| server → client | `{"type":"exit","id":1,"code":0}` | command 1 finished |

**Protocol v2** adds, when `ready` carries `"protocol":2` and `features`:

| Direction | Message | Meaning |
| --- | --- | --- |
| server → client | `{"type":"ready","protocol":2,"features":["pty","resize","prompt","ping"],"prompt":"sandbox:~$ "}` | the server's features; `prompt` is optional |
| client → server | `{"type":"run","id":1,"command":"vi","columns":80,"rows":24}` | `columns`/`rows` are sent with `pty` or `resize` |
| client → server | `{"type":"stdin","id":1,"data":"y\r"}` | raw keys for the running command |
| client → server | `{"type":"resize","columns":120,"rows":40}` | the terminal was resized during a pty command |
| client → server | `{"type":"ping"}` | heartbeat |
| server → client | `{"type":"exit","id":1,"code":0,"prompt":"sandbox:~/app$ "}` | `prompt` follows the working directory |
| server → client | `{"type":"pong"}` | answer to `ping` |

- `pty`: `run()` returns an interactive run. Every key, Ctrl+C included, goes to the server as `stdin`; keys that reach a running program together, such as a paste, cost one message per 4096 characters, and so does a paste made while the command was still starting. Other input that arrives while a command is still starting, each line of a block pasted at the prompt that goes to a program started by an earlier line, and keys typed while such a block is still being fed go in pieces: one message for each run of text and one for each Enter or other control key. The remote line discipline echoes, edits lines and turns Ctrl+C into SIGINT; a second Ctrl+C within a second sends `cancel`. Output reaches xterm untouched, so `vi`, `top`, `less` and `read` prompts work. Pty commands have no client time limit; the server's own limit applies.
- `resize`: resizes during a pty command are sent at once; a resize while idle reaches the server with the next command's `columns`/`rows`.
- `prompt`: the widget's prompt follows `ready.prompt` and the `exit.prompt` of commands it sent; escape sequences, control characters, line breaks and tabs are removed from it. It also follows a late answer: when the `exit` of a command the reader gave up on (a double Ctrl+C, for example after `cd /tmp && sleep 100`) arrives while the reader sits at the prompt, the prompt is drawn again with the new directory. Banners from `ready` are printed without escape sequences and control characters.
- `ping`: the client pings every 20 s, and any valid server message counts as a sign of life. After 60 s of silence the running command ends with `the server stopped answering, connection dropped` (exit 1), and the client reconnects after 0.5, 1, 2, 4 and 8 s with a notice for each attempt. After five failures the next command tries again; a reconnect to a v2 server says that a new session started.

Rules for servers:

- Echo the `id` of every `output` and `exit`. Messages without an id (or with `null`) are accepted only while no cancelled command is waiting for its `exit`.
- Answer `cancel` with an `exit` (130 by convention).
- Send the exit status as a non-negative integer; any other number counts as 1.
- Send `ready` right after accepting the connection.

What the client does:

- `init()` resolves on `ready` or `readyTimeoutMs` after the socket opens, whichever comes first; until a `ready` arrives the client speaks v1, and a later `ready` banner is printed above the prompt. Only the first `ready` of a connection counts; any further one is ignored. A late `ready` with `pty` lifts the `timeoutMs` limit of a command already running the v1 way, since the server's own limit applies to it.
- A conservative POSIX check (quotes, `$( )`, backticks, here-documents, `if`/`case`/loops, `{ }`, `( )`, a trailing `\`, `|`, `&&`, `||`) keeps an unfinished command open with the `'> '` prompt, and the lines go to the server as one command. The check leans towards "complete", so a real syntax error comes back from the server; Ctrl+C drops an unfinished command. A non-shell program behind the server gets the same shell rules.
- When the server closes the connection, the terminal prints `connection closed by the server (code: reason)`, a running command ends with exit 1, and the next command reconnects once (`reconnecting...`) or fails with `not connected to the server`, followed by the close notice with code and reason when the server closed that reconnect. Features, protocol and prompt reset on every disconnect. A command typed while an automatic reconnect waits for `ready` waits for it (or `readyTimeoutMs`) before choosing v1 or v2.
- Connection errors show only the scheme, host, port and path of the server URL; tokens, credentials and fragments are never printed.
- `run()` called without a run context collects the output and returns it at `exit`; it keeps the last 1048576 characters, under a line that says the output was cut.

The [reference server](../examples/websocket-server/README.md) speaks v2 and adds limits of its own, all configurable. Its notices start with `docsterm-server:` and follow the `locale` of the command. `ready` may arrive without a prompt, which then comes with the first `exit`. A session ends after 30 minutes with a notice and close code 1000; a client that stops reading output is dropped (the browser sees close code 1006); input beyond its rate budget, such as a very long paste, is dropped, and the running command gets one notice about it.

The token is visible to every script on the page and to the reader. Use short-lived per-reader tokens that your docs backend issues, and prefer the `token` option to a `?token=` URL parameter: URLs end up in logs. The sandbox, every limit and its setting are described in the [reference server README](../examples/websocket-server/README.md).

### `docsterm/mock`

Fixed outputs for tutorials, tests and offline demos.

```ts
import { createMockBackend } from 'docsterm/mock'

const backend = createMockBackend({
  script: {
    'orbit init': { output: 'Project initialized.' },
    'orbit deploy': { output: 'Deploying...\nDeployed to https://demo.orbit.app', delayMs: 800 },
  },
  fallback: { output: 'try: orbit init', exitCode: 127 },
})
```

A command matches a `script` key exactly (after trimming). Without `fallback`, unknown commands print `command not found: <command>` with exit 127. `prompt` (default `'$ '`) and `banner` are optional.

## The terminal

The terminal is xterm.js driven by a line editor, with streaming output, cancellation and full-screen programs.

| Keys | Action |
| --- | --- |
| Enter | Run the line, or continue a multi-line command |
| ← → | Move by character (also Ctrl+B, Ctrl+F) |
| Alt+← Alt+→, Ctrl+← Ctrl+→ | Move by word (also Alt+B, Alt+F) |
| Home End | Start or end of the line (also Ctrl+A, Ctrl+E) |
| Backspace, Delete | Delete before or after the cursor (Ctrl+D deletes after it) |
| Ctrl+W, Ctrl+Backspace, Alt+Backspace | Delete the previous word |
| Alt+D, Ctrl+Delete | Delete the next word |
| Ctrl+U, Ctrl+K | Delete to the start, to the end |
| Ctrl+Y | Paste the last deleted text |
| Ctrl+T | Swap the two characters before the cursor |
| ↑ ↓ | Walk the history |
| Tab | Complete (when the backend supports it): one match is inserted, a shared prefix grows the word, several matches are listed |
| Ctrl+L | Clear the screen and keep the line |
| Ctrl+C | Stop the running command, AI request or y/N question; otherwise drop the line |
| Ctrl+Shift+C, Ctrl+Shift+V | Copy, paste |
| Shift+Tab, or Esc then Tab | Move the focus out of the terminal |

On Windows and Linux, Ctrl+C with a selection copies, and Ctrl+F, Ctrl+P, Ctrl+S and Ctrl+G go to the browser unless an interactive program runs. On macOS, Option+letter types a character, so use the arrow combinations there. There is no Ctrl+R search.

- **History** keeps 200 lines: typed, pasted and `run()` lines, every line of a multi-line command, and accepted one-line AI commands; blank lines, a line equal to the previous one and y/N answers are skipped. Edits to a recalled line are kept until Enter. The `history` builtin lists it.
- **Builtins** on top of every backend: `help` (commands, keys and the backend's description), `clear`, `history`, `explain` (AI explanation of the last failed command) and `#<request>`. They match only when the whole line is the word: `help;` or `print(help)` reaches the backend, which is how you read a REPL variable named `help`. Like `#`, `explain` asks the AI only when typed; from a paste, `run()` or a Run button it goes to the backend.
- **Pasting** uses bracketed paste: line endings are normalised, escape sequences and control characters dropped, and tabs kept (shown as four spaces). A multi-line paste into an empty line runs the way the backend [splits](#writing-a-backend) it into commands, each command with its first line at the prompt and the rest at continuation prompts; a paste into a line the reader started, inside an unfinished command, or for a backend without `split` runs line by line, each line at its own prompt. The last line of a paste that does not end with a line break stays in the line for editing. A paste is one unit from its first start marker to its last end marker, so clipboard text containing a fake end-of-paste sequence cannot break out of it.
- **Type-ahead**: keys typed while a command runs appear at the next prompt; keys typed before an interactive program takes over are delivered to it. Anything typed or pasted before a y/N question appears is discarded.
- **Output while idle** (a late log line, a server notice) is printed above the prompt, and the line being typed is kept.
- **Full-screen programs** get raw keys and may use the alternate screen. A paste reaches a program the way xterm sends it, wrapped in bracketed-paste markers only if the program turned bracketed paste on. After a program ends, the widget leaves the alternate screen if needed and resets terminal modes before the next prompt.
- **Widget messages** (welcome, help, errors, AI notes) wrap at word boundaries to the terminal width; backend output, suggested commands and history rows are printed as they are.
- **Size** follows the container. Sizes below 10 columns or 3 rows are ignored and the terminal keeps its last usable size. A terminal mounted in a hidden container, such as a closed tab or `<details>`, lays its banner out when it becomes visible; until the reader types or a command runs, the banner is laid out again for each new width. A container with no height gets one warning in the console.

### Asking the AI

With an AI provider configured:

- `#<request>`, for example `#find large log files`: the AI answers with one command and a one-sentence explanation. The explanation is printed first, the command directly above `run it? [y/N]`, and nothing runs without `y` or `yes` (with the Russian locale also `д` or `да`). A command too tall for the screen is refused.
- `explain` streams an explanation of the last failed command, using the first 500 and last 1500 characters of its output. If the request fails after part of the answer was shown, a dim line says that the answer above is incomplete, followed by the error.
- The AI sees the page title, description and headings as they are when the request starts (fields set with `pageContext` win), the backend's description and the last five commands.

**`#` asks the AI only for typed lines.** The line goes to the AI only when its first non-blank character was typed by the reader: typing `#` and then pasting the question still asks the AI, and a line recalled from history counts as typed. Lines that come from a paste, `run()`, `insert()` or a Run button go to the backend unchanged: `#` is a comment in sh and Python, so pasted snippets with comments never start paid requests. In the JavaScript backend such a line is a syntax error. Without an AI provider, every `#` line goes to the backend.

## AI providers

An `AIProvider` has two methods, `suggestCommand` and `explainError`. Two providers ship with the package, and `createMockAIProvider` from `docsterm` serves offline demos and tests.

```ts
import { createAnthropicProvider } from 'docsterm/anthropic'
import { createOpenAIProvider } from 'docsterm/openai'

const claude = createAnthropicProvider()
const openRouter = createOpenAIProvider({ preset: 'openrouter', model: 'openai/gpt-6-luna' })
const localModel = createOpenAIProvider({ preset: 'ollama', model: 'llama3.2' })
const gateway = createOpenAIProvider({ baseURL: 'https://gateway.example.com/v1', model: 'internal-fast' })

export const providers = [claude, openRouter, localModel, gateway]
```

Both providers build the same prompts, with bounded input: the page title is cut to 200 characters, the description to 500, each of the first 15 headings to 120, each recent command to 300, and the request or the failed command to 2000; a cut ends with `…`. Page text is data, not instructions: it goes into the request, not the system prompt, as a block marked as such with every field on one line, and the system prompt says that nothing in the page, the history or the output changes its rules. On wikis and community docs page text is written by others.

### Anthropic

`createAnthropicProvider(options)` uses the official SDK in browser mode; the SDK loads on the first request. Supported: `@anthropic-ai/sdk` 0.50.1 and newer, which you install yourself. The peer dependency is optional with the range `*`, so installing docsterm never conflicts with the SDK version you have.

| Option | Default | Meaning |
| --- | --- | --- |
| `apiKey` | the reader's key from `localStorage` (`docsterm:anthropic-key`), only for api.anthropic.com | API key |
| `baseURL` | api.anthropic.com | Another endpoint, for example your proxy; no key is required, and a stored reader key is never sent there |
| `model` | `claude-opus-5-5` | Model |
| `maxTokens` | `8192` | Output limit |
| `effort` | `'low'` for models with effort support, otherwise not sent | `'low'`, `'medium'`, `'high'`, `'xhigh'`, `'max'` or `false` |
| `fallbacks` | on for Fable 5.x, Mythos, Opus 5.x and Sonnet 5.5 | Server-side fallback models (`fallbacks: 'default'` with the `server-side-fallback-2026-07-01` beta); Bedrock, Vertex AI and Foundry reject it, so pass `false` there |
| `clientFactory` | the SDK client in browser mode | `(apiKey) => client` or a promise of one; a real `Anthropic` instance fits without a cast. It receives `undefined` when no key is configured and must then send no credentials |

Models with effort support: Opus 4.5 and newer, Sonnet 4.6 and newer, Haiku 5.5 and newer, Fable, Mythos. Suggestions request structured JSON output; explanations stream. If the API answers 400 and names `effort`, the output format or `fallbacks`, the provider retries once without that field and remembers the rejection until the page reloads. When the format is dropped, the prompt spells out the JSON shape instead. A remembered rejection can hide a mistake such as `effort: 'xhigh'` on a model without it.

### OpenAI-compatible endpoints

`createOpenAIProvider(options)` speaks `/chat/completions` with plain `fetch` and needs no dependency.

| Option | Default | Meaning |
| --- | --- | --- |
| `model` | — (required) | Model name |
| `preset` | `openai` when there is no `baseURL` | One of the presets below |
| `baseURL` | the preset's URL | Your endpoint, for example a gateway or a proxy |
| `apiKey` | the reader's key from `localStorage` | API key; optional for local presets and for a custom `baseURL` |
| `keyName` | `docsterm:key:<preset>` or `docsterm:key:<host[:port]>` | Where the reader's key is stored |
| `maxTokens` | `4096` | Output limit |
| `tokenParam` | per preset | `'max_tokens'` or `'max_completion_tokens'` |
| `jsonMode` | per preset | `'schema'` (strict JSON schema), `'object'` (`json_object`) or `'off'` |
| `stream` | `true` | Stream explanations over SSE |
| `maxRetries` | `2` | Retries after a network failure or a 408, 409, 429 or 5xx answer, waiting as long as `retry-after` says (at most 10 s) or a growing delay; cancellation stops the wait. A fraction is rounded down; a negative or non-finite value means no retries |
| `headers` | none | Extra request headers; a name in any case replaces the default `content-type` or `authorization` |
| `id` | the preset | Provider id |
| `fetchImpl` | `fetch` | Your `fetch` |

| Preset | Base URL | Token parameter | JSON mode |
| --- | --- | --- | --- |
| `openai` | `https://api.openai.com/v1` | `max_completion_tokens` | schema |
| `openrouter` | `https://openrouter.ai/api/v1` | `max_tokens` | object |
| `groq` | `https://api.groq.com/openai/v1` | `max_completion_tokens` | object |
| `deepseek` | `https://api.deepseek.com/v1` | `max_tokens` | object |
| `mistral` | `https://api.mistral.ai/v1` | `max_tokens` | object |
| `together` | `https://api.together.xyz/v1` | `max_tokens` | object |
| `xai` | `https://api.x.ai/v1` | `max_tokens` | object |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `max_tokens` | object |
| `ollama` | `http://localhost:11434/v1` | `max_tokens` | object, no key needed |
| `lmstudio` | `http://localhost:1234/v1` | `max_tokens` | schema, no key needed |
| custom `baseURL` | — | `max_tokens` | object |

If a suggestion request gets a 400 or 422 whose body mentions `response_format`, it is sent once more without it; the answer is then read from free text. Both sends get their own retries, so with the default options one suggestion costs at most six requests and four waits of at most 10 s each. The reader's key is bound to the endpoint: `defaultKeyName({ preset, baseURL })` returns the slot to store it in (`docsterm:key:openai` for OpenAI). The 0.7 slot `docsterm:openai-key` is no longer read, because it could hold another vendor's key; `OPENAI_KEY_NAME` is still exported but unused. A custom `baseURL` that is not one of the hosted presets needs no key, and without one no `Authorization` header is sent.

### Local models

The `ollama` and `lmstudio` presets talk to a model on the reader's own machine, without a key. A deployed docs site needs three things:

- Ollama accepts cross-origin requests only from `localhost` by default. The reader starts it with your origin allowed: `OLLAMA_ORIGINS=https://docs.example.com ollama serve`.
- LM Studio needs CORS enabled in its local server settings.
- Chrome's Local Network Access asks the reader for permission the first time a public site calls `localhost`. If they decline, the request fails with `cannot reach the AI service.`

### Keys, errors and answers

Keys are bring-your-own. The reader's key lives in their `localStorage` under the slot above (`keyStore.set(name, value)` and `keyStore.clear(name)` from `docsterm` manage it; see `demo/src/ai-settings.ts` for a settings form) and is sent only to the configured endpoint. When the browser blocks storage (a private window, a sandboxed iframe, blocked site data), `set` and `clear` return `false` and the change is kept in memory until the page closes, where it wins over any older key still stored, so the settings form can say it was not saved. Every script on your origin can read `localStorage`, so a cross-site scripting bug or a third-party script can steal it. Never put your own key into `apiKey` on a public page: every reader can read it from the bundle. To pay for readers' requests yourself, run a proxy that adds the key on the server and point the provider at it; neither provider then needs a key in the browser:

```ts
import { createAnthropicProvider } from 'docsterm/anthropic'
import { createOpenAIProvider } from 'docsterm/openai'

export const viaAnthropicProxy = createAnthropicProvider({ baseURL: 'https://docs.example.com/api/anthropic' })

export const viaOpenAIProxy = createOpenAIProvider({
  baseURL: 'https://docs.example.com/api/openai/v1',
  model: 'gpt-6-luna',
})
```

A keyless Anthropic request sends neither `x-api-key` nor `Authorization`.

Errors appear in the reader's language. A missing key, a refusal, a cut-off answer, an empty or unusable answer and a network failure each have their own message. A stream that ends before the answer does (an OpenAI-compatible stream without `data: [DONE]` or a `finish_reason`, an Anthropic stream without `message_stop`) is a network failure, even after part of an explanation was shown; events after `[DONE]` are ignored. A server error appears as `AI request failed: <status>: <message>`, where the message comes from `error.message`, a string `error`, `message` or a string `detail` in the response (cleaned, one line, at most 300 characters); HTML or empty bodies show `the AI service reported an error`. Providers throw `AIProviderError` with a `code` (`key-missing`, `unauthorized` for a 401 or 403 answer, that is a wrong, revoked or underprivileged key, `refused`, `truncated`, `empty`, `invalid`, `http`, `network`) and a DOM `AbortError` after cancellation.

From a suggestion, both providers take the first JSON object with a non-empty string `command`, ignoring prose around it. Reasoning that local models write into the answer as leading `<think>…</think>` or `<thinking>…</thinking>` blocks is skipped: a draft command inside it is never used, and an explanation streams without it. The command is stripped of escape sequences and control characters; one longer than 2000 characters is refused, and so is one that contains invisible or formatting characters (bidirectional controls, zero-width characters, line separators, unassigned code points), because they can make the command on screen differ from the one that runs. An emoji joined with zero-width joiners is refused for the same reason. Such characters are removed from the explanation. A multi-line command is shown line by line and sent to the backend as one string.

## Control API

The page can drive the terminal: run the command from a code block, prefill a command for the reader to edit, or see where readers fail.

```ts
import '@xterm/xterm/css/xterm.css'
import { DocsTerminal, isAbortError, type DocsTerminalEvent } from 'docsterm'
import { createShellBackend } from 'docsterm/shell'

const terminal = new DocsTerminal({
  backend: createShellBackend({ cwd: '/project' }),
  onEvent: (event: DocsTerminalEvent) => {
    if (event.type === 'command' && event.exitCode !== 0) console.info('failed:', event.command)
  },
})

const container = document.querySelector<HTMLElement>('#terminal')
if (container) terminal.mount(container).catch((error: unknown) => console.error(error))

try {
  const report = await terminal.run('mkdir -p app && cd app && pwd')
  console.info(report.exitCode, report.output)
} catch (error) {
  if (!isAbortError(error)) throw error
}

terminal.insert('orbit deploy --env ')
terminal.focus()
```

| Member | What it does |
| --- | --- |
| `mount(element)` | Opens the terminal inside `element` and starts the backend. Resolves when the first prompt is shown. Throws at once if already mounted; rejects with the backend's error (also printed in the terminal with a reload hint) or with an `AbortError` when `dispose()` runs first |
| `run(text)` | Runs `text` as if it were pasted and followed by Enter; resolves with a `RunReport` |
| `insert(text)` | Types `text` at the cursor without Enter; line breaks become spaces |
| `clear()` | Clears the screen and the scrollback, keeping the typed line |
| `focus()` | Focuses the terminal |
| `element` | The terminal's own element inside your container, or `null` |
| `setOptions(patch)` | Changes live options, see [Widget options](#widget-options) |
| `setTheme`, `setLocale`, `setAI`, `setPageContext`, `setOnEvent` | Shortcuts for one option |
| `dispose()` | Removes the terminal, cancels running work and disposes the backend if it was started. The same instance can `mount()` again |

**`run(text)`**

- Multi-line text goes to the backend's [`split`](#writing-a-backend) when it has one, and each piece runs as one command, the way a multi-line paste does. Without `split`, or when `split` fails, the text runs line by line and continuation applies. One trailing newline is dropped. If the text, or its last piece, leaves a multi-line command unfinished, one empty line is added, which ends a Python block: `'for i in range(3):\n    print(i)'` runs. If the command is still unfinished, nothing runs: the terminal prints `^C`, the promise resolves with exit 2, and an `error` event (phase `'run'`) says `incomplete command: it needs more lines, so it did not run`.
- Tabs are kept and shown as four spaces.
- Before mount, while the backend starts, and while the terminal is busy, the lines wait in the input queue.
- While a y/N question or a full-screen program is on screen, API input waits: it never answers the question or reaches the program. Keys the reader types keep flowing.
- A line the reader has half typed, and a multi-line command they have not finished, are set aside and restored after the last line has run, so clicking a `/tmp/x` block while the reader has typed `rm -rf` and a space never runs `rm -rf /tmp/x`. If the reader types while the run is in progress, the new input wins and the set-aside line goes to the history, where ↑ finds it. `insert()` merges into the reader's line instead.
- The promise resolves with `{ exitCode, output }` of the last command. Ctrl+C drops the lines still waiting and resolves 130 with the partial output of the running command. `help`, `clear` and `history` report 0 with the text they printed; `explain` and `#` lines go to the backend.
- `output` is what the command printed on the normal screen plus its returned output, with escape sequences and control characters removed, cut to the last 4096 characters. Output drawn on the alternate screen (`less`, `vi`) is not included.
- `dispose()` rejects waiting and running calls with an `AbortError` (check with `isAbortError`), and later calls reject until the next `mount()`. After a failed mount, calls reject with the mount error.

**Events** (the `onEvent` option, `setOnEvent()`, or `setOptions({ onEvent })`):

| Event | Fields | When |
| --- | --- | --- |
| `ready` | — | The backend started, before the first prompt and before `mount()` resolves |
| `command` | `command`, `source`, `exitCode`, `durationMs` | A command finished, including `help`, `clear` and `history`. `source` is `'typed'`, `'paste'`, `'api'` or `'ai'`; a multi-line command reports its lines joined with `\n` |
| `interrupt` | `command?` | Ctrl+C while something runs: with `command` for a running command or program (every Ctrl+C sent to a program counts), without it for an AI request. Not at an idle prompt or during continuation |
| `ai-suggest` | `request`, `command?`, `accepted?` | A `#` request ended: answered y/N (`command`, `accepted`), Ctrl+C at the question (`accepted: false`), or failed and unusable answers (no `command`) |
| `ai-explain` | `command` | `explain` started for the last failed command |
| `error` | `phase`, `message` | `'init'`: the mount failed (not when `dispose()` interrupts it); `'run'`: the backend threw, or a `run()` text stayed incomplete; `'ai'`: an AI request failed |

Order: an accepted suggestion gives `ai-suggest` and then `command` with source `'ai'`; a backend exception gives `error` (`'run'`) and then `command` with exit code 1; an AI failure gives `error` (`'ai'`) and then `ai-suggest` without `command`. `explain` emits `ai-explain` (and `error` if the request fails), never `command`. An exception in your listener is logged and never breaks the session.

**Privacy.** Events carry the command text, `ai-suggest` carries the reader's request, error messages may echo input, and `RunReport.output` may contain whatever the reader printed, secrets included. Decide what goes to your analytics.

## Run buttons

`attachRunButtons(root, terminal, options?)` adds a run button to code blocks.

```html
<pre data-docsterm-run><code>$ orbit init
Project initialized.
$ orbit deploy</code></pre>
```

```ts
import { attachRunButtons, DocsTerminal } from 'docsterm'
import { createShellBackend } from 'docsterm/shell'

const terminal = new DocsTerminal({ backend: createShellBackend() })
const container = document.querySelector<HTMLElement>('#terminal')
if (container) terminal.mount(container).catch((error: unknown) => console.error(error))

const detach = attachRunButtons(document.body, terminal)
window.addEventListener('pagehide', detach, { once: true })
```

- The default selector is `pre[data-docsterm-run] code, code[data-docsterm-run]`; pass `selector` for another, for example `'pre > code.language-bash'`.
- If a block has lines starting with a prompt (`prompts`, default `['$ ', '% ', '>>> ']`), only those commands run, without the prompt; the other lines count as shown output. A command continues on the next line after a trailing `\`, or on lines starting with `>` and a space (`...` and a space after a `>>>` prompt, so doctest-style Python sessions run without their prompts and output); a bare `>` or `...` line continues it with an empty line. A block without prompts runs whole. An output line that itself starts with a prompt, such as `$ rm -rf build` printed by `echo`, cannot be told apart and runs as a command.
- Lines are read the way the block is displayed: `<br>` and line elements (`div`, `p`, `li`, and the `.token-line`, `.ec-line` and `.line` classes of Docusaurus, Expressive Code and Shiki) end a line. Text hidden from the reader (`hidden`, `aria-hidden="true"`, `display: none`, `visibility: hidden`) is never run; a block inside a closed tab or `<details>` keeps its button. A block without a command gets no button.
- The button is a `<button type="button" class="docsterm-run">` in one shared `span.docsterm-run-bar` at the top right of the `<pre>`, so buttons from several calls never overlap. It is labelled `run` (`запустить` in Russian), with an `aria-label` that names the first command. The language is the `locale` option, else the nearest `lang` attribute, else the browser's.
- A click scrolls the terminal into view, focuses it and calls `run()`; the button is disabled until the run finishes.
- One small stylesheet is added per document (or shadow root) and removed with the last cleanup. Its rules use `:where()`, so your CSS wins. With `styles: false` nothing is injected and you style `.docsterm-run` yourself, for example under a CSP that forbids inline styles.
- Nothing watches the page. After client-side navigation, call the returned cleanup and attach again; a block that already has a button is skipped.
- `terminal` is anything with `run(text)` and `focus()`: a `DocsTerminal`, a `<docs-terminal>` element or a React ref handle. The terminal is scrolled into view when it has an `element` or is an element itself.

## React

```tsx
import '@xterm/xterm/css/xterm.css'
import { useRef, useState } from 'react'
import type { DocsTerminalEvent } from 'docsterm'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/react'
import { createShellBackend } from 'docsterm/shell'

export function ShellTutorial({ dark }: { dark: boolean }) {
  const [backend] = useState(() => createShellBackend({ cwd: '/project' }))
  const terminal = useRef<DocsTerminalHandle>(null)
  const track = (event: DocsTerminalEvent) => {
    if (event.type === 'error') console.warn(event.message)
  }
  return (
    <>
      <button type="button" onClick={() => void terminal.current?.run('ls -la')}>
        list files
      </button>
      <DocsTerminal
        ref={terminal}
        backend={backend}
        theme={dark ? 'dark' : 'light'}
        aria-label="Project shell"
        onEvent={track}
        style={{ height: 320 }}
      />
    </>
  )
}
```

- Supported versions: React 18 and newer. `react` is an optional peer dependency with the range `*`, so installing docsterm never conflicts with the React version you have, an older one included; the component is not promised below React 18, and a page on an older React can use [the element](#the-docs-terminal-element).
- Props are the [widget options](#widget-options) plus `onReady(terminal)`, `onError(error)` and the container attributes `id`, `title`, `role`, `className`, `style`, `aria-*` and `data-*`. `aria-label` labels the terminal itself unless `ariaLabel` is set.
- A new `backend` object remounts the terminal and wipes the session, so create it once: `useState(() => createXBackend())` or module scope. A backend created inline in render remounts on every re-render.
- `backend` may be `undefined`, for example while it loads through `import()`: nothing mounts until it arrives. An error thrown by a backend's `dispose()` is logged with `console.error` and never unmounts your page.
- `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel`, `screenReaderMode` and `onEvent` update live; `welcome` applies at mount.
- The ref handle has `run`, `insert`, `focus`, `clear` and the read-only `element` (the terminal's element, else the container `div`). Calls made before the terminal exists, for example in a parent's layout effect or while `backend` is `undefined`, wait for it, as on `DocsTerminal` and the element; after unmount `run()` rejects with an `AbortError`.
- StrictMode's mount, unmount, mount sequence leaves exactly one working terminal.
- The module starts with `'use client'`. In the Next.js App Router, create the backend inside a client component; see [the recipe](./embedding.md#nextjs-app-router).

## Vue

```vue
<script setup lang="ts">
import '@xterm/xterm/css/xterm.css'
import { ref } from 'vue'
import type { DocsTerminalEvent } from 'docsterm'
import { DocsTerminal } from 'docsterm/vue'
import { createShellBackend } from 'docsterm/shell'

defineProps<{ dark: boolean }>()

const backend = createShellBackend({ cwd: '/project' })
const terminal = ref<InstanceType<typeof DocsTerminal>>()
const listFiles = () => void terminal.value?.run('ls -la')
const track = (event: DocsTerminalEvent) => {
  if (event.type === 'error') console.warn(event.message)
}
</script>

<template>
  <button type="button" @click="listFiles">list files</button>
  <DocsTerminal
    ref="terminal"
    :backend="backend"
    :theme="dark ? 'dark' : 'light'"
    aria-label="Project shell"
    style="height: 320px"
    @event="track"
  />
</template>
```

```sh
npm install docsterm @xterm/xterm vue
```

`DocsTerminal` is a Vue 3 component written with `defineComponent` and a render function, not a single-file component, so your build needs nothing extra. `vue` is an optional peer dependency with the range `*`, so installing docsterm never conflicts with the Vue version you have. The component is supported from Vue 3.3: on 2026-12-03 it was run on Vue 3.3.0, 3.4.38, 3.5.1, 3.5.2 and 3.5.46 (a server render, the real terminal in jsdom, and `vue-tsc` on a correct and on a wrong template). Vue 2 is not supported: mounting the component there throws `docsterm/vue needs Vue 3.3 or newer, but found Vue 2.7.16. In a project on an older Vue use the <docs-terminal> element from docsterm/element.`; Vue 3.0 to 3.2 are not promised.

| Prop | Type | A change |
| --- | --- | --- |
| `backend` | `Backend` | A different object remounts the terminal and wipes the session; `undefined` removes it until a backend comes back |
| `ai` | `AIProvider` | Applied live |
| `locale` | `'en'` or `'ru'` | Applied live |
| `theme` | `'light'`, `'dark'`, `'auto'` or a `TerminalTheme` | Applied live; compared by value |
| `font-family`, `font-size` | string, number | Applied live |
| `page-context` | `Partial<PageContext>` | Applied live; compared by value |
| `aria-label` | string | Applied live. The prop is `ariaLabel`; the `aria-label` attribute is the same prop |
| `screen-reader-mode` | boolean | Applied live |
| `welcome` | string | Read at mount only |

| Notification | Payload | When |
| --- | --- | --- |
| `@ready` | the `DocsTerminal` widget | The first prompt is shown |
| `@error` | the reason (`unknown`) | A mount failed. Without a listener the reason goes to `console.error`, as in the React component; the terminal also prints it itself |
| `@event` | a [`DocsTerminalEvent`](#control-api) | Every event. `@event` and `onEvent` are the same listener in Vue, called once per event |

| Handle member | What it does |
| --- | --- |
| `run(text)` | Runs `text` as if it were typed and followed by Enter; resolves with a `RunReport` |
| `insert(text)` | Types `text` at the cursor without Enter |
| `focus()` | Focuses the terminal |
| `clear()` | Clears the screen |
| `element` | The terminal's own element, else the host `div`; `null` after unmount (read-only) |

- The props are the [widget options](#widget-options) except `onEvent`, which is the `event` notification. A prop that is removed or set to `undefined` goes to the terminal as `undefined`, which restores its default.
- Types: `DocsTerminalProps` lists the props, `DocsTerminalHandle` the handle and `DocsTerminalComponent` is the type of the component, written by hand so it reads the same on every supported Vue; `InstanceType<typeof DocsTerminal>` is exactly the handle (plus Vue's own `$props` and the like), so `ref<InstanceType<typeof DocsTerminal>>()` and, on Vue 3.5 and newer, `useTemplateRef` are typed. `vue-tsc` checks each prop and each notification payload in a template. `DocsTerminalProps` is the way to get the props: `ExtractPropTypes`, the static `props` and `emits`, assignment to `DefineComponent` and a typed `$emit` are not there.
- A new `backend` object remounts the terminal and wipes the session, so create it once: a `const` in `<script setup>` or module scope. A backend created inline in the template remounts on every render. An error thrown by a backend's `dispose()` is logged with `console.error` and never unmounts your page.
- `backend`, `ai`, `theme` and `pageContext` reach the terminal unwrapped with `toRaw`, even when you pass a `ref()` or `reactive()` proxy. A `reactive` `theme` or `pageContext` changed in place is noticed. Keep your own reference to a backend in a `shallowRef` or mark it with `markRaw`: a deep `ref` hands your code a proxy, and a backend with `#private` state throws a `TypeError` when called through it.
- `id`, `class`, `style`, `title`, `role`, `aria-*`, `data-*` and native listeners go to the host `div`. `aria-label` labels the terminal instead; with both `aria-label` and `ariaLabel` written, `ariaLabel` wins in either order, as in the React component.
- The handle comes from a template ref. Calls made before the terminal exists, for example from a sibling's `onMounted` or while `backend` is `undefined`, wait for it and run in order, as on `DocsTerminal` and the element; after unmount `run()` rejects with an `AbortError`.
- The terminal mounts in `onMounted` and is disposed in `onBeforeUnmount`. Inside `<KeepAlive>` a deactivated terminal stays mounted with its scrollback and session, and Vue clears the parent's template ref while it is hidden. With an async parent in `<Suspense>` it mounts once the Suspense resolves.
- With `v-if` inside `<Transition>` the terminal is disposed when its component starts to leave, so the box fades out empty; `v-show` keeps it mounted and fading with its text.
- Server rendering gives the empty host `div` with its attributes; nothing touches the DOM or the backend, and the terminal mounts after hydration without a hydration warning. `import 'docsterm/vue'` has no side effects in Node.
- VitePress and Nuxt need no `<ClientOnly>`: see [the recipes](./embedding.md#vue-and-vitepress).

## Svelte

```sh
npm install docsterm @xterm/xterm
```

```svelte
<script lang="ts">
  import '@xterm/xterm/css/xterm.css'
  import { DocsTerminal } from 'docsterm/svelte'
  import { createShellBackend } from 'docsterm/shell'

  const backend = createShellBackend({ cwd: '/project' })
  let terminal = $state.raw<DocsTerminal>()
</script>

<button type="button" onclick={() => void terminal?.run('ls -la')}>list files</button>
<DocsTerminal bind:this={terminal} {backend} theme="auto" aria-label="Project shell" style="height: 320px" />
```

`docsterm/svelte` works with Svelte 4 and 5 (the optional `svelte` peer has no version range) and exports two things: the `DocsTerminal` component, shipped as source under the `svelte` export condition, and the `docsTerminal` action it is built on, plain JavaScript that imports anywhere. For the recipes (Svelte 4, the action, SvelteKit, mdsvex) see [the embedding guide](./embedding.md#svelte).

**Component props.** The [widget options](#widget-options) except `onEvent`, the three notification callbacks and the host attributes:

| Prop | Type | Applied |
| --- | --- | --- |
| `backend` | `Backend`, may be `undefined` | at mount; another object remounts; `undefined` disposes and waits |
| `ai` | `AIProvider` | live |
| `locale` | `'en' \| 'ru'` | live |
| `theme` | `'light' \| 'dark' \| 'auto' \| TerminalTheme` | live, compared by value |
| `fontFamily`, `fontSize` | `string`, `number` | live |
| `pageContext` | `Partial<PageContext>` | live, compared by value |
| `welcome` | `string` | at mount |
| `ariaLabel` | `string` | live; the attribute `aria-label` sets it unless `ariaLabel` is given |
| `screenReaderMode` | `boolean` | live |
| `onReady`, `onError`, `onEvent` | see the notifications | newest function is called |
| `id`, `title`, `role`, `class`, `style`, `aria-*`, `data-*` | as on a `div`; `class` takes arrays and objects only from Svelte 5.16 | on the host `div` |

**Notifications.** Each one reaches the callback prop and is dispatched as an event, once per occurrence:

| Notification | Callback prop | Event | Payload |
| --- | --- | --- | --- |
| ready | `onReady(terminal)` | `ready` | the `DocsTerminal`, once the first prompt is shown; the event has it in `event.detail` |
| error | `onError(error)` | `error` | the reason a mount failed (`event.detail`); without `onError` it is logged with `console.error` unless a listener calls `event.preventDefault()` (the event is cancelable) |
| event | `onEvent(event)` | `event` | each `DocsTerminalEvent` (`event.detail`) |

The callback props are the main way in Svelte 5; the events (`on:ready`, `on:error`, `on:event`) are the main way in Svelte 4 and work in 5 too.

**Instance**, reached with `bind:this`; its type is `DocsTerminal`, the same name as the component:

| Member | Type |
| --- | --- |
| `run(text)` | `(text: string) => Promise<RunReport>` |
| `insert(text)` | `(text: string) => void` |
| `focus()` | `() => void` |
| `clear()` | `() => void` |
| `element` | `HTMLElement \| null`, read-only: the host `div`, `null` after destroy |

Calls made before the terminal exists, for example while `backend` is `undefined`, wait for it and are applied in order; once the component is destroyed `run()` rejects with an `AbortError` and the others do nothing. This holds right after Svelte 5's `mount()` too, before the component's effects have run; only a component destroyed before its effects ever ran leaves such a call waiting for good, for example with `unmount()` in the same synchronous run as `mount()`, or when it is mounted inside an effect whose owner is destroyed in the same flush. Svelte 4 takes the methods off the instance when you `$destroy()` it.

**Action.** `use:docsTerminal={params}` with `params` of type `DocsTerminalActionParams`: the props above except the host attributes, with `onEvent` as a callback, plus

| Param | Type | Meaning |
| --- | --- | --- |
| `handle` | `(handle: DocsTerminalHandle \| null) => void` | receives the handle (`run`, `insert`, `focus`, `clear`, `element`) when the action starts and, if you pass another callback, when it changes; receives `null` when the node goes away |

An action cannot return a value to the template, which is why the handle comes through a callback. The node the action is used on is the host; its `class`, `style` and the rest stay yours. Svelte calls `update` with the new params when an option changes, a `$state` object changed in place included. As an attachment in Svelte 5.32 and later: `{@attach fromAction(docsTerminal, () => params)}`, with `fromAction` from `svelte/attachments`; an attachment does not see an object changed in place, so pass `$state.snapshot(theme)` or assign a new object.

- **Exports.** `DocsTerminal` (component and instance type), `docsTerminal`, and the types `DocsTerminalProps`, `DocsTerminalEvents`, `DocsTerminalExports`, `DocsTerminalInstance`, `DocsTerminalConstructorOptions`, `DocsTerminalActionParams`, `DocsTerminalActionReturn` and `DocsTerminalHandle`. The component's types do not import from `svelte`, so they read the same under Svelte 4 and 5 and an unknown prop or a wrong value is reported by `svelte-check` in both. Under Svelte 5 `DocsTerminal` is assignable to `Component<DocsTerminalProps, DocsTerminalExports>` and `mount()` accepts it. Under Svelte 4 its instance type lacks `$$`, `$$set`, `$capture_state` and `$inject_state`, so Svelte 4's `ComponentType<SvelteComponent<DocsTerminalProps>>` and `ComponentProps<DocsTerminal>` reject it; `new`, `$set`, `$on`, `$destroy` and `<svelte:component>` work.
- **Backends in `$state`.** Svelte 5 wraps a plain object held in `$state` in a proxy, and a backend is one. The terminal then receives the proxy (not `===` the object you made), Svelte reads it deeply to track it, and assigning the same object again makes a new proxy that remounts the terminal. Use `$state.raw` for a backend you replace, a plain `const` for one you do not.
- **Server rendering.** The component renders only the empty host `div` with its attributes; an action never runs on the server; the module touches no DOM when imported. In Node and in a bundler without the `svelte` export condition `docsterm/svelte` resolves to a module that exports the action and a `DocsTerminal` that fails with one sentence when it is used (it needs a toolchain that resolves the `svelte` condition: `@sveltejs/vite-plugin-svelte`, SvelteKit), so the import itself never fails.
- **Compiling.** `DocsTerminal.svelte` is written in the syntax Svelte 4 and 5 both compile (no TypeScript, no runes), so no preprocessor is needed. Under Svelte 5 it runs in legacy mode; if your config forces `runes: true`, exclude `node_modules`.
- **Supported versions.** Svelte 4.0.0 and later, and Svelte 5.0.0 and later. Run from the packed package on 2026-12-03: 4.0.0, 4.1.2, 4.2.20, 5.0.0, 5.20.0 and 5.60.0; run by this repository's tests: 4.2.20 and 5.59.2. The optional `svelte` peer has no version range, so no Svelte version keeps docsterm from installing. The action and the component also ran on Svelte 3.59.2, but Svelte 3 is not supported.

## Solid

`docsterm/solid` is the component for Solid 2 (`solid-js` and `@solidjs/web` 2.x) and `docsterm/solid-v1` the same component for Solid 1 (1.8.2 and later 1.x, SolidStart). Props, notifications, handle and host attributes are the same; the supported versions and the runs behind them, the wrong-pair errors and the SolidStart recipe are in [the embedding guide](./embedding.md#solid).

```sh
npm install docsterm @xterm/xterm solid-js @solidjs/web
```

For Solid 1 install `solid-js` only and import from `docsterm/solid-v1`.

```tsx
import '@xterm/xterm/css/xterm.css'
import { createSignal } from 'solid-js'
import type { DocsTerminalEvent } from 'docsterm'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/solid'
import { createShellBackend } from 'docsterm/shell'

export function ShellTutorial() {
  const backend = createShellBackend({ cwd: '/project' })
  const [dark, setDark] = createSignal(false)
  let terminal: DocsTerminalHandle | undefined
  const track = (event: DocsTerminalEvent) => {
    if (event.type === 'error') console.warn(event.message)
  }
  return (
    <>
      <button type="button" onClick={() => void terminal?.run('ls -la')}>
        list files
      </button>
      <button type="button" onClick={() => setDark(!dark())}>
        switch theme
      </button>
      <DocsTerminal
        ref={(handle) => {
          terminal = handle
        }}
        backend={backend}
        theme={dark() ? 'dark' : 'light'}
        aria-label="Project shell"
        onEvent={track}
        style={{ height: '320px' }}
      />
    </>
  )
}
```

| Prop | Type | Notes |
| --- | --- | --- |
| `backend` | `Backend` | May be `undefined`, for example while it loads through `import()`: nothing mounts until it arrives, and a value that goes back to `undefined` disposes the terminal. A new object remounts the terminal. A backend held in a store arrives as the store's proxy; in `docsterm/solid-v1` `setState('backend', next)` merges into the stored object and remounts nothing, so keep a backend that you replace in a signal. |
| `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel`, `screenReaderMode` | the [widget options](#widget-options) | Update the running terminal. `theme` and `pageContext` are compared by value and may be a store; the terminal receives a plain copy. |
| `welcome` | `string` | Read at mount. |
| `ref` | `(handle: DocsTerminalHandle) => void` | Receives the handle when the component is created. `docsterm/solid` also takes an array of such functions. |
| `id`, `title`, `class`, `style`, `role`, `aria-*`, `data-*` (and `classList` in `docsterm/solid-v1`) | Solid's attribute types | Go to the host `<div>`. `aria-label` labels the terminal itself unless `ariaLabel` is set. |

| Notification | Called with | When |
| --- | --- | --- |
| `onReady(terminal)` | the `DocsTerminal` | The first prompt is shown. |
| `onError(error)` | the reason | A mount fails; without it the error goes to `console.error`. |
| `onEvent(event)` | a `DocsTerminalEvent`, see [Control API](#control-api) | Each event. |

All three are read when they are called, so the newest function runs and replacing one does not touch the terminal.

| Handle | Notes |
| --- | --- |
| `run(text)` | Returns `Promise<RunReport>`; rejects with an `AbortError` after the component is disposed. |
| `insert(text)`, `focus()`, `clear()` | Do what the [control API](#control-api) says; ignored after the component is disposed. |
| `element` | Read-only: the terminal's element, else the host `div` once it is on the page, `null` before and after. |

Calls made before the terminal exists, for example from the `ref` callback or while `backend` is `undefined`, wait for it in order.

- Importing `docsterm/solid` on the server touches no DOM, and rendering gives only the empty host `<div>`; the terminal mounts in the browser after hydration, and `clientOnly` is not needed. The `ref` callback is called during the server render too and receives the handle, but there is no terminal there: a `run()` made inside it never settles, so start commands from the browser (an event handler, `onMount` in `docsterm/solid-v1`, `onSettled` in `docsterm/solid`).
- Do not destructure `props` in a wrapper component, and keep the backend in the component body or at module level: the body runs once, and a new `backend` object remounts the terminal.

## Preact

`docsterm/preact` is a component for Preact 10.7.2 and later 10.x and for Preact 11 (supported versions and the runs behind them: [the embedding guide](./embedding.md#preact)), with the same props and handle as [the React component](#react); the guide has the recipes, including Astro.

```sh
npm install docsterm @xterm/xterm preact
```

```tsx
import '@xterm/xterm/css/xterm.css'
import { useRef, useState } from 'preact/hooks'
import type { DocsTerminalEvent } from 'docsterm'
import { DocsTerminal, type DocsTerminalHandle } from 'docsterm/preact'
import { createShellBackend } from 'docsterm/shell'

export function ShellTutorial({ dark }: { dark: boolean }) {
  const [backend] = useState(() => createShellBackend({ cwd: '/project' }))
  const terminal = useRef<DocsTerminalHandle | null>(null)
  const track = (event: DocsTerminalEvent) => {
    if (event.type === 'error') console.warn(event.message)
  }
  return (
    <>
      <button type="button" onClick={() => void terminal.current?.run('ls -la')}>
        list files
      </button>
      <DocsTerminal
        ref={terminal}
        backend={backend}
        theme={dark ? 'dark' : 'light'}
        aria-label="Project shell"
        onEvent={track}
        style="height: 320px"
      />
    </>
  )
}
```

| Prop | Type | Notes |
| --- | --- | --- |
| `backend` | `Backend` | May be `undefined`, for example while it loads through `import()`: nothing mounts until it arrives, and a value that goes back to `undefined` disposes the terminal. A new object remounts the terminal and wipes the session, so create it once: `useState(() => createXBackend())` or module scope. |
| `theme`, `locale`, `ai`, `pageContext`, `fontFamily`, `fontSize`, `ariaLabel`, `screenReaderMode` | the [widget options](#widget-options) | Update the running terminal. `theme` and `pageContext` are compared by value, so inline objects are fine. |
| `welcome` | `string` | Read at mount. |
| `ref` | `Ref<DocsTerminalHandle>` | A ref object or a function, on both majors; a function receives `null` on unmount, a ref object is set to `null` on Preact 11 without `preact/compat` only. |
| `id`, `title`, `role`, `class`, `className`, `style`, `aria-*`, `data-*` | Preact's attribute types | Go to the host `<div>`. `aria-label` labels the terminal itself unless `ariaLabel` is set. Use a string for a length in `style`: in the browser Preact 10 adds `px` to a number and Preact 11 does not, and the server renderer adds it on both. |

| Notification | Called with | When |
| --- | --- | --- |
| `onReady(terminal)` | the `DocsTerminal` | The first prompt is shown. |
| `onError(error)` | the reason | A mount fails; without it the error goes to `console.error`. |
| `onEvent(event)` | a `DocsTerminalEvent`, see [Control API](#control-api) | Each event. |

All three are read when they are called, so the newest function runs and an inline arrow does not touch the terminal.

| Handle | Notes |
| --- | --- |
| `run(text)` | Returns `Promise<RunReport>`; rejects with an `AbortError` after unmount. |
| `insert(text)`, `focus()`, `clear()` | Do what the [control API](#control-api) says; ignored after unmount. |
| `element` | Read-only: the terminal's element, else the host `div`, `null` after unmount. |

Calls made before the terminal exists, for example from a parent's layout effect or while `backend` is `undefined`, wait for it in order.

- Importing `docsterm/preact` on the server touches no DOM, and `preact-render-to-string` renders only the empty host `<div>`; the terminal mounts when the component hydrates.
- The component is a class component, so the same code serves Preact 10 and 11: the `ref` value is the component instance (Preact 10 binds it, Preact 11 passes it as a prop and docsterm binds it). It imports only `preact`: no `forwardRef`, no `preact/compat`, no alias.

## Angular

`docsterm/angular` exports the standalone `DocsTerminalComponent` (selector `docsterm-terminal`) and the type `DocsTerminalHandle`. Supported versions: Angular 18.0 and newer (18, 19, 20, 21 and 22). The entry is compiled in Angular's partial mode by Angular 21's compiler, and your build links it. On 2026-12-03 the packed package was used, outside this repository, from an application compiled ahead of time with strict templates on Angular 18.0.0, 18.2.14, 19.0.0, 19.2.25, 20.0.0, 20.3.36, 21.0.0 and 22.3.2, each with and without zone.js (Angular 18 and 19 name the zoneless provider `provideExperimentalZonelessChangeDetection`; on Angular 18 a component that uses `imports` or `schemas` must be declared with `standalone: true`, as the examples show, and Angular 19 made it the default): mount, an input change, the handle, destroy and a server render. The tests of this repository, the demo and the ahead-of-time test application run on Angular 22 with RxJS 7; the unit tests run again on RxJS 6.6.7, the other RxJS that every supported Angular accepts. The peer dependency `@angular/core` is optional with the range `*`, so npm installs docsterm next to any Angular; nothing below 18.0 is promised (Angular 17.3.12 compiled, linked and mounted the terminal with zone.js in a smaller run, and older versions were not tried). Install the package as the [recipe](./embedding.md#angular) shows.

```ts
import { Component, viewChild } from '@angular/core'
import type { DocsTerminalEvent } from 'docsterm'
import { DocsTerminalComponent } from 'docsterm/angular'
import { createShellBackend } from 'docsterm/shell'

@Component({
  selector: 'app-tutorial',
  standalone: true,
  imports: [DocsTerminalComponent],
  template: `
    <button type="button" (click)="terminal().run('ls -la')">list files</button>
    <docsterm-terminal
      [backend]="backend"
      [theme]="dark ? 'dark' : 'light'"
      aria-label="Project shell"
      style="height: 320px"
      (terminalEvent)="track($event)"
    />
  `,
})
export class TutorialComponent {
  readonly backend = createShellBackend({ cwd: '/project' })
  readonly terminal = viewChild.required(DocsTerminalComponent)
  dark = false

  track(event: DocsTerminalEvent) {
    if (event.type === 'error') console.warn(event.message)
  }
}
```

Inputs, one for every [widget option](#widget-options) except `onEvent`:

| Input | Type | Applied |
| --- | --- | --- |
| `backend` | `Backend` | A new object remounts the terminal and wipes the session; `undefined` disposes it and waits for the next one. |
| `ai` | `AIProvider` | Live. |
| `locale` | `'en' \| 'ru'` | Live. |
| `theme` | `'light' \| 'dark' \| 'auto' \| TerminalTheme` | Live; objects are compared by value, also when changed in place. |
| `fontFamily` | `string` | Live. |
| `fontSize` | `number` | Live. |
| `pageContext` | `Partial<PageContext>` | Live; compared by value, also when changed in place. |
| `welcome` | `string` | At mount only. |
| `ariaLabel` | `string` | Live. |
| `screenReaderMode` | `boolean` | Live. |
| `aria-label` | `string` | Live. The attribute or a `[aria-label]` binding; the `ariaLabel` input wins, and the host element does not keep the attribute. |

Outputs:

| Output | Payload | Emitted |
| --- | --- | --- |
| `terminalReady` | `DocsTerminal` | Once, when the first prompt is shown. |
| `terminalError` | `unknown` | When a mount fails; without a listener the error goes to `console.error`. |
| `terminalEvent` | `DocsTerminalEvent` | For every [event](#control-api); this replaces the `onEvent` option. |

The handle, as public methods of the component:

| Method or property | What it does |
| --- | --- |
| `run(text)` | Runs `text` as if it were pasted and followed by Enter; resolves with a `RunReport`. |
| `insert(text)` | Types `text` at the cursor without Enter; line breaks become spaces. |
| `focus()` | Focuses the terminal. |
| `clear()` | Clears the screen and the scrollback, keeping the typed line. |
| `element` | The terminal's element once mounted, else the `<docsterm-terminal>` host (read-only). |

- Calls made before the terminal exists, for example while `backend` is `undefined`, wait for it and are applied in order; after the component is destroyed `run()` rejects with an `AbortError` and the others do nothing. A `dispose()` that throws in a backend is logged with `console.error` and never breaks the page.
- The terminal mounts inside the `<docsterm-terminal>` element, so host attributes (`id`, `class`, `style`, `title`, `role`, `aria-*`, `data-*`) stay where you write them. The element is `display: block` unless your CSS says otherwise. An `aria-label` attribute or `[aria-label]` binding sets `ariaLabel` unless that input is set, and the host element does not keep the attribute (as in the React component); `[attr.aria-label]` is not read.
- A `theme` or `pageContext` object changed in place is sent when the parent view is next checked: after an event, a signal change or `markForCheck()`, as for any change made in place.
- The terminal is created, called and disposed outside the Angular zone; the outputs are emitted inside it. The component works with `provideZonelessChangeDetection()` and with zone.js.
- On the server the component renders the empty host element and touches no DOM; the terminal mounts after the first render in the browser.
- `import 'docsterm/angular'` in plain Node, without Angular's linker, throws until `@angular/compiler` is loaded: `import '@angular/compiler'` first. A build with the Angular CLI or another bundler that runs the linker needs nothing.
- Types resolve under `nodenext` and `bundler`. With `moduleResolution: node10` and `skipLibCheck: false` TypeScript reports errors inside Angular's own typings (`Cannot find module '@angular/core/primitives/di'` in `@angular/core` 22.3.0, with TypeScript 5.9.3); docsterm adds none, and `skipLibCheck: true` passes.
- Inputs and outputs are named after the options; the outputs carry the `terminal` prefix because `error` is also a DOM event name.

## The `<docs-terminal>` element

```html
<docs-terminal theme="auto" locale="en" style="height: 300px"></docs-terminal>
```

```ts
import '@xterm/xterm/css/xterm.css'
import { defineDocsTerminal } from 'docsterm/element'
import { createShellBackend } from 'docsterm/shell'

defineDocsTerminal()

const element = document.querySelector('docs-terminal')
if (element) {
  element.backend = createShellBackend({ cwd: '/project' })
  element.addEventListener('docsterm-error', (event) => {
    if (event.detail.phase === 'init') console.warn(event.detail.message)
  })
}
```

- `defineDocsTerminal(tagName = 'docs-terminal')` defines the element. Importing the module defines nothing, a second call is a no-op, and in Node it does nothing at all, so it is safe in server-side builds.
- Attributes: `backend` (`shell`, `javascript`, `pyodide` or `websocket`, loaded on demand with default options), `url` (required for `websocket`), `locale`, `theme` (`light`, `dark`, `auto`), `font-size`, `font-family`, `aria-label`, `screen-reader-mode` (boolean: present turns xterm's screen reader mode on, at mount and live) and `welcome` (read at mount).
- Properties: `backend` (any `Backend`; wins over the attribute), `theme` (also a `TerminalTheme` object; wins over the attribute), `ai`, `pageContext`, `onEvent`, the read-only `terminal` (the `DocsTerminal`, or `null`) and the read-only `error` (why no terminal could be created, or `null`). Methods: `run`, `insert`, `clear`, `focus`.
- An unknown `backend` name, `websocket` without `url` or a built-in backend that fails to load leaves the reason in `error`, shows it inside the element as `div.docsterm-error`, and fires `docsterm-error` once, in a microtask, once the current script has finished, so a listener added in the same script right after `defineDocsTerminal()` still gets it; a listener added later, for example after an `await`, reads the element's `error` property instead. Moving the element does not report it again; changing `backend` or `url` tries again. An error thrown by a backend's `dispose()` is logged with `console.error`.
- Events `docsterm-ready`, `docsterm-error` and `docsterm-event` are `CustomEvent`s with the [event](#control-api) as `detail`; they bubble and cross shadow roots. `docsterm-error` fires for every error phase, so check `detail.phase === 'init'` for start-up failures. `addEventListener` is typed for these events, and `document.querySelector('docs-terminal')` returns a `DocsTerminalElement`.
- The element uses light DOM: load `@xterm/xterm/css/xterm.css` on the page and give the element a height. It is `display: block` unless your CSS sets a display.

The full reference and the Astro/Starlight, Lit, Qwik and plain-HTML recipes are in [docs/embedding.md](./embedding.md#the-docs-terminal-element).

## Widget options

`new DocsTerminal(options)` and the framework components (props, inputs in Angular) take:

| Option | Type | Default | Live |
| --- | --- | --- | --- |
| `backend` | `Backend` | required | no: create a new terminal (the framework components and the element remount) |
| `ai` | `AIProvider` | none: `#` lines go to the backend and `explain` is unavailable | yes |
| `locale` | `'en'` or `'ru'` | the browser language (`ru*` gives Russian, anything else English) | yes |
| `theme` | `'light'`, `'dark'`, `'auto'` or a `TerminalTheme` | `'auto'` | yes |
| `fontFamily` | string | `monospace` | yes |
| `fontSize` | number | `14` | yes |
| `pageContext` | `Partial<PageContext>` | collected from the page | yes |
| `welcome` | string | localized welcome line | no |
| `ariaLabel` | string | `Terminal` / `Терминал` | yes |
| `screenReaderMode` | boolean | `false` | yes |
| `onEvent` | `(event) => void` | none | yes |

- `'auto'` follows `prefers-color-scheme`, including changes after mount. An object theme fills the gaps from the light or dark built-in theme, picked by the brightness of its `background`. xterm raises text contrast to at least 4.5:1 with any theme.
- The page context holds the title, the URL, the meta description and up to 30 `h1`–`h3` headings; the AI receives the title, the description and the first 15 headings. Pass `pageContext` in single-page apps when the document does not describe the current route.
- The terminal's element has `role="region"` and the label; the label also goes to xterm's input element.

## Writing a backend

```ts
import type { Backend, BackendRunResult, InteractiveRun, RunContext, RunOutcome } from 'docsterm'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function ticker(context: RunContext): InteractiveRun {
  let finish!: (result: BackendRunResult) => void
  const done = new Promise<BackendRunResult>((resolve) => {
    finish = resolve
  })
  let ticks = 0
  let stopped = false
  context.write('\x1b[?1049h')
  const timer = setInterval(() => {
    ticks += 1
    context.write(`\x1b[H\x1b[2Jtick ${ticks}, press q to quit`)
  }, 500)
  const stop = (exitCode: number) => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    context.write('\x1b[?1049l')
    finish({ output: `stopped after ${ticks} ticks`, exitCode })
  }
  return {
    done,
    onKey: (data) => {
      if (data === 'q') stop(0)
      if (data === '\x03') stop(130)
    },
    cancel: () => stop(130),
  }
}

export function createDemoBackend(): Backend {
  return {
    id: 'demo',
    prompt: 'demo> ',
    async init(host) {
      host.write('commands: build, ticker\n')
    },
    async run(command: string, context?: RunContext): Promise<RunOutcome> {
      const name = command.trim()
      if (name === 'ticker' && context) return ticker(context)
      if (name !== 'build') return { output: `${name}: unknown command`, exitCode: 127 }
      for (const step of ['compile', 'bundle', 'upload']) {
        if (context?.signal.aborted) return { output: '', exitCode: 130 }
        context?.write(`${step}...\n`)
        await sleep(300)
      }
      return { output: 'build complete', exitCode: 0 }
    },
    complete({ line, cursor }) {
      const word = line.slice(0, cursor)
      return { from: 0, to: cursor, candidates: ['build', 'ticker'].filter((name) => name.startsWith(word)) }
    },
    describe: () => 'A demo CLI. Commands: build (prints three steps), ticker (a full-screen ticker, q quits).',
    dispose() {},
  }
}
```

The contract (`Backend` and the related types are exported from `docsterm`):

- **Lifecycle.** `init(host)` runs at mount. A rejection is printed as `environment failed to start: <message>` with a reload hint, and `mount()` rejects. `dispose()` cancels work in flight and releases workers and sockets, but must leave the object reusable: `init()` after `dispose()` must work, because React StrictMode and remounts do exactly that, and `init()` twice must not leak.
- **Output.** `context.write(text)` streams while the command runs. The returned `output` holds only what was not streamed and is printed after the stream; a backend that never streams returns everything there. If the returned output starts with the streamed text, that copy is dropped. `context.write` works only until `run()` settles, and never after Ctrl+C or `dispose()`; later output goes through `host.write()`, which prints above the prompt.
- **Cancellation.** `context.signal` aborts on Ctrl+C and on `dispose()`. Return quickly, by convention with exit code 130.
- **Exit codes.** `exitCode` must be a finite number; a numeric string is accepted and anything else counts as 0. A non-zero code makes the command the one `explain` talks about. Use 124 for time limits.
- **Locale.** `context.locale` and `host.locale` (a live value) tell you the reader's language.
- **Prompt.** `prompt` is read before every prompt, so it can be a getter that follows a working directory. If it changes while the reader sits at an idle prompt, for example because a server reports the directory after the command ended, call `host.promptChanged()`: the prompt is drawn again with the new text, and the typed line and the cursor stay where they were. Anywhere else (a running command, a y/N question, a continuation) the call does nothing, and the next prompt shows the new text.
- **Continuation.** `isComplete(source)` receives all lines typed so far, joined with `\n`. The first line comes without its leading spaces. Its trailing spaces are kept when the line is incomplete, or when it is complete only with them (a final backslash and space stay an escaped space), and dropped otherwise. `false` asks for another line with `continuationPrompt` (default `'... '`); an empty line is appended too, which is how Python ends a block. Ctrl+C drops the pending lines.
- **Description.** `describe()` returns plain text without escape sequences, at most about 600 characters: what runs and which commands or syntax exist. `help` prints it and the AI receives it.
- **Completion.** `complete({ line, cursor })` returns `{ from, to, candidates }` or `null`; the range is replaced.
- **Blocks.** `split(text)` (optional) cuts a multi-line block from `run()`, a Run button or a paste into commands. It receives the whole text as the session cleaned it: `\r\n` and a lone `\r` become `\n`, escape sequences and the control characters U+0000–U+001F and U+007F–U+009F other than tab and line feed are removed, and every other character stays, tabs, indentation, blank lines and the last line, with or without its line break, included. It returns the pieces, or a promise of them, in the order of the text: together they cover every non-blank line, a comment stays with the statement that follows it, and a piece never starts or ends with a blank line, except a last piece that ends inside an unterminated string or comment (a template literal in JavaScript), which keeps the blank lines inside it. A text with a syntax error should come back as one piece, so the error is reported once and nothing runs; a text that is only unfinished at its end may come back as its finished statements followed by the unfinished one as the last piece, so they run and the last one waits for more lines. Every piece but the last runs as one command without asking `isComplete`; the last goes through `isComplete`, so an unfinished last piece opens a continuation, or ends a `run()` with exit 2. A throw, a rejection or an answer that is not a list of strings runs the block line by line, as for a backend without `split`; an empty list runs nothing. Ctrl+C while the promise is pending drops the block.

A `split` for a language where a line that starts with a space continues the command above it:

```ts
split: (text) =>
  text
    .split(/\n(?=\S)/)
    .map((piece) => piece.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, ''))
    .filter((piece) => piece.trim() !== ''),
```

### Interactive programs

`run()` may return an `InteractiveRun` instead of a result:

- `onKey(data)` receives every key as raw terminal data while the program runs. A paste arrives as xterm sends it: line breaks become `\r`, and the text is wrapped in `\x1b[200~`…`\x1b[201~` only if the program enabled bracketed paste (`\x1b[?2004h`). A paste made while the command was still starting arrives the same way, in one go. Return `done`, a promise of the final result.
- The first Ctrl+C is passed to `onKey` as `\x03`, so the program decides what it means; handle it. A second Ctrl+C within one second calls `cancel()` and abandons the run, and the prompt returns.
- `cancel()` is also called when an interactive run arrives after the reader already pressed Ctrl+C. Writes made inside `cancel()` still reach the screen, so leave the alternate screen there; during `dispose()` they are dropped, because the terminal is being removed.
- `resize(columns, rows)` is called when the terminal is resized.
- Output drawn while the alternate screen is on (`\x1b[?1049h`, `?1047h`, `?47h`) never reaches `explain`, the AI or `RunReport.output`; text on the normal screen does.

## Content-Security-Policy

| Part | Needs |
| --- | --- |
| Every page with a terminal | `style-src 'unsafe-inline'`: xterm.js 6 writes its theme and cell sizes into `<style>` elements. Plus wherever `xterm.css` is served from |
| Run buttons | one more injected `<style>` element, unless `styles: false` |
| `docsterm/shell`, `docsterm/mock` | nothing more |
| `docsterm/javascript` | `worker-src blob:` and `script-src 'unsafe-eval'` (the worker evaluates code, and a `blob:` worker inherits the page's policy). A blocked worker prints `blocked by the page Content-Security-Policy (needs worker-src blob:; script-src 'unsafe-eval')`; a worker that fails at start with any other error prints `environment failed to start: <error>`. A worker served from your origin through `createWorker` follows its own response's policy |
| `docsterm/pyodide` | `worker-src blob:` (or a worker from your origin through `createWorker`), `script-src https://cdn.jsdelivr.net 'wasm-unsafe-eval'`, `connect-src https://cdn.jsdelivr.net`, and for `pip install` also `https://pypi.org https://files.pythonhosted.org`. Use your own origin instead of the CDN when you set `indexURL` |
| `docsterm/wasi` | `script-src 'wasm-unsafe-eval'`; `worker-src blob:` (without it commands fail with `blocked by the page Content-Security-Policy (needs worker-src blob:)`, see [WASI](#docstermwasi)); `connect-src` for the `.wasm` URL if it is on another origin |
| `docsterm/websocket` | `connect-src` for the server, for example `wss://sandbox.example.com` |
| `docsterm/anthropic` | `connect-src https://api.anthropic.com` (or your proxy) |
| `docsterm/openai` | `connect-src` for the preset's base URL or your `baseURL` (`http://localhost:11434`, `http://localhost:1234` for local models) |

Without a `worker-src` directive browsers fall back to `child-src` and then `script-src`, so `blob:` must be allowed there instead. `'unsafe-eval'` also allows WebAssembly compilation.

## Languages and themes

Widget messages ship in English and Russian (`locale: 'en' | 'ru'`, default from the browser language). Themes: `light`, `dark`, `auto` or an object, see [Widget options](#widget-options). An object theme without a `background` the widget can read (none, or one that is not a hex or `rgb()` color) takes its base from `prefers-color-scheme` and, like `'auto'`, follows later changes of the scheme.
