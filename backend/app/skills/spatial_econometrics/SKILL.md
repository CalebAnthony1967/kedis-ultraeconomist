---
name: spatial_econometrics
description: libpysal, esda, spreg for spatial lag/error models, Global Moran's I, Getis-Ord Gi*, Small Area Estimation validation.
libraries: [libpysal, esda, spreg, geopandas]
---

# Spatial Econometrics Skill Bundle
Provides spatial clustering, spatial weight matrices, spatial lag/error modeling, and Small Area Estimation (Fay-Herriot) for ward-level microdata analysis.

## Operational Instructions
1. Strictly enforce `N < 5` small-cell suppression before rendering ward/sub-county maps or hotspots.
2. Validate spatial clustering via Global Moran's I and Local Getis-Ord Gi* p-values (`p < 0.05`).
3. Ensure choropleth legends produce strictly non-overlapping quantile breaks cleanly formatted for county/ward viewers.
4. When disaggregated ward samples fail power diagnostics, recommend Fay-Herriot Small Area Estimation via **HITL Gate 3**.
