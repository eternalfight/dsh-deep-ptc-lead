// The lead row entry. The package exports map is a whitelist keyed by flat module names
// (scripts/check.mjs asserts `lib/<row>.mjs` exists), so the implementation lives in lib/lead/
// and this file is the row the preset names — the same shape as lib/bundled-skills.mjs.
export * from './lead/mount.mjs';
