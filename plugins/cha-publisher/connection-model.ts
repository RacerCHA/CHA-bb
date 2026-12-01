export const networks = ["tiktok", "instagram", "youtube", "telegram"] as const;
export type Network = (typeof networks)[number];
export type OAuthNetwork = Exclude<Network, "telegram">;
export const connectionPath = "/plugins/cha-publisher/calendar/connections";
export const apiRoot = "/api/v1/plugins/cha-publisher/http";
export const callbackPath = (n: OAuthNetwork) =>
  apiRoot + "/oauth/" + n + "/callback";
export type CheckState =
  | "ready"
  | "setup"
  | "login"
  | "limited"
  | "reconnect"
  | "mismatch"
  | "error"
  | "unchecked"
  | "owner";
export interface Diagnostic {
  state: CheckState;
  detail: string;
  at: string;
  account?: string;
  ok: boolean;
}
export interface ConnectionView {
  network: Network;
  result: Diagnostic;
  canConnect: boolean;
  hasGrant: boolean;
  method: string;
  callback?: string;
  note?: string;
  observation?: string;
  webEditor?: {
    sendEnabled: boolean;
    configured: boolean;
    last?: { ok: boolean; at: string; account?: string; detail: string };
  };
  conditions: string[];
}
