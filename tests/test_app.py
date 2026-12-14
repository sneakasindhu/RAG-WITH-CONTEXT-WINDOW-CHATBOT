import os

import pytest

import config
import backend.services.groq_service as groq_service
from app import create_app
from backend.extensions import db
from backend.models import Message, User
from backend.services.groq_service import GroqService, GroqServiceError
from backend.services.rag_service import RagService


@pytest.fixture()
def app(tmp_path, monkeypatch):
    database = tmp_path / "test.db"
    env_file = tmp_path / ".env"
    env_file.write_text("GROQ_MODEL=test-model\n", encoding="utf-8")
    monkeypatch.setattr(config, "ENV_FILE", env_file)
    monkeypatch.setattr(groq_service, "ENV_FILE", env_file)
    monkeypatch.setenv("GROQ_API_KEY", "")
    application = create_app(
        {
            "TESTING": True,
            "SQLALCHEMY_DATABASE_URI": f"sqlite:///{database}",
            "SECRET_KEY": "test",
        }
    )
    with application.app_context():
        yield application
        db.session.remove()


@pytest.fixture()
def client(app):
    return app.test_client()


def test_health(client):
    response = client.get("/health")
    assert response.status_code == 200
    assert response.get_json()["status"] == "ok"


def test_missing_groq_key(client, app, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "")
    conversation = client.post("/api/conversations", json={"title": "Test"}).get_json()
    response = client.post(
        "/api/chat",
        json={"conversation_id": conversation["id"], "message": "Hello"},
    )
    assert response.status_code == 503
    assert "API key is not configured" in response.get_json()["error"]


def test_groq_diagnostics_never_expose_key(client, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "never-return-this-test-value")
    response = client.get("/api/groq-diagnostics")
    body = response.get_data(as_text=True)
    assert response.status_code == 200
    assert "GROQ .ENV FILE FOUND: YES" in body
    assert "GROQ API KEY DETECTED: YES" in body
    assert "GROQ MODEL CONFIGURED: YES" in body
    assert "GROQ CLIENT INITIALIZED: YES" in body
    assert "never-return-this-test-value" not in body


def test_groq_request_contains_history_and_rag(monkeypatch, app):
    class FakeMessage:
        content = "Grounded test response"

    class FakeChoice:
        message = FakeMessage()

    class FakeCompletion:
        choices = [FakeChoice()]

    class FakeCompletions:
        def create(self, **kwargs):
            self.kwargs = kwargs
            return FakeCompletion()

    class FakeModels:
        def list(self):
            return type("Response", (), {"data": [type("Model", (), {"id": "test-model"})()]})()

    class FakeClient:
        def __init__(self):
            self.chat = type("Chat", (), {"completions": FakeCompletions()})()
            self.models = FakeModels()

    monkeypatch.setenv("GROQ_API_KEY", "test-key-not-real")
    fake_client = FakeClient()
    monkeypatch.setattr(GroqService, "_client", fake_client)
    monkeypatch.setattr(GroqService, "_client_key", "test-key-not-real")
    GroqService._verified_models.clear()
    service = GroqService()
    answer, _sources = service.generate(
        "System rules",
        [{"role": "user", "content": "Earlier question"}],
        "Extracted source passage",
        [{"name": "notes.txt", "page": None}],
        "Current question",
    )
    messages = fake_client.chat.completions.kwargs["messages"]
    assert answer == "Grounded test response"
    assert any("Earlier question" in item["content"] for item in messages)
    assert any("Extracted source passage" in item["content"] for item in messages)
    assert messages[-1]["content"] == "Current question"


def test_context_limit_persists(client):
    response = client.post("/api/settings/context", json={"context_limit": 7})
    assert response.status_code == 200
    assert response.get_json()["context_limit"] == 7
    bootstrap = client.get("/api/bootstrap").get_json()
    assert bootstrap["context_limit"] == 7


def test_context_limit_validation(client):
    assert client.post("/api/settings/context", json={"context_limit": 101}).status_code == 400
    assert client.post("/api/settings/context", json={"context_limit": 0}).status_code == 400


def test_chunking():
    text = "A" * 250
    chunks = RagService.chunk_text(text, 100, 20)
    assert len(chunks) == 3
    assert all(chunk[0] for chunk in chunks)


def test_txt_extraction(tmp_path):
    path = tmp_path / "notes.txt"
    path.write_text("Study notes", encoding="utf-8")
    assert RagService.extract_text(str(path), "txt") == "Study notes"


def test_context_reduction_preserves_messages(client):
    conversation = client.post("/api/conversations", json={"title": "History"}).get_json()
    conversation_id = conversation["id"]
    for index in range(8):
        client.post(
            "/api/chat",
            json={"conversation_id": conversation_id, "message": f"Question {index}"},
        )

    client.post("/api/settings/context", json={"context_limit": 2})
    bootstrap = client.get(
        "/api/bootstrap", query_string={"conversation_id": conversation_id}
    ).get_json()
    assert bootstrap["context_limit"] == 2
    assert bootstrap["total_messages"] == 8
    assert bootstrap["context_usage"] == 2


def test_docx_extraction(tmp_path):
    from docx import Document

    path = tmp_path / "notes.docx"
    document = Document()
    document.add_paragraph("Supervised learning uses labels.")
    document.save(path)
    assert "Supervised learning" in RagService.extract_text(str(path), "docx")


def test_empty_pdf_is_rejected(tmp_path):
    from pypdf import PdfWriter
    from backend.services.rag_service import RagProcessingError

    path = tmp_path / "page.pdf"
    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    with open(path, "wb") as handle:
        writer.write(handle)
    with pytest.raises(RagProcessingError, match="no extractable text"):
        RagService.extract_sections(str(path), "pdf")
