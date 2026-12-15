/**
 * Team layout (USMCPO-58): a per-project switch, `settings.teamLayout`, that
 * only a project manager or org admin may change (see the project PUT route).
 * Default off. Anything other than a stored `true` reads as off.
 */

/** A JSON object: not null, not an array. */
export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Whether Team layout is on for this project. */
export function isTeamLayout(project: { settings: unknown }): boolean {
  return isPlainObject(project.settings) && project.settings.teamLayout === true;
}
