---
name: statistical_diagnostics
description: Hypothesis testing, Shapiro-Wilk/Jarque-Bera normality, Mann-Whitney U, IQR outlier detection, confidence intervals.
libraries: [scipy.stats, numpy, pandas]
---

# Statistical Diagnostics Skill Bundle
Provides robust statistical testing, distribution diagnostics, and outlier detection across Kenyan administrative tiers.

## Operational Instructions
1. Report mean, median, standard deviation, IQR bounds, and skewness alongside any county ranking.
2. Flag extreme observations (`|z| > 3.0` or outside `1.5 * IQR`) for Critic **"Data Quality & Caveat Box"** annotation.
3. Never draw causal policy claims from under-powered (`N < 30`) or heteroskedastic samples without Gate 3 methodological disclosure.
