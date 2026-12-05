import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, rename, rmdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { ControlConflict } from "./commands.js";
import { grantBinding, type GrantBinding } from "./owner-grant.js";

export const engineOwnerActor = "engine-owner";
export const delegateId = z.uuid();
export const delegateCreate = z.strictObject({
  id:delegateId, name:z.string().trim().min(1).max(80), token_sha256:z.string().regex(/^[0-9a-f]{64}$/),
});
export const delegateToggle = z.strictObject({id:delegateId, enabled:z.boolean()});
const entry = delegateCreate.extend({ enabled:z.boolean(), epoch:z.uuid() });
const catalog = z.strictObject({environment:grantBinding.shape.environment, delegates:z.array(entry).max(128)});
type Record = z.infer<typeof entry>;

function publicRecord({ id, name, enabled }: Record) { return {id,name,enabled}; }

export class DelegateRegistry {
  constructor(private readonly path:string, private readonly environment:string) {
    grantBinding.shape.environment.parse(environment);
  }

  private read() {
    try {
      const record = catalog.parse(JSON.parse(readFileSync(this.path,"utf8")));
      if (record.environment !== this.environment) throw new Error("Delegate environment mismatch");
      return record.delegates;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  list() { return this.read().map(publicRecord); }

  bind(token:string) {
    if (!/^[!-~]{32,256}$/.test(token)) return undefined;
    const digest = createHash("sha256").update(token).digest("hex");
    try {
      const row = this.read().find(entry=>entry.enabled && entry.token_sha256===digest);
      return row && { actor:"delegate:"+row.id, grant:{id:row.epoch,environment:this.environment} };
    } catch { return undefined; }
  }

  permits(grant:GrantBinding|undefined) {
    if (!grant || grant.environment!==this.environment) return false;
    try { return this.read().some(row=>row.enabled && row.epoch===grant.id); } catch { return false; }
  }

  async create(input:unknown) {
    const data = delegateCreate.parse(input);
    return this.update(rows=>{
      const prior = rows.find(row=>row.id===data.id);
      if (prior && prior.name===data.name && prior.token_sha256===data.token_sha256) return prior;
      if (prior || rows.some(row=>row.token_sha256===data.token_sha256)) throw new ControlConflict("Delegate identity already exists");
      if (rows.length >= 128) throw new ControlConflict("Delegate capacity reached");
      const row = {...data,epoch:randomUUID(),enabled:false};
      rows.push(row);
      return row;
    });
  }

  async toggle(input:unknown) {
    const {id,enabled} = delegateToggle.parse(input);
    return this.update(rows=>{
      const row = rows.find(record=>record.id===id);
      if (!row) throw new ControlConflict("Unknown delegate");
      if (row.enabled!==enabled) {
        row.enabled=enabled;
        row.epoch=randomUUID();
      }
      return row;
    });
  }

  private async update(change:(rows:Record[])=>Record) {
    await mkdir(dirname(this.path),{recursive:true,mode:0o750});
    const lock = this.path+".lock";
    try { await mkdir(lock,{mode:0o700}); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code==="EEXIST") throw new ControlConflict("Delegate update in progress");
      throw error;
    }
    const temp = this.path+"."+randomUUID();
    try {
      const rows = this.read();
      const result = change(rows);
      const file = await open(temp,"wx",0o640);
      try {
        await file.chmod(0o640);
        await file.writeFile(JSON.stringify({environment:this.environment,delegates:rows})+"\n");
        await file.sync();
      } finally { await file.close(); }
      await rename(temp,this.path);
      const dir = await open(dirname(this.path),"r");
      try { await dir.sync(); } finally { await dir.close(); }
      return publicRecord(result);
    } finally {
      try { await rm(temp,{force:true}); } finally { await rmdir(lock); }
    }
  }
}

export function configuredDelegates(env:NodeJS.ProcessEnv) {
  if (!env.ENGINE_DELEGATES_FILE) return undefined;
  if (!env.ENGINE_CONTROL_ENVIRONMENT) throw new Error("ENGINE_CONTROL_ENVIRONMENT_REQUIRED");
  return new DelegateRegistry(env.ENGINE_DELEGATES_FILE,env.ENGINE_CONTROL_ENVIRONMENT);
}
