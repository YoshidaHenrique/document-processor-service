/// <reference types="https://esm.sh/v135/@supabase/functions-js@2.4.1/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const OPENAI_API_URL = 'https://api.openai.com/v1';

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

    const { query, documentName } = await req.json();

    if (!query || !documentName) {
        return new Response(JSON.stringify({ error: 'Missing query or documentName in request body' }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
    }

    const supabaseClient = createClient(
      supabaseUrl,
      supabaseAnonKey,
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );
    
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 1. Gera o embedding para a pergunta do usuário usando fetch
    const embeddingResponse = await fetch(`${OPENAI_API_URL}/embeddings`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${openAIApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: "text-embedding-ada-002",
        input: query,
      }),
    });

    if (!embeddingResponse.ok) {
      const errorBody = await embeddingResponse.json();
      throw new Error(`OpenAI Embeddings API error: ${errorBody.error.message}`);
    }
    const embeddingData = await embeddingResponse.json();
    const queryEmbedding = embeddingData.data[0].embedding;

    // 2. Busca os trechos de documento relevantes
    const { data: chunks, error: matchError } = await supabaseClient.rpc('match_document_chunks', {
      query_embedding: queryEmbedding,
      match_threshold: 0.5, // Lowered threshold for a broader search
      match_count: 7,       // Increased count for more context
      p_document_name: documentName
    });

    if (matchError) throw matchError;

    // 3. Constrói o prompt para o modelo de linguagem
    const contextText = chunks.map((chunk: any) => chunk.content).join("\n---\n");
    const prompt = `
      You are a helpful AI assistant. Based on the following document context, please answer the user's question.
      If the context does not contain the answer, state that you cannot find the answer in the provided document.

      Context:
      ---
      ${contextText}
      ---

      Question: ${query}

      Answer:
    `;

    // 4. Gera a resposta usando o Chat da OpenAI com fetch
    const chatResponse = await fetch(`${OPENAI_API_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${openAIApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
      }),
    });

    if (!chatResponse.ok) {
      const errorBody = await chatResponse.json();
      throw new Error(`OpenAI Chat API error: ${errorBody.error.message}`);
    }
    const chatData = await chatResponse.json();
    const answer = chatData.choices[0].message.content;

    return new Response(JSON.stringify({ answer }), {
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