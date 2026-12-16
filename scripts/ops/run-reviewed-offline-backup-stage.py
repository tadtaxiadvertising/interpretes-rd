#!/usr/bin/env python3
"""Manual, single-stage offline backup invocation; not an authorization service."""
import argparse
from datetime import datetime, timezone
import importlib.util
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
spec = importlib.util.spec_from_file_location("stage", HERE / "review-backup-stage-arguments.py")
stage_review = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage_review)
STAGES = ("package", "external_copy")
CONFIRM = "CONFIRMAR_ETAPA_OFFLINE_REVISADA"


def require(condition):
    if not condition:
        raise ValueError("offline backup stage not permitted")


def trusted_env():
    # Local Linux operator station only. Do not inherit PG*, proxy, Python,
    # GnuPG, shell startup or Git configuration variables from the caller.
    require(sys.platform.startswith("linux"))
    require(not any(os.environ.get(key) for key in ("CI", "GITHUB_ACTIONS")))
    home = Path.home()
    require(home.is_absolute() and home.is_dir())
    return {"PATH": "/usr/bin:/bin", "HOME": str(home), "LANG": "C.UTF-8",
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
            "GIT_OPTIONAL_LOCKS": "0"}


def check_checkout(source_sha, env):
    def git(*args):
        return subprocess.check_output(["/usr/bin/git", *args], cwd=ROOT,
                                       env=env, timeout=30, stderr=subprocess.DEVNULL)
    require(git("rev-parse", "--show-toplevel").decode().strip() == str(ROOT))
    require(git("rev-parse", "HEAD").decode().strip() == source_sha)
    require(git("status", "--porcelain=v1", "--untracked-files=all",
                "--ignore-submodules=none") == b"")
    # Trusted operator-owned checkout; ignored files and concurrent changes
    # are outside the guarantee. No fetch, checkout, commit or config changes.


def run_stage(doc, project, source_sha, plan_sha, stage, argv, confirm,
              evidence, *, env, checkout=check_checkout,
              verify=stage_review.verify,
              review_readiness=stage_review.plan.readiness.review,
              clock=lambda: datetime.now(timezone.utc),
              run=subprocess.run):
    require(stage in STAGES and confirm == CONFIRM)
    checkout(source_sha, env)
    now = clock()
    readiness = review_readiness(evidence, project, source_sha,
                                 now.strftime("%Y-%m-%dT%H:%M:%S+00:00"))
    require(readiness["status"] == "DECLARATIONS_COMPLETE")
    result = verify(doc, project, source_sha, plan_sha, stage, argv, now)
    require(result["status"] == "PROPOSED_ARGUMENTS_MATCH")
    # Do not reconstruct arguments from a second input or shell expression.
    # Resolve only the two allowed interpreter/script pairs to fixed paths.
    interpreter = "/bin/bash" if stage == "package" else "/usr/bin/python3"
    script = ROOT / argv[1]
    command = [interpreter, str(script), *argv[2:]]
    checkout(source_sha, env)
    require(clock() < stage_review.plan.readiness.timestamp(result["plan_expires_at"]))
    # Explicit invocation of ONE stage, with no automatic retry or next stage.
    # The existing tools retain all of their own validation and failure handling.
    completed = run(command, cwd=ROOT, env=env, check=False)
    require(completed.returncode == 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for arg in ("plan", "project", "source-sha", "expected-plan-sha", "evidence", "confirm"):
        parser.add_argument("--" + arg, required=True)
    parser.add_argument("--stage", required=True, choices=STAGES)
    parser.add_argument("argv", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(args.confirm == CONFIRM and args.argv and args.argv[0] == "--")
        env = trusted_env()
        reader = stage_review.plan.readiness.read_private
        run_stage(reader(args.plan), args.project, args.source_sha,
                  args.expected_plan_sha, args.stage, args.argv[1:], args.confirm,
                  reader(args.evidence), env=env)
    except Exception:
        parser.exit(1, "Offline stage not confirmed; review private evidence and any partial output. Do not retry automatically.\n")
    print("Reviewed offline stage returned success; independent verification and authorization remain required.")


if __name__ == "__main__":
    main()
