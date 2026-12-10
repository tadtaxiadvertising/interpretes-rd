// Offline structural review only. The expected identity must come from
// independently reviewed release evidence, not from the receipt being checked.
const fields = Object.freeze(['repository','component','buildId','runId','runAttempt','digest']);
const receiptFields = Object.freeze([...fields,'schemaVersion','evidence','tag','reference','deploymentAuthorized','rollbackAuthorized']);
const result = status => Object.freeze({status,deploymentAuthorized:false,rollbackAuthorized:false,registryAvailabilityVerified:false,provenanceVerified:false});
const exactHex = (value, length) => typeof value === 'string' && value.length === length && !/[^a-f0-9]/.test(value);
const validInteger = value => typeof value === 'string' && value.length <= 20 && value.length > 0 &&
  value[0] !== '0' && !/[^0-9]/.test(value);
const validRepository = value => typeof value === 'string' && value.length <= 200 &&
  value.split('/').length === 2 && value.split('/').every(part =>
    part.length > 0 && part !== '.' && part !== '..' && !/[^a-z0-9_.-]/.test(part));
const validDigest = value => typeof value === 'string' && value.startsWith('sha256:') && exactHex(value.slice(7),64);

function exactRecord(value, keys) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const names = Reflect.ownKeys(descriptors);
  return names.length === keys.length && keys.every(key =>
    Object.hasOwn(descriptors,key) && Object.hasOwn(descriptors[key],'value') && descriptors[key].enumerable);
}

export function inspectRecoveryReceipt(receipt, expected) {
  try {
    if (!exactRecord(expected,fields) || !exactRecord(receipt,receiptFields) ||
        !validRepository(expected.repository) || !['frontend','api','worker'].includes(expected.component) ||
        !exactHex(expected.buildId,40) || !validInteger(expected.runId) ||
        !validInteger(expected.runAttempt) || !validDigest(expected.digest) ||
        !fields.every(key => receipt[key] === expected[key]) ||
        receipt.schemaVersion !== 1 || receipt.evidence !== 'MATCHING_PUSH_AND_REGISTRY_DIGEST' ||
        receipt.deploymentAuthorized !== false || receipt.rollbackAuthorized !== false) return result('UNRESOLVED');
    const repository = 'ghcr.io/' + expected.repository + '-' + expected.component;
    const tag = repository + ':sha-' + expected.buildId + '-run-' + expected.runId + '-attempt-' + expected.runAttempt;
    if (receipt.tag !== tag || receipt.reference !== repository + '@' + expected.digest) return result('UNRESOLVED');
    return result('REVIEW_ONLY');
  } catch {
    return result('UNRESOLVED');
  }
}
