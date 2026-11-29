import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { HistoricalPathForecast, type Close } from "../src/learning/forecast.ts";

const archive = await readFile(new URL("../docs/simulations/2026-11-28-solana-paper/artifacts/historical-candles.json", import.meta.url));
const { data } = JSON.parse(archive.toString()) as { data: Array<{
  label: string; unit: string; baseMintMatches: boolean; barSeconds: number; pair: string;
  closedBars: Array<[number, number, number, number, number, number]>;
}> };
const roundTripCost = .01;
const takeProfit = .02;
const stopLoss = .02;
const provider = new HistoricalPathForecast();
const mean = (values: number[]) => values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;

function randomWalk(history: Close[], barMs: number, horizon: number, seed: number) {
  let state = seed >>> 0;
  const step = () => {
    state = (Math.imul(state,1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const moves=history.slice(1).flatMap((bar,i)=>bar.at-history[i]!.at===barMs
    ? [Math.abs(Math.log(bar.price/history[i]!.price))] : []);
  let positive=0;
  for(let i=0;i<512;i++){
    let logReturn=0;
    for(let j=0;j<horizon;j++){
      const move=moves[Math.floor(step()*moves.length)]!;
      logReturn += step() < .5 ? -move : move;
    }
    positive += Number(Math.expm1(logReturn)>roundTripCost);
  }
  return positive/512;
}

const results = data.filter(row => row.unit==="hour" && row.baseMintMatches && row.closedBars.length)
  .flatMap(row => [1,4,24].map(horizonBars => {
    const barMs = row.barSeconds*1000;
    const closes = row.closedBars.map(([opened,,,,price])=>({at:opened*1000+barMs,price})).sort((a,b)=>a.at-b.at);
    const cutoff = Math.floor(closes.length * .7);
    const benchmark: {actual:number; empirical:number; randomWalk:number; covered:boolean; timingMs:number; regime:string;
      targetActual:number; targetForecast:number}[] = [];
    let abstentions=0, incompleteOutcomes=0, origins=0;
    for(let i=cutoff;i+horizonBars<closes.length;i+=horizonBars){
      origins++;
      const anchor=closes[i]!;
      const window=closes.slice(i, i+horizonBars+1);
      if (window.some((bar,j)=>bar.at!==anchor.at+j*barMs)) { incompleteOutcomes++; continue; }
      const history=closes.slice(0,i+1);
      const started=performance.now();
      const forecast=provider.forecast({snapshot:row.pair+":"+anchor.at,asOf:anchor.at,barMs,horizonBars,
        history,roundTripCost,takeProfit,stopLoss});
      const timingMs=performance.now()-started;
      if(forecast.status==="abstained"){abstentions++;continue;}
      const net=window.at(-1)!.price/anchor.price-1-roundTripCost;
      const previous=history.at(-25);
      const trend=previous && anchor.at-previous.at===24*barMs ? anchor.price/previous.price-1 : null;
      const regime=trend===null?"unknown":trend>.02?"up":trend<-.02?"down":"sideways";
      const barrier = window.slice(1).map(bar=>bar.price/anchor.price-1-roundTripCost)
        .find(value=>value>=takeProfit || value<=-stopLoss);
      benchmark.push({actual:Number(net>0),empirical:forecast.probabilityPositive,
        randomWalk:randomWalk(history,barMs,horizonBars,i+4919),
        covered:net>=forecast.quantiles.p05 && net<=forecast.quantiles.p95,timingMs,regime,
        targetActual:Number(barrier !== undefined && barrier>=takeProfit), targetForecast:forecast.probabilityTargetBeforeStop});
    }
    const score=(data:typeof benchmark)=>({scored:data.length, empiricalBrier:mean(data.map(x=>(x.empirical-x.actual)**2)),
      randomWalkBrier:mean(data.map(x=>(x.randomWalk-x.actual)**2)), persistenceBrier:mean(data.map(x=>x.actual)),
      intervalCoverage:mean(data.map(x=>Number(x.covered))),
      targetBeforeStopBrier:mean(data.map(x=>(x.targetForecast-x.targetActual)**2))});
    const reliability = Array.from({length:5},(_,i)=>{
      const bin=benchmark.filter(x=>Math.min(4,Math.floor(x.empirical*5))===i);
      return {lower:i/5,count:bin.length,meanPrediction:mean(bin.map(x=>x.empirical)),observedRate:mean(bin.map(x=>x.actual))};
    });
    return {series:row.label,horizonHours:horizonBars,observations:closes.length,
      firstHoldoutClose:closes[cutoff]?.at??null,origins,abstentions,incompleteOutcomes,...score(benchmark),reliability,
      byRegime:Object.fromEntries(["up","down","sideways","unknown"].map(regime=>[regime,score(benchmark.filter(x=>x.regime===regime))])),
      localMeanForecastMs:mean(benchmark.map(x=>x.timingMs))};
  }));
console.log(JSON.stringify({schemaVersion:1, inputSha256:createHash("sha256").update(archive).digest("hex"),
  policy:{roundTripCost,takeProfit,stopLoss,firstHoldoutFraction:.7,randomWalkPaths:512,seed:"4919 + candle index"},
  basis:"Archived Solana closed candles. Point-in-time expanding history and non-overlapping holdout horizons. Price-model scoring only.",
  results, completedExecutableTrades:0, walletCapital:null, netExpectancy:null, riskOfCapitalExhaustion:null,
  aiCostUsd:0, paidProviderCalls:0, strategyWinner:null },null,2));
