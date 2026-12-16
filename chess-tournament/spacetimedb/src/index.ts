// Module entry point. SpacetimeDB registers the default export (the schema)
// and every named export (reducers, views, lifecycle hooks), so only re-export
// files whose exports are all meant to be registered.
//
//   schema.ts    tables and column types
//   reducers/    the module's API, one file per area
//   lib/         plain helpers shared between reducers (never re-exported)

export { default } from "./schema";

export * from "./reducers/user";
export * from "./reducers/match";
export * from "./reducers/comment";
export * from "./reducers/voice";
