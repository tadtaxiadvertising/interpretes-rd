#!/usr/bin/env python3
"""Manual single read-only export using reviewed arguments and input digests."""
import argparse
from datetime import datetime, timezone
import importlib.util
import os
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, HERE / filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


guard = load("offline_guard", "run-reviewed-offline-backup-stage.py")
inputs = load("export_inputs", "review-backup-export-inputs.py")
STAGES = {
    "postgres": ("bash", "scripts/ops/export-postgres-backup.sh", "/bin/bash"),
    "storage": ("python3", "scripts/ops/export-storage-backup.py", "/usr/bin/python3"),
}
CONFIRM = "CONFIRMAR_EXPORTACION_VINCULADA_REVISADA"


def require(condition):
    if not condition:
        raise ValueError("reviewed export stage not permitted")


def run_stage(doc, project, source_sha, plan_sha, name, argv, input_sha, ca_sha,
              evidence, confirm, *, env, checkout=guard.check_checkout,
              verify=inputs.verify, review_readiness=inputs.stage.plan.readiness.review,
              clock=lambda: datetime.now(timezone.utc), run=subprocess.run):
    require(name in STAGES and confirm == CONFIRM)
    require(isinstance(argv, list))
    argv = list(argv)
    interpreter, script, executable = STAGES[name]
    require(argv[:2] == [interpreter, script])
    require((name == "postgres" and ca_sha is not None)
            or (name == "storage" and ca_sha is None))
    for _ in range(2):
        checkout(source_sha, env)
        now = clock()
        readiness = review_readiness(evidence, project, source_sha,
                                     now.strftime("%Y-%m-%dT%H:%M:%S+00:00"))
        require(readiness["status"] == "DECLARATIONS_COMPLETE")
        report = verify(doc, project, source_sha, plan_sha, name, argv,
                        input_sha, ca_sha, now)
        require(report["status"] == "EXPORT_INPUTS_MATCH")
    require(clock() < inputs.stage.plan.readiness.timestamp(doc["expires_at"]))
    # Use the exact reviewed argument list with only the executable and script
    # resolved to fixed paths. No shell evaluation or automatic next stage.
    # Source files must remain quiescent: this is not an atomic file snapshot.
    command = [executable, str(guard.ROOT / script), *argv[2:]]
    completed = run(command, cwd=guard.ROOT, env=env, check=False)
    require(completed.returncode == 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    for arg in ("plan", "project", "source-sha", "expected-plan-sha",
                "expected-input-sha", "evidence", "confirm"):
        parser.add_argument("--" + arg, required=True)
    parser.add_argument("--expected-ca-sha")
    parser.add_argument("--stage", choices=tuple(STAGES), required=True)
    parser.add_argument("argv", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(args.confirm == CONFIRM and args.argv and args.argv[0] == "--")
        env = guard.trusted_env()
        reader = inputs.stage.plan.readiness.read_private
        run_stage(reader(args.plan), args.project, args.source_sha,
                  args.expected_plan_sha, args.stage, args.argv[1:],
                  args.expected_input_sha, args.expected_ca_sha,
                  reader(args.evidence), args.confirm, env=env)
    except Exception:
        parser.exit(1, "Reviewed export not confirmed; inspect private evidence and partial output. Do not retry automatically.\n")
    print("Reviewed export returned success; scope and independent verification remain required.")


if __name__ == "__main__":
    main()
