import os
import fitz  # PyMuPDF
import mammoth
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel
from supabase import create_client, Client
from openai import OpenAI
from langchain.text_splitter import RecursiveCharacterTextSplitter

# --- Configuração Inicial ---
app = FastAPI()

# Carrega as variáveis de ambiente
SUPABASE_URL = os.environ.get("SUPABASE_URL")
SUPABASE_SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY")
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY")

# Inicializa os clientes
supabase: Client = create_client(SUPABASE_URL, SUPABASE_SERVICE_KEY)
openai_client = OpenAI(api_key=OPENAI_API_KEY)

# --- Modelos de Dados ---
class DocumentPayload(BaseModel):
    filePath: str
    documentName: str

# --- Rota Principal da API ---
@app.post("/api/process-document")
async def process_document(payload: DocumentPayload, request: Request):
    """
    Endpoint para baixar, extrair texto, gerar embeddings e salvar um documento.
    """
    try:
        # 1. Autenticação e Obtenção do Usuário
        auth_header = request.headers.get('Authorization')
        if not auth_header:
            raise HTTPException(status_code=401, detail="Authorization header missing")
        
        user_response = supabase.auth.get_user(auth_header.split(" ")[1])
        user = user_response.user
        if not user:
            raise HTTPException(status_code=401, detail="Invalid token")

        # 2. Baixar o arquivo do Supabase Storage
        file_path = payload.filePath
        response = supabase.storage.from_("documents").download(file_path)
        file_content_bytes = response

        # 3. Extrair o texto baseado na extensão do arquivo
        document_extension = payload.documentName.split('.')[-1].lower()
        file_content_text = ''

        if document_extension == 'pdf':
            with fitz.open(stream=file_content_bytes, filetype="pdf") as doc:
                for page in doc:
                    file_content_text += page.get_text()
        elif document_extension == 'txt':
            file_content_text = file_content_bytes.decode('utf-8')
        elif document_extension == 'docx':
            import io
            result = mammoth.extract_raw_text(io.BytesIO(file_content_bytes))
            file_content_text = result.value
        else:
            raise HTTPException(status_code=400, detail=f"Unsupported file type: {document_extension}")

        # 4. Dividir o texto em chunks com Langchain (NOVA LÓGICA)
        text_splitter = RecursiveCharacterTextSplitter(
            chunk_size=450,
            chunk_overlap=50,
            length_function=len,
            is_separator_regex=False,
        )
        chunks = text_splitter.split_text(file_content_text)

        # 5. Gerar Embeddings com OpenAI
        embedding_response = openai_client.embeddings.create(
            model="text-embedding-ada-002",
            input=chunks
        )

        # 6. Preparar e Inserir os dados no Banco de Dados
        chunks_to_insert = []
        for i, embedding_data in enumerate(embedding_response.data):
            chunks_to_insert.append({
                'user_id': user.id,
                'document_name': payload.documentName,
                'content': chunks[i],
                'embedding': embedding_data.embedding,
            })
        
        supabase.from_('document_chunks').insert(chunks_to_insert).execute()

        return {"message": f"Document '{payload.documentName}' processed successfully."}

    except Exception as e:
        print(f"An error occurred: {e}")
        raise HTTPException(status_code=500, detail=str(e))

# Rota de health check
@app.get("/api/health")
def health_check():
    return {"status": "ok"}