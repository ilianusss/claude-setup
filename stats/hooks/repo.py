import re
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

GIT_TIMEOUT_SECONDS = 1
SCP_LIKE_REMOTE = re.compile(r"\A(?:[^@/]+@)?(?P<host>[^:/]+):(?P<path>[^/].*)\Z")
URL_SCHEMES = ("https", "http", "ssh", "git")
SSH_SCHEMES = ("ssh", "git")


def run(arguments, cwd=None):
    try:
        result = subprocess.run(arguments, cwd=cwd, capture_output=True, text=True, timeout=GIT_TIMEOUT_SECONDS)
    except (OSError, subprocess.SubprocessError):
        return None
    return result.stdout.strip() if result.returncode == 0 else None


def ssh_hostname(alias):
    config = run(["ssh", "-G", alias]) or ""
    return next((line.split(" ", 1)[1] for line in config.splitlines() if line.startswith("hostname ")), alias)


def slug(host, path):
    path = path.strip("/").removesuffix(".git").strip("/")
    return f"{host.lower()}/{path}" if host and path else None


def normalise_remote(url, resolve_host):
    parts = urlsplit(url)
    if parts.scheme in URL_SCHEMES:
        host = resolve_host(parts.hostname) if parts.scheme in SSH_SCHEMES and parts.hostname else parts.hostname
        return slug(host, parts.path)
    scp_like = SCP_LIKE_REMOTE.match(url)
    return slug(resolve_host(scp_like["host"]), scp_like["path"]) if scp_like else None


def nearest_existing(path):
    return next((directory for directory in [path, *path.parents] if directory.is_dir()), None)


def repo_identity(cwd):
    directory = nearest_existing(Path(cwd))
    common_dir = directory and run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], cwd=directory)
    if not common_dir:
        return {"repo": None, "root": None}
    common = Path(common_dir)
    root = common.parent if common.name == ".git" else common
    remote = run(["git", "remote", "get-url", "origin"], cwd=directory)
    return {"repo": remote and normalise_remote(remote, ssh_hostname), "root": str(root)}
