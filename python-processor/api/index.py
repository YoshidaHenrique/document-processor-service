import os
import fitz  # PyMuPDF
import mammoth
from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel
from supabase import create_client, Client
from openai import OpenAI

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

# --- Funções Auxiliares ---
def split_text(text: str, chunk_size: int, chunk_overlap: int) -> list[str]:
    if chunk_overlap >= chunk_size:
        raise ValueError("chunkOverlap must be smaller than chunkSize")
    chunks = []
    i = 0
    while i < len(text):
        end = i + chunk_size
        chunks.append(text[i:end])
        i += chunk_size - chunk_overlap
    return chunks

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
        
        # Autentica o usuário para obter o ID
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

        # 4. Dividir o texto em chunks
        chunks = split_text(file_content_text, 500, 50)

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