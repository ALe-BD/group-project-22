import pytest
import sys
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from app import app  # noqa: E402
import app as app_module  # noqa: E402


@pytest.fixture
def client():
    app.config["TESTING"] = True
    with app.test_client() as client:
        yield client


def test_fetch_page_no_url(client):
    response = client.post("/fetch-page", json={})
    assert response.status_code == 400


def test_fetch_page_empty_string(client):
    response = client.post("/fetch-page", json={"url": ""})
    assert response.status_code == 400


def test_fetch_page_invalid_url(client):
    response = client.post("/fetch-page", json={"url": "notaurl"})
    assert response.status_code == 400


def test_fetch_page_valid_url(client):
    response = client.post("/fetch-page", json={"url": "https://example.com"})
    assert response.status_code == 200
    assert response.content_type == "application/pdf"


def test_list_pdfs(client):
    response = client.get("/list-pdfs")
    assert response.status_code == 200


def test_models(client):
    response = client.get("/api/models")
    assert response.status_code == 200


def test_chat_message_empty(client, monkeypatch):
    monkeypatch.setattr(app_module, "page_collection", None)
    monkeypatch.setattr(
        app_module.gP, "getChatResponse", lambda chat_history, model: iter(())
    )

    response = client.post(
        "/chatMessage", json={"chatHistory": [], "model": "qwen3:1.7b"}
    )
    assert response.status_code == 200
