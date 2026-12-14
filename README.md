# Bloom Groq RAG Chatbot

A complete Flask, SQLite, Groq, Sentence Transformers, and persistent ChromaDB chatbot.

## Windows setup

Open PowerShell in this project folder.

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

Edit `.env` and set a real Groq API key:

```dotenv
GROQ_API_KEY=gsk_your_real_key
GROQ_MODEL=llama-3.3-70b-versatile
FLASK_SECRET_KEY=replace-with-a-long-random-secret
CONTEXT_WINDOW_LIMIT=20
MAX_UPLOAD_MB=25
```

Get a Groq API key from Groq Console, then verify the model in Groq's model catalog. The default model can change as Groq retires older model IDs.

## Initialize and run

```powershell
python -c "from app import create_app; create_app()"
python app.py
```

Open [http://127.0.0.1:5000](http://127.0.0.1:5000).

VS Code:

```powershell
code .
```

Select the `.venv` interpreter, open a terminal, activate the environment, and run `python app.py`.

## Test

```powershell
python -m pytest -q
curl.exe http://127.0.0.1:5000/health
```

## Database and vector storage

- SQLite database: `database/chatbot.db`
- ChromaDB persistent data: `vectorstore/chroma`
- Uploaded files: `uploads/documents`

The application creates these automatically.

## Use RAG

1. Start the app and open RAG Documents.
2. Enable document retrieval.
3. Upload a PDF, DOCX, or TXT file.
4. Return to Chat and ask a question based on that file.
5. Answers include source document names and PDF page references when available.

If retrieval finds no sufficiently similar content, Bloom explicitly says that no relevant uploaded-document information was found and does not present unsupported document claims.

## Context Window

Open Context Window in the sidebar. Presets and the slider change the number of recent conversation messages sent to Groq immediately. The limit never deletes old SQLite messages.
