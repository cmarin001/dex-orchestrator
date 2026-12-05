import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { replayPredictionPaper } from "./paper.js";

const path = process.argv[2];
if (!path) throw new Error("Usage: npm run research:prediction-paper -- ARCHIVE.json");
const archive = await readFile(path);
const result = replayPredictionPaper(JSON.parse(archive.toString("utf8")));
const output = { ...result, inputSha256: createHash("sha256").update(archive).digest("hex") };
process.stdout.write(JSON.stringify(output, (_, value: unknown) => typeof value === "bigint" ? value.toString() : value, 2) + "\n");
