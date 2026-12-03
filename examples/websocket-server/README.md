# docsterm reference WebSocket server

[Русская версия](README.ru.md)

A server for the docsterm `websocket` backend that gives every reader a real terminal: one disposable Docker container and one pseudo-terminal per connection. Echo, line editing, Ctrl+C as SIGINT, `read` prompts and full-screen programs (`vi`, `top`, `less`) behave exactly as in a local terminal, and `cd` / `export` persist between commands.

It speaks WebSocket protocol v2 and stays compatible with v1 clients.

> **This server runs commands typed by strangers.** It never starts a host shell: the container is started through node-pty with an argv array, without network, with a read-only root file system, no capabilities and CPU, memory and process limits. Keep it that way. Do not mount host directories into the sandbox and do not relax the flags below unless you understand the consequences.

## Quick start

Requirements: Node.js 22 or newer, Docker, and an image with a POSIX `sh` and `stty` that knows `rows` and `cols`; the server also calls `printf`, `kill` and `[` (`test`), which dash, BusyBox ash and bash have built in (Alpine, BusyBox and Debian images all qualify).

```sh
pnpm install            # from the repository root (the example is a workspace package)
node examples/websocket-server/server.mjs
```

On start the server prints one machine-readable line to stdout, for example:

```json
{"event":"listening","host":"127.0.0.1","port":8080,"url":"ws://127.0.0.1:8080"}
```

Logs go to stderr. Connect the widget:

```ts
import { createWebSocketBackend } from 'docsterm/websocket'

const backend = createWebSocketBackend({ url: 'ws://127.0.0.1:8080' })
```

If the image is not present locally, the server pulls it once at startup. Every connection then starts its container with `--pull never`.

## The sandbox

Each connection creates a container and then attaches to it through node-pty:

```text
docker create --rm -i -t --pull never --network none --log-driver none --memory 256m --memory-swap 256m
  --cpus 0.5 --pids-limit 128 --ulimit nofile=1024:1024 --shm-size 8m --read-only --tmpfs /work:rw,exec,size=64m,uid=65534,gid=65534,mode=0700
  --tmpfs /tmp:rw,size=16m,uid=65534,gid=65534,mode=1777 -w /work --user 65534:65534
  --cap-drop ALL --security-opt no-new-privileges -e HOME=/work -e TERM=xterm-256color
  --label docsterm.sandbox=1 --label docsterm.owner=<host>/<server pid> --name docsterm-<random> <IMAGE> sh
docker start --attach --interactive --detach-keys ctrl-^,ctrl-_ <container id>
```

- The shell runs as the unprivileged user 65534 (`nobody`), not as root; `SANDBOX_USER` changes it.
- `--memory-swap` equals `--memory`, so the sandbox cannot swap.
- `--log-driver none`: Docker keeps no log of the container's output, so a program that prints without end cannot fill the host disk. The server reads the output from the pty and never needs `docker logs`.
- `/work` is the home directory and the only large writable place, owned by the sandbox user. It allows `exec` so that tutorials can run `./script.sh`; Docker mounts tmpfs `noexec` by default.
- `/tmp` is a small writable tmpfs, because many tools expect it.
- `--ulimit nofile=1024:1024` limits open files per process (Docker's default is over a million), and `--shm-size 8m` shrinks `/dev/shm` from 64 MB.
- `--detach-keys` moves Docker's detach sequence away from Ctrl+P, which `vi`, `less` and shells use. The server also drops every `Ctrl+_` that directly follows a `Ctrl+^` in what it writes to the container, so no key sequence a reader types can detach the CLI and tear the sandbox down; the price is that a program such as nano or Emacs never sees `Ctrl+_` right after `Ctrl+^`.
- Creating the container separately means the server always knows its id, so it can remove it even when the reader disconnects during the start. The container is removed (`docker rm -f`, which kills it first; retried a few times) when the reader disconnects, after the idle or session limit, after `exit` (a fresh one is started) and when the server receives SIGINT, SIGTERM or SIGHUP (exit code 0). An uncaught error is logged as `crash`, followed by one `crash-frame` line per stack frame (function, file and line, never the error's message), the server removes its sandboxes the same way and exits with 1; so it does when a log write fails because its stderr is closed, after which it writes no more logs. A connection slot is freed only once its container is gone, so the number of containers never exceeds `MAX_CONNECTIONS`.
- At startup and every five minutes the server removes labelled containers that are not running and older than a minute, and containers whose owning server on this host is no longer running (left behind by a SIGKILL). The server counts as running while its process is in the process table: if you run the server inside a container where it is not process 1, give that container an init process (`docker run --init`), because a killed server that nothing reaps stays there as a zombie and the sandboxes it left running are then not removed. To clean up by hand: `docker ps -aq --filter label=docsterm.sandbox=1 | xargs docker rm -f`.
- At startup the server reads `docker info` and prints a `WARNING` when the daemon runs containers without a seccomp profile. For a public deployment use a hardened runtime: gVisor (`--runtime runsc` as the daemon default) or user-namespace remapping (`userns-remap`), and keep the daemon's seccomp profile enabled.
- All sandboxes run as the same host user and share the per-user kernel quotas (message queues, pending signals, inotify instances, keyrings) and the host's open-file table (each sandbox may open up to 1024 files in each of its 128 processes), so one reader can use these up for everyone else. gVisor gives every sandbox its own kernel and separates them; `userns-remap` maps every container to the same range of host users, so it separates the sandboxes from the host's own users but not from each other.

`SANDBOX=local` runs a plain local `/bin/sh` in a fresh temporary directory instead of Docker. It has no isolation at all, is refused unless `NODE_ENV=test`, and exists only for the integration test. Its directories are named `docsterm-sandbox-<server pid>-*` and are removed when the session ends; a server killed with SIGKILL cannot do that, so every local server removes, at startup, the directories of servers that are no longer running (and untagged directories older than ten minutes). A local server also shuts down when the process that started it dies.

## Protocol v2

All frames are JSON text frames.

Client to server:

| message | meaning |
| --- | --- |
| `{"type":"run","id":1,"command":"ls -l","columns":80,"rows":24,"locale":"ru"}` | run a command; `columns` and `rows` are optional and resize the pty first; `locale` is optional and picks the language of the server's notices for this run (`ru` or `ru-*`: Russian, anything else: English) |
| `{"type":"stdin","id":1,"data":"y\r"}` | raw keystrokes for the running command `id`, written to the pty unchanged |
| `{"type":"cancel","id":1}` | stop command `id` |
| `{"type":"resize","columns":120,"rows":40}` | resize the pty (any time; one size per connection) |
| `{"type":"ping"}` | heartbeat |
| `{"type":"auth","token":"…"}` | first message, only when `TOKEN` is set and not given as `?token=` |

Server to client:

| message | meaning |
| --- | --- |
| `{"type":"ready","protocol":2,"features":["pty","resize","prompt","ping"],"prompt":"sandbox:~$ ","banner":"…"}` | the session is open; `prompt` and `banner` are optional |
| `{"type":"output","id":1,"chunk":"…"}` | raw terminal output of command `id`, escape sequences included, `\r\n` line endings |
| `{"type":"exit","id":1,"code":0,"prompt":"sandbox:~/app$ "}` | command `id` finished; `prompt` reflects the new working directory |
| `{"type":"pong"}` | answer to `ping` |

Features:

- `pty`: the command runs on a real pty. While it runs, the client forwards every key as `stdin` (Ctrl+C included); the remote line discipline echoes, edits lines and turns `\x03` into SIGINT.
- `resize`: `resize` messages and `columns`/`rows` on `run` reach the pty (`stty size`, full-screen programs).
- `prompt`: `ready` (when the sandbox is already up) and every `exit` carry the prompt.
- `ping`: `ping` is answered with `pong`.

Ids are non-negative integers chosen by the client. A v1 client (no `columns`, `rows`, `stdin`, `resize`, `ping`) keeps working unchanged.

### Timing of `ready`

`ready` is sent as soon as the connection is accepted (after the origin and token checks), without waiting for a slow container start: the server waits at most `READY_WAIT_MS` (500 ms by default) for the sandbox. If the shell is up by then, `ready` carries the prompt; otherwise the prompt is omitted and the first `exit` carries it. A `run` that arrives before the shell is ready waits for it (bounded by `START_TIMEOUT_MS`). If the sandbox cannot start, that run is answered with `docsterm-server: the sandbox could not be started` and exit code 125, and the connection is closed with code 1011.

### Prompt

`sandbox:<dir>$` followed by one space, where `<dir>` is the working directory with the home directory (`/work`) shown as `~`. Paths longer than 40 characters keep their last two components (`sandbox:…/some/thing$`). Control and bidirectional formatting characters are replaced with `?`.

### Exit codes and notices

Server notices are written into the output of the command as one line starting with `docsterm-server:`, in English or Russian depending on the `locale` of the run (English when it is missing). The texts below are the English ones. Close reasons stay English.

| code | when |
| --- | --- |
| the command's own code | normal completion |
| 1 | a second `run` while another command is running (`another command is still running`) |
| 2 | the command was rejected: not a string, longer than `MAX_COMMAND_LENGTH`, or containing control characters other than tab and newline |
| 124 | the command received no input from the reader for `COMMAND_TIMEOUT_MS` (`command timed out after … without input`) |
| 125 | the sandbox could not be started, no fresh sandbox could replace it (`the sandbox could not be restarted`), or it ended while a command was waiting to start (`the sandbox ended before the command could start`): a command waiting to start gets 125, while the command that was running gets the same notice with the code it would have had (130 after `cancel`, 124 after a timeout, otherwise its own); the connection is then closed with 1011 |
| 130 | cancelled with `cancel` |
| N | `exit N`: the shell ended; the server starts a fresh sandbox, says so (`the shell exited with code N; started a fresh sandbox`) and reports N. Files, variables and the working directory are reset. |

Behaviour details:

- **One command at a time.** A `run` that arrives while a command is being cancelled (after `cancel` or a timeout) is queued and starts as soon as the previous command has finished; `stdin` sent for a queued run is delivered after it starts. Any other concurrent `run` is answered with exit code 1. A `run` with the id of the running or queued command is ignored.
- **Cancel.** `cancel` writes Ctrl+C to the pty, first discarding the input still waiting in the server. Halfway through `CANCEL_GRACE_MS` it writes the Ctrl+C once more if the command still runs (`interrupt-again` in the log): a Ctrl+C that reaches the terminal in the instant between the end of one program of a loop and the shell taking the terminal back signals nobody, as on any terminal. A program that handles the first Ctrl+C and shuts down cleanly therefore has half of `CANCEL_GRACE_MS` for it before the second one arrives, and a later program of the same command line gets that second one; raise the setting if your programs need longer. If the command has not finished after `CANCEL_GRACE_MS` (2 s), the server kills the foreground process group inside the sandbox; if the shell still does not come back after another grace period, the sandbox is replaced and the notice says so. The exit code is 130 in every case. A Ctrl+C sent as `stdin` is just a keystroke: it waits behind the input in front of it, and the program decides what it means (a shell command usually ends with 130).
- **Timeout.** `COMMAND_TIMEOUT_MS` (120 s) is measured from the start of the command and restarted by every accepted `stdin` message, so a reader who is working in `vi` or answering a `read` is never cut off, while an unattended runaway command still ends with 124 after the limit. Output does not restart the timer, and neither do `stdin` messages dropped by the rate limit.
- **Output limit.** After `OUTPUT_LIMIT_BYTES` (5 MB) of output the server writes a notice, discards the rest and interrupts the command (it usually ends with 130). The limit counts the JSON-encoded size that goes over the wire, so output full of control bytes reaches it sooner.
- **Flow control.** When more than 1 MiB of output waits for a slow client, the server stops reading the pty, so the program blocks on its own output, and resumes below 256 KiB. A client that reads nothing for `STALL_TIMEOUT_MS` (30 s), or lets more than 8 MiB pile up, is disconnected. So is a client that sends WebSocket ping frames and does not read the answers, once 60 answers wait to be written; this bound comes from `ws` 8.23.0, and older versions of `ws` keep such answers in memory without a limit.
- **Rates.** Each connection may send `MESSAGE_BURST` (200) messages at once and `MESSAGES_PER_SECOND` (100) after that; extra messages are dropped. `stdin` messages longer than 16 characters (pastes) also draw from a byte budget of `STDIN_BURST_BYTES` (256 KB) refilled at `STDIN_BYTES_PER_SECOND` (64 KB/s); shorter ones (keystrokes) draw only from the message budget. When either limit, or a `stdin` message longer than `MAX_STDIN_LENGTH` (also input held for a command that has not started yet beyond that length in total, or for a started one beyond `STDIN_BURST_BYTES` + `MAX_STDIN_LENGTH`), drops input for a command, that command gets one notice, at the latest when it starts (`too much input at once; some of it was dropped`); the `id` of a message dropped by the message limit is read from the first 128 bytes of its raw text. Input that the program has not read waits in the server, up to `STDIN_BURST_BYTES` + `MAX_STDIN_LENGTH` characters per connection, in a copy of its own that takes at most three bytes per character (885 KB at the defaults), kept in a few blocks of up to 4 KB, however the input was cut from the messages it came in; input held for a command has limits of its own (see How command boundaries work). A message, or the input released after a hold, that does not fit is dropped whole, with the same notice (`unread-input-dropped` in the log); a later, smaller one that fits is still kept. While the terminal takes nothing, the server tries again on a timer (after 1 ms, doubling up to every 100 ms), so a full terminal costs it next to no CPU. A Ctrl+C, Ctrl+\ or Ctrl+Z typed by the reader is input like any other: it waits its turn behind the input in front of it, so on a program that reads slowly or not at all the reader presses Ctrl+C again, which sends `cancel`. The interrupt that the server writes itself for `cancel`, a timeout or the output limit discards the input still waiting in the server and is written next, after the server's own lines that are already queued, which are never dropped. The release line (see How command boundaries work) is not queued again while a copy of it still waits for the terminal, so a program that prints forged boundary events queues at most one waiting copy. The docsterm client sends keys that reach a running program together, such as a paste, as one `stdin` message per 4096 characters, and a paste made while the command was still starting as well, so such a paste costs one message per 4096 characters, not one per line. Other input that arrives while a command is still starting, each line of a block pasted at the prompt that goes to a program started by an earlier line, and keys typed while such a block is still being fed are sent in pieces: one message for each run of text and one for each Enter or other control key. At most one `pong` is sent per 500 ms, and a burst of `resize` messages is applied once, with the latest size (a pending resize is applied before the next `stdin` or `run`).
- **Session lifetime.** A connection lasts at most `MAX_SESSION_MS` (30 min). Then the running command, if any, gets a notice (`session time limit of 30 min reached`) and the connection is closed with 1000 `session limit reached`.
- **Background jobs.** Output produced after a command has finished (for example by `sleep 1 && echo late &`) is dropped. A job that writes more than 64 KB per second between commands (`yes > /dev/tty &`) makes the server stop reading the pty, so the job blocks on its own output instead of costing the server CPU; reading resumes with the next command, and what the job writes then is part of that command's output.
- **Type-ahead.** Keys that the command did not read are discarded and do not run as commands: after a normal end, after a Ctrl+C, Ctrl+\ or Ctrl+Z that ended the command within 150 ms, and after a line that fails to parse. With dash and BusyBox ash they can still run when the shell abandons the line for an error during the command, when a program dies from a Ctrl+C more than 150 ms after it, or in a sandbox so busy that its answer to a Ctrl+C or its parse takes longer than 150 ms; see Known limitations.

### Errors and limits

| situation | result |
| --- | --- |
| plain HTTP request | `426 Upgrade Required` |
| `Origin` not allowed | HTTP 403 before the WebSocket handshake |
| wrong `?token=` | HTTP 401 |
| more than `MAX_CONNECTIONS_PER_IP` connections from one address, or more than `CONNECTS_PER_MINUTE_PER_IP` connection attempts per minute | HTTP 429 |
| more than `MAX_CONNECTIONS` connections, or shutting down | HTTP 503 |
| invalid JSON, binary frames, unknown types, invalid fields, frames larger than `MAX_MESSAGE_BYTES` | ignored; the session keeps working |
| frames larger than `max(4 × MAX_MESSAGE_BYTES, 1 MiB)` | closed by the WebSocket layer (1009) |
| no or wrong `auth` message when a token is required | close 1008 `unauthorized` (`authentication timed out` after `AUTH_TIMEOUT_MS`) |
| no activity for `IDLE_TIMEOUT_MS` | close 1000 `idle limit reached`, sandbox killed |
| session older than `MAX_SESSION_MS` | close 1000 `session limit reached`, sandbox killed |
| the client stops reading (see Flow control) | connection dropped without a close frame |
| the sandbox cannot start, ends between commands, or a replaced sandbox loses its first boundary too | close 1011 |
| server shutdown | close 1001 |

## Security

- **Origins.** Browsers attach an `Origin` header to every WebSocket handshake, so the allowlist stops other web pages from using your server. Without `ALLOWED_ORIGINS` only loopback pages are accepted (`http://localhost`, `http://127.0.0.1`, `http://[::1]` on any port, also `https`); a cross-site page cannot connect. Set `ALLOWED_ORIGINS` to a comma-separated list of exact origins (`https://docs.example.com,https://example.github.io`) for production; `*` allows every origin and is not recommended. Requests without an `Origin` header (non-browser clients) are allowed: use `TOKEN` to control them.
- **Token.** With `TOKEN` set, a client must present it as `?token=` in the URL or as the first message `{"type":"auth","token":"…"}`. The comparison is constant-time, and every attempt, a wrong `?token=` included, counts against `CONNECTS_PER_MINUTE_PER_IP`, so tokens cannot be guessed at line rate. A token in a public docs page is visible to every reader; it limits casual use, it is not a secret.
- **Limits.** Connections and connection attempts per client and in total are limited. Clients are grouped by IPv4 address and by IPv6 /64 network (IPv4-mapped IPv6 addresses count as IPv4). Behind a reverse proxy every reader appears with the proxy's address, so raise `MAX_CONNECTIONS_PER_IP` and `CONNECTS_PER_MINUTE_PER_IP` or enforce limits in the proxy. Refusals are logged at most ten times per ten seconds, followed by a count of the suppressed lines.
- **Boundary spoofing.** The shell keeps its per-connection nonce in `__dt_n`, so a reader who prints a forged boundary on purpose (or redefines `__dt_*`) can end or confuse only their own command and session; other connections have other nonces and other sandboxes.
- **Logs** contain connection ids, client addresses, exit reasons and close codes, and on a crash the stack frames of the error. They never contain commands, keystrokes, output, URLs, tokens or an error message that a reader could shape. The one message they carry is the reason a sandbox could not be created (`sandbox-failed reason=…`), which comes from the server's own setup: Docker and node-pty.
- **Host.** The server listens on `127.0.0.1` by default. Put it behind a TLS-terminating proxy (`wss://`) before exposing it.

## Configuration

| variable | default | meaning |
| --- | --- | --- |
| `PORT` | `8080` | listening port; `0` picks a free port (see the `listening` line) |
| `HOST` | `127.0.0.1` | listening address |
| `IMAGE` | `alpine:3` | sandbox image; pin a digest in production |
| `ALLOWED_ORIGINS` | loopback only | comma-separated exact origins, or `*` |
| `TOKEN` | none | shared token, see Security |
| `BANNER` | none | text sent with `ready` (500 characters at most) |
| `READY_WAIT_MS` | `500` | how long `ready` may wait for the sandbox (0 to 1000) |
| `START_TIMEOUT_MS` | `30000` | sandbox start limit |
| `BOUNDARY_TIMEOUT_MS` | `10000` | how long a command's start marker, or the prompt marker after a command, may take before the sandbox is replaced; the same bound applies to the first boundary of a new sandbox, and a second lost prompt marker in a row closes the connection; a lost start marker does not count toward that, so after one the sandbox gets one more replacement first |
| `COMMAND_TIMEOUT_MS` | `120000` | per-command limit without reader input |
| `CANCEL_GRACE_MS` | `2000` | wait after Ctrl+C before killing the foreground job; the Ctrl+C is written once more at half of it |
| `OUTPUT_LIMIT_BYTES` | `5242880` | output limit per command |
| `IDLE_TIMEOUT_MS` | `600000` | idle connection limit |
| `AUTH_TIMEOUT_MS` | `10000` | time for the `auth` message |
| `MAX_MESSAGE_BYTES` | `65536` | larger frames are ignored |
| `MAX_COMMAND_LENGTH` | `16384` | characters per command |
| `MAX_STDIN_LENGTH` | `32768` | characters per `stdin` message, and in total held for a command that has not started yet |
| `MAX_CONNECTIONS` | `20` | connections in total |
| `MAX_CONNECTIONS_PER_IP` | `4` | connections per client address (IPv6: per /64) |
| `CONNECTS_PER_MINUTE_PER_IP` | `30` | connection attempts per client address per minute |
| `MAX_SESSION_MS` | `1800000` | absolute session lifetime |
| `STALL_TIMEOUT_MS` | `30000` | how long a client may leave output unread |
| `MESSAGE_BURST` | `200` | messages a connection may send at once |
| `MESSAGES_PER_SECOND` | `100` | sustained message rate per connection |
| `STDIN_BURST_BYTES` | `262144` | byte budget for long `stdin` messages; plus `MAX_STDIN_LENGTH`, the most input held for a started command and the most input waiting to be written to the terminal (characters) |
| `STDIN_BYTES_PER_SECOND` | `65536` | refill rate of that budget |
| `SANDBOX_USER` | `65534:65534` | `uid:gid` of the sandbox shell |
| `SANDBOX_MEMORY` | `256m` | `--memory` and `--memory-swap` |
| `SANDBOX_CPUS` | `0.5` | `--cpus` |
| `SANDBOX_PIDS_LIMIT` | `128` | `--pids-limit` |
| `SANDBOX_WORK_SIZE` | `64m` | size of `/work` |
| `SANDBOX_TMP_SIZE` | `16m` | size of `/tmp` |
| `SANDBOX` | `docker` | `local` only with `NODE_ENV=test` |
| `LOCAL_SHELL` | `/bin/sh` | shell of the local test sandbox |
| `LOCAL_START_DELAY_MS` | `0` | test only: delays the local sandbox start |

## How command boundaries work

The shell runs with echo off and an invisible prompt while idle. A command is sent as one logical line, `stty echo; __dt_s <n>; eval '<command>'; __dt_end $? <n>`, with the command single-quoted and split into short continuation lines, so the shell has read all of it before anything runs: a command that reads stdin (`read x`, `cat`) gets the reader's keystrokes, never the boundary machinery. Multi-line commands, here-documents and trailing `# comments` work because they stay inside `eval`. `__dt_end` turns echo off and prints a sentinel with a per-connection random nonce, the exit code and `$PWD`; the server strips it from the stream, also when it is split across chunks, without adding or removing any byte of the command's own output. On the sentinel the server stops forwarding keys and writes the nonce on a line of its own into the pty; `__dt_end`, which ignores SIGINT, SIGQUIT and SIGTSTP from its first statement and turns `isig` off, so that a Ctrl+C among the late keys is just another key, reads and discards everything up to that line, so every key the command left unread is gone, however late it arrived, before it restores cooked terminal modes. The shell waits for that line without a time limit of its own; the server writes it again every second (every half of `BOUNDARY_TIMEOUT_MS` when that is under 2 s) until the prompt marker arrives, in case a program in the shell took it first (`cat </dev/tty &` with job control off). The line is a no-op command (`: <nonce>`), harmless when a repeated copy reaches the prompt. The server writes it again only when the copy before it has been handed to the terminal, so a program that prints forged boundary events while nothing reads the terminal leaves one waiting copy at most, plus the one being written. The last act of `__dt_end` is to print a prompt marker, and only on that marker does the server send the next command, so a command never starts while the shell is still inside `__dt_end`. If that marker has not come `BOUNDARY_TIMEOUT_MS` (10 s) after the sentinel, the server gives the boundary up and replaces the sandbox, and the next command starts there with the notice `the shell lost its command boundary; started a fresh sandbox`; if the fresh sandbox cannot start or loses its first boundary as well, the waiting command gets `the sandbox could not be restarted` (exit 125) and the connection is closed with 1011. The prompt (`PS1`) prints the same marker, and `__dt_s <n>` prints a start marker for command `<n>`: a prompt marker that arrives after the start marker of the running command and before its sentinel means the shell returned to its prompt without finishing the line (dash and BusyBox ash abandon the whole line on SIGINT, on a syntax error, on an error of a special built-in such as `.` or `export`, on an expansion error such as `${v:?}`, and on an assignment to or `unset` of a read-only variable), and the server asks the shell for the sentinel again. The prompt marker carries `$?`, so for such a line the server reports the status at the moment the shell gave up on it (130 after Ctrl+C, 2 after a syntax error), not the status of whatever ran afterwards. A prompt marker before the start marker still belongs to the previous command and is ignored. Keys for a command, queued ones included, are held until its start marker arrives and for 150 ms after it, and the keys that follow a Ctrl+C, Ctrl+\ or Ctrl+Z are held for 150 ms after the server writes that key. If a sentinel or a prompt marker arrives in that time, the command is over and the held keys are dropped; otherwise they are written. Input held for a started command is limited to `STDIN_BURST_BYTES` + `MAX_STDIN_LENGTH` characters (294 912 by default); at the default limits that is more than the rate limits let through within one hold, so a paste is held whole. Input held for a command that has not started yet is limited to `MAX_STDIN_LENGTH`. A message, or the input released after a hold, that does not fit within its limit is dropped whole, with the notice; a later, smaller one that fits is still kept. Released input goes to the same queue as typed input and waits there like it (see Rates): a Ctrl+C, Ctrl+\ or Ctrl+Z typed by the reader reaches the pty after the input in front of it, while the interrupt that the server writes itself for `cancel`, a timeout or the output limit discards that input first. So no key reaches the shell before it has read the command line, after a line that fails to parse, or after a Ctrl+C that ended the line within that time. All markers are assembled only when they are printed, from three variables (`PS1='${__dt_a}${__dt_n}P$?${__dt_n}${__dt_b}'`, where `__dt_a` and `__dt_b` hold the separator bytes), so no variable, function body, `set`, `env` or `declare -p` listing contains a complete marker, and `echo "$PS1"` or `set` cannot confuse the server.

## Development

```sh
npx vitest run packages/docsterm/test/websocket-server.test.ts
```

The test starts the server with `SANDBOX=local NODE_ENV=test PORT=0`. To try another shell, set `LOCAL_SHELL=/bin/dash`.

node-pty 1.1.0 can install its `spawn-helper` without the executable bit (`posix_spawnp failed`); the server fixes the mode at startup.

The server writes to the pty's file descriptor itself instead of through node-pty's `write`, whose queue in 1.1.0 has no limit and retries a full terminal on every turn of the event loop. This uses the `fd` of a node-pty 1.1.0 terminal, so the server refuses to start with any other node-pty version, or without node-pty, and says so in one line that starts with `docsterm-server:`. A sandbox that cannot be created, for example because the terminal has no `fd`, is logged once with its reason as `sandbox-failed reason=…`, and the client is closed with 1011.

## Known limitations

- A Ctrl+C that arrives in the instant between a shell builtin and the start of the next program (`printf x; sleep 10`) reaches the shell instead of the program, and the shell waits for that program, as in any terminal. The reader presses Ctrl+C again, or the client sends `cancel`.
- The terminal's own input queue is small: about 1 KB on macOS, about 12 to 22 KB on Linux (measured on kernel 6.10). When a program does not read and that queue is full, no Ctrl+C can enter it: the one the reader types waits in the server behind the input in front of it, and the one the server writes for `cancel` is written next but waits for room. Only `cancel` (a second Ctrl+C in the widget within one second of the first) ends such a command, by killing its foreground job after `CANCEL_GRACE_MS`.
- A program that reads slowly takes the reader's Ctrl+C only after the input in front of it, so the reader presses Ctrl+C again, and the `cancel` that this sends discards what waits in the server. What it does then depends on the system. On macOS the terminal holds about 1 KB, so the Ctrl+C is the next thing it takes and the program ends at its next read (under 200 ms in the probes). On Linux the Ctrl+C waits behind what the kernel already holds, up to 22 KB, which no discard in the server can reach: a program that takes that in less than `CANCEL_GRACE_MS` (at the default 2 s, one that reads about 8 to 11 KB a second or more) ends at its next read after it; any other is killed after `CANCEL_GRACE_MS`, and a loop of the shell itself, which has no process group of its own, only by replacing the sandbox after a second `CANCEL_GRACE_MS`, with the notice `the command did not stop; started a fresh sandbox`. On Linux a Ctrl+C that the reader types behind less than about 4 KB of input passes ahead of it inside the terminal and ends the program at once; behind more it waits as described.
- With Docker, the Docker CLI and daemon also take unread input of their own (about 1.4 MB with Docker Desktop) before the server's bound applies; that input is outside the server's memory, and a Ctrl+C written after it, the server's own included, reaches the program only after it.
- With dash and BusyBox ash, keys still run as commands when the shell abandons a command line in a way the server cannot see coming while keys that the command did not read are waiting in the terminal. That is any error that makes these shells abandon the line: an error of a special built-in (`. missing-file`, `export a-b`), an expansion error (`${API_KEY:?set it first}`, `$((1/0))`), a syntax error that `eval` only reaches later, an assignment to or `unset` of a read-only variable. It is also a program that dies from a Ctrl+C more than 150 ms after it, and a sandbox so busy that its answer to a Ctrl+C or its parse takes longer than 150 ms. bash 3.2 finishes the line in these cases. Those keys run at the shell's prompt: their output is not shown, their effects stay, and the command still reports the status at which the shell abandoned the line (the shell's code for the error, 130 for Ctrl+C).
- A Ctrl+C that reaches the shell in the instant between the end of a command and the first statement of `__dt_end` makes the command report 130 instead of its own status; the keys after it are dropped.
- `__dt_end` resets the traps on INT, QUIT and TSTP at the end of every command, so a trap the reader sets on these signals lasts only for that command.
- When the output limit, a timeout or a `cancel` interrupts a command at the very moment it finishes, the interrupt can land in the shell's own boundary call. The shell then loses the boundary and the server starts a fresh sandbox (variables and the working directory reset) and says so. The next command runs normally.
- On macOS, the pty can emit `\r\r\n` instead of `\r\n` at internal buffer boundaries; terminals render both the same.
- On Docker Desktop the daemon often runs without seccomp; the server warns about it but cannot fix it.
- `set -x` makes the shell trace the internal `__dt_s` and `__dt_end` calls into the output. Redefining or unsetting `__dt_s`, `__dt_end`, `__dt_n`, `__dt_a` or `__dt_b`, or printing `"$__dt_a$__dt_n"` on purpose, breaks the boundary. A command whose start marker never comes, or that ends without one, gets the notice `the shell lost its command boundary; started a fresh sandbox` within `BOUNDARY_TIMEOUT_MS` (10 s) and a fresh sandbox; other breakage ends in a timeout or a fresh sandbox.
