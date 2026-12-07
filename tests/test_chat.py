import os
import sys
from unittest.mock import Mock

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

import app as app_module  # noqa: E402


@pytest.fixture
def client():
    app_module.app.config["TESTING"] = True
    with app_module.app.test_client() as test_client:
        yield test_client


def test_chat_message_streams_model_response(client, monkeypatch):
    monkeypatch.setattr(app_module, "page_collection", None)
    get_chat_response = Mock(return_value=iter(["Hello", " there"]))
    monkeypatch.setattr(app_module.gP, "getChatResponse", get_chat_response)
    history = [{"role": "user", "content": "Hi"}]

    response = client.post(
        "/chatMessage", json={"chatHistory": history, "model": "test-model"}
    )

    assert response.status_code == 200
    assert response.content_type == "text/plain; charset=utf-8"
    assert response.get_data(as_text=True) == "Hello there"
    get_chat_response.assert_called_once_with(history, "test-model")


def test_chat_message_adds_relevant_page_context_and_source(client, monkeypatch):
    page_collection = Mock()
    page_collection.count.return_value = 1
    page_collection.query.return_value = {
        "documents": [["The document says the launch is in June."]],
        "distances": [[0.2]],
        "metadatas": [[
            {"source": "report.pdf", "page": 2, "url": "https://example.test/report"}
        ]],
    }
    monkeypatch.setattr(app_module, "page_collection", page_collection)

    model_response = Mock(return_value=iter(["The launch is in June."]))
    monkeypatch.setattr(app_module.gP, "getChatResponse", model_response)
    history = [
        {"role": "system", "content": "Be concise."},
        {"role": "user", "content": "Summarize report.pdf Page 2"},
    ]

    response = client.post(
        "/chatMessage", json={"chatHistory": history, "model": "test-model"}
    )
    body = response.get_data(as_text=True)

    assert response.status_code == 200
    page_collection.query.assert_called_once_with(
        query_texts=["Summarize report.pdf Page 2"],
        n_results=1,
        include=["documents", "distances", "metadatas"],
    )
    messages = model_response.call_args.args[0]
    assert messages[0] == history[0]
    assert messages[1] == {
        "role": "system",
        "content": (
            "The following information was retrieved from pages the user previously "
            "added as context:\n\nThe document says the launch is in June."
        ),
    }
    assert messages[2] == history[1]
    assert "The launch is in June." in body
    assert (
        '\n__SOURCE__{"name": "report.pdf", "page": 2, '
        '"url": "https://example.test/report"}\n'
    ) in body


def test_chat_message_does_not_add_irrelevant_page_context(client, monkeypatch):
    page_collection = Mock()
    page_collection.count.return_value = 1
    page_collection.query.return_value = {
        "documents": [["Unrelated material."]],
        "distances": [[1.5]],
        "metadatas": [[{"source": "other.pdf", "page": 8}]],
    }
    monkeypatch.setattr(app_module, "page_collection", page_collection)

    history = [{"role": "user", "content": "What is in this document?"}]
    model_response = Mock(return_value=iter(["No relevant context."]))
    monkeypatch.setattr(app_module.gP, "getChatResponse", model_response)

    response = client.post(
        "/chatMessage", json={"chatHistory": history, "model": "test-model"}
    )
    body = response.get_data(as_text=True)

    assert response.status_code == 200
    model_response.assert_called_once_with(history, "test-model")
    assert '"type": "unrelevant"' in body
    assert "Unrelated material." in body
    assert "__SOURCE__" not in body