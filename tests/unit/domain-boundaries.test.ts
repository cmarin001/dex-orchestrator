import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

test("domain modules depend exclusively on other domain modules", async()=>{
  const root = new URL("../../src/domain/", import.meta.url);
  async function inspect(directory: URL): Promise<void> {
    for (const entry of await readdir(directory,{withFileTypes:true})) {
      if (entry.isDirectory()) {
        await inspect(new URL(encodeURIComponent(entry.name)+"/",directory));
        continue;
      }
      if (!entry.name.endsWith(".ts")) continue;
      const file = new URL(encodeURIComponent(entry.name),directory);
      const source = ts.preProcessFile(await readFile(file,"utf8"),true,true);
      for (const {fileName} of [...source.importedFiles,...source.referencedFiles,...source.typeReferenceDirectives]) {
        assert.ok(fileName.startsWith(".") && new URL(fileName,file).href.startsWith(root.href),
          file.pathname + " crosses the domain boundary through " + fileName);
      }
    }
  }
  await inspect(root);
});
