// Pure rehearsal evidence validator. Never pulls, builds, runs or deploys images.
const components = Object.freeze(['frontend', 'api', 'worker']);
const requiredChecks = Object.freeze([
  'http-contract', 'authentication-session', 'roleplay-start-guard',
  'queue-lease-contract', 'storage-contract', 'rollback-contract',
]);
const exactHex = (value, length) =>
  typeof value === 'string' && value.length === length && !/[^a-f0-9]/.test(value);
const digest = value => typeof value === 'string' && value.startsWith('sha256:') && exactHex(value.slice(7), 64);
const result = (status, completed = 0) => Object.freeze({
  status, completed, required: 8, deploymentAuthorized: false, rollbackAuthorized: false,
});

const scopeFields = ['scopeId', 'schemaDigest', 'configDigest', 'environment'];
const imageFields = ['component', 'buildId', 'imageDigest'];
const receiptFields = [...scopeFields, 'receiptId', 'selection', 'observed', 'checks'];

function exactRecord(value, keys) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return Reflect.ownKeys(descriptors).length === keys.length && keys.every(key =>
    Object.hasOwn(descriptors, key) && Object.hasOwn(descriptors[key], 'value') &&
    descriptors[key].enumerable);
}

function exactReceiptArray(value) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  return descriptors.length?.value === 8 && Reflect.ownKeys(descriptors).length === 9 &&
    Array.from({ length: 8 }, (_, i) => String(i)).every(key =>
      Object.hasOwn(descriptors, key) && Object.hasOwn(descriptors[key], 'value') &&
      descriptors[key].enumerable);
}

/**
 * Accept only a complete set of eight exact old/new image combinations under
 * the same synthetic schema and configuration scope. Receipt claims must be
 * independently authenticated by an operator; this function does not do so.
 * A complete matrix is review evidence, never a release authorization.
 */
export function inspectComponentCompatibilityMatrix(input) {
  try {
    if (!exactRecord(input, [...scopeFields, 'images', 'receipts']) ||
        !exactHex(input.scopeId, 64) || !digest(input.schemaDigest) ||
        !digest(input.configDigest) || input.environment !== 'isolated-synthetic' ||
        !exactRecord(input.images, components) || !exactReceiptArray(input.receipts))
      return result('UNRESOLVED');

    const imageMap = new Map();
    const imageDigests = new Set();
    // The planner binds each version to a single Git revision across all components.
    const cohortBuildIds = new Map();
    for (const component of components) {
      const pair = input.images[component];
      if (!exactRecord(pair, ['previous', 'candidate'])) return result('UNRESOLVED');
      for (const version of ['previous', 'candidate']) {
        const image = pair[version];
        if (!exactRecord(image, imageFields) || image.component !== component || !exactHex(image.buildId, 40) ||
            !digest(image.imageDigest) || imageDigests.has(image.imageDigest))
          return result('UNRESOLVED');
        if (cohortBuildIds.has(version) && cohortBuildIds.get(version) !== image.buildId)
          return result('UNRESOLVED');
        cohortBuildIds.set(version, image.buildId);
        imageDigests.add(image.imageDigest);
        imageMap.set(component + '/' + version, image);
      }
      if (pair.previous.buildId === pair.candidate.buildId) return result('UNRESOLVED');
    }
    const combinations = new Set();
    const receiptIds = new Set();
    for (const receipt of input.receipts) {
      if (!exactRecord(receipt, receiptFields) || !exactHex(receipt.receiptId, 64) || receiptIds.has(receipt.receiptId) ||
          receipt.scopeId !== input.scopeId || receipt.schemaDigest !== input.schemaDigest ||
          receipt.configDigest !== input.configDigest || receipt.environment !== input.environment ||
          !exactRecord(receipt.selection, components) || !exactRecord(receipt.observed, components) ||
          !exactRecord(receipt.checks, requiredChecks))
        return result('UNRESOLVED');
      const bits = [];
      for (const component of components) {
        const version = receipt.selection[component];
        if (version !== 'previous' && version !== 'candidate') return result('UNRESOLVED');
        const expected = imageMap.get(component + '/' + version);
        const actual = receipt.observed[component];
        if (!exactRecord(actual, imageFields) || actual.component !== component || actual.buildId !== expected.buildId ||
            actual.imageDigest !== expected.imageDigest) return result('UNRESOLVED');
        bits.push(version === 'candidate' ? '1' : '0');
      }
      const key = bits.join('');
      if (combinations.has(key)) return result('UNRESOLVED');
      if (!requiredChecks.every(check => Object.hasOwn(receipt.checks, check) && receipt.checks[check] === 'PASS'))
        return result('UNRESOLVED');
      combinations.add(key);
      receiptIds.add(receipt.receiptId);
    }
    return result('REVIEW_ONLY', combinations.size);
  } catch {
    return result('UNRESOLVED');
  }
}
