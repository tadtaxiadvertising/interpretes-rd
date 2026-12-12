// Explicit offline operator review. No Docker, registry, network or writes.
import { pathToFileURL } from 'node:url';
import { readEvidence } from './recovery-registry-manifest.mjs';
import { planComponentCompatibility, inspectPlannedCompatibility } from './component-compatibility-plan.mjs';

const flags = Object.freeze({
  functionalChecksExecuted: 0, provenanceVerified: false,
  deploymentAuthorized: false, rollbackAuthorized: false,
});
const unresolved = () => ({ status: 'UNRESOLVED', completed: 0, required: 8, ...flags });
const exactScope = value => typeof value === 'string' && value.length === 64 && !/[^a-f0-9]/.test(value);

export function reviewLocalEvidence(args, read = readEvidence) {
  try {
    if (args.length === 2 && args[0] === '--plan-local') {
      const plan = planComponentCompatibility(read(args[1]));
      if (plan.status !== 'PLAN_ONLY') return unresolved();
      return { status: 'PLAN_ONLY', scopeId: plan.scopeId, planned: 8, required: 8, ...flags };
    }
    if (args.length === 4 && args[0] === '--review-local' && exactScope(args[2])) {
      const input = read(args[1]);
      // Reject wrong approval before opening the results document.
      const plan = planComponentCompatibility(input);
      if (plan.status !== 'PLAN_ONLY' || plan.scopeId !== args[2]) return unresolved();
      const review = inspectPlannedCompatibility(input, args[2], read(args[3]));
      if (review.status !== 'REVIEW_ONLY') return unresolved();
      return { ...review, ...flags };
    }
  } catch { /* Never emit private paths, input values or error messages. */ }
  return unresolved();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const evidence = reviewLocalEvidence(process.argv.slice(2));
  console.log(JSON.stringify(evidence));
  if (evidence.status === 'UNRESOLVED') process.exitCode = 78;
}
