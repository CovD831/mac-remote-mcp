export type ApprovalMode = "strict" | "auto" | "turbo";

export type ToolGroup = "shell" | "gui" | "applescript" | "file_write";

export type RiskTier = "read" | "screenshot" | "safe_write" | "elevated" | "blocked";

export type AuditDecision =
  | "allowed_auto"
  | "allowed_user"
  | "denied_user"
  | "denied_paused"
  | "denied_blocked"
  | "denied_error";

export interface ServerConfig {
  mcpPort: number;
  adminPort: number;
  ownerPassphrase: string;
  staticClientId: string;
  staticClientSecret: string;
  createdAt: string;
}

export interface TunnelConfig {
  provider: string;
  domain: string;
  updatedAt: string;
}

export interface PolicyConfig {
  approvalMode: ApprovalMode;
  paused: boolean;
  allowedRoots: string[];
  protectSensitivePaths: boolean;
  blockCatastrophicCommands: boolean;
  dialogTimeoutSeconds: number;
  disabledToolGroups: ToolGroup[];
  tempMediaEnabled: boolean;
  tempMediaTtlSeconds: number;
  tempMediaMaxItems: number;
  updatedAt: string;
}

export interface AuditEntry {
  id: string;
  ts: string;
  tool: string;
  summary: string;
  tier: RiskTier;
  mode: ApprovalMode;
  decision: AuditDecision;
  clientId?: string;
  durationMs: number;
  estimatedTokens?: number;
  ok: boolean;
  error?: string;
}

export interface ToolContext {
  clientId?: string;
}

export interface OAuthClientRecord {
  clientId: string;
  clientSecretHash?: string;
  clientName: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: "none" | "client_secret_post" | "client_secret_basic";
  createdAt: string;
  isStatic?: boolean;
}

export interface OAuthTokenRecord {
  tokenHash: string;
  clientId: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
  createdAt: string;
}

export interface OAuthRefreshRecord {
  tokenHash: string;
  clientId: string;
  scopes: string[];
  resource?: string;
  expiresAt: number;
  createdAt: string;
}

export interface OAuthStoreData {
  clients: OAuthClientRecord[];
  accessTokens: OAuthTokenRecord[];
  refreshTokens: OAuthRefreshRecord[];
}
