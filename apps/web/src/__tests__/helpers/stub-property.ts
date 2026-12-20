/**
 * Temporarily override a property on `target` (e.g. `globalThis` or `navigator`)
 * as a writable, configurable data property, and return a cleanup callback that
 * restores the exact original property descriptor (or deletes the property if it
 * did not exist before).
 *
 * Prevents `Object.defineProperty(..., { configurable: true, value })` from
 * leaving non-writable own properties behind across test files.
 */
export function stubProperty(target: object, key: PropertyKey, value: unknown): () => void {
  const prevDescriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, {
    configurable: true,
    writable: true,
    value,
  });
  return () => {
    if (prevDescriptor) {
      Object.defineProperty(target, key, prevDescriptor);
    } else {
      delete (target as Record<PropertyKey, unknown>)[key];
    }
  };
}
