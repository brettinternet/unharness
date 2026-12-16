import { runCli } from "./cli";

export { type CliIo, runCli } from "./cli";
export {
  isScenarioName,
  NAMED_SCENARIOS,
  type ScenarioName,
  seedDefaultSession,
  seedScenario,
} from "./scenarios";
export {
  DEFAULT_BACKEND_ID,
  DEFAULT_DISPLAY_NAME,
  DEFAULT_MAX_ATTACHMENT_BYTES,
  DEFAULT_WEB_DIST_DIR,
  type MintedPairingLink,
  parsePort,
  type ReferenceServerHandle,
  type ReferenceServerOptions,
  readServerConfig,
  type ServerConfig,
  startReferenceServer,
} from "./server";
export {
  buildSampleCardArtifact,
  REFERENCE_COMMANDS,
  ReferenceSimulator,
  type ReferenceSimulatorOptions,
  type SimulatorMessageResult,
} from "./simulator";
export {
  type ApprovalExecutionModel,
  type ConsumedPairingCode,
  ReferenceStore,
  type SingleUseGrant,
  SqliteDeviceStore,
  type StoredApproval,
  type StoredArtifact,
  type StoredQuestion,
  type StoredSessionRow,
} from "./store";

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2));
  if (code !== 0) {
    process.exit(code);
  }
}
