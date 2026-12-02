/**
 * What one side has installed, as the worker last reported: this PC's models, or the pod's (`null` without
 * a pod set up, or before the worker has reported).
 */
export function modelsOn(engine: Engine.Status | null, place: Engine.Place) {
  if (!engine) return null
  return place === "pod" ? (engine.podEngine?.models ?? null) : engine.models
}
