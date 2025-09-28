import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { OpenAI } from "https://esm.sh/openai@4.29.1";
import { RecursiveCharacterTextSplitter } from "https://esm.sh/langchain/text_splitter";
// import * as pdfjs from "https://esm.sh/pdfjs-dist@4.4.168/build/pdf.mjs"; // Temporariamente desativado para depuração
// import mammoth from "https://esm.sh/mammoth@1.7.2"; // Temporariamente desativado para depuração

// pdfjs-dist requer que um 'worker' seja especificado.
// Apontamos para o worker hospedado no esm.sh.
// pdfjs.GlobalWorkerOptions.workerSrc = `https://esm.sh/pdfjs-dist@4.4.168/build/pdf.worker.mjs`; // Temporariamente desativado

// Headers CORS padrão
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Inicializa o cliente OpenAI com a chave de API dos segredos do Supabase
const openai = new OpenAI({
  apiKey: Deno.env.get("OPENAI_API_KEY"),
});

serve(async (req) => {
  // Lida com a requisição CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { filePath, documentName } = await req.json();

    // Cria um cliente Supabase com a autorização do usuário
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: req.headers.get('Authorization')! } } }
    );

    // Obtém o usuário atual
    const { data: { user } } = await supabaseClient.auth.getUser();
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Baixa o arquivo do storage
    const { data: fileData, error: downloadError } = await supabaseClient.storage
      .from('documents')
      .download(filePath);

    if (downloadError) throw downloadError;

    let fileContent = '';
    const documentExtension = documentName.split('.').pop()?.toLowerCase();

    // Extrai o conteúdo do texto com base na extensão do arquivo
    switch (documentExtension) {
      /* Temporariamente desativado para depuração
      case 'pdf': {
        const arrayBuffer = await fileData.arrayBuffer();
        const pdf = await pdfjs.getDocument({ data: arrayBuffer }).promise;
        let text = '';
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const content = await page.getTextContent();
          // O tipo para `item` é complexo, então usamos `any` para simplificar.
          text += content.items.map((item: any) => item.str).join(' ');
        }
        fileContent = text;
        break;
      }
      case 'docx': {
        const arrayBuffer = await fileData.arrayBuffer();
        const { value } = await mammoth.extractRawText({ arrayBuffer });
        fileContent = value;
        break;
      }
      */
      case 'txt': {
        fileContent = await fileData.text();
        break;
      }
      default:
        throw new Error(`Unsupported file type: .${documentExtension}`);
    }

    // Inicializa o divisor de texto
    const splitter = new RecursiveCharacterTextSplitter({
      chunkSize: 500,
      chunkOverlap: 50,
    });

    // Divide o conteúdo do documento em pedaços
    const chunks = await splitter.splitText(fileContent);

    // Gera embeddings para cada pedaço
    const embeddingResponse = await openai.embeddings.create({
      model: "text-embedding-ada-002",
      input: chunks,
    });

    // Prepara os dados para inserção
    const chunksToInsert = embeddingResponse.data.map((embedding, i) => ({
      user_id: user.id,
      document_name: documentName,
      content: chunks[i],
      embedding: embedding.embedding,
    }));

    // Insere os pedaços e embeddings no banco de dados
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