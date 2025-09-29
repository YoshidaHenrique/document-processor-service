import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.58.0';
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

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // 1. CONFIGURAÇÃO E AUTENTICAÇÃO
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const openAIApiKey = Deno.env.get('OPENAI_API_KEY');

    if (!supabaseUrl || !supabaseAnonKey || !openAIApiKey) {
      throw new Error('Erro de configuração do servidor: Faltam variáveis de ambiente essenciais.');
    }

    const openai = new OpenAI({ apiKey: openAIApiKey });
    const { filePath, documentName, fileContent: providedContent } = await req.json();

    if (!filePath || !documentName) {
      throw new Error('Erro do cliente: Faltando filePath ou documentName na requisição.');
    }

    const supabaseClient = createClient(
      supabaseUrl,
      supabaseAnonKey,
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      throw new Error('Erro de autenticação: Não foi possível verificar o usuário.');
    }

    // 2. EXTRAÇÃO DE CONTEÚDO DO ARQUIVO
    let fileContent = '';
    if (typeof providedContent === 'string' && providedContent.trim() !== '') {
      fileContent = providedContent; // Usa conteúdo extraído no navegador (para PDFs)
    } else {
      try {
        const { data: fileData, error: downloadError } = await supabaseClient.storage
          .from('documents')
          .download(filePath);

        if (downloadError || !fileData) {
          throw downloadError || new Error('Falha ao baixar o arquivo do armazenamento.');
        }

        const arrayBuffer = await fileData.arrayBuffer();
        const documentExtension = documentName.split('.').pop()?.toLowerCase();

        if (documentExtension === 'txt') {
          fileContent = new TextDecoder().decode(arrayBuffer);
        } else if (documentExtension === 'docx') {
          const { value } = await mammoth.extractRawText({ arrayBuffer });
          fileContent = value;
        } else {
          throw new Error(`Arquivos .${documentExtension} devem ser processados no navegador.`);
        }
      } catch (e) {
        throw new Error(`Erro no processamento do arquivo: ${(e as Error).message}`);
      }
    }

    if (!fileContent || fileContent.trim() === '') {
      throw new Error('Falha na extração de conteúdo: O documento parece estar vazio.');
    }

    // 3. PROCESSAMENTO PELA IA (EMBEDDING)
    const chunks = splitText(fileContent, 500, 50);
    let chunksToInsert;
    try {
        const embeddingResponse = await openai.embeddings.create({
            model: "text-embedding-ada-002",
            input: chunks,
        });

        chunksToInsert = embeddingResponse.data.map((embedding: any, i: number) => ({
            user_id: user.id,
            document_name: documentName,
            content: chunks[i],
            embedding: embedding.embedding,
        }));
    } catch (e) {
        throw new Error(`Erro no processamento da IA: ${(e as Error).message}`);
    }

    // 4. INSERÇÃO NO BANCO DE DADOS
    try {
        const { error: insertError } = await supabaseClient
            .from('document_chunks')
            .insert(chunksToInsert);

        if (insertError) {
            throw insertError;
        }
    } catch (e) {
        throw new Error(`Erro no banco de dados: ${(e as Error).message}`);
    }

    return new Response(JSON.stringify({ message: 'Documento processado com sucesso' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });

  } catch (error) {
    console.error('Erro geral na função process-document:', error);
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});