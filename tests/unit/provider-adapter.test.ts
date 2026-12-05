import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenAICompatProvider } from "../../src/providers/adapter.js";
import { initialSettings } from "../../src/mode/config.js";
import { req } from "../phase3-fixture.js";

test("all four configs share one Chat Completions adapter with usage normalization",async()=>{
  const {definitions}=await initialSettings({});
  for(const [id,config] of Object.entries(definitions)) {
    const api=new OpenAICompatProvider(id,config,"fixture",async (url,init)=>{
      assert.equal(String(url),config.baseUrl+"/chat/completions");
      const body=JSON.parse(String(init?.body));
      assert.equal(body.model,config.model);
      assert.equal(body[config.outputTokenField],req.maxTokens);
      assert.equal(body.response_format.type,config.capabilities.structuredOutputs?"json_schema":"json_object");
      return Response.json({choices:[{finish_reason:"stop",message:{content:"{}"}}],
        usage:{prompt_tokens:10,completion_tokens:2,prompt_cache_hit_tokens:7}});
    });
    const reply=await api.complete(req);
    assert.deepEqual(reply.usage,{input:10,output:2,cached:7});
    assert.equal(reply.content,"{}");
    assert.equal((await api.health()).ok,true);
  }
});

test("text streaming emits deltas and retains usage without treating partial text as a result",async()=>{
  const {definitions}=await initialSettings({});
  const config={...definitions.openai!,capabilities:{...definitions.openai!.capabilities,streamingText:true,streamingUsage:true}};
  const parts=[
    'data: {"choices":[{"delta":{"content":"hel"},"finish_reason":null}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}\n\ndata: [DONE]\n\n',
  ];
  const api=new OpenAICompatProvider("openai",config,"fixture",async(_url,init)=>{
    const request=JSON.parse(String(init?.body));
    assert.equal(request.stream,true);
    assert.equal(request.stream_options.include_usage,true);
    assert.equal(request.response_format,undefined);
    return new Response(parts.join(""));
  });
  const deltas:string[]=[];
  const result=await api.complete({...req,output:"text",onTextDelta:text=>deltas.push(text)});
  assert.deepEqual(deltas,["hel","lo"]);
  assert.equal(result.content,"hello");
  assert.deepEqual(result.usage,{input:5,output:2,cached:0});
  const truncated=new OpenAICompatProvider("openai",config,"fixture",async()=>new Response(parts[0]));
  await assert.rejects(truncated.complete({...req,output:"text",onTextDelta:()=>{}}),/schema_mismatch/);
});

test("the worker's reasoning registry selects local or remote adapters by configuration", async()=>{
  const { reasoningProviders } = await import("../../src/providers/composition.js");
  const { Router } = await import("../../src/providers/router.js");
  const { definitions: defaults } = await initialSettings({});
  const local = {...defaults.openai!,baseUrl:"http://127.0.0.1:11434/v1",model:"fixture-local",apiKeyEnv:undefined};
  const remote = {...defaults.openai!,baseUrl:"https://api.moonshot.ai/v1",model:"fixture-kimi",apiKeyEnv:"KIMI_API_KEY"};
  const reservations: string[] = [];
  const settings = await initialSettings({MODEL_PROVIDER_DEFINITIONS:JSON.stringify({local,remote}),
    MODEL_PROVIDERS:"local,remote"});
  const adapters = await reasoningProviders(settings,{KIMI_API_KEY:"fixture"},async (url,init)=>{
    const target = new URL(String(url));
    const body = JSON.parse(String(init?.body));
    const model = target.hostname === "127.0.0.1" ? "fixture-local" : "fixture-kimi";
    assert.equal(body.model,model);
    assert.equal(new Headers(init?.headers).has("authorization"),model === "fixture-kimi");
    return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify({model})}}]});
  });
  const router = new Router(adapters,{reserve:async provider=>{reservations.push(provider);return async()=>{};}});
  for (const id of ["local","remote"]) {
    const result = await router.run({...settings.policy,order:[id]},settings.budget,settings.providers,settings.tiers,
      req.stage,ask=>ask(req));
    assert.deepEqual(JSON.parse(result.content!),{model:id === "local" ? "fixture-local" : "fixture-kimi"});
  }
  assert.deepEqual(reservations,["local","remote"]);
});
