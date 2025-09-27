import { useState, useEffect, ChangeEvent } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { showSuccess, showError, showLoading, dismissToast } from '@/utils/toast';
import { Trash2, Upload } from 'lucide-react';
import { useSession } from '@/contexts/SessionContext';

interface FileObject {
  id: string;
  name: string;
}

const DocumentManager = () => {
  const { user } = useSession();
  const [files, setFiles] = useState<FileObject[]>([]);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const fetchFiles = async () => {
    if (!user) return;
    const { data, error } = await supabase.storage.from('documents').list(user.id, {
      limit: 100,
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
    const toastId = showLoading('Uploading file...');
    const filePath = `${user.id}/${selectedFile.name}`;

    const { error } = await supabase.storage
      .from('documents')
      .upload(filePath, selectedFile, {
        cacheControl: '3600',
        upsert: true,
      });

    dismissToast(toastId);
    setIsUploading(false);

    if (error) {
      showError(`Upload failed: ${error.message}`);
      console.error('Error uploading file:', error);
    } else {
      showSuccess('File uploaded successfully!');
      setSelectedFile(null);
      fetchFiles();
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

  return (
    <Card>
      <CardHeader>
        <CardTitle>Document Manager</CardTitle>
        <CardDescription>Upload and manage your documents here.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col sm:flex-row gap-4 mb-6">
          <Input type="file" onChange={handleFileChange} className="max-w-xs" />
          <Button onClick={handleUpload} disabled={!selectedFile || isUploading}>
            <Upload className="mr-2 h-4 w-4" />
            {isUploading ? 'Uploading...' : 'Upload File'}
          </Button>
        </div>

        <h3 className="text-lg font-semibold mb-4">Uploaded Files</h3>
        <div className="border rounded-md">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>File Name</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {files.length > 0 ? (
                files.map((file) => (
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
                    <TableCell className="text-right">
                      <Button variant="ghost" size="icon" onClick={() => handleDelete(file.name)}>
                        <Trash2 className="h-4 w-4 text-red-500" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={2} className="text-center text-gray-500">
                    No documents uploaded yet.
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