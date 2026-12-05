import { id } from "./agent-fixture.js";
import { candidateFixture } from "./phase3-fixture.js";

globalThis.fetch=async url=>{
  const request=new URL(String(url));
  if (request.hostname==="collector" || request.hostname==="127.0.0.1") {
    const parts=request.pathname.split("/");
    const chain=parts[3];
    if (parts[1]==="v4" && parts[2]==="candidates") {
      if (parts.length===4) return Response.json({version:4,chain,items:[]});
      if (parts[4]===id.pair && parts[5]===id.token && chain===id.chain) {
        const {identity:_,...candidate}=candidateFixture();
        return Response.json({version:4,identity:{chain,pool:id.pair,asset:id.token},candidate});
      }
    }
    return new Response(null,{status:503});
  }
  process.stderr.write("Unexpected external request\n");
  process.exit(71);
};
