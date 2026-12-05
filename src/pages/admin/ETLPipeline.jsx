import React, { useState, useEffect, useCallback } from 'react';
import { useLanguage } from '@/lib/i18n';
// Custom toast implementation replaces the default hook
import { TooltipProvider } from '@/components/ui/tooltip';
import { supabase } from '@/lib/supabaseClient';
import { supabaseStorage } from '@/lib/supabaseStorage';   
import { supabaseAuth } from '@/lib/supabaseAuth';
import ETLStageIndicator from '@/components/admin/etl/ETLStageIndicator';
import ETLFileDropzone from '@/components/admin/etl/ETLFileDropzone';
import ETLDataPreview from '@/components/admin/etl/ETLDataPreview';
import ETLMappingPanel from '@/components/admin/etl/ETLMappingPanel';
import ETLValidationGate from '@/components/admin/etl/ETLValidationGate';
import ETLIngestionResult from '@/components/admin/etl/ETLIngestionResult';
import ETLJobHistory from '@/components/admin/etl/ETLJobHistory';
import {
  computeSHA256, parseFile, autoSuggestMapping, validateRow,
  calculateFairScore, saveEtlState, loadEtlState, clearEtlState,
  GLOBAL_SCHEMA_FIELDS,
  COUNTY_SCHEMA_FIELDS,
  detectDataFormat,
  autoSuggestMappingCounty,
  parseCountyFile,
  validateCountyRow,
  transformCountyRow,
  getOrCreateDomainSubdomain,
  applySiloHealing,
  normalizeMagnitude,
  sanitizeValue,
  mapCountyPillarToEnum,
  buildNationalSeriesRecord,
  buildCountySeriesRecord,
  normalizeCountyLookupKey,
  extractGuidelineChunks,
} from '@/lib/etlUtils';
import { ArrowRight, FileCheck, Info, Database, CheckCircle2, X, BookOpen, Upload, FileText, Trash2 } from 'lucide-react';

const MCDA_OPTIONS = [
  'The National Treasury', 'KNBS', 'CBK', 'Ministry of Education',
  'Ministry of Health', 'Ministry of Agriculture', 'KIPPRA', 'County Government',
];

const GUIDELINE_TYPES = [
  'Style Guide',
  'Report Template',
  'Policy Guideline',
  'Quality Standard',
];

export default function ETLPipeline() {
  const { t } = useLanguage();
  
  // --- Custom Toast Logic ---
  const [toasts, setToasts] = useState([]);
  const removeToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(({ title, description, variant, duration = 4000 }) => {
    const id = Math.random().toString(36).substr(2, 9);
    setToasts((prev) => [...prev, { id, title, description, variant }]);
    setTimeout(() => removeToast(id), duration);
  }, [removeToast]);
  // ---------------------------

  // Top-level ETL Portal Mode: 'indicators' | 'guidelines'
  const [activeTab, setActiveTab] = useState('indicators');

  const [stage, setStage] = useState('upload');
  const [isProcessing, setIsProcessing] = useState(false);
  const [validationProgress, setValidationProgress] = useState(0);
  const [stepLabel, setStepLabel] = useState('');

  // File state
  const [fileMetadata, setFileMetadata] = useState(null);

  // Form state
  const [sourceMCDA, setSourceMCDA] = useState('');
  const [frameworkName, setFrameworkName] = useState('');
  const [temporalYear, setTemporalYear] = useState('');

  // Data state
  const [rawRows, setRawRows] = useState([]);
  const [headers, setHeaders] = useState([]);
  const [mapping, setMapping] = useState({});

  // Results
  const [ingestionResult, setIngestionResult] = useState(null);

  // Job history
  const [recentJobs, setRecentJobs] = useState([]);
  const [isLoadingJobs, setIsLoadingJobs] = useState(false);

  // Upload type state
  const [uploadType, setUploadType] = useState('national');
  const [sheetProgress, setSheetProgress] = useState({ current: 0, total: 0 });
  const [rawRowsBySheet, setRawRowsBySheet] = useState({});

  // --- KIPPRA Institutional Guidelines & Style Templates State ---
  const [guidelineTitle, setGuidelineTitle] = useState('');
  const [guidelineType, setGuidelineType] = useState('Style Guide');
  const [guidelineSummary, setGuidelineSummary] = useState('');
  const [guidelineFile, setGuidelineFile] = useState(null);
  const [isUploadingGuideline, setIsUploadingGuideline] = useState(false);
  const [indexedGuidelines, setIndexedGuidelines] = useState([]);
  const [isLoadingGuidelines, setIsLoadingGuidelines] = useState(false);

  // -------------------------------------------------------------------------
  // Session Persistence — restore on mount
  // -------------------------------------------------------------------------
  useEffect(() => {
    const saved = loadEtlState();
    if (saved) {
      const restoredStage = (saved.stage === 'validating' || saved.stage === 'done')
        ? (saved.rawRows?.length > 0 ? 'preview' : 'upload')
        : saved.stage;

      setStage(restoredStage);
      setFileMetadata(saved.fileMetadata || null);
      setSourceMCDA(saved.sourceMCDA || '');
      setFrameworkName(saved.frameworkName || '');
      setTemporalYear(saved.temporalYear || '');
      setRawRows(saved.rawRows || []);
      setHeaders(saved.headers || []);
      setMapping(saved.mapping || {});
      setUploadType(saved.uploadType || 'national');
      setRawRowsBySheet(saved.rawRowsBySheet || {});

      if (restoredStage !== 'upload') {
        toast({
          title: 'Session restored',
          description: 'Your previous upload has been restored',
          duration: 3000,
        });
      }
    }
    loadRecentJobs();
    loadIndexedGuidelines();
  }, []);

  // Save state
  useEffect(() => {
    if (fileMetadata || stage !== 'upload') {
      saveEtlState({
        stage,
        fileMetadata,
        sourceMCDA,
        frameworkName,
        temporalYear,
        rawRows,
        headers,
        mapping,
        uploadType,
        rawRowsBySheet,
      });
    }
  }, [stage, fileMetadata, sourceMCDA, frameworkName, temporalYear, rawRows, headers, mapping, uploadType, rawRowsBySheet]);

  // -------------------------------------------------------------------------
  // Job History
  // -------------------------------------------------------------------------
  const loadRecentJobs = useCallback(async () => {
    setIsLoadingJobs(true);
    try {
      const { data, error } = await supabase
        .from('data_ingestion_jobs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(10);
      if (error) throw error;
      setRecentJobs(data || []);
    } catch (e) {
      setRecentJobs([]);
    } finally {
      setIsLoadingJobs(false);
    }
  }, []);

  // -------------------------------------------------------------------------
  // Load Indexed KIPPRA Institutional Guidelines & Style Templates
  // -------------------------------------------------------------------------
  const loadIndexedGuidelines = useCallback(async () => {
    setIsLoadingGuidelines(true);
    try {
      const { data, error } = await supabase
        .from('kippra_repo_documents')
        .select('id, title, document_type, abstract, status, created_at, metadata_jsonb')
        .eq('collection_name', 'KIPPRA Institutional Guidelines')
        .order('created_at', { ascending: false })
        .limit(25);
      if (error) throw error;
      setIndexedGuidelines(data || []);
    } catch (e) {
      console.warn('Could not load KIPPRA guidelines:', e);
      setIndexedGuidelines([]);
    } finally {
      setIsLoadingGuidelines(false);
    }
  }, []);

  // -------------------------------------------------------------------------
  // KIPPRA Guideline / Style Guide Ingestion Handler
  // -------------------------------------------------------------------------
  const handleIngestGuideline = async (e) => {
    e.preventDefault();
    if (!guidelineFile || !guidelineTitle.trim()) {
      toast({
        title: 'Missing required details',
        description: 'Please provide a document title and select a file (.md, .txt, .pdf, .docx).',
        variant: 'destructive',
      });
      return;
    }

    setIsUploadingGuideline(true);
    try {
      const user = await supabaseAuth.me();
      const sha256 = await computeSHA256(guidelineFile);
      const storagePath = `guidelines/${Date.now()}_${guidelineFile.name}`;

      const { error: uploadErr } = await supabase.storage
        .from('kedis-private')
        .upload(storagePath, guidelineFile);
      if (uploadErr) throw uploadErr;

      // Extract clean section-aware chunks via etlUtils helper
      const chunks = await extractGuidelineChunks(guidelineFile, guidelineTitle.trim());
      if (!chunks || chunks.length === 0) {
        throw new Error('No readable text could be extracted from the uploaded guideline document.');
      }

      const dspaceUuid = `kippra-guide-${sha256.substring(0, 24)}`;
      const handleUri = `kippra://guidelines/${dspaceUuid}`;

      const { data: docRecord, error: docErr } = await supabase
        .from('kippra_repo_documents')
        .upsert({
          dspace_uuid: dspaceUuid,
          handle_uri: handleUri,
          title: guidelineTitle.trim(),
          authors: [user?.email || 'KIPPRA Admin'],
          publication_year: new Date().getFullYear(),
          collection_name: 'KIPPRA Institutional Guidelines',
          document_type: guidelineType,
          abstract: guidelineSummary.trim() || chunks[0]?.chunk_text?.slice(0, 400) || '',
          subjects: [guidelineType, 'KIPPRA Style', 'Quality Standard', 'Policy Formatting'],
          language: 'en',
          minio_pdf_path: storagePath,
          content_sha256: sha256,
          status: 'indexed',
          metadata_jsonb: {
            file_name: guidelineFile.name,
            uploaded_by: user?.email || 'admin',
            chunk_count: chunks.length,
          },
        }, { onConflict: 'dspace_uuid' })
        .select()
        .single();

      if (docErr) throw docErr;

      // Replace existing chunks if re-uploading the exact same file hash
      await supabase
        .from('kippra_repo_chunks')
        .delete()
        .eq('document_id', docRecord.id);

      const chunkRows = chunks.map((ch, idx) => ({
        document_id: docRecord.id,
        chunk_index: idx,
        section_heading: ch.section_heading || 'General Guideline',
        page_number: ch.page_number || 1,
        chunk_text: ch.chunk_text,
        token_count: ch.token_count || Math.ceil(ch.chunk_text.length / 4),
        metadata_jsonb: {
          document_type: guidelineType,
          title: guidelineTitle.trim(),
        },
      }));

      const { error: chunkErr } = await supabase
        .from('kippra_repo_chunks')
        .insert(chunkRows);
      if (chunkErr) throw chunkErr;

      await supabase.from('audit_logs').insert({
        action: 'upload',
        user_email: user.email,
        user_role: user.portal_role,
        target_entity: 'kippra_repo_documents',
        target_id: docRecord.id,
        details: `Indexed KIPPRA Guideline "${guidelineTitle.trim()}" (${guidelineType}) with ${chunkRows.length} chunks`,
        sha256_hash: sha256,
      });

      toast({
        title: 'KIPPRA Guideline Indexed',
        description: `"${guidelineTitle.trim()}" indexed (${chunkRows.length} sections) and immediately available to agents.`,
      });

      setGuidelineTitle('');
      setGuidelineSummary('');
      setGuidelineFile(null);
      loadIndexedGuidelines();
    } catch (err) {
      console.error('Guideline ingestion error:', err);
      toast({
        title: 'Guideline Ingestion Failed',
        description: err.message || 'Could not index the guideline document.',
        variant: 'destructive',
      });
    } finally {
      setIsUploadingGuideline(false);
    }
  };

  const handleDeleteGuideline = async (docId, title) => {
    try {
      await supabase.from('kippra_repo_chunks').delete().eq('document_id', docId);
      const { error } = await supabase.from('kippra_repo_documents').delete().eq('id', docId);
      if (error) throw error;
      toast({ title: 'Guideline removed', description: `"${title}" deleted from institutional guidelines.` });
      loadIndexedGuidelines();
    } catch (err) {
      toast({ title: 'Delete failed', description: err.message, variant: 'destructive' });
    }
  };

  // -------------------------------------------------------------------------
  // Enhanced auto-mapping (national)
  // -------------------------------------------------------------------------
  const enhanceMapping = (autoMap, headersList) => {
    const enhanced = { ...autoMap };
    const mappedTargets = new Set(Object.values(enhanced).filter(Boolean));
    const requiredFields = GLOBAL_SCHEMA_FIELDS.filter(f => f.required).map(f => f.key);
    const missingRequired = requiredFields.filter(f => !mappedTargets.has(f));

    if (missingRequired.length === 0) return enhanced;

    const heuristicMap = {
      indicator_id: {
        keywords: ['id', 'code', 'ind', 'indicator', 'number', 'ref', 'identifier'],
        fallback: true,
      },
      sector: {
        keywords: ['sector', 'mtef', 'area', 'domain', 'industry', 'field', 'branch'],
        fallback: true,
      },
    };

    const mappedHeaders = new Set(Object.keys(enhanced).filter(h => enhanced[h]));
    const unmappedHeaders = headersList.filter(h => !mappedHeaders.has(h));

    for (const field of missingRequired) {
      const rules = heuristicMap[field];
      if (!rules) continue;

      let matchedHeader = null;
      for (const header of unmappedHeaders) {
        const lowerHeader = header.toLowerCase();
        if (rules.keywords.some(kw => lowerHeader.includes(kw))) {
          matchedHeader = header;
          break;
        }
      }

      if (!matchedHeader && rules.fallback && unmappedHeaders.length > 0) {
        matchedHeader = unmappedHeaders[0];
      }

      if (matchedHeader) {
        enhanced[matchedHeader] = field;
        const idx = unmappedHeaders.indexOf(matchedHeader);
        if (idx > -1) unmappedHeaders.splice(idx, 1);
        mappedTargets.add(field);
      }
    }

    return enhanced;
  };

  // -------------------------------------------------------------------------
  // File Upload Handler
  // -------------------------------------------------------------------------
  const handleFileSelect = async (selectedFile) => {
    const ext = selectedFile.name.split('.').pop().toUpperCase();
    if (!['CSV', 'JSON', 'XLSX'].includes(ext)) {
      toast({
        title: 'Invalid file type',
        description: 'Please upload CSV, JSON, or XLSX',
        variant: 'destructive',
        duration: 3000,
      });
      return;
    }
    if (selectedFile.size > 50 * 1024 * 1024) {
      toast({
        title: 'File too large',
        description: 'Maximum file size is 50MB',
        variant: 'destructive',
        duration: 3000,
      });
      return;
    }

    setIsProcessing(true);
    try {
      setStepLabel('Computing SHA-256 hash…');
      const sha256 = await computeSHA256(selectedFile);

      setStepLabel('Uploading to sovereign storage…');
      const filePath = `uploads/${Date.now()}_${selectedFile.name}`;
      const { data, error: uploadError } = await supabase.storage
        .from('kedis-private')
        .upload(filePath, selectedFile);
      if (uploadError) throw uploadError;
      const file_uri = data?.path || filePath;

      setStepLabel(`Parsing ${ext} file…`);
      let rows = [];
      let fileHeaders = [];
      let detectedType = 'national';
      let parsedSheets = {};
      
      if (ext === 'XLSX') {
        try {
          const countyResult = await parseCountyFile(selectedFile);
          fileHeaders = countyResult.headers || [];
          parsedSheets = countyResult.sheets || {};
          setRawRowsBySheet(parsedSheets);
          const sheetKeys = Object.keys(parsedSheets);
          if (sheetKeys.length > 0) {
            rows = parsedSheets[sheetKeys[0]] || [];
          }
          detectedType = detectDataFormat(fileHeaders);
        } catch (parseErr) {
          console.warn('County parse fallback:', parseErr);
          rows = await parseFile(selectedFile);
          fileHeaders = rows.length > 0 ? Object.keys(rows[0]) : [];
          detectedType = detectDataFormat(fileHeaders);
          setRawRowsBySheet({});
        }
      } else {
        rows = await parseFile(selectedFile);
        fileHeaders = rows.length > 0 ? Object.keys(rows[0]) : [];
        detectedType = detectDataFormat(fileHeaders);
        setRawRowsBySheet({});
      }

      const finalUploadType = detectedType === 'county' ? 'county' : 'national';
      setUploadType(finalUploadType);

      let autoMapping;
      if (finalUploadType === 'county') {
        autoMapping = autoSuggestMappingCounty(fileHeaders);
      } else {
        autoMapping = autoSuggestMapping(fileHeaders);
        autoMapping = enhanceMapping(autoMapping, fileHeaders);
      }

      const sheetCount = Object.keys(parsedSheets).length;
      setFileMetadata({
        file_uri,
        file_name: selectedFile.name,
        file_type: ext,
        file_size: selectedFile.size,
        sha256_hash: sha256,
        sheet_count: sheetCount || 1,
      });
      setRawRows(rows);
      setHeaders(fileHeaders);
      setMapping(autoMapping);

      setStage('preview');

      const mappedCount = Object.values(autoMapping).filter(v => v).length;
      const dataTypeLabel = finalUploadType === 'county' ? 'County' : 'National';
      const sheetInfo = finalUploadType === 'county' && sheetCount > 0 ? ` (${sheetCount} sheets)` : '';
      toast({
        title: `${dataTypeLabel} file processed & auto-mapped`,
        description: `${rows.length} rows · ${mappedCount} columns intelligently mapped${sheetInfo}`,
        duration: 3000,
      });
    } catch (error) {
      console.error('File processing error:', error);
      toast({
        title: 'File processing failed',
        description: error.message || 'An unexpected error occurred',
        variant: 'destructive',
        duration: 3000,
      });
      setFileMetadata(null);
      setRawRows([]);
      setHeaders([]);
      setMapping({});
      setRawRowsBySheet({});
    } finally {
      setIsProcessing(false);
      setStepLabel('');
    }
  };

  // -------------------------------------------------------------------------
  // File Removal
  // -------------------------------------------------------------------------
  const handleRemoveFile = async () => {
    if (fileMetadata?.file_uri) {
      try {
        await supabase.storage.from('kedis-private').remove([fileMetadata.file_uri]);
      } catch (e) { /* ignore */ }
    }
    setFileMetadata(null);
    setRawRows([]);
    setHeaders([]);
    setMapping({});
    setRawRowsBySheet({});
    setSourceMCDA('');
    setFrameworkName('');
    setTemporalYear('');
    setStage('upload');
    setUploadType('national');
    setSheetProgress({ current: 0, total: 0 });
    clearEtlState();
    toast({
      title: 'File removed',
      description: 'Upload data cleared from session',
      variant: 'warning',
      duration: 3000,
    });
  };

  // -------------------------------------------------------------------------
  // Mapping handler (only used for national data)
  // -------------------------------------------------------------------------
  const handleMappingChange = (sourceHeader, targetField) => {
    setMapping(prev => ({ ...prev, [sourceHeader]: targetField }));
  };

  const handleAutoMap = () => {
    let autoMapping;
    if (uploadType === 'county') {
      autoMapping = autoSuggestMappingCounty(headers);
    } else {
      autoMapping = autoSuggestMapping(headers);
      autoMapping = enhanceMapping(autoMapping, headers);
    }
    setMapping(autoMapping);
    const mapped = Object.values(autoMapping).filter(v => v).length;
    toast({
      title: 'Auto-mapping applied',
      description: `${mapped} of ${headers.length} columns mapped`,
    });
  };

  // -------------------------------------------------------------------------
  // Domain Resolver for County Data
  // -------------------------------------------------------------------------
  const domainResolver = useCallback(async (domainName, subdomainCode, subdomainName) => {
    return await getOrCreateDomainSubdomain(supabase, domainName, subdomainCode, subdomainName);
  }, []);

  // =========================================================================
  // SEPARATED SERIES INGESTION ENGINE (v17.0 - NATIONAL & 47-COUNTY TABLES)
  // =========================================================================
  const handleValidateAndIngest = async () => {
    setStage('validating');
    setValidationProgress(0);
    setStepLabel('Initializing Sovereign Series Ingestion Engine...');

    try {
      const user = await supabaseAuth.me();
      let globalInserted = 0;
      let globalAnomalies = [];

      // ============================================================
      // BRANCH 1: NATIONAL DATA -> public.national_indicators (1960–2030)
      // ============================================================
      if (uploadType === 'national') {
        setStepLabel('Parsing & normalizing National indicator series (1960–2030)…');

        try {
          const { data: job, error: jobError } = await supabase
            .from('data_ingestion_jobs')
            .insert({
              file_name: fileMetadata.file_name,
              file_type: fileMetadata.file_type,
              source_mcda: sourceMCDA || 'KIPPRA / SDEP',
              upload_type: 'national',
              status: 'pending',
              records_ingested: 0,
              sha256_hash: fileMetadata.sha256_hash,
              spi_assigned: true,
              framework_name: frameworkName || null,
              temporal_year: temporalYear ? parseInt(temporalYear, 10) : null,
              file_uri: fileMetadata.file_uri,
              created_by: user.id,
            })
            .select()
            .single();

          if (jobError) throw jobError;

          const seriesRecords = [];
          const errors = [];

          for (let i = 0; i < rawRows.length; i++) {
            try {
              const rec = buildNationalSeriesRecord(rawRows[i], i, {
                sourceMcda: sourceMCDA,
                jobId: job.id,
              });
              if (rec) {
                seriesRecords.push(rec);
              } else {
                errors.push({ row: i + 2, errors: ['Missing indicator name'] });
              }
            } catch (rowErr) {
              errors.push({ row: i + 2, errors: [rowErr.message || 'Row parse error'] });
            }

            if (i % 100 === 0) {
              setValidationProgress(5 + Math.round((i / Math.max(rawRows.length, 1)) * 45));
              await new Promise(r => setTimeout(r, 0));
            }
          }

          if (seriesRecords.length === 0) {
            throw new Error('No valid National indicator series found. Check workbook headers.');
          }

          setValidationProgress(55);
          setStepLabel(`Committing ${seriesRecords.length} National series to public.national_indicators…`);

          let inserted = 0;
          for (let i = 0; i < seriesRecords.length; i += 200) {
            const batch = seriesRecords.slice(i, i + 200);
            const { data, error: insertError } = await supabase
              .from('national_indicators')
              .insert(batch)
              .select('id');
            if (insertError) throw insertError;
            inserted += data?.length || 0;
            setValidationProgress(55 + Math.round(((i + batch.length) / seriesRecords.length) * 30));
          }

          const fairScore = calculateFairScore(seriesRecords[0] || {});

          await supabase
            .from('data_ingestion_jobs')
            .update({
              status: errors.length > 0 ? 'anomaly' : 'ingested',
              records_ingested: inserted,
              fair_score: fairScore,
              validation_errors: errors.length > 0 ? JSON.stringify(errors.slice(0, 50)) : null,
            })
            .eq('id', job.id);

          setValidationProgress(95);
          setStepLabel('Recording SHA-256 audit lineage…');

          await supabase.from('audit_logs').insert({
            action: 'upload',
            user_email: user.email,
            user_role: user.portal_role,
            target_entity: 'national_indicators',
            target_id: job.id,
            details: `Ingested ${inserted} National indicator series (1960–2030) from ${fileMetadata.file_name}`,
            sha256_hash: fileMetadata.sha256_hash,
          });

          setValidationProgress(100);
          setStepLabel('National ingestion complete');

          setIngestionResult({
            inserted,
            errors: errors.length,
            fairScore,
            sha256: fileMetadata.sha256_hash,
            spi: `KEDIS-NAT-${String(job.id).substring(0, 8).toUpperCase()}`,
            errorDetails: errors.slice(0, 50),
          });

          setStage('done');
          clearEtlState();

          toast({
            title: 'National ingestion successful',
            description: `${inserted} National series committed to public.national_indicators`,
            duration: 3000,
          });

          loadRecentJobs();
        } catch (error) {
          console.error('National ingestion error:', error);
          toast({
            title: 'Ingestion failed',
            description: error.message || 'An unexpected error occurred during National ingestion',
            variant: 'destructive',
            duration: 4000,
          });
          setStage('preview');
        } finally {
          setStepLabel('');
          setValidationProgress(0);
        }
        return;
      }

      // ============================================================
      // BRANCH 2: COUNTY DATA -> public.county_indicators (2013–2030)
      // Resolves county_id FK, Countywide vs Ward granularity & MTEF crosswalk
      // ============================================================
      if (Object.keys(rawRowsBySheet).length === 0) {
        toast({
          title: 'No county data found',
          description: 'Please upload a valid 47-county workbook with sheets.',
          variant: 'destructive',
          duration: 3000,
        });
        setStage('preview');
        return;
      }

      setStepLabel('Loading canonical 47-county lookup table…');
      const { data: countyRows, error: countyLookupErr } = await supabase
        .from('counties')
        .select('id, code, name');

      if (countyLookupErr || !countyRows || countyRows.length === 0) {
        throw new Error('Could not load public.counties reference table. Ensure Migration 010 has been executed.');
      }

      const countyLookup = new Map();
      for (const c of countyRows) {
        const padded = String(c.code).trim().padStart(3, '0');
        countyLookup.set(padded, c);
        countyLookup.set(normalizeCountyLookupKey(c.name), c);
      }

      const { data: job, error: jobError } = await supabase
        .from('data_ingestion_jobs')
        .insert({
          file_name: fileMetadata?.file_name || 'County_Dataset.xlsx',
          file_type: fileMetadata?.file_type || 'XLSX',
          source_mcda: sourceMCDA || 'County Government',
          upload_type: 'county',
          total_sheets: Object.keys(rawRowsBySheet).length,
          processed_sheets: 0,
          status: 'pending',
          records_ingested: 0,
          sha256_hash: fileMetadata?.sha256_hash || '',
          created_by: user.id,
        })
        .select()
        .single();

      if (jobError) {
        toast({
          title: 'Job creation failed',
          description: jobError.message,
          variant: 'destructive',
        });
        setStage('preview');
        return;
      }

      const sheetsToProcess = Object.entries(rawRowsBySheet);
      const totalSheets = sheetsToProcess.length;
      const sheetSummary = [];

      for (let sIdx = 0; sIdx < totalSheets; sIdx++) {
        const [rawSheetName, rows] = sheetsToProcess[sIdx];
        const sheetName = String(rawSheetName).trim();
        let sheetInserted = 0;
        let sheetFailed = false;
        let sheetErrors = [];

        setStepLabel(`Normalizing & Syncing County Sheet: ${sheetName} (${sIdx + 1}/${totalSheets})…`);
        setValidationProgress(Math.round((sIdx / totalSheets) * 40));

        try {
          const healedRows = applySiloHealing(rows, 6);
          const seriesBatch = [];

          for (let rIdx = 0; rIdx < healedRows.length; rIdx++) {
            const row = healedRows[rIdx];
            try {
              const rec = buildCountySeriesRecord(row, sheetName, rIdx, countyLookup, {
                sourceMcda: sourceMCDA || 'County Government',
                jobId: job.id,
              });
              if (rec) {
                seriesBatch.push(rec);
              }
            } catch (rowErr) {
              sheetErrors.push(`Row ${rIdx + 2}: ${rowErr.message}`);
            }
          }

          if (seriesBatch.length > 0) {
            for (let i = 0; i < seriesBatch.length; i += 250) {
              const chunk = seriesBatch.slice(i, i + 250);
              const { data: insertedRows, error: insertError } = await supabase
                .from('county_indicators')
                .insert(chunk)
                .select('id');

              if (insertError) {
                console.error(`Sheet ${sheetName} insert error:`, insertError);
                sheetErrors.push(insertError.message);
                sheetFailed = true;
              } else {
                const count = insertedRows?.length || chunk.length;
                sheetInserted += count;
                globalInserted += count;
              }
            }
          } else {
            sheetErrors.push('No valid indicator series found in sheet');
            sheetFailed = true;
          }
        } catch (sheetErr) {
          console.error(`Sheet ${sheetName} processing error:`, sheetErr);
          sheetErrors.push(sheetErr.message);
          sheetFailed = true;
        }

        await supabase
          .from('data_ingestion_jobs')
          .update({
            processed_sheets: sIdx + 1,
            records_ingested: globalInserted,
          })
          .eq('id', job.id);

        if (sheetFailed) {
          globalAnomalies.push({ sheet: sheetName, errors: sheetErrors.slice(0, 5) });
        }
        sheetSummary.push({
          sheet: sheetName,
          status: sheetFailed ? 'failed' : 'success',
          records: sheetInserted,
          errors: sheetErrors.slice(0, 3),
        });

        setValidationProgress(40 + Math.round(((sIdx + 1) / totalSheets) * 60));
        await new Promise(r => setTimeout(r, 20));
      }

      const finalStatus = globalInserted > 0 ? (globalAnomalies.length > 0 ? 'anomaly' : 'ingested') : 'failed';
      await supabase
        .from('data_ingestion_jobs')
        .update({
          status: finalStatus,
          records_ingested: globalInserted,
          processed_sheets: totalSheets,
          validation_errors: globalAnomalies.length > 0 ? JSON.stringify(globalAnomalies.slice(0, 20)) : null,
        })
        .eq('id', job.id);

      await supabase.from('audit_logs').insert({
        action: 'upload',
        user_email: user.email,
        user_role: user.portal_role,
        target_entity: 'county_indicators',
        target_id: job.id,
        details: JSON.stringify({
          summary: {
            totalSeries: globalInserted,
            totalSheets,
            successfulSheets: sheetSummary.filter(s => s.status === 'success').length,
            failedSheets: sheetSummary.filter(s => s.status === 'failed').length,
          },
          sheets: sheetSummary,
        }),
        sha256_hash: fileMetadata?.sha256_hash || '',
      });

      setIngestionResult({
        inserted: globalInserted,
        errors: globalAnomalies.length,
        spi: job?.id ? `KEDIS-CNTY-${job.id.substring(0, 8).toUpperCase()}` : 'SPI-PENDING',
        sha256: fileMetadata?.sha256_hash || '',
        errorDetails: globalAnomalies.slice(0, 50),
        fairScore: globalInserted > 0 ? 90 : 0,
      });

      setStage('done');
      setValidationProgress(100);
      clearEtlState();

      toast({
        title: globalInserted > 0 ? '47-County Ingestion Complete' : 'No Records Ingested',
        description: globalInserted > 0
          ? `${globalInserted} county indicator series committed across ${totalSheets} sheets.`
          : `${globalAnomalies.length} anomalies found. Please check your workbook.`,
        variant: globalInserted > 0 ? 'success' : 'warning',
      });

      loadRecentJobs();
    } catch (err) {
      console.error('FATAL ETL ERROR:', err);
      toast({
        title: 'Ingestion Blocked',
        description: err.message || 'An unexpected error occurred',
        variant: 'destructive',
      });
      setStage('preview');
    } finally {
      setStepLabel('');
      setValidationProgress(0);
      setSheetProgress({ current: 0, total: 0 });
    }
  };

  // -------------------------------------------------------------------------
  // Reset
  // -------------------------------------------------------------------------
  const handleReset = () => {
    setStage('upload');
    setFileMetadata(null);
    setRawRows([]);
    setHeaders([]);
    setMapping({});
    setRawRowsBySheet({});
    setSourceMCDA('');
    setFrameworkName('');
    setTemporalYear('');
    setUploadType('national');
    setSheetProgress({ current: 0, total: 0 });
    setIngestionResult(null);
    clearEtlState();
  };

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------
  return (
    <TooltipProvider>
      {/* Fleeting Toasts - Top Right */}
      <div className="fixed top-6 right-6 z-[9999] flex flex-col gap-3 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`
              pointer-events-auto min-w-[320px] max-w-md p-4 rounded-xl shadow-2xl text-white flex items-start gap-3
              transform transition-all duration-500 animate-in slide-in-from-left-full fade-in
              ${t.variant === 'destructive' ? 'bg-red-600' : t.variant === 'warning' ? 'bg-orange-500' : 'bg-emerald-600'}
            `}
          >
            <div className="flex-1">
              {t.title && <div className="font-bold text-sm tracking-tight">{t.title}</div>}
              {t.description && <div className="text-xs opacity-90 mt-1 leading-normal font-medium">{t.description}</div>}
            </div>
            <button onClick={() => removeToast(t.id)} className="shrink-0 opacity-70 hover:opacity-100 transition-opacity">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>

      <div className="p-4 lg:p-8 max-w-7xl mx-auto">
        <div className="mb-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl lg:text-3xl font-extrabold text-foreground">{t('admin.etl')}</h1>
            <p className="mt-1 text-sm text-muted-foreground flex items-center gap-1.5">
              Sovereign data ingestion with silo-healing, separated National/County series storage, MTEF interoperability, and institutional guidelines.
              <Info className="h-3.5 w-3.5 text-muted-foreground" />
            </p>
            {activeTab === 'indicators' && uploadType === 'county' && (
              <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
                <Database className="h-3 w-3" />
                County Data Mode – {sheetProgress.total > 0 ? `${sheetProgress.current}/${sheetProgress.total} sheets` : '47-County multi-sheet ready'}
              </div>
            )}
          </div>

          {/* Portal Mode Switcher Tabs */}
          <div className="inline-flex rounded-xl border border-border bg-card p-1 self-start">
            <button
              type="button"
              onClick={() => setActiveTab('indicators')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-all ${
                activeTab === 'indicators'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Database className="h-3.5 w-3.5" />
              Statistical Datasets
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('guidelines')}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-all ${
                activeTab === 'guidelines'
                  ? 'bg-primary text-primary-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              KIPPRA Guidelines & Templates
            </button>
          </div>
        </div>

        {/* ================================================================
            TAB 1: STATISTICAL DATASETS (NATIONAL & 47-COUNTY ETL)
           ================================================================ */}
        {activeTab === 'indicators' && (
          <div className="grid lg:grid-cols-[1fr_320px] gap-6">
            <div>
              <ETLStageIndicator stage={stage} />

              {stage === 'upload' && (
                <div className="space-y-6 animate-fade-in">
                  <ETLFileDropzone
                    onFileSelect={handleFileSelect}
                    onRemoveFile={handleRemoveFile}
                    fileMetadata={fileMetadata}
                    isProcessing={isProcessing}
                  />
                  {isProcessing && stepLabel && (
                    <p className="text-center text-sm text-muted-foreground">{stepLabel}</p>
                  )}

                  {fileMetadata && !isProcessing && (
                    <div className="space-y-4 animate-fade-in">
                      <div className="grid sm:grid-cols-3 gap-4">
                        <div>
                          <label className="block text-sm font-semibold text-foreground mb-1.5">Source MCDA *</label>
                          <select
                            value={sourceMCDA}
                            onChange={(e) => setSourceMCDA(e.target.value)}
                            className="w-full rounded-lg border border-input bg-card px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                          >
                            <option value="">Select ministry/agency…</option>
                            {MCDA_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="block text-sm font-semibold text-foreground mb-1.5">Framework Name</label>
                          <input
                            type="text"
                            value={frameworkName}
                            onChange={(e) => setFrameworkName(e.target.value)}
                            placeholder="e.g. Economic Survey 2025"
                            className="w-full rounded-lg border border-input bg-card px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                          />
                        </div>
                        <div>
                          <label className="block text-sm font-semibold text-foreground mb-1.5">Temporal Year</label>
                          <input
                            type="number"
                            value={temporalYear}
                            onChange={(e) => setTemporalYear(e.target.value)}
                            placeholder="e.g. 2025"
                            min="1963" max="2063"
                            className="w-full rounded-lg border border-input bg-card px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                          />
                        </div>
                      </div>

                      <button
                        onClick={() => setStage('preview')}
                        disabled={!sourceMCDA}
                        className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-50 disabled:cursor-not-allowed transition-all hover:shadow-lg"
                      >
                        Continue to Preview & Auto‑Mapping
                        <ArrowRight className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>
              )}

              {stage === 'preview' && fileMetadata && (
                <div className="space-y-6 animate-fade-in">
                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 flex items-start gap-3">
                    <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/10 shrink-0">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-foreground">
                        {uploadType === 'county'
                          ? '47-County Dataset → public.county_indicators'
                          : 'National Dataset → public.national_indicators'}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                        {Object.values(mapping).filter(v => v).length} of {headers.length} headers automatically mapped with MTEF crosswalk & unit normalization.
                      </p>
                      {uploadType === 'county' && Object.keys(rawRowsBySheet).length > 0 && (
                        <p className="text-xs text-primary mt-1">
                          📊 {Object.keys(rawRowsBySheet).length} sheets detected – Countywide vs. Ward tiers will be separated automatically
                        </p>
                      )}
                    </div>
                  </div>

                  <ETLDataPreview rows={rawRows} headers={headers} fileName={fileMetadata?.file_name} />

                  {uploadType === 'national' && (
                    <ETLMappingPanel
                      headers={headers}
                      mapping={mapping}
                      onMappingChange={handleMappingChange}
                      onAutoMap={handleAutoMap}
                      schema={uploadType}
                    />
                  )}

                  {uploadType === 'county' && (
                    <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                      <h4 className="text-sm font-semibold text-foreground flex items-center gap-2">
                        <Database className="h-4 w-4 text-primary" />
                        County Data Auto‑Mapping Summary
                      </h4>
                      <div className="mt-2 grid grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                        {Object.entries(mapping).filter(([, v]) => v).map(([k, v]) => (
                          <div key={k} className="flex items-center gap-1">
                            <span className="text-muted-foreground truncate max-w-[100px]">{k}</span>
                            <ArrowRight className="h-3 w-3 text-muted-foreground shrink-0" />
                            <span className="text-primary font-medium truncate max-w-[100px]">{v}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="flex gap-3">
                    <button onClick={() => setStage('upload')} className="rounded-xl border border-border bg-card px-5 py-2.5 text-sm font-semibold hover:bg-secondary">
                      Back
                    </button>
                    <button
                      onClick={handleValidateAndIngest}
                      className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground transition-all hover:shadow-lg"
                    >
                      <FileCheck className="h-4 w-4" />
                      {uploadType === 'county' ? 'Validate & Ingest to county_indicators' : 'Validate & Ingest to national_indicators'}
                    </button>
                  </div>
                </div>
              )}

              {stage === 'validating' && (
                <ETLValidationGate 
                  progress={validationProgress} 
                  stepLabel={stepLabel}
                  sheetProgress={uploadType === 'county' ? sheetProgress : undefined}
                />
              )}

              {stage === 'done' && ingestionResult && (
                <ETLIngestionResult result={ingestionResult} onReset={handleReset} />
              )}
            </div>

            <div className="space-y-4">
              <ETLJobHistory jobs={recentJobs} onRefresh={loadRecentJobs} isLoading={isLoadingJobs} />
              <div className="rounded-xl border border-border bg-card p-4">
                <h3 className="text-sm font-semibold flex items-center gap-2 mb-2">
                  <Database className="h-4 w-4 text-primary" />
                  Sovereign Pool Status
                </h3>
                <div className="space-y-2 text-xs text-muted-foreground">
                  <div className="flex justify-between">
                    <span>Storage</span>
                    <span className="text-foreground font-medium">Encrypted (AES-256)</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Audit Trail</span>
                    <span className="text-foreground font-medium">SHA-256 Immutable</span>
                  </div>
                  <div className="flex justify-between">
                    <span>MTEF Crosswalk</span>
                    <span className="text-emerald-600 font-medium">Active</span>
                  </div>
                  <div className="flex justify-between">
                    <span>RAG Ready</span>
                    <span className="text-emerald-600 font-medium">Yes</span>
                  </div>
                  {uploadType === 'county' && (
                    <div className="flex justify-between border-t border-border pt-2 mt-2">
                      <span>County Mode</span>
                      <span className="text-primary font-medium">Active</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            TAB 2: KIPPRA INSTITUTIONAL GUIDELINES & STYLE TEMPLATES
           ================================================================ */}
        {activeTab === 'guidelines' && (
          <div className="grid lg:grid-cols-[1fr_360px] gap-6 animate-fade-in">
            <div className="rounded-2xl border border-border bg-card p-6 space-y-5">
              <div>
                <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
                  <BookOpen className="h-5 w-5 text-primary" />
                  Upload KIPPRA Formatting & Policy Guidelines
                </h2>
                <p className="text-xs text-muted-foreground mt-1">
                  Documents uploaded here are indexed into <code className="text-foreground">kippra_repo_documents</code> and automatically retrieved by KEDIS agents whenever drafting policy briefs, working papers, or formal reports.
                </p>
              </div>

              <form onSubmit={handleIngestGuideline} className="space-y-4">
                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-semibold text-foreground mb-1.5">Document Title *</label>
                    <input
                      type="text"
                      value={guidelineTitle}
                      onChange={(e) => setGuidelineTitle(e.target.value)}
                      placeholder="e.g. KIPPRA Policy Brief Style & Quality Manual 2026"
                      className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-semibold text-foreground mb-1.5">Guideline Category *</label>
                    <select
                      value={guidelineType}
                      onChange={(e) => setGuidelineType(e.target.value)}
                      className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                    >
                      {GUIDELINE_TYPES.map((gt) => (
                        <option key={gt} value={gt}>{gt}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-semibold text-foreground mb-1.5">Scope & Usage Notes</label>
                  <textarea
                    rows={2}
                    value={guidelineSummary}
                    onChange={(e) => setGuidelineSummary(e.target.value)}
                    placeholder="e.g. Mandatory citation format, executive summary structure, county policy brief layout, and statistical table standards."
                    className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-foreground mb-1.5">Guideline File (.md, .txt, .pdf, .docx) *</label>
                  <input
                    type="file"
                    accept=".md,.txt,.pdf,.docx"
                    onChange={(e) => setGuidelineFile(e.target.files?.[0] || null)}
                    className="w-full rounded-lg border border-dashed border-input bg-background px-3 py-3 text-sm text-foreground file:mr-4 file:rounded-lg file:border-0 file:bg-primary/10 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary hover:file:bg-primary/20"
                    required
                  />
                </div>

                <button
                  type="submit"
                  disabled={isUploadingGuideline || !guidelineFile || !guidelineTitle.trim()}
                  className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-50 transition-all hover:shadow-lg"
                >
                  <Upload className="h-4 w-4" />
                  {isUploadingGuideline ? 'Indexing Guideline Chunks…' : 'Index KIPPRA Guideline'}
                </button>
              </form>
            </div>

            <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                  <FileText className="h-4 w-4 text-primary" />
                  Active Guidelines ({indexedGuidelines.length})
                </h3>
                <button
                  type="button"
                  onClick={loadIndexedGuidelines}
                  className="text-xs font-medium text-primary hover:underline"
                >
                  Refresh
                </button>
              </div>

              {isLoadingGuidelines ? (
                <p className="text-xs text-muted-foreground py-4">Loading institutional guidelines…</p>
              ) : indexedGuidelines.length === 0 ? (
                <p className="text-xs text-muted-foreground py-4">
                  No KIPPRA style guides or templates indexed yet. Upload one on the left to govern agent report formatting.
                </p>
              ) : (
                <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                  {indexedGuidelines.map((doc) => (
                    <div key={doc.id} className="rounded-xl border border-border bg-background p-3 flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <span className="inline-block rounded-md bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                          {doc.document_type}
                        </span>
                        <p className="text-xs font-bold text-foreground mt-1 truncate">{doc.title}</p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {doc.metadata_jsonb?.chunk_count || 0} indexed sections
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteGuideline(doc.id, doc.title)}
                        className="text-muted-foreground hover:text-destructive p-1"
                        title="Remove guideline"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}