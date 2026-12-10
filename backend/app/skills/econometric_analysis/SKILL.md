---
name: econometric_analysis
description: Panel fixed/random effects, Difference-in-Differences (DiD), OLS, ARIMA/SARIMAX forecasting, stationarity tests, robust standard errors.
libraries: [statsmodels, linearmodels, pandas, numpy]
---

# Econometric Analysis Skill Bundle
Provides verified Python econometric routines for KIPPRA policy research, macroeconomic forecasting, and causal impact evaluation across Kenya's National and 47-County panels.

## Operational Instructions
1. Always test time series for stationarity (ADF / KPSS) before ARIMA/SARIMAX forecasting.
2. Use cluster-robust or heteroskedasticity-robust standard errors (`cov_type='robust'`) on multi-county panels.
3. Enforce weighted numerator/denominator aggregation on percentages and rates (`SUM(numerator) / NULLIF(SUM(denominator), 0)`); block unweighted averaging.
4. Trigger **HITL Gate 3 (Methodological Sign-Off)** whenever sample size $N < 30$ or $R^2 < 0.15$.
