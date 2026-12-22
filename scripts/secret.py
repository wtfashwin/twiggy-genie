#!/usr/bin/env python3
"""Keep tokens out of chat, logs and the repo.

Secrets live in ~/.twiggy/secrets/<NAME> (folder 0700, files 0600), outside the repo.
No command prints a secret: they show names and lengths only, and `run` masks every
stored secret in the output of the command it runs.

  python3 scripts/secret.py set NAME [--clipboard | --popup]
      Hidden prompt in a terminal. With --clipboard, or with no terminal (`! ...` in
      Claude Code), it reads the clipboard instead and then clears it. --popup opens a
      macOS dialog with a hidden field, so it works even when Claude Code runs it.
  python3 scripts/secret.py gen NAME      store a random 48-character secret
  python3 scripts/secret.py list          names and lengths
  python3 scripts/secret.py delete NAME
  python3 scripts/secret.py run NAME[,NAME...] [--stdin NAME] -- command [args...]
      Run a command with those secrets as environment variables. --stdin also writes
      one secret to the command's standard input (no trailing newline).

Masking catches a secret printed as is, not one the command encodes or splits.
"""

import getpass
import os
import re
import secrets
import signal
import subprocess
import sys
import threading
from pathlib import Path

STORE = Path(os.environ.get("TWIGGY_SECRETS_DIR") or Path.home() / ".twiggy" / "secrets")
NAME_RE = re.compile(r"[A-Z][A-Z0-9_]{0,63}")
MIN_LEN, MAX_LEN = 8, 4096
# A wrong copy is caught by its prefix, without showing any of the value.
PREFIXES = {"GROQ_API_KEY": "gsk_", "OPENROUTER_API_KEY": "sk-or-"}


def fail(message):
    print(f"secret.py: {message}", file=sys.stderr)
    sys.exit(2)


def path_of(name):
    if not NAME_RE.fullmatch(name):
        fail(f"bad name {name!r}: use capital letters, digits and _, e.g. GROQ_API_KEY")
    return STORE / name


def stored_names():
    return sorted(p.name for p in STORE.iterdir() if NAME_RE.fullmatch(p.name)) if STORE.is_dir() else []


def load(name):
    path = path_of(name)
    if not path.is_file():
        fail(f"{name} is not set. Run: python3 scripts/secret.py set {name}")
    return path.read_text().strip()


def save(name, value):
    if not MIN_LEN <= len(value) <= MAX_LEN:
        fail(f"{name} must be {MIN_LEN} to {MAX_LEN} characters, got {len(value)}. Copy only the token.")
    if any(c.isspace() for c in value):
        fail(f"{name} contains a space or line break. Copy only the token.")
    STORE.mkdir(parents=True, exist_ok=True)
    os.chmod(STORE, 0o700)
    target = path_of(name)
    tmp = target.with_name(f".{name}.tmp")
    tmp.unlink(missing_ok=True)
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        f.write(value)
    os.replace(tmp, target)
    prefix = PREFIXES.get(name)
    shape = "" if prefix is None else (f", starts with {prefix} as expected" if value.startswith(prefix) else f". WARNING: {name} usually starts with {prefix}; check what you copied")
    print(f"Saved {name} ({len(value)} characters{shape}) to {target}")


def popup(name):
    """Ask in a macOS dialog with a hidden field. The value comes back on a pipe, never in argv."""
    script = f'''activate
with timeout of 900 seconds
	set theValue to text returned of (display dialog "Paste {name}. It stays hidden and is saved only on this Mac." default answer "" with hidden answer with title "Twiggy secret" buttons {{"Cancel", "Save"}} default button "Save" cancel button "Cancel")
end timeout
return theValue'''
    try:
        result = subprocess.run(["osascript", "-e", script], capture_output=True, text=True)
    except OSError:
        fail("could not open the popup (osascript is macOS only). Use --clipboard instead.")
    if result.returncode != 0:
        # Show only the error number, never the raw output.
        code = re.search(r"\((-?\d+)\)\s*$", result.stderr)
        fail("cancelled, nothing saved." if code and code[1] == "-128" else f"the popup failed (error {code[1] if code else result.returncode}), nothing saved.")
    return result.stdout.strip()


def cmd_set(args):
    if not args:
        fail("usage: set NAME [--clipboard | --popup]")
    name, use_clipboard = args[0], "--clipboard" in args[1:] or not sys.stdin.isatty()
    path_of(name)
    if "--popup" in args[1:]:
        value = popup(name)
        save(name, value)
        # Clear the clipboard only if it still holds the key that was pasted.
        if subprocess.run(["pbpaste"], capture_output=True, text=True, check=False).stdout.strip() == value:
            subprocess.run(["pbcopy"], input="", text=True, check=False)
            print("Clipboard cleared.")
    elif use_clipboard:
        try:
            value = subprocess.run(["pbpaste"], capture_output=True, text=True, check=True).stdout
        except (OSError, subprocess.CalledProcessError):
            fail("could not read the clipboard (pbpaste). Run this in a terminal to paste at a hidden prompt.")
        save(name, value.strip())
        subprocess.run(["pbcopy"], input="", text=True, check=False)
        print("Clipboard cleared.")
    else:
        save(name, getpass.getpass(f"Paste {name} (it stays hidden), then press Enter: ").strip())


def cmd_run(args):
    if "--" not in args or args.index("--") == len(args) - 1:
        fail("usage: run NAME[,NAME...] [--stdin NAME] -- command [args...]")
    head, command = args[: args.index("--")], args[args.index("--") + 1 :]
    stdin_name = None
    if "--stdin" in head:
        at = head.index("--stdin")
        if at + 1 >= len(head):
            fail("--stdin needs a NAME")
        stdin_name = head[at + 1]
        del head[at : at + 2]
    env = dict(os.environ)
    for name in (n for part in head for n in part.split(",") if n):
        env[name] = load(name)
    stdin_value = load(stdin_name) if stdin_name else None
    # Mask every stored secret, longest first, not only the ones this command gets.
    masks = sorted(((load(n).encode(), f"[{n}]".encode()) for n in stored_names()), key=lambda m: -len(m[0]))

    def pump(src, dst):
        for line in iter(src.readline, b""):
            for value, label in masks:
                line = line.replace(value, label)
            dst.write(line)
            dst.flush()

    try:
        proc = subprocess.Popen(command, env=env, stdin=subprocess.PIPE if stdin_name else None, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as error:
        fail(f"could not start {command[0]}: {error.strerror}")
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda signum, _frame: proc.send_signal(signum))
    pumps = [threading.Thread(target=pump, args=pair) for pair in ((proc.stdout, sys.stdout.buffer), (proc.stderr, sys.stderr.buffer))]
    for t in pumps:
        t.start()
    if stdin_value is not None:
        try:
            proc.stdin.write(stdin_value.encode())
            proc.stdin.close()
        except BrokenPipeError:
            pass
    code = proc.wait()
    for t in pumps:
        t.join()
    sys.exit(code if code >= 0 else 128 - code)


def main(argv):
    command, args = (argv[0], argv[1:]) if argv else ("help", [])
    if command == "set":
        cmd_set(args)
    elif command == "gen" and len(args) == 1:
        save(args[0], secrets.token_hex(24))
    elif command == "list":
        for name in stored_names():
            print(f"{name}: {len(load(name))} characters")
        if not stored_names():
            print(f"No secrets in {STORE}")
    elif command == "delete" and len(args) == 1:
        path_of(args[0]).unlink(missing_ok=True)
        print(f"Deleted {args[0]}")
    elif command == "run":
        cmd_run(args)
    else:
        print(__doc__.strip())
        sys.exit(0 if command in ("help", "-h", "--help") else 2)


if __name__ == "__main__":
    main(sys.argv[1:])
