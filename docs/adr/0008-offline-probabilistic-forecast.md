# ADR 0008 — Isolate probabilistic forecasting in research

**Status** Accepted for offline evaluation.

Use a provider port for point-in-time input, explicit abstention and versioned empirical distributions. Keep fitting, benchmarking and calibration outside the worker, execution, reconciliation, exit, and authorization modules. Reuse the existing walk-forward and decision-shadow components for their own contracts. The historical-path statistical model provides an inexpensive baseline with transparent assumptions. It estimates closed-price behavior. It has no access to execution quotes, wallets, credentials or timely order fills.

The benchmark compares persistence and a driftless signed empirical random walk on the same archive and holdout. The measured improvement at four hours was inconsistent across horizons. The statistical sample, point-in-time trade evidence and wallet state do not justify enabling a provider in the trading worker. No Python service, paid provider or external dependency is introduced. A Bayesian worker and advisory council remain candidates for a later paired evaluation. A council must consume identical snapshots, retain disagreements and abstain where external evidence conflicts. Security and capital limits remain deterministic, and no majority confers execution authority. [Benchmark and reproduction](../research/probabilistic/README.md)
