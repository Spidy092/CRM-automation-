import { useState, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useImportLeads } from '@/api/leads';
import { usePipelines } from '@/api/pipelines';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useToast } from '@/components/ui/Toast';
import { getApiErrorMessage } from '@/lib/apiError';
import type { ImportSummary } from '@/types';
import { PageHeader } from '@/components/ui/PageHeader';
import { Upload, FileText, Loader2 } from 'lucide-react';

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10MB
const ERRORS_PER_PAGE = 50;

export function ImportLeadsPage() {
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState('manual');
  const [stageId, setStageId] = useState('');
  const [duplicateMode, setDuplicateMode] = useState<'update' | 'skip'>('skip');
  const [isPreview, setIsPreview] = useState(false);
  const [triggerStageAutomation, setTriggerStageAutomation] = useState(true);
  const { data: pipelines, isLoading: pipelinesLoading, isError: pipelinesError, refetch: retryPipelines } = usePipelines();
  const hasImportStages = pipelines?.some((pipeline) =>
    pipeline.stages?.some((stage) => !stage.is_terminal_won && !stage.is_terminal_lost),
  );
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [errorPage, setErrorPage] = useState(1);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const importLeads = useImportLeads();
  const { showToast } = useToast();

  const validateAndSetFile = (selectedFile: File) => {
    if (importLeads.isPending) return;
    if (selectedFile.size > MAX_FILE_SIZE_BYTES) {
      showToast('File size exceeds maximum allowed limit of 10MB.', 'error');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setFile(selectedFile);
    setSummary(null);
    setIsPreview(false);
    setErrorPage(1);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    if (selectedFile) {
      validateAndSetFile(selectedFile);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile) {
      validateAndSetFile(droppedFile);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;

    if (file.size > MAX_FILE_SIZE_BYTES) {
      showToast('File size exceeds maximum allowed limit of 10MB.', 'error');
      return;
    }

    try {
      const preview = !isPreview;
      const result = await importLeads.mutateAsync({ file, source, stageId, duplicateMode, preview, triggerStageAutomation: Boolean(stageId) && triggerStageAutomation });
      setIsPreview(preview);
      setSummary(result);
      setErrorPage(1);
      if (preview) return;
      const created = result.created + result.updated;
      showToast(
        result.failed > 0
          ? `Imported ${created} leads, ${result.failed} failed. See details below.`
          : `Imported ${created} leads successfully.`,
        result.failed > 0 && created === 0 ? 'error' : 'success',
      );
    } catch (error) {
      showToast(getApiErrorMessage(error, 'Import failed. Please check the file and try again.'), 'error');
    }
  };

  const totalErrorPages = summary ? Math.ceil(summary.errors.length / ERRORS_PER_PAGE) : 0;
  const paginatedErrors = summary
    ? summary.errors.slice((errorPage - 1) * ERRORS_PER_PAGE, errorPage * ERRORS_PER_PAGE)
    : [];

  return (
    <div className="space-y-6">
      <PageHeader title="Import Leads" eyebrow="Leads" />

      <Card>
        <CardHeader>
          <CardTitle>Upload File</CardTitle>
          <CardDescription>
            Import leads from CSV or Excel files (max 10MB). The file should contain columns for business_name,
            contact_name, email, phone, industry, location, and source_platform. Leave missing emails or phones blank. Use additional_emails and additional_phones for comma-separated values. Other columns can map to custom fields.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="source">Default Source Platform</Label>
              <select
                id="source"
                value={source}
                onChange={(e) => { setSource(e.target.value); setIsPreview(false); setSummary(null); }}
                disabled={importLeads.isPending}
                className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <option value="manual">Manual Upload</option>
                <option value="google_business">Google Business</option>
                <option value="facebook">Facebook</option>
                <option value="youtube">YouTube</option>
                <option value="google_ads">Google Ads</option>
                <option value="website">Website Form</option>
              </select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="import-stage">Stage for new leads</Label>
                <select id="import-stage" value={stageId} disabled={importLeads.isPending || pipelinesLoading || pipelinesError}
                  onChange={(event) => { setStageId(event.target.value); setIsPreview(false); setSummary(null); }}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="">Leave unassigned</option>
                  {pipelines?.map((pipeline) => (
                    <optgroup label={pipeline.name} key={pipeline.id}>
                      {pipeline.stages?.filter((stage) => !stage.is_terminal_won && !stage.is_terminal_lost)
                        .map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
                    </optgroup>
                  ))}
                </select>
                {pipelinesLoading && <p role="status" className="text-sm">Loading pipeline stages…</p>}
                {pipelinesError && (
                  <div role="alert" className="text-sm">
                    Could not load pipeline stages. <Button type="button" size="sm" variant="outline" onClick={() => void retryPipelines()}>Retry</Button>
                  </div>
                )}
                {!pipelinesLoading && !pipelinesError && !hasImportStages && (
                  <p className="text-sm text-muted-foreground">No in-progress stages available.</p>
                )}
                {stageId && !pipelinesError && (
                  <label className="flex items-start gap-2 text-sm">
                    <input type="checkbox" checked={triggerStageAutomation} disabled={importLeads.isPending}
                      onChange={(event) => { setTriggerStageAutomation(event.target.checked); setIsPreview(false); setSummary(null); }} />
                    Run stage automation for new leads. Matching active campaigns may start outreach.
                  </label>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="import-duplicates">Duplicates</Label>
                <select id="import-duplicates" value={duplicateMode} disabled={importLeads.isPending}
                  onChange={(event) => { setDuplicateMode(event.target.value === 'update' ? 'update' : 'skip'); setIsPreview(false); setSummary(null); }}
                  className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
                  <option value="skip">Skip matching leads</option>
                  <option value="update">Update matching leads</option>
                </select>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="file">File</Label>
              <div
                className={`flex flex-col items-center justify-center rounded-lg border-2 border-dashed p-12 cursor-pointer transition-colors ${
                  isDragging ? 'border-blue-500 bg-blue-50/50' : 'hover:border-slate-400 border-slate-200'
                }`}
                onClick={() => fileInputRef.current?.click()}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <Upload className="mb-4 h-8 w-8 text-slate-400" />
                <p className="mb-2 text-sm text-slate-600">
                  Click to upload or drag and drop
                </p>
                <p className="text-xs text-slate-500">CSV, XLSX, or XLS (Max 10MB)</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xlsx,.xls"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </div>
              {file && (
                <div className="flex items-center rounded-md bg-slate-50 p-3">
                  <FileText className="mr-2 h-4 w-4 text-slate-500" />
                  <span className="text-sm text-slate-700">{file.name} ({(file.size / (1024 * 1024)).toFixed(2)} MB)</span>
                </div>
              )}
            </div>

            <div className="flex justify-end space-x-4">
              <Button type="button" variant="outline" onClick={() => navigate('/leads')}>
                Cancel
              </Button>
              <Button type="submit" disabled={!file || importLeads.isPending}>
                {importLeads.isPending ? (
                  <>
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    {isPreview ? 'Importing leads…' : 'Checking file…'}
                  </>
                ) : (
                  isPreview ? 'Confirm import' : 'Preview import'
                )}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {summary && (
        <Card>
          <CardHeader>
            <CardTitle>{isPreview ? 'Import preview' : 'Import summary'}</CardTitle>
            {isPreview && <CardDescription>
              Preview counts are estimates. Matching leads are checked again when you confirm.
              New leads can trigger active campaigns based on source and tags.
              {stageId && triggerStageAutomation && ' New leads assigned to the selected stage will also trigger its automation.'}
            </CardDescription>}
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <div className="rounded-lg bg-slate-50 p-4 text-center">
                <div className="text-2xl font-bold">{summary.total}</div>
                <div className="text-sm text-slate-500">Total Rows</div>
              </div>
              <div className="rounded-lg bg-green-50 p-4 text-center">
                <div className="text-2xl font-bold text-green-600">{summary.created}</div>
                <div className="text-sm text-green-600">Created</div>
              </div>
              <div className="rounded-lg bg-blue-50 p-4 text-center">
                <div className="text-2xl font-bold text-blue-600">{summary.updated}</div>
                <div className="text-sm text-blue-600">Updated</div>
              </div>
              <div className="rounded-lg bg-red-50 p-4 text-center">
                <div className="text-2xl font-bold text-red-600">{summary.failed}</div>
                <div className="text-sm text-red-600">Failed</div>
              </div>
            </div>

            {!!summary.skipped && <p className="mt-3 text-sm">{summary.skipped} matching leads {isPreview ? 'would be skipped' : 'skipped'}.</p>}
            {isPreview && !!summary.cross_source_matches?.length && (
              <section aria-label="Possible duplicates across sources" className="mt-6 space-y-3">
                <h3 className="font-medium">{summary.cross_source_matches.length} rows may already exist under another source</h3>
                <p className="text-sm text-muted-foreground">
                  Review the linked leads before confirming. Shared phone numbers can belong to different people or branches.
                  Import confirmation uses the duplicate setting for leads from the same source.
                </p>
                <div className="max-h-64 overflow-auto rounded-lg border">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b">
                        <th scope="col" className="px-3 py-2">Row</th>
                        <th scope="col" className="px-3 py-2">Existing lead</th>
                        <th scope="col" className="px-3 py-2">Source</th>
                        <th scope="col" className="px-3 py-2">Matches on</th>
                      </tr>
                    </thead>
                    <tbody>
                      {summary.cross_source_matches.map((match) => (
                        <tr key={match.row} className="border-b last:border-0">
                          <td className="px-3 py-2">{match.row}</td>
                          <td className="px-3 py-2">
                            <Link to={`/leads/${match.lead_id}`} target="_blank" rel="noopener noreferrer" className="underline">
                              {match.business_name}
                            </Link>
                            {match.candidate_count > 1 && (
                              <span className="ml-2 text-muted-foreground">+{match.candidate_count - 1} possible matches</span>
                            )}
                          </td>
                          <td className="px-3 py-2">{match.source_platform}</td>
                          <td className="px-3 py-2">{match.channels.join(' and ')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
            {summary.errors.length > 0 && (
              <div className="mt-6">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="font-medium text-slate-900">
                    Errors ({summary.errors.length})
                  </h3>
                  <a className="text-sm underline" download="lead-import-errors.json"
                    href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(summary.errors, null, 2))}`}>
                    Download errors
                  </a>
                  {totalErrorPages > 1 && (
                    <span className="text-xs text-slate-500">
                      Page {errorPage} of {totalErrorPages}
                    </span>
                  )}
                </div>
                <div className="max-h-60 overflow-y-auto rounded-lg border">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b bg-slate-50">
                        <th className="px-4 py-2 text-left text-sm font-medium text-slate-500">Row</th>
                        <th className="px-4 py-2 text-left text-sm font-medium text-slate-500">Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {paginatedErrors.map((error, index) => (
                        <tr key={index} className="border-b">
                          <td className="px-4 py-2 text-sm text-slate-700">{error.row}</td>
                          <td className="px-4 py-2 text-sm text-red-600">{error.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {totalErrorPages > 1 && (
                  <div className="mt-2 flex items-center justify-between">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setErrorPage((prev) => Math.max(prev - 1, 1))}
                      disabled={errorPage === 1}
                    >
                      Previous
                    </Button>
                    <span className="text-xs text-slate-500">
                      Showing {(errorPage - 1) * ERRORS_PER_PAGE + 1}–
                      {Math.min(errorPage * ERRORS_PER_PAGE, summary.errors.length)} of {summary.errors.length}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setErrorPage((prev) => Math.min(prev + 1, totalErrorPages))}
                      disabled={errorPage === totalErrorPages}
                    >
                      Next
                    </Button>
                  </div>
                )}
              </div>
            )}

            <div className="mt-6 flex justify-end">
              <Button onClick={() => navigate('/leads')}>View Leads</Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
