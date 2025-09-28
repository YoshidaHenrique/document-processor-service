/// <reference types="https://deno.land/x/deno/cli/types/dts/index.d.ts" />

import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { OpenAI } from "https://esm.sh/openai@4.29.1";
import { RecursiveCharacterTextSplitter } from "https://esm.sh/langchain/text_splitter";

// Standard CORS headers
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Initialize OpenAI client with the API key from Supabase secrets
const openai = new OpenAI({
  apiKey: Deno.env.get("OPENAI_API_KEY"),
});

serve(async (req) => {
  // Handle CORS preflight request
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { filePath, documentName } = await req.json();

    // Create a Supabase client with the user's authorization
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    // Get the current user
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Download the file from storage
    const { data: fileData, error: downloadError } = await supabaseClient.storage
      .from('documents')
      .download(filePath);

    if (downloadError) throw downloadError;

    const fileContent = await fileData.text();

    // Initialize text splitter
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: 500,
      chunkOverlap: 50,
    });

    // Split the document content into chunks
    const chunks = await splitter.splitText(fileContent);

    // Generate embeddings for each chunk
    const embeddingResponse = await openai.embeddings.create({
      model: "text-embedding-ada-002",
      input: chunks,
    });

    // Prepare data for insertion
    const chunksToInsert = embeddingResponse.data.map((embedding, i) => ({
      user_id: user.id,
      document_name: documentName,
      content: chunks[i],
      embedding: embedding.embedding,
    }));

    // Insert chunks and embeddings into the database
    const { error: insertError } = await supabaseClient
      .from('document_chunks')
      .insert(chunksToInsert);

    if (insertError) throw insertError;

    return new Response(JSON.stringify({ message: 'Document processed successfully' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });

  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});