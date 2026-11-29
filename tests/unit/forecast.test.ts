import { strict as assert } from "node:assert";
import { test } from "node:test";
import { HistoricalPathForecast } from "../../src/learning/forecast.js";

const model = new HistoricalPathForecast();
const history = Array.from({length:25}, (_, i) => ({at:i*60_000, price:i%2 ? 90 : 105}));
const data = {snapshot:"fixture", asOf:history.at(-1)!.at, barMs:60_000, horizonBars:2, history,
  roundTripCost:.005, takeProfit:.02, stopLoss:.02};

test("forecast distinguishes path stops from terminal return",()=>{
  const result=model.forecast(data);
  assert.equal(result.status,"estimated");
  assert.equal(result.sampleCount,12);
  assert.equal(result.probabilityTargetBeforeStop,0);
  assert.equal(result.probabilityNeither,0);
  assert.equal(result.quantiles.p50,-.005);
});

test("forecast abstains on future, unordered, gapped, insufficient or cancelled input",()=>{
  const future=[...history,{at:data.asOf+60_000,price:300}];
  assert.equal(model.forecast({...data,history:future}).status,"abstained");
  assert.equal(model.forecast({...data,history:history.filter((_,i)=>i!==1)}).status,"abstained");
  assert.equal(model.forecast({...data,history:history.toReversed()}).status,"abstained");
  assert.equal(model.forecast({...data,history:history.slice(-4)}).status,"abstained");
  assert.equal(model.forecast(data,AbortSignal.abort()).status,"abstained");
});
