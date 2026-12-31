#!/usr/bin/env python3
"""Fails if this public repo names a client, or holds the review gate's private data.

  python3 .githooks/private.py          every file that is or could be committed, and new commit messages
  .githooks/pre-push runs it by itself  every line, file name and message of the commits being pushed

The names can't be written here, so they come from CLIENT_NAMES (separated by commas), in the
environment or in ~/.agent-kit/secrets.env. Without them this fails: nothing was checked.
It prints where a name is, never the name. Koliseum and agent-kit each have a copy.
"""
import os
import re
import subprocess
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOME = os.environ.get("AGENT_KIT_HOME") or os.path.expanduser("~/.agent-kit")
# Lines that named a client before this test existed, until they are cleaned up. Only ever lower these.
KNOWN = {"supabase/migrations/20261224014840_client_repos.sql": 6}
PRIVATE_FILE = re.compile(r"(^|/)(checklist[^/]*\.md|checklist-versions/.*|log\.jsonl|gate\.log|claims\.json|suggested\.md)$")
PRIVATE_TEXT = re.compile(r"^CL-\d+ |^# Review gate: PR #\d|^## (Confirmed|Disputed|Refuted): ", re.M)


def git(*args):
    return subprocess.run(["git", "-C", REPO] + list(args), check=True, stdout=subprocess.PIPE, text=True, errors="replace").stdout


def names():
    text = os.environ.get("CLIENT_NAMES", "")
    try:
        with open(os.path.join(HOME, "secrets.env"), encoding="utf-8") as f:
            text += "," + ",".join(re.findall(r"^\s*(?:export\s+)?CLIENT_NAMES=[\"']?([^\"'\n]*)", f.read(), re.M))
    except OSError:
        pass
    return sorted({n.strip() for n in text.split(",") if len(n.strip()) >= 4})


def private(path, text):
    return PRIVATE_FILE.search(path) or PRIVATE_TEXT.search(text)


def files(named):
    for path in sorted(set(git("ls-files", "-co", "--exclude-standard", "-z").split("\0")) - {""}):
        full = os.path.join(REPO, path)
        if not os.path.isfile(full):
            continue
        with open(full, encoding="utf-8", errors="replace") as f:
            text = f.read()
        lines = [i for i, line in enumerate(text.splitlines(), 1) if named.search(line)]
        if named.search(path):
            yield "a file name names a client"
        elif len(lines) > KNOWN.get(path, 0):
            yield "%s names a client on line %s" % (path, ", ".join(map(str, lines)))
        if private(path, text):
            yield "%s looks like the review gate's checklist, grades or log" % path
    for sha in git("rev-list", "origin/main..HEAD").split():
        if named.search(git("log", "-1", "--format=%an %ae %B", sha)):
            yield "the message of commit %s names a client" % sha[:7]


def pushed(named, refs):
    """Each new commit by itself: a name that a later commit removes would still become public."""
    new = {}
    for line in refs:
        ref, sha, remote_ref, _ = line.split()
        if not sha.strip("0"):
            continue                                 # deleting a branch publishes nothing
        if named.search(remote_ref):
            yield "the branch name names a client"
        new.update(dict.fromkeys(git("rev-list", sha, "--not", "--remotes").split()))
    for sha in new:
        if named.search(git("log", "-1", "--format=%an %ae %cn %ce %B", sha)):
            yield "the message of commit %s names a client" % sha[:7]
        paths = [p for p in git("show", "--format=", "--name-only", "--diff-filter=d", "-z", sha).split("\0") if p.strip()]
        if any(named.search(p) for p in paths):
            yield "a file name in commit %s names a client" % sha[:7]
        path = ""
        for line in git("show", "--format=", "-U0", "--no-color", "--no-ext-diff", "--text", sha).splitlines():
            if line.startswith("+++ "):
                path = line[6:]
            elif line.startswith("+"):
                text = line.lstrip("+")
                if named.search(text):
                    yield "commit %s adds a line that names a client%s" % (sha[:7], "" if named.search(path) else " in " + path)
                if PRIVATE_TEXT.search(text):
                    yield "commit %s adds the review gate's checklist, grades or log" % sha[:7]
        if any(PRIVATE_FILE.search(p) for p in paths):
            yield "commit %s adds the review gate's checklist, grades or log" % sha[:7]


def main():
    found = names()
    if not found:
        print("FAIL  CLIENT_NAMES is not set, so nothing was checked. Set it in the environment or in ~/.agent-kit/secrets.env")
        return 1
    # "Acme-App" is also found written "acme app" or "acmeapp".
    named = re.compile("|".join(r"[-_ ]?".join(map(re.escape, re.split(r"[-_ ]+", n))) for n in found), re.I)
    bad = list(dict.fromkeys(pushed(named, sys.stdin) if sys.argv[1:] == ["--push"] else files(named)))
    print("\n".join("FAIL  " + b for b in bad) or "PASS  no client names, checklists or grades (%d names looked for)" % len(found))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
