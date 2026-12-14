import type { HostClient, SecretName } from "./client";

// The S11 Install click (setup.tsx ReadyScreen): the admin password is set
// first, then the install job starts. A refusal from either call rejects with
// its code so the screen shows the failure and never advances to s12.
export async function startInstallJob(
  client: HostClient,
  input: Record<string, unknown>,
  secrets: SecretName[],
  password: string | null,
): Promise<void> {
  if (password !== null) {
    await client.secretSet("adminPassword", password);
  }
  await client.execStart("install", input, secrets, 45);
}
