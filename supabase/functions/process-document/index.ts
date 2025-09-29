import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { OpenAI } from "https://esm.sh/openai@4.29.1";
import mammoth from "https://esm.sh/mammoth@1.8.0";

// Função simples para dividir o texto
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

serve(async (req) => {
  // Determine origin dynamically so we can safely support credentials.
  const origin = req.headers.get('origin') ?? '*';

  const corsHeadersBase: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Credentials': 'true',
    'Vary': 'Origin',
  };

  // Responder corretamente ao preflight com 204 e cabeçalhos esperados
  if (req.method === 'OPTIONS') {
    console.log('[process-document] OPTIONS received from origin:', origin);
    return new Response(null, { status: 204, headers: corsHeadersBase });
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

    // --- Logs diagnósticos antes de parsear o body ---
    try {
      const contentType = req.headers.get('content-type') ?? '<none>';
      const contentLength = req.headers.get('content-length') ?? '<none>';
      const authHeaderPresent = req.headers.has('authorization');
      console.log(`[process-document] Incoming origin: ${origin}`);
      console.log(`[process-document] Incoming headers: content-type=${contentType}, content-length=${contentLength}, authorization-present=${authHeaderPresent}`);

      const rawBody = await req.text().catch((e) => {
        console.error('[process-document] Failed to read raw body text:', e);
        throw new Error('Failed to read request body');
      });

      console.log(`[process-document] Raw body length: ${rawBody?.length ?? 0}`);
      console.log(`[process-document] Raw body preview (first 1000 chars): ${rawBody ? rawBody.slice(0, 1000) : '<empty>'}`);

      if (!rawBody || rawBody.trim().length === 0) {
        console.error('[process-document] Empty request body received');
        throw new Error('Invalid JSON body: empty body');
      }

      let payload: any = null;
      try {
        payload = JSON.parse(rawBody);
      } catch (jsonErr: unknown) {
        console.error('[process-document] JSON parse error:', jsonErr);
        throw new Error('Invalid JSON body: JSON.parse failed');
      }

      const { filePath, documentName, fileContent: providedContent } = payload ?? {};
      if (!filePath || !documentName) {
        return new Response(JSON.stringify({ error: 'Missing filePath or documentName' }), {
          status: 400,
          headers: { ...corsHeadersBase, 'Content-Type': 'application/json' },
        });
      }

      const supabaseClient = createClient(
        supabaseUrl,
        supabaseAnonKey,
        { global: { headers: { Authorization: req.headers.get('authorization') ?? '' } } }
      );

      // valida usuário
      const { data: { user } } = await supabaseClient.auth.getUser();
      if (!user) {
        console.warn('[process-document] Unauthorized request (no user)');
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { ...corsHeadersBase, 'Content-Type': 'application/json' } });
      }

      let fileContent = '';

      if (typeof providedContent === 'string' && providedContent.trim() !== '') {
        // Se o cliente já extraiu o texto (ex: PDF processado no browser), usa direto
        console.log('[process-document] Using fileContent provided by client (skipping server-side extraction).');
        fileContent = providedContent;
      } else {
        // Caso contrário, tenta baixar o arquivo e extrair (txt/docx supported server-side)
        console.log(`[process-document] Downloading file from storage: ${filePath}`);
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

        if (documentExtension === 'txt') {
          fileContent = new TextDecoder().decode(arrayBuffer);
        } else if (documentExtension === 'docx') {
          try {
            const { value } = await mammoth.extractRawText({ arrayBuffer });
            fileContent = value;
          } catch (mErr: unknown) {
            console.error('[process-document] DOCX extraction error:', mErr);
            const msg = (mErr instanceof Error) ? mErr.message : String(mErr);
            throw new Error(`DOCX extraction failed: ${msg}`);
          }
        } else {
          // Se chegamos aqui e não temos providedContent nem suporte server-side, falha explicitamente.
          throw new Error(`Unsupported file type for server-side extraction: .${documentExtension}. Please provide fileContent from client for PDFs.`);
        }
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

      const chunksToInsert = embeddingResponse.data.map((embedding: any, i: number) => ({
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
        headers: { ...corsHeadersBase, 'Content-Type': 'application/json' },
        status: 200,
      });
    } catch (innerErr: unknown) {
      const msg = (innerErr instanceof Error) ? innerErr.message : String(innerErr);
      console.error('Error processing document:', innerErr);
      return new Response(JSON.stringify({ error: msg }), {
        headers: { ...corsHeadersBase, 'Content-Type': 'application/json' },
        status: 500,
      });
    }
  } catch (error: unknown) {
    const msg = (error instanceof Error) ? error.message : String(error);
    console.error('Critical error in handler:', error);
    return new Response(JSON.stringify({ error: msg }), {
      headers: { ...corsHeadersBase, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});