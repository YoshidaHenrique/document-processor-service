/// <reference types="https://esm.sh/v135/@supabase/functions-js@2.4.1/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  console.log("process-document function invoked."); // Log to confirm invocation

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Obter a URL do nosso serviço Python a partir das variáveis de ambiente do Supabase
    const vercelProcessorUrl = Deno.env.get('VERCEL_PROCESSOR_URL');
    if (!vercelProcessorUrl) {
      throw new Error('VERCEL_PROCESSOR_URL environment variable not set.');
    }

    // Obter o corpo da requisição original (enviada pelo frontend)
    const { filePath, documentName } = await req.json();
    if (!filePath || !documentName) {
      throw new Error('Missing filePath or documentName in the request body.');
    }

    // Obter o token de autorização do cliente para repassá-lo
    const authorization = req.headers.get('Authorization');
    if (!authorization) {
      throw new Error('Authorization header is missing.');
    }

    // Chamar o serviço Python na Vercel para fazer o trabalho pesado
    const response = await fetch(`${vercelProcessorUrl}/api/process-document`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': authorization, // Repassa o token do usuário
      },
      body: JSON.stringify({ filePath, documentName }),
    });

    if (!response.ok) {
      const errorBody = await response.json();
      throw new Error(`Error from processing service: ${errorBody.detail || response.statusText}`);
    }

    // Retorna uma resposta de sucesso imediata para o frontend
    return new Response(JSON.stringify({ message: 'Document processing initiated successfully.' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 202, // 202 Accepted: A requisição foi aceita para processamento.
    });

  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});