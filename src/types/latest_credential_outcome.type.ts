import type { CredentialStatus } from "./credential_status.type.ts"

type LatestCredentialOutcome =
  | { kind: "found"; status: CredentialStatus }
  | { kind: "not_found" }
  | { kind: "not_a_courier" }

export type { LatestCredentialOutcome }
