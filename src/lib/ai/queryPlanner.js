/**
 * ============================================================================
 * Query Planner & Intelligence Resolver (/src/lib/ai/queryPlanner.js)
 * ============================================================================
 */

const SUBNATIONAL_TIERS = new Set(['county', 'sub-county', 'subcounty', 'ward']);

function extractGeographyLabel(geo) {
  if (!geo) return null;
  if (typeof geo === 'string') return geo.trim() || null;
  return geo.countyName || geo.name || geo.geography_name || null;
}

function hasRowNumericValue(row) {
  if (row?.value !== null && row?.value !== undefined && Number.isFinite(Number(row.value))) {
    return true;
  }
  if (
    row?.latest_actual_value !== null &&
    row?.latest_actual_value !== undefined &&
    Number.isFinite(Number(row.latest_actual_value))
  ) {
    return true;
  }
  if (row?.series_json && typeof row.series_json === 'object') {
    return Object.values(row.series_json).some((v) => Number.isFinite(Number(v)));
  }
  return false;
}

export function resolveContextualQuery(query = '', conversationHistory = []) {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || !Array.isArray(conversationHistory) || conversationHistory.length === 0) {
    return {
      resolvedQuery: cleanQuery,
      inheritedGeography: null,
      inheritedTier: null,
      inheritedIntent: null,
    };
  }

  // Look back at recent turns for contextual continuity
  const recentTurns = conversationHistory.slice(-6);
  let lastGeo = null;
  let lastTier = null;
  let lastIntent = null;

  for (const turn of recentTurns) {
    const cls = turn?.classification || turn?.plan || null;
    const rawGeo = cls?.geography_detail || cls?.geography || null;
    const geoLabel = extractGeographyLabel(rawGeo);

    if (geoLabel) {
      lastGeo =
        typeof rawGeo === 'object' && rawGeo !== null
          ? { ...rawGeo, name: geoLabel, countyName: geoLabel }
          : { name: geoLabel, countyName: geoLabel };
      lastTier =
        rawGeo?.strictEntityLevel ||
        rawGeo?.level ||
        (typeof cls?.geography === 'string' ? cls.geography : null) ||
        (geoLabel.toLowerCase() === 'kenya' ? 'National' : 'County');
    }

    if (cls?.intent) {
      lastIntent = cls.intent;
    }
  }

  const isFollowUp =
    /^(what about|and in|how about|compare with|compare to|show me its|show its|and its|why|how|same for|break ?down)\b/i.test(
      cleanQuery
    );
  const mentionsExplicitGeo = /\b(kenya|national|countrywide|nationwide)\b/i.test(cleanQuery);
  const lastGeoName = extractGeographyLabel(lastGeo);

  let resolvedQuery = cleanQuery;
  if (
    isFollowUp &&
    lastGeoName &&
    lastGeoName.toLowerCase() !== 'kenya' &&
    !mentionsExplicitGeo &&
    !cleanQuery.toLowerCase().includes(lastGeoName.toLowerCase())
  ) {
    resolvedQuery = `${cleanQuery} in ${lastGeoName}`;
  }

  return {
    resolvedQuery,
    inheritedGeography: lastGeo,
    inheritedTier: lastTier,
    inheritedIntent: lastIntent,
  };
}

export function calculateConfidenceScore(retrievedData = [], classification = {}) {
  if (!Array.isArray(retrievedData) || retrievedData.length === 0) return 0.1;

  let score = 0.5;

  // Has valid numeric values across long, summary, or series_json fields
  const hasValidValues = retrievedData.some((d) => hasRowNumericValue(d));
  if (hasValidValues) score += 0.2;

  // Matched target administrative tier & geography
  const targetGeoName = extractGeographyLabel(
    classification?.geography_detail || classification?.geography
  );
  const targetLevel = String(
    classification?.geography_detail?.level ||
      (typeof classification?.geography === 'string' ? classification.geography : '') ||
      ''
  ).toLowerCase();

  if (targetGeoName && targetGeoName.toLowerCase() !== 'kenya') {
    const geoMatch = retrievedData.some(
      (d) => d?.county_name && String(d.county_name).toLowerCase() === targetGeoName.toLowerCase()
    );
    if (geoMatch) score += 0.15;
  } else if (targetLevel === 'national' || !targetGeoName) {
    const natMatch = retrievedData.some((d) => {
      const lvl = String(d?.entity_level || 'National').toLowerCase();
      return (lvl === 'national' || SUBNATIONAL_TIERS.has(lvl)) && (!targetLevel || targetLevel === 'national' ? lvl === 'national' : true);
    });
    if (natMatch) score += 0.1;
  }

  // Multiple years (trend capability)
  const uniqueYears = new Set(
    retrievedData
      .map((d) => Number(d?.year || d?.latest_actual_year))
      .filter((y) => Number.isFinite(y) && y > 0)
  );
  if (uniqueYears.size >= 2) score += 0.1;

  // Has verifiable SPI citation
  const hasSPI = retrievedData.some((d) => Boolean(d?.spi));
  if (hasSPI) score += 0.05;

  return Math.min(Number(score.toFixed(2)), 0.98);
}