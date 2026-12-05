import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, rename, rmdir, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

export const ownerActor = "hermes-owner";
const environmentSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const grantBinding = z.strictObject({id:z.uuid(),environment:environmentSchema});
export type GrantBinding = z.infer<typeof grantBinding>;
const enabledGrant = grantBinding.extend({
  enabled:z.literal(true), token_sha256:z.string().regex(/^[0-9a-f]{64}$/),
});
const switchRecord = z.discriminatedUnion("enabled", [
  enabledGrant,
  z.strictObject({enabled:z.literal(false),environment:environmentSchema}),
]);
const hash = (token:string) => createHash("sha256").update(token).digest("hex");

export class OwnerGrant {
  constructor(private readonly path: string, private readonly environment: string) {
    environmentSchema.parse(environment);
  }

  private read() {
    try {
      const record = switchRecord.parse(JSON.parse(readFileSync(this.path,"utf8")));
      return record.environment === this.environment && record.enabled ? record : undefined;
    } catch { return undefined; }
  }

  status() {
    const active = this.read();
    return {enabled:!!active,environment:this.environment,epoch:active?.id ?? null};
  }

  bind(token: string): GrantBinding | undefined {
    const active = this.read();
    if (active?.token_sha256 !== hash(token)) return undefined;
    return {id:active.id,environment:active.environment};
  }

  permits(binding: GrantBinding | undefined): boolean {
    const active = this.read();
    return !!active && active.id === binding?.id && active.environment === binding.environment;
  }

  // Only the independent owner CLI calls this method. Neither daemon needs write
  // permission on the file or its parent directory.
  async set(enabled: boolean, token?: string) {
    if (enabled && (!token || !/^[!-~]{32,256}$/.test(token))) throw new Error("HERMES_OWNER_MCP_TOKEN is required");
    const lock = this.path + ".lock";
    await mkdir(lock, {mode:0o700});
    const temp = this.path + "." + randomUUID();
    try {
      if (enabled && this.bind(token!)) return this.status();
      const record = enabled
        ? {enabled:true,id:randomUUID(),environment:this.environment,token_sha256:hash(token!)}
        : {enabled:false,environment:this.environment};
      const file = await open(temp,"wx",0o640);
      try {
        await file.chmod(0o640);
        await file.writeFile(JSON.stringify(record) + "\n");
        await file.sync();
      } finally { await file.close(); }
      await rename(temp,this.path);
      const directory = await open(dirname(this.path),"r");
      try { await directory.sync(); } finally { await directory.close(); }
      return this.status();
    } finally {
      try { await unlink(temp); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      finally { await rmdir(lock); }
    }
  }
}

export function configuredOwnerGrant(env: NodeJS.ProcessEnv) {
  if (!env.HERMES_OWNER_GRANT_FILE && !env.HERMES_OWNER_ENVIRONMENT) return undefined;
  if (!env.HERMES_OWNER_GRANT_FILE || !env.HERMES_OWNER_ENVIRONMENT) throw new Error("HERMES_OWNER_GRANT_CONFIGURATION_INCOMPLETE");
  return new OwnerGrant(env.HERMES_OWNER_GRANT_FILE, env.HERMES_OWNER_ENVIRONMENT);
}
