import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { OpenAI } from "https://esm.sh/openai@4.29.1";
import * as pdfjs from "https://esm.sh/pdfjs-dist@4.4.168";
import mammoth from "https://esm.sh/mammoth@1.8.0";

// Função simples para dividir o texto.
function splitText(text: string, chunkSize: number, chunkOverlap: number): string[] {
  if (chunkOverlap >= chunkSize) {
    throw new Error("chunkOverlap must be smaller than chunkSize");
  }
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const end = i + chunkSize;
    chunks.push(text.slice(i, end));
    i += chunkSize - chunkOverlap;
  }
  return chunks;
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const openAIApiKey = Deno.env.get('OPENAI_API_KEY');

    if (!supabaseUrl || !supabaseAnonKey || !openAIApiKey) {
      throw new Error('Missing required environment variables.');
    }
    
    const openai = new OpenAI({ apiKey: openAIApiKey });
    const { filePath, documentName } = await req.json();

    const supabaseClient = createClient(
      supabaseUrl,
      supabaseAnonKey,
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const { data: fileData, error: downloadError } = await supabaseClient.storage
      .from('documents')
      .download(filePath);

    if (downloadError) throw downloadError;

    const arrayBuffer = await fileData.arrayBuffer();
    const documentExtension = documentName.split('.').pop()?.toLowerCase();
    let fileContent = '';

    if (documentExtension === 'txt') {
      fileContent = new TextDecoder().decode(arrayBuffer);
    } else if (documentExtension === 'pdf') {
      const uint8array = new Uint8Array(arrayBuffer);
      const pdfDoc = await pdfjs.getDocument({ data: uint8array }).promise;
      let text = '';
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const page = await pdfDoc.getPage(i);
        const textContent = await page.getTextContent();
        const pageText = textContent.items.map(item => ('str' in item ? item.str : '')).join(' ');
        text += pageText + '\n';
      }
      fileContent = text;
    } else if (documentExtension === 'docx') {
      const { value } = await mammoth.extractRawText({ arrayBuffer });
      fileContent = value;
    } else {
      throw new Error(`Unsupported file type: .${documentExtension}.`);
    }

    if (!fileContent || fileContent.trim() === '') {
        throw new Error('Could not extract text from the document.');
    }

    const chunks = splitText(fileContent, 500, 50);

    const embeddingResponse = await openai.embeddings.create({
      model: "text-embedding-ada-002",
      input: chunks,
    });

    const chunksToInsert = embeddingResponse.data.map((embedding, i) => ({
      user_id: user.id,
      document_name: documentName,
      content: chunks[i],
      embedding: embedding.embedding,
    }));

    const { error: insertError } = await supabaseClient
      .from('document_chunks')
      .insert(chunksToInsert);

    if (insertError) throw insertError;

    return new Response(JSON.stringify({ message: 'Document processed successfully' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });

  } catch (error) {
    console.error('Error processing document:', error);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});