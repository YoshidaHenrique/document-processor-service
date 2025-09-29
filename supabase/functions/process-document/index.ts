import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { OpenAI } from "https://esm.sh/openai@4.29.1";
import mammoth from "https://esm.sh/mammoth@1.8.0";
import { PDFParser } from "https://deno.land/x/pdfparser@1.0.2/mod.ts";

// Função simples para dividir o texto em chunks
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
    console.log("[process-document] Request received");
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const openAIApiKey = Deno.env.get('OPENAI_API_KEY');

    if (!supabaseUrl || !supabaseAnonKey || !openAIApiKey) {
      throw new Error('Missing required environment variables.');
    }

    const openai = new OpenAI({ apiKey: openAIApiKey });
    const payload = await req.json().catch((e) => {
      console.error('[process-document] Failed to parse JSON body:', e);
      throw new Error('Invalid JSON body');
    });

    const { filePath, documentName } = payload ?? {};
    if (!filePath || !documentName) {
      return new Response(JSON.stringify({ error: 'Missing filePath or documentName' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const supabaseClient = createClient(
      supabaseUrl,
      supabaseAnonKey,
      { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } }
    );

    // valida usuário
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      console.warn('[process-document] Unauthorized request (no user)');
      return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    console.log(`[process-document] Downloading file: ${filePath} for user ${user.id}`);
    const { data: fileData, error: downloadError } = await supabaseClient.storage
      .from('documents')
      .download(filePath);

    if (downloadError || !fileData) {
      console.error("[process-document] download error:", downloadError);
      throw downloadError ?? new Error('Failed to download file from storage');
    }

    const arrayBuffer = await fileData.arrayBuffer();
    const documentExtension = documentName.split('.').pop()?.toLowerCase();
    console.log(`[process-document] Detected extension: .${documentExtension} (size: ${arrayBuffer.byteLength} bytes)`);
    let fileContent = '';

    if (documentExtension === 'txt') {
      fileContent = new TextDecoder().decode(arrayBuffer);
    } else if (documentExtension === 'docx') {
      // mammoth normalmente funciona no runtime ESM; usamos extractRawText com arrayBuffer
      try {
        const { value } = await mammoth.extractRawText({ arrayBuffer });
        fileContent = value;
      } catch (mErr) {
        console.error('[process-document] DOCX extraction error:', mErr);
        throw new Error(`DOCX extraction failed: ${mErr?.message ?? String(mErr)}`);
      }
    } else if (documentExtension === 'pdf') {
      // Usar PDFParser Deno-native, escrevendo para um arquivo temporário
      const tempFile = await Deno.makeTempFile({ suffix: ".pdf" });
      try {
        await Deno.writeFile(tempFile, new Uint8Array(arrayBuffer));
        console.log(`[process-document] Temp PDF written to ${tempFile}`);
        const pdfParser = new PDFParser(tempFile);
        await pdfParser.load();
        const text = await pdfParser.getText();
        fileContent = text;
        console.log(`[process-document] PDF text length: ${fileContent.length}`);
      } catch (pdfErr) {
        console.error("[process-document] PDF extraction error:", pdfErr);
        throw new Error(`PDF extraction failed: ${pdfErr?.message ?? String(pdfErr)}`);
      } finally {
        try {
          await Deno.remove(tempFile);
          console.log(`[process-document] Temp file ${tempFile} removed`);
        } catch (rmErr) {
          console.warn('[process-document] Failed to remove temp file:', rmErr);
        }
      }
    } else {
      throw new Error(`Unsupported file type: .${documentExtension}.`);
    }

    if (!fileContent || fileContent.trim() === '') {
      console.error("[process-document] Empty extracted content");
      throw new Error('Could not extract text from the document.');
    }

    console.log("[process-document] Text extracted, creating chunks...");
    const chunks = splitText(fileContent, 500, 50);
    console.log(`[process-document] Created ${chunks.length} chunks`);

    console.log(`[process-document] Sending chunks to OpenAI embeddings API...`);
    const embeddingResponse = await openai.embeddings.create({
      model: "text-embedding-ada-002",
      input: chunks,
    });

    if (!embeddingResponse?.data || embeddingResponse.data.length === 0) {
      console.error('[process-document] No embeddings returned from OpenAI:', embeddingResponse);
      throw new Error('No embeddings returned from OpenAI.');
    }

    const chunksToInsert = embeddingResponse.data.map((embedding, i) => ({
      user_id: user.id,
      document_name: documentName,
      content: chunks[i],
      embedding: embedding.embedding,
    }));

    console.log(`[process-document] Inserting ${chunksToInsert.length} chunks into document_chunks table...`);
    const { error: insertError } = await supabaseClient
      .from('document_chunks')
      .insert(chunksToInsert);

    if (insertError) {
      console.error("[process-document] insert error:", insertError);
      throw insertError;
    }

    console.log("[process-document] Document processed successfully");
    return new Response(JSON.stringify({ message: 'Document processed successfully' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });

  } catch (error) {
    console.error('Error processing document:', error);
    return new Response(JSON.stringify({ error: error.message ?? String(error) }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});