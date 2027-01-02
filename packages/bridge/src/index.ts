#!/usr/bin/env bun
export { AcpAdapter, type AcpAdapterOptions } from "./acp/adapter";
export { JsonRpcError, StdioJsonRpcClient, type StdioJsonRpcOptions } from "./acp/jsonrpc";
export {
  ACP_V2_PREVIEW_SCHEMA_TAG,
  boundToolOutput,
  computeNativeEventKey,
  type DiffFileChange,
  deriveApprovalRisk,
  extractAcpCostUsd,
  extractDiffsFromToolContent,
  isBypassModeValue,
  mapAcpAuthStatus,
  mapAcpCommands,
  mapAcpConfigOptions,
  mapAcpPermissionOptions,
  mapAcpPlan,
  mapAcpQuotaToWait,
  mapAcpUsage,
  mergeAcpToolCall,
  selectSafeModeValue,
  stripAnsi,
} from "./acp/mapper";
export {
  type AdapterEvent,
  type AdapterPromptInput,
  type AdapterPromptResult,
  AdapterRegistry,
  type AdapterSession,
  type AdapterTier,
  type AgentAdapter,
  AgentRejectedError,
  AgentUnavailableError,
  type DiscoveredSession,
  type ResolvedRoot,
  type ResumeSessionInput,
  type StartSessionInput,
} from "./adapter";
export { type CliIo, runBridgeCli } from "./cli";
export {
  type AgentConfig,
  type AttentionWebhookConfig,
  assertPathWithinRoot,
  type BridgeConfig,
  BridgeConfigError,
  buildChildEnv,
  DEFAULT_ENV_ALLOWLIST,
  DEFAULT_IDLE_TIMEOUT_MS,
  type DoorbellPolicy,
  findPermissionBypassArg,
  loadBridgeConfig,
  matchAllowedRoot,
  type PermissionPolicy,
  type PushConfig,
  type RootConfig,
  RootConfinementError,
  resolveAllowedRoots,
  validateBridgeConfig,
} from "./config";
export { type DoctorCheckResult, type DoctorReport, runDoctor } from "./doctor";
export {
  DEFAULT_EXEC_MAX_OUTPUT_BYTES,
  DEFAULT_EXEC_STOP_GRACE_MS,
  ExecAdapter,
  type ExecAdapterOptions,
} from "./exec/adapter";
export { formatHandoffSeedPrompt } from "./handoff";
export {
  encodePiSessionDirName,
  PI_RPC_CAPABILITIES,
  PiRpcAdapter,
  type PiRpcAdapterOptions,
} from "./pi/adapter";
export {
  LfJsonlSplitter,
  PiRpcClient,
  type PiRpcClientOptions,
  PiRpcError,
} from "./pi/jsonl";
export { renderTerminalQr } from "./qr";
export {
  type BridgeServerHandle,
  type StartBridgeServerOptions,
  startBridgeServer,
} from "./server";
export {
  BridgeStore,
  type QueuedFollowUp,
  type StoredArtifact,
  type StoredBridgeSession,
} from "./store";
export {
  type AttentionWebhookKind,
  type AttentionWebhookResult,
  type ContentFreeAttentionPayload,
  postAttentionWebhook,
  signAttentionWebhookPayload,
} from "./webhook";

if (import.meta.main) {
  const { runBridgeCli } = await import("./cli");
  const exitCode = await runBridgeCli(process.argv.slice(2));
  process.exit(exitCode);
}
