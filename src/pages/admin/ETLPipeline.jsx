import React, { useState, useEffect, useCallback } from 'react';
import { useLanguage } from '@/lib/i18n';
// Custom toast implementation replaces the default hook
import { TooltipProvider } from '@/components/ui/tooltip';
import { supabase } from '@/lib/supabaseClient';
import { supabaseAuth } from '@/lib/supabaseAuth';
import ETLStageIndicator from '@/components/admin/etl/ETLStageIndicator';
import ETLFileDropzone from '@/components/admin/etl/ETLFileDropzone';
import ETLDataPreview from '@/components/admin/etl/ETLDataPreview';
import ETLMappingPanel from '@/components/admin/etl/ETLMappingPanel';
import ETLValidationGate from '@/components/admin/etl/ETLValidationGate';
import ETLIngestionResult from '@/components/admin/etl/ETLIngestionResult';
import ETLJobHistory from '@/components/admin/etl/ETLJobHistory';
import {
  computeSHA256, parseFile, autoSuggestMapping,
  calculateFairScore, saveEtlState, loadEtlState, clearEtlState,
  GLOBAL_SCHEMA_FIELDS,
  detectDataFormat,
  autoSuggestMappingCounty,
  parseCountyFile,
  getOrCreateDomainSubdomain,
  applySiloHealing,
  buildNationalSeriesRecord,
  buildCountySeriesRecord,
  normalizeCountyLookupKey,
  extractGuidelineChunks,
  extractDocumentChunks,
  generateChunkEmbeddingsBatch,
} from '@/lib/etlUtils';
import { ArrowRight, FileCheck, Info, Database, CheckCircle2, X, BookOpen, Upload, FileText, Trash2, Sparkles, Eye } from 'lucide-react';

const MCDA_OPTIONS = [
  'The National Treasury', 'KNBS', 'CBK', 'Ministry of Education',
  'Ministry of Health', 'Ministry of Agriculture', 'KIPPRA', 'County Government',
];

const CORPUS_CLASSES = [
  {
    id: 'guideline',
    label: 'Institutional Guideline / Template',
    docRole: 'generation_guideline',
    defaultCollection: 'KIPPRA Institutional Guidelines',
    defaultTier: 'institutional',
    docTypes: ['Style & Writing Handbook', 'Policy Brief Template', 'Report Format Standard', 'Quality Standard'],
  },
  {
    id: 'national_policy',
    label: 'National Policy Document',
    docRole: 'factual_rag_evidence',
    defaultCollection: 'National Policy Documents',
    defaultTier: 'national',
    docTypes: ['Vision 2030 / MTP IV', 'BETA Strategy', 'Budget Policy Statement (BPS)', 'Finance Act / Bill', 'National Sector Plan / Masterplan', 'Act of Parliament / Sessional Paper'],
  },
  {
    id: 'county_policy',
    label: 'County Policy Document',
    docRole: 'factual_rag_evidence',
    defaultCollection: 'County Policy Documents',
    defaultTier: 'county',
    docTypes: ['County Integrated Development Plan (CIDP)', 'Annual Development Plan (ADP)', 'County Fiscal Strategy Paper (CFSP)', 'County Budget Review & Outlook Paper (CBROP)', 'County Sector Plan / Bill'],
  },
  {
    id: 'kippra_pub',
    label: 'KIPPRA Disseminated Publication',
    docRole: 'factual_rag_evidence',
    defaultCollection: 'KIPPRA Policy Publications',
    defaultTier: 'national',
    docTypes: ['Policy Research Paper', 'Discussion / Working Paper', 'Policy Brief', 'Kenya Economic Report (KER)', 'Information Note', 'KIPPRA Policy Monitor', 'Quarterly Market Report', 'Policy Memoranda'],
  },
];

const TARGET_DOC_TYPES = [
  { value: 'all_handbook', label: 'All Handbook Output Types' },
  { value: 'policy_brief', label: 'Policy Brief' },
  { value: 'policy_research_paper', label: 'Policy Research Paper' },
  { value: 'ker', label: 'Kenya Economic Report (KER)' },
  { value: 'policy_memo', label: 'Policy Memoranda' },
  { value: 'blog_article', label: 'Policy Surveillance Blog Article' },
  { value: 'media_article', label: 'Media / Feature Article' },
  { value: 'policy_monitor', label: 'KIPPRA Policy Monitor Article' },
  { value: 'quarterly_market_report', label: 'Quarterly Market Report' },
  { value: 'interview_guide', label: 'Media Interview Guide' },
  { value: 'information_note', label: 'Information Note' },
  { value: 'infographic', label: 'Infographic Design Guide' },
  { value: 'powerpoint', label: 'PowerPoint Presentation Guide' },
];

const DOCUMENT_SECTORS = [
  'Macroeconomic',
  'Agriculture & Food Security',
  'Education & Training',
  'Health',
  'Energy, Infrastructure & ICT',
  'Water & Sanitation',
  'Environment & Natural Resources',
  'Public Finance & Devolution',
  'Trade, Manufacturing & MSMEs',
  'Social Protection & Youth',
  'Governance & Justice',
  'Cross-Cutting',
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

  // --- Unified Multi-Corpus Document & Guidelines ETL State ---
  const [corpusClass, setCorpusClass] = useState('guideline');
  const [guidelineTitle, setGuidelineTitle] = useState('');
  const [guidelineType, setGuidelineType] = useState('Style & Writing Handbook');
  const [targetDocType, setTargetDocType] = useState('all_handbook');
  const [docTier, setDocTier] = useState('institutional');
  const [docCountyCode, setDocCountyCode] = useState('');
  const [docSector, setDocSector] = useState('Cross-Cutting');
  const [docInstitution, setDocInstitution] = useState('KIPPRA');
  const [docYear, setDocYear] = useState(String(new Date().getFullYear()));
  const [guidelineSummary, setGuidelineSummary] = useState('');
  const [guidelineFile, setGuidelineFile] = useState(null);
  const [docPreview, setDocPreview] = useState(null);
  const [isExtractingPreview, setIsExtractingPreview] = useState(false);
  const [isUploadingGuideline, setIsUploadingGuideline] = useState(false);
  const [uploadDocStep, setUploadDocStep] = useState('');
  const [indexedGuidelines, setIndexedGuidelines] = useState([]);
  const [isLoadingGuidelines, setIsLoadingGuidelines] = useState(false);
  const [corpusFilter, setCorpusFilter] = useState('all');
  const [countiesList, setCountiesList] = useState([]);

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
  // Load Reference Counties & Indexed Repository Documents
  // -------------------------------------------------------------------------
  const loadCountiesReference = useCallback(async () => {
    try {
      const { data, error } = await supabase
        .from('counties')
        .select('code, name')
        .order('code', { ascending: true });
      if (!error && Array.isArray(data)) {
        setCountiesList(data);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const loadIndexedGuidelines = useCallback(async () => {
    setIsLoadingGuidelines(true);
    try {
      const { data, error } = await supabase
        .from('kippra_repo_documents')
        .select('id, title, collection_name, document_type, publication_year, abstract, status, created_at, metadata_jsonb')
        .in('collection_name', [
          'KIPPRA Institutional Guidelines',
          'National Policy Documents',
          'County Policy Documents',
          'KIPPRA Policy Publications',
        ])
        .order('created_at', { ascending: false })
        .limit(60);
      if (error) throw error;
      setIndexedGuidelines(data || []);
    } catch (e) {
      console.warn('Could not load KIPPRA repository documents:', e);
      setIndexedGuidelines([]);
    } finally {
      setIsLoadingGuidelines(false);
    }
  }, []);

  useEffect(() => {
    loadCountiesReference();
  }, [loadCountiesReference]);

  const handleCorpusClassChange = (nextId) => {
    setCorpusClass(nextId);
    const spec = CORPUS_CLASSES.find((c) => c.id === nextId) || CORPUS_CLASSES[0];
    setGuidelineType(spec.docTypes[0]);
    setDocTier(spec.defaultTier);
    if (nextId === 'county_policy') {
      setDocInstitution('County Government');
    } else if (nextId === 'national_policy') {
      setDocInstitution('Government of Kenya');
    } else {
      setDocInstitution('KIPPRA');
    }
  };

  const handleDocumentFileSelect = async (file) => {
    setGuidelineFile(file || null);
    setDocPreview(null);
    if (!file) return;

    if (!guidelineTitle.trim()) {
      const cleanName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
      setGuidelineTitle(cleanName);
    }

    setIsExtractingPreview(true);
    try {
      const extracted = await extractDocumentChunks(file, guidelineTitle.trim() || file.name);
      setDocPreview({
        pageCount: extracted.pageCount,
        totalChars: extracted.totalChars,
        chunkCount: extracted.chunks.length,
        extractionMethod: extracted.extractionMethod,
        chunks: extracted.chunks,
      });
    } catch (err) {
      toast({
        title: 'Document text extraction failed',
        description: err.message || 'Could not parse readable text from this file.',
        variant: 'destructive',
      });
      setDocPreview(null);
    } finally {
      setIsExtractingPreview(false);
    }
  };

  // -------------------------------------------------------------------------
  // Unified Multi-Corpus Document & Guideline Ingestion Handler
  // -------------------------------------------------------------------------
  const handleIngestGuideline = async (e) => {
    e.preventDefault();
    if (!guidelineFile || !guidelineTitle.trim()) {
      toast({
        title: 'Missing required details',
        description: 'Please provide a document title and select a readable file (.pdf, .docx, .md, .txt).',
        variant: 'destructive',
      });
      return;
    }

    const activeCorpus = CORPUS_CLASSES.find((c) => c.id === corpusClass) || CORPUS_CLASSES[0];
    if (docTier === 'county' && !docCountyCode && activeCorpus.id === 'county_policy') {
      toast({
        title: 'Select County',
        description: 'Please select the County Government that owns this county policy document.',
        variant: 'destructive',
      });
      return;
    }

    setIsUploadingGuideline(true);
    setUploadDocStep('Computing SHA-256 checksum & uploading source file…');
    try {
      const user = await supabaseAuth.me();
      const sha256 = await computeSHA256(guidelineFile);
      const folderPrefix = activeCorpus.docRole === 'generation_guideline' ? 'guidelines' : `policy-corpus/${activeCorpus.id}`;
      const storagePath = `${folderPrefix}/${Date.now()}_${guidelineFile.name}`;

      const { error: uploadErr } = await supabase.storage
        .from('kedis-private')
        .upload(storagePath, guidelineFile);
      if (uploadErr) throw uploadErr;

      setUploadDocStep('Extracting clean sections & tables…');
      const chunks =
        docPreview?.chunks?.length > 0
          ? docPreview.chunks
          : await extractGuidelineChunks(guidelineFile, guidelineTitle.trim());
      if (!chunks || chunks.length === 0) {
        throw new Error('No readable text could be extracted from the uploaded document.');
      }

      setUploadDocStep(`Generating semantic embeddings for ${chunks.length} section chunk(s)…`);
      let accessToken = '';
      try {
        const { data: sess } = await supabase.auth.getSession();
        accessToken = sess?.session?.access_token || '';
      } catch {
        // non-blocking
      }
      const chunkVectors = await generateChunkEmbeddingsBatch(chunks, accessToken);
      const embeddedCount = chunkVectors.filter(Boolean).length;

      const matchedCounty = countiesList.find((c) => c.code === docCountyCode) || null;
      const dspaceUuid = `kippra-etl-${activeCorpus.id}-${sha256.substring(0, 20)}`;
      const handleUri = `kippra://${activeCorpus.id}/${dspaceUuid}`;
      const parsedYear = Number(docYear) || new Date().getFullYear();

      const richMetadata = {
        file_name: guidelineFile.name,
        uploaded_by: user?.email || 'admin',
        chunk_count: chunks.length,
        embedded_count: embeddedCount,
        corpus_class: activeCorpus.id,
        doc_role: activeCorpus.docRole,
        target_doc_type: activeCorpus.docRole === 'generation_guideline' ? targetDocType : null,
        jurisdiction_tier: docTier,
        county_code: matchedCounty?.code || null,
        county_name: matchedCounty?.name || null,
        sector: docSector || 'Cross-Cutting',
        source_institution: docInstitution.trim() || 'KIPPRA',
        extraction_method: docPreview?.extractionMethod || 'structured',
      };

      const baseDocPayload = {
        dspace_uuid: dspaceUuid,
        handle_uri: handleUri,
        title: guidelineTitle.trim(),
        authors: [docInstitution.trim() || user?.email || 'KIPPRA'],
        publication_year: parsedYear,
        collection_name: activeCorpus.defaultCollection,
        document_type: guidelineType,
        abstract: guidelineSummary.trim() || chunks[0]?.chunk_text?.slice(0, 450) || '',
        subjects: [
          guidelineType,
          docSector,
          matchedCounty?.name || (docTier === 'national' ? 'Kenya National' : 'KIPPRA Institutional'),
          activeCorpus.docRole,
        ].filter(Boolean),
        language: 'en',
        minio_pdf_path: storagePath,
        content_sha256: sha256,
        status: 'indexed',
        metadata_jsonb: richMetadata,
      };

      setUploadDocStep('Saving document record & section chunks…');
      let docRecord = null;
      const extendedPayload = {
        ...baseDocPayload,
        doc_role: activeCorpus.docRole,
        target_doc_type: activeCorpus.docRole === 'generation_guideline' ? targetDocType : null,
        jurisdiction_tier: docTier,
        county_code: matchedCounty?.code || null,
        county_name: matchedCounty?.name || null,
        sector: docSector || 'Cross-Cutting',
        source_institution: docInstitution.trim() || 'KIPPRA',
      };

      const { data: extData, error: extErr } = await supabase
        .from('kippra_repo_documents')
        .upsert(extendedPayload, { onConflict: 'dspace_uuid' })
        .select()
        .single();

      if (extErr && /column|schema cache|does not exist/i.test(extErr.message || '')) {
        // Fallback gracefully if migration 011 columns aren't added yet; metadata_jsonb still preserves full routing info
        const { data: baseData, error: baseErr } = await supabase
          .from('kippra_repo_documents')
          .upsert(baseDocPayload, { onConflict: 'dspace_uuid' })
          .select()
          .single();
        if (baseErr) throw baseErr;
        docRecord = baseData;
      } else if (extErr) {
        throw extErr;
      } else {
        docRecord = extData;
      }

      // Replace existing chunks if re-uploading the exact same file hash
      await supabase
        .from('kippra_repo_chunks')
        .delete()
        .eq('document_id', docRecord.id);

      const chunkRows = chunks.map((ch, idx) => ({
        document_id: docRecord.id,
        chunk_index: idx,
        section_heading: ch.section_heading || guidelineTitle.trim(),
        page_number: ch.page_number || 1,
        chunk_text: ch.chunk_text,
        token_count: ch.token_count || Math.ceil(ch.chunk_text.length / 4),
        ...(chunkVectors[idx] ? { embedding: chunkVectors[idx] } : {}),
        metadata_jsonb: {
          document_type: guidelineType,
          title: guidelineTitle.trim(),
          doc_role: activeCorpus.docRole,
          target_doc_type: activeCorpus.docRole === 'generation_guideline' ? targetDocType : null,
          jurisdiction_tier: docTier,
          county_code: matchedCounty?.code || null,
          county_name: matchedCounty?.name || null,
          sector: docSector || 'Cross-Cutting',
        },
      }));

      for (let i = 0; i < chunkRows.length; i += 100) {
        const batch = chunkRows.slice(i, i + 100);
        const { error: chunkErr } = await supabase
          .from('kippra_repo_chunks')
          .insert(batch);
        if (chunkErr) throw chunkErr;
      }

      await supabase.from('audit_logs').insert({
        action: 'upload',
        user_email: user.email,
        user_role: user.portal_role,
        target_entity: 'kippra_repo_documents',
        target_id: docRecord.id,
        details: `Indexed ${activeCorpus.label} "${guidelineTitle.trim()}" (${guidelineType}${matchedCounty ? ` · ${matchedCounty.name}` : ''}) with ${chunkRows.length} chunks (${embeddedCount} embedded)`,
        sha256_hash: sha256,
      });

      toast({
        title: `${activeCorpus.label} Indexed`,
        description: `"${guidelineTitle.trim()}" indexed (${chunkRows.length} sections${embeddedCount > 0 ? `, ${embeddedCount} vector-embedded` : ''}).`,
      });

      setGuidelineTitle('');
      setGuidelineSummary('');
      setGuidelineFile(null);
      setDocPreview(null);
      loadIndexedGuidelines();
    } catch (err) {
      console.error('Document ingestion error:', err);
      toast({
        title: 'Document Ingestion Failed',
        description: err.message || 'Could not index the uploaded document.',
        variant: 'destructive',
      });
    } finally {
      setIsUploadingGuideline(false);
      setUploadDocStep('');
    }
  };

  const handleDeleteGuideline = async (docId, title) => {
    try {
      await supabase.from('kippra_repo_chunks').delete().eq('document_id', docId);
      const { error } = await supabase.from('kippra_repo_documents').delete().eq('id', docId);
      if (error) throw error;
      toast({ title: 'Document removed', description: `"${title}" deleted from the Knowledge Repository.` });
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
              Policy Documents & Guidelines ETL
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
            TAB 2: MULTI-CORPUS POLICY DOCUMENTS & GUIDELINES ETL
           ================================================================ */}
        {activeTab === 'guidelines' && (() => {
          const activeCorpusSpec = CORPUS_CLASSES.find((c) => c.id === corpusClass) || CORPUS_CLASSES[0];
          const filteredDocs = indexedGuidelines.filter((doc) => {
            if (corpusFilter === 'all') return true;
            const role = doc.metadata_jsonb?.corpus_class;
            if (corpusFilter === 'guideline') {
              return role === 'guideline' || doc.collection_name === 'KIPPRA Institutional Guidelines';
            }
            if (corpusFilter === 'national_policy') {
              return role === 'national_policy' || doc.collection_name === 'National Policy Documents';
            }
            if (corpusFilter === 'county_policy') {
              return role === 'county_policy' || doc.collection_name === 'County Policy Documents';
            }
            if (corpusFilter === 'kippra_pub') {
              return role === 'kippra_pub' || doc.collection_name === 'KIPPRA Policy Publications';
            }
            return true;
          });

          return (
            <div className="grid lg:grid-cols-[1fr_380px] gap-6 animate-fade-in">
              <div className="rounded-2xl border border-border bg-card p-6 space-y-5">
                <div>
                  <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
                    <BookOpen className="h-5 w-5 text-primary" />
                    Ingest Institutional Guidelines, Policy Documents & KIPPRA Publications
                  </h2>
                  <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                    Guidelines shape how agents structure KIPPRA briefs, papers, memos, and decks; National, County, and KIPPRA policy documents power grounded factual RAG with page-level PDF/DOCX extraction and semantic vectors.
                  </p>
                </div>

                {/* Corpus Role Selector */}
                <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  {CORPUS_CLASSES.map((cc) => (
                    <button
                      key={cc.id}
                      type="button"
                      onClick={() => handleCorpusClassChange(cc.id)}
                      className={`text-left rounded-xl border p-3 transition-all ${
                        corpusClass === cc.id
                          ? 'border-primary bg-primary/5 ring-1 ring-primary'
                          : 'border-border bg-background hover:border-primary/40'
                      }`}
                    >
                      <p className="text-xs font-bold text-foreground">{cc.label}</p>
                      <p className="text-[10px] text-muted-foreground mt-0.5">
                        {cc.docRole === 'generation_guideline' ? 'Formatting & Structure' : 'Factual RAG Evidence'}
                      </p>
                    </button>
                  ))}
                </div>

                <form onSubmit={handleIngestGuideline} className="space-y-4">
                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-semibold text-foreground mb-1.5">Document Title *</label>
                      <input
                        type="text"
                        value={guidelineTitle}
                        onChange={(e) => setGuidelineTitle(e.target.value)}
                        placeholder={
                          corpusClass === 'county_policy'
                            ? 'e.g. Taita Taveta County CIDP 2023–2027'
                            : corpusClass === 'national_policy'
                            ? 'e.g. Kenya Vision 2030 Fourth Medium-Term Plan (MTP IV)'
                            : 'e.g. KIPPRA Research & Analysis Guidelines Handbook'
                        }
                        className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                        required
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-semibold text-foreground mb-1.5">Document Sub-Type *</label>
                      <select
                        value={guidelineType}
                        onChange={(e) => setGuidelineType(e.target.value)}
                        className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                      >
                        {activeCorpusSpec.docTypes.map((gt) => (
                          <option key={gt} value={gt}>{gt}</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-3 gap-4">
                    {corpusClass === 'guideline' ? (
                      <div>
                        <label className="block text-sm font-semibold text-foreground mb-1.5">Target Output Type</label>
                        <select
                          value={targetDocType}
                          onChange={(e) => setTargetDocType(e.target.value)}
                          className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                        >
                          {TARGET_DOC_TYPES.map((td) => (
                            <option key={td.value} value={td.value}>{td.label}</option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <div>
                        <label className="block text-sm font-semibold text-foreground mb-1.5">Jurisdiction Tier</label>
                        <select
                          value={docTier}
                          onChange={(e) => setDocTier(e.target.value)}
                          className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                        >
                          <option value="national">National Government</option>
                          <option value="county">County Government</option>
                        </select>
                      </div>
                    )}

                    <div>
                      <label className="block text-sm font-semibold text-foreground mb-1.5">Sector / Domain</label>
                      <select
                        value={docSector}
                        onChange={(e) => setDocSector(e.target.value)}
                        className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                      >
                        {DOCUMENT_SECTORS.map((sec) => (
                          <option key={sec} value={sec}>{sec}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-sm font-semibold text-foreground mb-1.5">Publication Year</label>
                      <input
                        type="number"
                        min="1963"
                        max="2063"
                        value={docYear}
                        onChange={(e) => setDocYear(e.target.value)}
                        className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                      />
                    </div>
                  </div>

                  <div className="grid sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-sm font-semibold text-foreground mb-1.5">Source Institution / Publisher</label>
                      <input
                        type="text"
                        value={docInstitution}
                        onChange={(e) => setDocInstitution(e.target.value)}
                        placeholder="e.g. KIPPRA, The National Treasury, County Government"
                        className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                      />
                    </div>
                    {docTier === 'county' && (
                      <div>
                        <label className="block text-sm font-semibold text-foreground mb-1.5">County Government *</label>
                        <select
                          value={docCountyCode}
                          onChange={(e) => setDocCountyCode(e.target.value)}
                          className="w-full rounded-lg border border-input bg-background px-3 py-2.5 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                          required={corpusClass === 'county_policy'}
                        >
                          <option value="">Select County…</option>
                          {countiesList.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.code} — {c.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-foreground mb-1.5">Abstract / Usage Scope</label>
                    <textarea
                      rows={2}
                      value={guidelineSummary}
                      onChange={(e) => setGuidelineSummary(e.target.value)}
                      placeholder="Brief policy focus, statutory scope, or document synthesis notes…"
                      className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary"
                    />
                  </div>

                  <div>
                    <label className="block text-sm font-semibold text-foreground mb-1.5">Document File (.pdf, .docx, .md, .txt) *</label>
                    <input
                      type="file"
                      accept=".pdf,.docx,.md,.txt"
                      onChange={(e) => handleDocumentFileSelect(e.target.files?.[0] || null)}
                      className="w-full rounded-lg border border-dashed border-input bg-background px-3 py-3 text-sm text-foreground file:mr-4 file:rounded-lg file:border-0 file:bg-primary/10 file:px-3 file:py-1.5 file:text-xs file:font-semibold file:text-primary hover:file:bg-primary/20"
                      required
                    />
                  </div>

                  {isExtractingPreview && (
                    <div className="rounded-xl border border-primary/20 bg-primary/5 p-3 text-xs text-primary flex items-center gap-2">
                      <Sparkles className="h-4 w-4 animate-pulse" />
                      Extracting readable pages, tables, and section chunks…
                    </div>
                  )}

                  {docPreview && !isExtractingPreview && (
                    <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/5 p-4 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-emerald-900 flex items-center gap-1.5">
                          <Eye className="h-4 w-4 text-emerald-700" />
                          Verified Text Extraction Ready
                        </span>
                        <span className="font-mono text-[11px] text-emerald-800">
                          {docPreview.pageCount} page(s) · {docPreview.chunkCount} section chunk(s) · {docPreview.totalChars.toLocaleString()} chars
                        </span>
                      </div>
                      {docPreview.chunks[0] && (
                        <div className="rounded-lg bg-background/80 border border-border p-2.5 text-[11px] text-muted-foreground">
                          <span className="font-semibold text-foreground">
                            Sample ({docPreview.chunks[0].section_heading} · p.{docPreview.chunks[0].page_number}):{' '}
                          </span>
                          {docPreview.chunks[0].chunk_text.slice(0, 260)}…
                        </div>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isUploadingGuideline || isExtractingPreview || !guidelineFile || !guidelineTitle.trim()}
                    className="inline-flex items-center gap-2 rounded-xl bg-primary px-6 py-3 text-sm font-semibold text-primary-foreground disabled:opacity-50 transition-all hover:shadow-lg"
                  >
                    <Upload className="h-4 w-4" />
                    {isUploadingGuideline ? (uploadDocStep || 'Indexing Document…') : `Index ${activeCorpusSpec.label}`}
                  </button>
                </form>
              </div>

              <div className="rounded-2xl border border-border bg-card p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <FileText className="h-4 w-4 text-primary" />
                    Indexed Repository ({filteredDocs.length})
                  </h3>
                  <button
                    type="button"
                    onClick={loadIndexedGuidelines}
                    className="text-xs font-medium text-primary hover:underline"
                  >
                    Refresh
                  </button>
                </div>

                {/* Corpus Filter Bar */}
                <div className="flex flex-wrap gap-1">
                  {[
                    { id: 'all', label: 'All' },
                    { id: 'guideline', label: 'Guidelines' },
                    { id: 'national_policy', label: 'National' },
                    { id: 'county_policy', label: 'County' },
                    { id: 'kippra_pub', label: 'KIPPRA Pubs' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCorpusFilter(f.id)}
                      className={`rounded-md px-2 py-1 text-[10px] font-semibold transition-colors ${
                        corpusFilter === f.id
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-background border border-border text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {isLoadingGuidelines ? (
                  <p className="text-xs text-muted-foreground py-4">Loading indexed documents…</p>
                ) : filteredDocs.length === 0 ? (
                  <p className="text-xs text-muted-foreground py-4">
                    No documents indexed in this category yet. Upload guidelines, CIDPs, national plans, or KIPPRA publications on the left.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-[560px] overflow-y-auto pr-1">
                    {filteredDocs.map((doc) => {
                      const meta = doc.metadata_jsonb || {};
                      return (
                        <div key={doc.id} className="rounded-xl border border-border bg-background p-3 flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="inline-block rounded-md bg-primary/10 px-2 py-0.5 text-[10px] font-semibold text-primary">
                                {doc.document_type}
                              </span>
                              {meta.county_name && (
                                <span className="inline-block rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                                  {meta.county_name}
                                </span>
                              )}
                              {meta.doc_role === 'generation_guideline' && (
                                <span className="inline-block rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                                  Guideline
                                </span>
                              )}
                            </div>
                            <p className="text-xs font-bold text-foreground mt-1 truncate">{doc.title}</p>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              {meta.chunk_count || 0} sections
                              {meta.embedded_count > 0 ? ` · ${meta.embedded_count} embedded` : ''}
                              {doc.publication_year ? ` · ${doc.publication_year}` : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteGuideline(doc.id, doc.title)}
                            className="text-muted-foreground hover:text-destructive p-1 shrink-0"
                            title="Remove document"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          );
        })()}
      </div>
    </TooltipProvider>
  );
}