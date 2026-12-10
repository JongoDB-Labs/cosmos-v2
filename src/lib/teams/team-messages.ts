/**
 * Plain refusal messages about an item's team. Kept apart from
 * item-team.server.ts (which imports the database client) so browser code, such
 * as the batch checks that run while someone types, can show the same words.
 */
export const TEAM_NOT_IN_PROJECT_MESSAGE = "That team isn't part of this project.";
