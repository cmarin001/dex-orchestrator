import dns from "node:dns";
import { appendFileSync } from "node:fs";

const log = process.env.DEX_EGRESS_TEST_LOG;
if (!log) throw new Error("missing egress log");
const resolve = dns.lookup;
dns.lookup = ((host: string, ...args: unknown[]) => {
  appendFileSync(log, "dns " + host + "\n");
  if (host !== "localhost" && host !== "127.0.0.1") throw new Error("TEST_DNS_EXTERNAL_DENIED");
  return Reflect.apply(resolve,dns,[host,...args]);
}) as typeof dns.lookup;

const get = globalThis.fetch;
globalThis.fetch = (input,init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  appendFileSync(log,"fetch " + url.hostname + url.pathname + "\n");
  if (url.hostname !== "127.0.0.1") throw new Error("TEST_EGRESS_EXTERNAL_DENIED");
  return get(input,init);
};
