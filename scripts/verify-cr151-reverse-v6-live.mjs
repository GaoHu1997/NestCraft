if (process.env.CR151_FLOW_VERSION && process.env.CR151_FLOW_VERSION !== "6") {
  throw new Error("CR151_FLOW_VERSION conflicts with the reverse@6 validation entry.");
}
process.env.CR151_FLOW_VERSION = "6";
await import("./verify-cr151-reverse-v5-live.mjs");
