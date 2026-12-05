import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

export const ownerActor = "hermes-owner";
export const grantBinding = z.strictObject({
  id:z.uuid(), environment:z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
});
export type GrantBinding = z.infer<typeof grantBinding>;
const grantRecord = grantBinding.extend({
  token_sha256:z.string().regex(/^[0-9a-f]{64}$/),
});

export class OwnerGrant {
  constructor(private readonly path: string, private readonly environment: string) {}

  private read() {
    try {
      const record = grantRecord.parse(JSON.parse(readFileSync(this.path,"utf8")));
      return record.environment === this.environment ? record : undefined;
    } catch { return undefined; }
  }

  bind(token: string): GrantBinding | undefined {
    const active = this.read();
    if (active?.token_sha256 !== createHash("sha256").update(token).digest("hex")) return undefined;
    return {id:active.id,environment:active.environment};
  }

  permits(binding: GrantBinding | undefined): boolean {
    const active = this.read();
    return !!active && active.id === binding?.id && active.environment === binding.environment;
  }
}

export function configuredOwnerGrant(env: NodeJS.ProcessEnv) {
  if (!env.HERMES_OWNER_GRANT_FILE && !env.HERMES_OWNER_ENVIRONMENT) return undefined;
  if (!env.HERMES_OWNER_GRANT_FILE || !env.HERMES_OWNER_ENVIRONMENT) throw new Error("HERMES_OWNER_GRANT_CONFIGURATION_INCOMPLETE");
  return new OwnerGrant(env.HERMES_OWNER_GRANT_FILE, env.HERMES_OWNER_ENVIRONMENT);
}
