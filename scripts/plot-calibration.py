"""Render the four-hour reliability diagram from the committed benchmark."""
import json
from pathlib import Path

import matplotlib as mpl
import matplotlib.pyplot as plt

root = Path(__file__).resolve().parents[1] / "docs/research/quantitative"
data = json.loads((root / "calibration-results.json").read_text())
mpl.rcParams.update({"svg.fonttype": "none", "svg.hashsalt": "dex-calibration-v1"})
fig, axes = plt.subplots(1, 2, figsize=(8, 3.8), layout="constrained", sharey=True)
styles = {
    "raw": ("Raw", "#334155", "o"),
    "logistic": ("Logistic", "#0369a1", "s"),
    "beta": ("Beta", "#a16207", "^"),
    "isotonic": ("Isotonic", "#7e22ce", "D"),
}
for axis, result in zip(axes, (row for row in data["results"] if row["horizonBars"] == 4)):
    axis.plot([0, 1], [0, 1], linestyle="--", color="#94a3b8", linewidth=1)
    for method, (label, color, marker) in styles.items():
        bins = [bucket for bucket in result["methods"][method]["reliability"] if bucket["count"]]
        axis.scatter([bucket["meanPrediction"] for bucket in bins],
                     [bucket["observedFrequency"] for bucket in bins],
                     label=label, marker=marker, s=32, facecolors="none", edgecolors=color)
    axis.set(xlim=(-.025, 1.025), ylim=(-.025, 1.025),
             title=f"{result['series'].capitalize()} · {result['holdout']} observations",
             xlabel="Mean predicted probability")
    axis.grid(alpha=.2)
axes[0].set_ylabel("Observed frequency")
axes[1].legend(loc="upper right", frameon=False, fontsize=8)
fig.suptitle("Four-hour reliability on archived Solana closes")
output = root / "calibration-reliability.svg"
fig.savefig(output, metadata={"Date": None})
output.write_text("\n".join(line.rstrip() for line in output.read_text().splitlines()) + "\n")
