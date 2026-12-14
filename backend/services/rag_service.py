import os

import chromadb
from chromadb.config import Settings
from pypdf import PdfReader
from docx import Document as DocxDocument


class RagProcessingError(RuntimeError):
    pass


class RagService:
    _embedding_model = None
    _client = None

    def __init__(self, app_root):
        self.app_root = app_root
        self.chroma_dir = os.path.join(app_root, "vectorstore", "chroma")
        os.makedirs(self.chroma_dir, exist_ok=True)

    @classmethod
    def health(cls):
        try:
            import chromadb  # noqa: F401
            from sentence_transformers import SentenceTransformer  # noqa: F401
            return "ready"
        except Exception as exc:
            return "dependency unavailable: " + str(exc)

    def _get_client(self):
        if RagService._client is None:
            RagService._client = chromadb.PersistentClient(
                path=self.chroma_dir,
                settings=Settings(anonymized_telemetry=False),
            )
        return RagService._client

    def _get_collection(self):
        return self._get_client().get_or_create_collection(
            name="chatbot_documents",
            metadata={"hnsw:space": "cosine"},
        )

    def _get_embedding_model(self):
        if RagService._embedding_model is None:
            try:
                from sentence_transformers import SentenceTransformer
                RagService._embedding_model = SentenceTransformer(
                    "sentence-transformers/all-MiniLM-L6-v2"
                )
            except Exception as exc:
                raise RagProcessingError(
                    "Embedding model could not be loaded: " + str(exc)
                ) from exc
        return RagService._embedding_model

    @staticmethod
    def extract_text(file_path, file_type):
        text_parts = []
        try:
            if file_type == "pdf":
                reader = PdfReader(file_path)
                for page_number, page in enumerate(reader.pages, start=1):
                    text = page.extract_text() or ""
                    if text.strip():
                        text_parts.append(f"\n[PAGE {page_number}]\n{text}")
            elif file_type == "docx":
                document = DocxDocument(file_path)
                text = "\n".join(
                    paragraph.text for paragraph in document.paragraphs if paragraph.text.strip()
                )
                if text.strip():
                    text_parts.append(text)
            elif file_type == "txt":
                for encoding in ("utf-8-sig", "utf-16", "latin-1"):
                    try:
                        with open(file_path, "r", encoding=encoding) as handle:
                            text = handle.read()
                        if text.strip():
                            text_parts.append(text)
                        break
                    except UnicodeDecodeError:
                        continue
            else:
                raise RagProcessingError("Unsupported document format.")
        except RagProcessingError:
            raise
        except Exception as exc:
            raise RagProcessingError("Could not read the document: " + str(exc)) from exc

        text = "\n".join(text_parts).strip()
        if not text:
            raise RagProcessingError("The document has no extractable text.")
        return text

    @staticmethod
    def chunk_text(text, chunk_size, overlap):
        chunk_size = max(100, min(5000, int(chunk_size)))
        overlap = max(0, min(chunk_size - 1, int(overlap)))
        chunks = []
        start = 0
        while start < len(text):
            end = min(start + chunk_size, len(text))
            chunk = text[start:end].strip()
            if chunk:
                chunks.append((chunk, text[start:start + len(chunk)]))
            if end >= len(text):
                break
            start = end - overlap
        return chunks

    @staticmethod
    def extract_sections(file_path, file_type):
        sections = []
        if file_type == "pdf":
            try:
                reader = PdfReader(file_path)
                for page_number, page in enumerate(reader.pages, start=1):
                    text = (page.extract_text() or "").strip()
                    if text:
                        sections.append((text, page_number))
            except Exception as exc:
                raise RagProcessingError("Could not read the PDF: " + str(exc)) from exc
        elif file_type == "docx":
            try:
                document = DocxDocument(file_path)
                text = "\n".join(
                    paragraph.text for paragraph in document.paragraphs if paragraph.text.strip()
                ).strip()
                if text:
                    sections.append((text, None))
            except Exception as exc:
                raise RagProcessingError("Could not read the DOCX: " + str(exc)) from exc
        elif file_type == "txt":
            text = ""
            for encoding in ("utf-8-sig", "utf-16", "latin-1"):
                try:
                    with open(file_path, "r", encoding=encoding) as handle:
                        text = handle.read().strip()
                    break
                except UnicodeDecodeError:
                    continue
            if text:
                sections.append((text, None))
        else:
            raise RagProcessingError("Unsupported document format.")
        if not sections:
            raise RagProcessingError("The document has no extractable text.")
        return sections

    def process_document(self, document, file_path, chunk_size, overlap):
        sections = self.extract_sections(file_path, document.file_type)
        chunks = []
        for section_text, page_number in sections:
            for chunk, _raw in self.chunk_text(section_text, chunk_size, overlap):
                chunks.append((chunk, page_number))
        if not chunks:
            raise RagProcessingError("No text chunks could be created.")

        model = self._get_embedding_model()
        try:
            embeddings = model.encode(
                [chunk[0] for chunk in chunks],
                normalize_embeddings=True,
                show_progress_bar=False,
            ).tolist()
        except Exception as exc:
            raise RagProcessingError("Embedding generation failed: " + str(exc)) from exc

        collection = self._get_collection()
        ids = []
        metadatas = []
        documents = []
        for index, (chunk, page_number) in enumerate(chunks):
            chunk_id = f"{document.id}:{index}"
            ids.append(chunk_id)
            metadatas.append(
                {
                    "document_id": document.id,
                    "document_name": document.original_name,
                    "page_number": page_number if page_number is not None else 0,
                    "chunk_id": chunk_id,
                    "user_id": document.user_id,
                    "conversation_id": document.conversation_id,
                }
            )
            documents.append(chunk)

        collection.upsert(
            ids=ids,
            embeddings=embeddings,
            documents=documents,
            metadatas=metadatas,
        )
        return len(chunks)

    def search(self, question, user_id, conversation_id, top_k, threshold):
        model = self._get_embedding_model()
        try:
            query_embedding = model.encode(
                [question],
                normalize_embeddings=True,
                show_progress_bar=False,
            ).tolist()[0]
        except Exception as exc:
            raise RagProcessingError("Question embedding failed: " + str(exc)) from exc

        collection = self._get_collection()
        results = collection.query(
            query_embeddings=[query_embedding],
            n_results=max(1, min(50, int(top_k))),
            where={
                "$and": [
                    {"user_id": {"$eq": int(user_id)}},
                    {"conversation_id": {"$eq": int(conversation_id)}},
                ]
            },
            include=["documents", "metadatas", "distances"],
        )

        matches = []
        documents = results.get("documents", [[]])[0]
        metadatas = results.get("metadatas", [[]])[0]
        distances = results.get("distances", [[]])[0]
        for text, metadata, distance in zip(documents, metadatas, distances):
            similarity = 1.0 - float(distance)
            if similarity >= float(threshold):
                matches.append({"text": text, "metadata": metadata, "similarity": similarity})
        return matches

    def delete_document(self, document_id, user_id):
        try:
            collection = self._get_collection()
            collection.delete(
                where={
                    "$and": [
                        {"document_id": {"$eq": int(document_id)}},
                        {"user_id": {"$eq": int(user_id)}},
                    ]
                }
            )
        except Exception as exc:
            raise RagProcessingError("Could not delete document vectors: " + str(exc)) from exc
