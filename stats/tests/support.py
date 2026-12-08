import importlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HOOKS_DIR = Path(__file__).resolve().parent.parent / "hooks"
DASHBOARD_DIR = Path(__file__).resolve().parent.parent / "dashboard"
sys.path[:0] = [str(HOOKS_DIR), str(DASHBOARD_DIR)]

# A git hook running these tests exports GIT_DIR and friends, which would point every git command of a test at this repo.
for name in [name for name in os.environ if name.startswith("GIT_")]:
    del os.environ[name]


def load(module_name):
    return importlib.import_module(module_name)


def run_script(path, *args, **options):
    return subprocess.run([sys.executable, str(path), *args], capture_output=True, text=True, **options)


def temporary_directory(test):
    directory = tempfile.TemporaryDirectory()
    test.addCleanup(directory.cleanup)
    return Path(directory.name).resolve()


def git(cwd, *args):
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def init_repo(path, remote=None, email="me@example.com"):
    path.mkdir(parents=True, exist_ok=True)
    git(path, "init", "-q", "-b", "main")
    git(path, "config", "user.email", email)
    git(path, "config", "user.name", "Me")
    if remote:
        git(path, "remote", "add", "origin", remote)
    return path


def write_jsonl(path, lines):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join((line if isinstance(line, str) else json.dumps(line)) + "\n" for line in lines))


def read_jsonl(directory):
    return [json.loads(line) for log in sorted(directory.glob("*.jsonl")) for line in log.read_text().splitlines()]
