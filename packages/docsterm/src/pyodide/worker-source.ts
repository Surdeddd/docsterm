const DRIVER_FILENAME = '<docsterm>'

const DRIVER_SOURCE = String.raw`
import ast
import asyncio
import builtins
import codeop
import contextvars
import functools
import inspect
import io
import json
import linecache
import math
import operator
import os
import shlex
import signal
import sys
import time
import tokenize
import traceback
import warnings

import __main__
import _pyodide
import pyodide

__main__.__dict__.pop('_pyodide_core', None)
_compiler = codeop.CommandCompiler()
_compiler.compiler.flags |= ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
_state = {
    'inputs': 0,
    'task': None,
    'input_message': '',
    'pip_ignored': '',
    'armed': False,
    'interrupted': False,
    'signalled': False,
}
_command = contextvars.ContextVar('docsterm_command', default=None)
_PIP_COMMANDS = ('pip', '%pip', '!pip', 'pip3', '!pip3')
_PIP_ACTIONS = ('install', 'list', 'show', 'uninstall')
_PIP_QUIET = ('-q', '--quiet')
_PIP_UPGRADE = ('-U', '--upgrade')
_PIP_IGNORED = ('--user', '--no-cache-dir', '--disable-pip-version-check')
_PIP_YES = ('-y', '--yes')
_USER_FILE = '<python-input-'
_MACHINERY = tuple(f'{os.path.dirname(module.__file__)}/' for module in (asyncio, pyodide, _pyodide))
_SLEEP_SLICE = 0.05
_STATUS_LIMIT = 1 << 63
_TIME_LIMIT = 1 << 63
PYTHON_VERSION = sys.version.split()[0]


def _boundary(frame):
    while frame is not None:
        filename = frame.f_code.co_filename
        if filename.startswith(_USER_FILE) or filename == '${DRIVER_FILENAME}':
            return filename
        if filename.startswith(_MACHINERY):
            return None
        frame = frame.f_back
    return None


def _signalled(own):
    _state['signalled'] = True
    notify_interrupt(True, own)
    return KeyboardInterrupt()


def _on_interrupt(signum, frame):
    task = _state['task']
    if task is None or task.done():
        return
    boundary = _boundary(frame)
    if boundary is None:
        return
    try:
        current = asyncio.current_task()
    except RuntimeError:
        current = None
    if current is not None and current.get_context().get(_command) != task.get_context().get(_command):
        return
    if boundary.startswith(_USER_FILE):
        raise _signalled(current is task) if interrupt_pending() else KeyboardInterrupt()
    if current is not None and (current is not task or _state['armed']):
        raise _signalled(current is task) if interrupt_pending() else KeyboardInterrupt()


signal.signal(signal.SIGINT, _on_interrupt)


def _loop_error(loop, context):
    if not isinstance(context.get('exception'), SystemExit):
        loop.default_exception_handler(context)


asyncio.get_event_loop()._keyboard_interrupt_handler = lambda: None
asyncio.get_event_loop()._system_exit_handler = lambda code: None
asyncio.get_event_loop().set_exception_handler(_loop_error)


def _raise_if_interrupted():
    task = _state['task']
    if _state['interrupted'] and not _state['signalled'] and task is not None and not task.done():
        raise _signalled(True) from None


_pyodide_sleep = time.sleep


@functools.wraps(_pyodide_sleep)
def _sleep(seconds):
    if isinstance(seconds, float):
        if math.isnan(seconds):
            raise ValueError('Invalid value NaN (not a number)')
        if not -_TIME_LIMIT <= seconds * 1e9 < _TIME_LIMIT:
            raise OverflowError('timestamp out of range for platform time_t')
    else:
        try:
            seconds = operator.index(seconds)
        except TypeError:
            raise TypeError(f"'{type(seconds).__name__}' object cannot be interpreted as an integer or float") from None
        if not -_TIME_LIMIT <= seconds * 10**9 < _TIME_LIMIT:
            raise OverflowError('timestamp too large to convert to C PyTime_t')
    if seconds < 0:
        raise ValueError('sleep length must be non-negative')
    if seconds == 0:
        return _pyodide_sleep(seconds)
    deadline = time.monotonic() + seconds
    while True:
        _raise_if_interrupted()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        try:
            _pyodide_sleep(min(remaining, _SLEEP_SLICE))
        except asyncio.CancelledError:
            _raise_if_interrupted()
            raise


time.sleep = _sleep


def is_complete(source):
    try:
        with warnings.catch_warnings(action='ignore'):
            return _compiler(source, '<python-input>', 'single') is not None
    except SyntaxError:
        pass
    except BaseException:
        return True
    lines = source.split('\n')
    try:
        with warnings.catch_warnings(action='ignore'):
            if _compiler(source, '<python-input>', 'exec') is None:
                return False
            starts = _starts(lines)
            return not starts or _compiler('\n'.join(lines[starts[-1]:]), '<python-input>', 'single') is not None
    except BaseException:
        return True


def _spans(source):
    with warnings.catch_warnings(action='ignore'):
        tree = compile(source, '<python-input>', 'exec', ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    return [
        (min([node.lineno, *(item.lineno for item in getattr(node, 'decorator_list', ()))]) - 1, node.end_lineno - 1)
        for node in tree.body
    ]


def _unfinished(lines):
    try:
        with warnings.catch_warnings(action='ignore'):
            return codeop.compile_command('\n'.join(lines), '<python-input>', 'exec') is None
    except (SyntaxError, ValueError, OverflowError):
        return False


def _pip_lines(lines):
    found = []
    first = 0
    for index, line in enumerate(lines):
        if not line[:1].isspace() and _pip_words(line) is not None and not _unfinished(lines[first:index]):
            found.append(index)
            first = index + 1
    return found


def _units(lines, pips):
    units = []
    first = 0
    for index in [*pips, len(lines)]:
        units += [(first + start, first + end) for start, end in _spans('\n'.join(lines[first:index]))]
        units.append((index, index))
        first = index + 1
    return units[:-1]


def _starts(lines):
    found = []
    depth = 0
    fresh = True
    previous = None
    try:
        for token in tokenize.generate_tokens(io.StringIO('\n'.join(lines)).readline):
            if token.type == tokenize.INDENT:
                depth += 1
            elif token.type == tokenize.DEDENT:
                depth -= 1
            elif token.type == tokenize.NEWLINE:
                fresh = True
            elif fresh and token.type not in (tokenize.NL, tokenize.COMMENT, tokenize.ENDMARKER):
                if depth == 0 and previous != '@' and token.string not in ('elif', 'else', 'except', 'finally'):
                    found.append(token.start[0] - 1)
                fresh = False
                previous = token.string
    except (tokenize.TokenError, SyntaxError):
        pass
    return found


def _trimmed(lines):
    filled = [index for index, line in enumerate(lines) if line.strip()]
    return '\n'.join(lines[filled[0]:filled[-1] + 1]) if filled else None


def _dedented(text):
    lines = text.split('\n')
    margin = os.path.commonprefix([line[:len(line) - len(line.lstrip())] for line in lines if line.strip()])
    return [line[len(margin):] if line.startswith(margin) else '' for line in lines]


def _segmented(lines):
    pips = _pip_lines(lines)
    try:
        return _units(lines, pips)
    except Exception:
        pass
    first = pips[-1] + 1 if pips else 0
    rest = lines[first:]
    while rest and not rest[-1].strip():
        rest.pop()
    if not _unfinished(rest):
        return None
    try:
        head = _units(lines[:first], pips)
    except Exception:
        return None
    for start in reversed(_starts(rest)):
        if not _unfinished(rest[start:]):
            continue
        try:
            body = _spans('\n'.join(rest[:start]))
        except Exception:
            continue
        return [*head, *[(first + top, first + end) for top, end in body], (first + start, first + start)]
    return None


def split(text):
    lines = _dedented(text)
    try:
        units = _spans('\n'.join(lines))
    except Exception:
        units = _segmented(lines)
        if units is None:
            piece = _trimmed(lines)
            return json.dumps([] if piece is None else [piece])
    ends = []
    for start, end in units:
        if ends and start <= ends[-1]:
            ends[-1] = max(ends[-1], end)
        else:
            ends.append(end)
    ends[-1:] = [len(lines) - 1]
    pieces = []
    first = 0
    for end in ends:
        piece = _trimmed(lines[first:end + 1])
        if piece is not None:
            pieces.append(piece)
        first = end + 1
    return json.dumps(pieces)


def _input(prompt=''):
    if prompt != '':
        sys.stdout.write(f'{prompt}\n')
        sys.stdout.flush()
    raise EOFError(_state['input_message'])


_input.__name__ = 'input'
_input.__qualname__ = 'input'
builtins.input = _input


class _Quitter(type(builtins.exit)):
    def __repr__(self):
        return f'Use {self.name}() to exit'

    def __call__(self, code=None):
        raise SystemExit(code)


builtins.exit = _Quitter('exit', '')
builtins.quit = _Quitter('quit', '')


def _user_traceback(tb):
    frames = []
    while tb is not None:
        frames.append(tb)
        tb = tb.tb_next
    while frames and not frames[0].tb_frame.f_code.co_filename.startswith(_USER_FILE):
        frames.pop(0)
    kept = [frame for frame in frames if frame.tb_frame.f_code.co_filename != '${DRIVER_FILENAME}']
    for frame, following in zip(kept, kept[1:] + [None]):
        frame.tb_next = following
    return kept[0] if kept else None


def _show_error(error):
    tb = _user_traceback(error.__traceback__)
    error = error.with_traceback(tb)
    sys.last_type = type(error)
    sys.last_exc = sys.last_value = error
    sys.last_traceback = tb
    if sys.excepthook is sys.__excepthook__:
        traceback.print_exception(type(error), error, tb)
        return
    try:
        sys.excepthook(type(error), error, tb)
    except BaseException as hook_error:
        hook_error.__context__ = None
        print('Error in sys.excepthook:', file=sys.stderr)
        traceback.print_exception(type(hook_error), hook_error, _user_traceback(hook_error.__traceback__))
        print('\nOriginal exception was:', file=sys.stderr)
        traceback.print_exception(type(error), error, tb)


def _exit_code(error):
    code = error.code
    if code is None:
        return 0
    if isinstance(code, int):
        status = int(code)
        if not -_STATUS_LIMIT <= status < _STATUS_LIMIT:
            status = -1
        return status & 0xFF
    print(code, file=sys.stderr)
    return 1


async def _armed(awaitable):
    _state['armed'] = True
    try:
        return await awaitable
    finally:
        _state['armed'] = False


async def _evaluate(source, filename):
    tree = _compiler.compiler(source, filename, 'exec', ast.PyCF_ONLY_AST, incomplete_input=False)
    for index, statement in enumerate(tree.body):
        last = index == len(tree.body) - 1
        item = ast.Interactive([statement]) if last else ast.Module([statement], [])
        code = _compiler.compiler(item, filename, 'single' if last else 'exec')
        result = eval(code, __main__.__dict__)
        if code.co_flags & inspect.CO_COROUTINE:
            await result


def _pip_words(source):
    code = [line for line in source.split('\n') if line.strip() and not line.lstrip().startswith('#')]
    if len(code) != 1:
        return None
    try:
        words = shlex.split(code[0], comments=True)
    except ValueError:
        return None
    if len(words) >= 2 and words[0] in _PIP_COMMANDS and words[1] in _PIP_ACTIONS:
        return words[1:]
    return None


async def _micropip(run_id):
    try:
        import micropip
    except ImportError:
        await load_package('micropip', run_id)
        try:
            import micropip
        except ImportError:
            return None
    return micropip


async def _pip_install(words, run_id):
    options = {'deps': True, 'pre': False, 'verbose': True}
    requirements = []
    for word in words:
        if word in _PIP_QUIET:
            options['verbose'] = False
        elif word == '--no-deps':
            options['deps'] = False
        elif word == '--pre':
            options['pre'] = True
        elif word in _PIP_UPGRADE:
            continue
        elif word in _PIP_IGNORED:
            print(_state['pip_ignored'].replace('{option}', word), file=sys.stderr)
        elif word.startswith('-'):
            print(f'ERROR: no such option: {word}', file=sys.stderr)
            return 2
        else:
            requirements.append(word)
    if not requirements:
        print('ERROR: You must give at least one requirement to install (see "pip help install")', file=sys.stderr)
        return 1
    micropip = await _micropip(run_id)
    if micropip is None:
        return 1
    try:
        await _armed(micropip.install(requirements, **options))
    except Exception as error:
        print(f'ERROR: {str(error).strip()}', file=sys.stderr)
        return 1
    return 0


def _pip_list(micropip):
    table = [('Package', 'Version'), *sorted((name, package.version) for name, package in micropip.list().items())]
    widths = [max(len(row[column]) for row in table) for column in (0, 1)]
    table.insert(1, tuple('-' * width for width in widths))
    for name, version in table:
        print(f'{name.ljust(widths[0])} {version}')
    return 0


def _pip_show(micropip, names):
    if not names:
        print('ERROR: Please provide a package name or names.', file=sys.stderr)
        return 1
    installed = micropip.list()
    missing = [name for name in names if name not in installed]
    if missing:
        print(f'WARNING: Package(s) not found: {", ".join(missing)}', file=sys.stderr)
    found = [installed[name] for name in names if name in installed]
    if found:
        print('\n---\n'.join(f'Name: {package.name}\nVersion: {package.version}' for package in found))
    return 0 if found else 1


def _pip_uninstall(micropip, words):
    names = [word for word in words if word not in _PIP_YES]
    if not names:
        print('ERROR: You must give at least one requirement to uninstall (see "pip help uninstall")', file=sys.stderr)
        return 1
    try:
        micropip.uninstall(names, verbose=True)
    except Exception as error:
        print(f'ERROR: {str(error).strip()}', file=sys.stderr)
        return 1
    return 0


async def _pip(words, run_id):
    action, *arguments = words
    if action == 'install':
        return await _pip_install(arguments, run_id)
    micropip = await _micropip(run_id)
    if micropip is None:
        return 1
    if action == 'list':
        return _pip_list(micropip)
    if action == 'show':
        return _pip_show(micropip, arguments)
    return _pip_uninstall(micropip, arguments)


async def _run(source, filename, run_id):
    _command.set(run_id)
    try:
        words = _pip_words(source)
        if words is not None:
            return await _pip(words, run_id)
        with warnings.catch_warnings(action='ignore'):
            loading = load_imports(source, run_id)
        await loading
        linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)
        await _armed(_evaluate(source, filename))
        return 0
    except SystemExit as error:
        return _exit_code(error)
    except KeyboardInterrupt as error:
        if not (_state['signalled'] or _state['interrupted']):
            _show_error(error)
        return 130
    except asyncio.CancelledError as error:
        if _state['interrupted']:
            return 130
        _show_error(error)
        return 1
    except BaseException as error:
        _show_error(error)
        return 1
    finally:
        task = asyncio.current_task()
        while task.cancelling():
            task.uncancel()
        sys.stdout.flush()
        sys.stderr.flush()


def start(source, input_message, pip_ignored, run_id):
    filename = f'{_USER_FILE}{_state["inputs"]}>'
    _state['inputs'] += 1
    _state['input_message'] = input_message
    _state['pip_ignored'] = pip_ignored
    _state['interrupted'] = False
    _state['signalled'] = False
    task = asyncio.ensure_future(_run(source, filename, run_id))
    _state['task'] = task
    return task


def _cancel_started_by(task):
    owner = task.get_context().get(_command)
    for other in asyncio.all_tasks(task.get_loop()):
        if other is not task and other.get_context().get(_command) == owner:
            other.cancel()


def cancel():
    task = _state['task']
    if task is None or task.done():
        return
    _state['interrupted'] = True
    if task.get_coro().cr_running:
        _cancel_started_by(task)
    else:
        _state['signalled'] = True
        task.cancel()
`

export const PYODIDE_WORKER_SOURCE = String.raw`
const DRIVER = ${JSON.stringify(DRIVER_SOURCE)}
const DRIVER_FILENAME = ${JSON.stringify(DRIVER_FILENAME)}
let pyodide = null
let driver = null
let buffer = null
let current = null
let cancelled = false
let chain = Promise.resolve()
let budget = Infinity
let runMeter = { used: 0, full: false }
let idleMeter = { used: 0, full: false }
const queued = new Set()
const interrupted = new Set()
const decoders = [new TextDecoder(), new TextDecoder()]

const post = (message) => self.postMessage(message)
const errorText = (error) => (error instanceof Error ? error.message : String(error))

const emit = (text, owner) => {
  if (!text) return
  const id = typeof owner === 'number' ? owner : null
  const meter = id !== null && id === current ? runMeter : idleMeter
  if (meter.full) return
  let kept = text
  if (meter.used + text.length > budget) {
    kept = text.slice(0, budget - meter.used)
    if (/[\ud800-\udbff]$/.test(kept)) kept = kept.slice(0, -1)
    meter.full = true
  }
  meter.used += kept.length
  if (kept) post({ type: 'output', id, text: kept })
  if (meter.full) post({ type: 'truncated', id: meter === runMeter ? id : null })
}

const line = (text, owner) => emit(String(text) + '\n', owner)

const NO_OP_PROGRESS = / already loaded from |^No new packages to load$/

const reporter = (owner) => ({
  messageCallback: (text) => {
    if (!NO_OP_PROGRESS.test(String(text))) line(text, owner)
  },
  errorCallback: (text) => line(text, owner),
})

const sink = (fd) => ({
  write: (bytes) => {
    emit(decoders[fd - 1].decode(bytes, { stream: true }), current)
    return bytes.length
  },
})

const flush = (owner) => {
  for (const decoder of decoders) emit(decoder.decode(), owner)
}

let dead = false

const errorName = (error) => (error instanceof Error ? error.name + ': ' + error.message : String(error))

const fatal = (error) => {
  if (dead) return
  dead = true
  flush(current)
  const exited = Number.isInteger(error.status)
  post({ type: 'fatal', status: exited ? error.status & 255 : null, reason: exited ? '' : errorName(error) })
}

let notified = null
let delivered = null

const notifyInterrupt = (signalled, own) => {
  if (signalled === true && buffer) buffer[1] = 1
  if (own === true) delivered = current
  if (current === null || notified === current) return
  notified = current
  post({ type: 'interrupted', id: current })
}

const uncaught = (error) => {
  if (error && error.pyodide_fatal_error === true) {
    fatal(error)
    return
  }
  if (error instanceof Error && error.type === 'KeyboardInterrupt' && current !== null && notified === current) return
  const text = error instanceof Error && typeof error.type === 'string' ? error.message : String(error)
  emit(text.endsWith('\n') ? text : text + '\n', current)
}

self.addEventListener('error', (event) => {
  event.preventDefault()
  uncaught(event.error ?? event.message)
})

self.addEventListener('unhandledrejection', (event) => {
  event.preventDefault()
  uncaught(event.reason)
})

const loaderIndexURL = async (indexURL) => {
  if (!indexURL.startsWith('file:') || typeof process !== 'object') return indexURL
  const { fileURLToPath } = await import('node:url')
  return fileURLToPath(indexURL)
}

const loadImports = async (source, owner) => {
  try {
    await pyodide.loadPackagesFromImports(source, reporter(owner))
  } catch (error) {
    line(errorText(error), owner)
  }
}

const loadPackage = async (name, owner) => {
  try {
    await pyodide.loadPackage(name, reporter(owner))
  } catch (error) {
    line(errorText(error), owner)
  }
}

const preload = async (packages) => {
  if (packages.length === 0) return
  try {
    await pyodide.loadPackage(packages, { messageCallback: () => undefined, errorCallback: () => undefined })
  } catch {
    return
  }
}

const startDriver = () => {
  const scope = pyodide.globals.get('dict')()
  scope.set('load_imports', loadImports)
  scope.set('load_package', loadPackage)
  scope.set('notify_interrupt', notifyInterrupt)
  scope.set('interrupt_pending', () => buffer !== null && buffer[2] === 1)
  pyodide.runPython(DRIVER, { globals: scope, filename: DRIVER_FILENAME })
  driver = {
    start: scope.get('start'),
    cancel: scope.get('cancel'),
    isComplete: scope.get('is_complete'),
    split: scope.get('split'),
  }
  const python = scope.get('PYTHON_VERSION')
  scope.destroy()
  return python
}

const boot = async (request) => {
  try {
    const { loadPyodide } = await import(request.indexURL + 'pyodide.mjs')
    pyodide = await loadPyodide({ indexURL: await loaderIndexURL(request.indexURL) })
    pyodide.setStdout(sink(1))
    pyodide.setStderr(sink(2))
    pyodide.setStdin({ stdin: () => null })
    if (request.buffer) {
      buffer = request.buffer
      pyodide.setInterruptBuffer(buffer)
    }
    const python = startDriver()
    await preload(request.packages)
    post({ type: 'ready', version: pyodide.version, python })
  } catch (error) {
    post({ type: 'boot-error', message: errorText(error) })
  }
}

const run = async (request) => {
  queued.delete(request.id)
  if (interrupted.delete(request.id)) {
    post({ type: 'done', id: request.id, exitCode: 130 })
    return
  }
  current = request.id
  cancelled = false
  budget = request.outputLimit > 0 ? request.outputLimit : Infinity
  runMeter = { used: 0, full: false }
  idleMeter = { used: 0, full: false }
  let exitCode = 1
  let task = null
  try {
    task = driver.start(request.code, request.inputMessage, request.pipIgnored, request.id)
    exitCode = await task
  } catch (error) {
    if (cancelled) exitCode = 130
    else line(errorText(error), request.id)
  } finally {
    if (task) task.destroy()
    flush(request.id)
    current = null
    post({ type: 'done', id: request.id, exitCode })
  }
}

const interrupt = (id) => {
  if (id === current) {
    cancelled = true
    notifyInterrupt()
    if (delivered === id) return
    if (buffer) buffer.set([0, 1])
    driver.cancel()
  } else if (queued.has(id)) {
    interrupted.add(id)
  }
}

const check = (request) => {
  let complete = true
  try {
    if (driver) complete = driver.isComplete(request.source) === true
  } catch {
    complete = true
  }
  post({ type: 'checked', id: request.id, complete })
}

const divide = (request) => {
  let pieces
  try {
    pieces = JSON.parse(driver.split(request.text))
  } catch {
    pieces = [request.text]
  }
  post({ type: 'pieces', id: request.id, pieces })
}

self.onmessage = (event) => {
  const message = event.data
  if (message.type === 'boot') {
    boot(message)
  } else if (message.type === 'run') {
    queued.add(message.id)
    chain = chain.then(() => run(message)).catch(() => undefined)
  } else if (message.type === 'interrupt') {
    interrupt(message.id)
  } else if (message.type === 'check') {
    check(message)
  } else if (message.type === 'split') {
    divide(message)
  }
}
`
