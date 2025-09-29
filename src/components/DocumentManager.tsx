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

const formatFileSize = (bytes: number, decimals = 2) => {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
};

interface DocumentManagerProps {
  onDocumentSelect: (documentName: string | null) => void;
}

const DocumentManager = ({ onDocumentSelect }: DocumentManagerProps) => {
  const { user } = useSession();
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
      showSuccess('File uploaded! Starting processing...');
      fetchFiles();

      const processToastId = showLoading('Sending to processing queue...');
      const { error: functionError } = await supabase.functions.invoke('process-document', {
        body: { filePath, documentName: selectedFile.name },
      });
      
      dismissToast(processToastId);
      setIsUploading(false);

      if (functionError) {
        // Improved error logging
        const errorMessage = functionError.message || 'Failed to start processing.';
        const detailedError = (functionError as any).context?.error?.message;
        showError(`${errorMessage} ${detailedError ? `Details: ${detailedError}` : ''}`);
        console.error('Error invoking function:', functionError);
      } else {
        showSuccess('Processing started! The document will be available for chat shortly.');
      }
      
      setSelectedFile(null);
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      if(fileInput) fileInput.value = "";
    }
  };

  const handleDelete = async (fileName: string) => {
    if (!user) return;
    
    const toastId = showLoading('Deleting document and its data...');
    
    const { error } = await supabase.functions.invoke('delete-document', {
      body: { documentName: fileName },
    });
    
    dismissToast(toastId);

    if (error) {
      showError(`Failed to delete document: ${error.message}`);
      console.error('Error deleting document:', error);
    } else {
      showSuccess('Document deleted successfully.');
      setFiles(files.filter(file => file.name !== fileName));
      onDocumentSelect(null); // Deselect the document in the chat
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