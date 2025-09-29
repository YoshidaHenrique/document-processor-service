import { useState, useEffect, ChangeEvent, useMemo } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { showSuccess, showError, showLoading, dismissToast } from '@/utils/toast';
import { Trash2, Upload, Search, MessageSquare } from 'lucide-react';
import { useSession } from '@/contexts/SessionContext';
import type { FileObject } from '@supabase/storage-js';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf';

// IMPORTANT: configure workerSrc so pdfjs can create a worker in the browser.
// Use a stable CDN path for the worker. Adjust version if you upgrade pdfjs-dist.
try {
  // @ts-ignore
  (pdfjsLib as any).GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';
} catch (e) {
  console.warn('[DocumentManager] Could not set pdfjs workerSrc:', e);
}

const formatFileSize = (bytes: number, decimals = 2) => {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
};

interface DocumentManagerProps {
  onDocumentSelect: (documentName: string) => void;
}

const extractPdfText = async (file: File): Promise<string> => {
  try {
    const arrayBuffer = await file.arrayBuffer();
    const uint8 = new Uint8Array(arrayBuffer);
    const loadingTask = pdfjsLib.getDocument({ data: uint8 });
    const pdf = await loadingTask.promise;
    let extracted = "";
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const pageText = textContent.items.map((it: any) => (it.str ? it.str : "")).join(" ");
      extracted += pageText + "\n";
    }
    return extracted;
  } catch (err: any) {
    console.error('[DocumentManager] PDF extraction failed in client:', err);
    throw new Error('Falha ao extrair texto do PDF no navegador.');
  }
};

const DocumentManager = ({ onDocumentSelect }: DocumentManagerProps) => {
  const { user, session } = useSession();
  const [files, setFiles] = useState<FileObject[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');

  const fetchFiles = async () => {
    if (!user) return;
    const { data, error } = await supabase.storage.from('documents').list(user.id, {
      limit: 100,
      sortBy: { column: 'created_at', order: 'desc' },
    });
    if (error) {
      showError('Failed to fetch documents.');
      console.error('Error fetching files:', error);
    } else {
      setFiles(data || []);
    }
  };

  useEffect(() => {
    if (user) {
      fetchFiles();
    }
  }, [user]);

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      setSelectedFile(event.target.files[0]);
    }
  };

  const handleUpload = async () => {
    if (!selectedFile) {
      showError('Please select a file first.');
      return;
    }
    if (!user) {
      showError('You must be logged in to upload files.');
      return;
    }

    setIsUploading(true);
    const uploadToastId = showLoading('Uploading file...');
    const filePath = `${user.id}/${selectedFile.name}`;

    const { error: uploadError } = await supabase.storage
      .from('documents')
      .upload(filePath, selectedFile, {
        cacheControl: '3600',
        upsert: true,
      });

    dismissToast(uploadToastId);
    
    if (uploadError) {
      setIsUploading(false);
      showError(`Upload failed: ${uploadError.message}`);
      console.error('Error uploading file:', uploadError);
    } else {
      showSuccess('File uploaded successfully! Now processing...');
      fetchFiles();

      // If PDF, try to extract text client-side and send it to the edge function to avoid server-side PDF parsing issues.
      let pdfExtractedText: string | undefined;
      const ext = selectedFile.name.split('.').pop()?.toLowerCase();
      if (ext === 'pdf') {
        const extractToast = showLoading('Extracting text from PDF in browser...');
        try {
          pdfExtractedText = await extractPdfText(selectedFile);
          dismissToast(extractToast);
          showSuccess('PDF text extracted in browser.');
        } catch (err: any) {
          dismissToast(extractToast);
          // If extraction fails client-side, continue and let server attempt (server will try as before).
          showError('Falha ao extrair texto do PDF no navegador. Tentando processar no servidor.');
          console.error('Client-side PDF extraction error:', err);
        }
      }

      // Invoke the edge function to process the document.
      const processToastId = showLoading('Processing document for AI...');
      try {
        // Pass optional fileContent when available (for PDFs extracted in browser)
        const bodyPayload: any = { filePath, documentName: selectedFile.name };
        if (pdfExtractedText) bodyPayload.fileContent = pdfExtractedText;

        // --- NOVOS LOGS DE DEPURAÇÃO (cliente) ---
        try {
          const bodyStr = JSON.stringify(bodyPayload);
          console.log('[DocumentManager] About to invoke process-document. payload length:', bodyStr.length);
          console.log('[DocumentManager] payload preview (first 1000 chars):', bodyStr.slice(0, 1000));
          // Log token presence/length for debugging (do NOT share full token)
          const token = session?.access_token ?? '';
          console.log('[DocumentManager] session token present?', !!token, 'token length:', token ? token.length : 0);
        } catch (logErr) {
          console.warn('[DocumentManager] Failed to stringify payload for log:', logErr);
        }

        const { error: functionError } = await supabase.functions.invoke('process-document', {
          body: JSON.stringify(bodyPayload),
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token ?? ''}`,
          },
        });

        dismissToast(processToastId);
        setIsUploading(false);

        if (functionError) {
          showError(`Processing failed: ${functionError.message}`);
          console.error('Error invoking function:', functionError);
        } else {
          showSuccess('Document is ready for chat!');
        }
      } catch (err: any) {
        dismissToast(processToastId);
        setIsUploading(false);
        showError(err?.message || 'Processing failed: Failed to send a request to the Edge Function');
        console.error('Unexpected error invoking process-document:', err);
      }

      setSelectedFile(null);
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      if(fileInput) fileInput.value = "";
    }
  };

  const handleDelete = async (fileName: string) => {
    if (!user) return;
    
    const toastId = showLoading('Deleting file...');
    const filePath = `${user.id}/${fileName}`;
    const { error } = await supabase.storage.from('documents').remove([filePath]);
    
    dismissToast(toastId);

    if (error) {
      showError(`Failed to delete file: ${error.message}`);
      console.error('Error deleting file:', error);
    } else {
      showSuccess('File deleted successfully.');
      setFiles(files.filter(file => file.name !== fileName));
    }
  };

  const getFileUrl = (fileName: string) => {
    if (!user) return '#';
    const filePath = `${user.id}/${fileName}`;
    const { data } = supabase.storage.from('documents').getPublicUrl(filePath);
    return data.publicUrl;
  };

  const filteredFiles = useMemo(() => {
    return files.filter(file => 
      file.name.toLowerCase().includes(searchTerm.toLowerCase())
    );
  }, [files, searchTerm]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Document Manager</CardTitle>
        <CardDescription>Upload, search, and manage your documents here.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col sm:flex-row gap-4 mb-6">
          <Input type="file" onChange={handleFileChange} className="max-w-xs" accept=".txt,.pdf,.docx" />
          <Button onClick={handleUpload} disabled={!selectedFile || isUploading}>
            <Upload className="mr-2 h-4 w-4" />
            {isUploading ? 'Processing...' : 'Upload & Process'}
          </Button>
        </div>

        <div className="mb-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400" />
            <Input 
              placeholder="Search files..."
              className="pl-10 w-full sm:w-1/2 lg:w-1/3"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
        </div>

        <div className="border rounded-md">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>File Name</TableHead>
                <TableHead>Date Added</TableHead>
                <TableHead>Size</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filteredFiles.length > 0 ? (
                filteredFiles.map((file) => (
                  <TableRow key={file.id}>
                    <TableCell className="font-medium">
                      <a 
                        href={getFileUrl(file.name)} 
                        target="_blank" 
                        rel="noopener noreferrer"
                        className="text-blue-600 hover:underline"
                      >
                        {file.name}
                      </a>
                    </TableCell>
                    <TableCell>
                      {new Date(file.created_at).toLocaleDateString('pt-BR')}
                    </TableCell>
                    <TableCell>
                      {file.metadata ? formatFileSize(file.metadata.size) : 'N/A'}
                    </TableCell>
                    <TableCell className="text-right">
                       <Button variant="ghost" size="icon" onClick={() => onDocumentSelect(file.name)} title="Chat with this document">
                        <MessageSquare className="h-4 w-4 text-blue-500" />
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => handleDelete(file.name)} title="Delete this document">
                        <Trash2 className="h-4 w-4 text-red-500" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-gray-500 h-24">
                    {files.length > 0 ? 'No files match your search.' : 'No documents uploaded yet.'}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
};

export default DocumentManager;