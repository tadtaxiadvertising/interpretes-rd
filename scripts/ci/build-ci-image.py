#!/usr/bin/env python3
"""CI-only build using previously verified official Node image digests."""
import argparse
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[2]
BASES = {
    "node:22-alpine": "83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400",
    "node:22": "a9d1a8d55c021ed343f07bf360b214da01a663c00e1ea1ab925e64b296611a31",
    "node:22-bookworm-slim": "bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070",
}
STAGES = {
    "Dockerfile": [("node:22-alpine", "deps"), ("node:22", "builder"), ("node:22-alpine", "runner")],
    "Dockerfile.api": [("node:22-alpine", "builder"), ("node:22-alpine", "runner")],
    "Dockerfile.worker": [("node:22-bookworm-slim", "builder"), ("node:22-bookworm-slim", "runner")],
}


def render(name, source):
    expected = STAGES[name]
    seen = []
    lines = []
    for line in source.splitlines(keepends=True):
        if re.match(r"^\s*#\s*syntax\s*=", line, re.I):
            raise ValueError("unexpected external Dockerfile frontend")
        if re.match(r"^\s*FROM\b", line, re.I):
            match = re.fullmatch(r"FROM (node:[a-z0-9-]+) AS ([a-z]+)\n?", line)
            if not match or match.group(1) not in BASES:
                raise ValueError("unexpected Dockerfile base")
            base, stage = match.groups()
            seen.append((base, stage))
            line = line.replace(base, "public.ecr.aws/docker/library/node@sha256:" + BASES[base], 1)
        lines.append(line)
    if seen != expected:
        raise ValueError("unexpected Dockerfile stage sequence")
    return "".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", choices=tuple(STAGES))
    parser.add_argument("--build-arg", action="append", default=[])
    parser.add_argument("--tag", required=True)
    parser.add_argument("context", choices=["."])
    args = parser.parse_args()
    if os.environ.get("CI") != "true" or os.environ.get("GITHUB_ACTIONS") != "true":
        parser.exit(2, "CI image adapter requires GitHub Actions.\n")
    try:
        if (ROOT / (args.file + ".dockerignore")).exists():
            raise ValueError("Dockerfile-specific ignore rules require review")
        source = (ROOT / args.file).read_bytes().decode("utf-8")
        rendered = render(args.file, source)
        command = ["docker", "build", "--platform", "linux/amd64", "--file", "-", "--tag", args.tag]
        for item in args.build_arg:
            command.extend(["--build-arg", item])
        # Keep the root context and .dockerignore, never write a derived Dockerfile
        # into the checkout. Do not persist credentials or fall back to Docker Hub.
        with tempfile.TemporaryDirectory(prefix="ci-docker-config-") as config:
            env = {**os.environ, "DOCKER_CONFIG": config}
            subprocess.run(command + ["."], cwd=ROOT, env=env,
                           input=rendered.encode("utf-8"), check=True)
    except (OSError, ValueError, subprocess.CalledProcessError):
        parser.exit(1, "CI image build not confirmed.\n")


if __name__ == "__main__":
    main()
