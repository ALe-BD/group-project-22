"""Integration tests: drive the real UI with Playwright and check the backend.

The Flask app runs inside this pytest process (in a background thread on a
free port), so the tests can:
  - spy on functions in getPython.py (getRelevantText, getPrompt) to check the
    UI really reaches them, without waiting on an LLM, and
  - point ChromaDB at a throwaway in-memory collection, so the real
    chroma.sqlite3 in src/ is never touched.

Unlike tests/test_ui.py, nothing needs to be started first. Run with:
    python -m pytest tests/test_integration.py -v
"""

import os
import re
import shutil
import sys
import threading
import uuid
from pathlib import Path

import chromadb
import pytest
from playwright.sync_api import expect, sync_playwright
from werkzeug.serving import make_server

SRC = Path(__file__).resolve().parent.parent / "src"
FILES = SRC / "files"
sys.path.insert(0, str(SRC))

import app as app_module  # noqa: E402
import getPython as gP  # noqa: E402


# ---------------------------------------------------------------------------
# fixtures
# ---------------------------------------------------------------------------
@pytest.fixture(scope="session")
def page_collection():
    """In-memory Chroma collection used by the app instead of the real one."""
    client = chromadb.EphemeralClient()
    suffix = uuid.uuid4().hex[:8]
    originals = (
        app_module.chromaClient,
        app_module.chromaCollection,
        app_module.page_collection,
    )
    app_module.chromaClient = client
    app_module.chromaCollection = client.get_or_create_collection(f"test_collection_{suffix}")
    app_module.page_collection = client.get_or_create_collection(f"test_page_collection_{suffix}")
    yield app_module.page_collection
    (
        app_module.chromaClient,
        app_module.chromaCollection,
        app_module.page_collection,
    ) = originals


@pytest.fixture(scope="session")
def base_url(page_collection):
    """Start the Flask app on a free port from src/ (it uses relative paths)."""
    old_cwd = os.getcwd()
    os.chdir(SRC)
    server = make_server("127.0.0.1", 0, app_module.app, threaded=True)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()
    thread.join(timeout=5)
    os.chdir(old_cwd)


@pytest.fixture(scope="module")
def browser():
    # module scope: Playwright must stop before test_ui.py opens its own sync_playwright()
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        yield browser
        browser.close()


@pytest.fixture
def page(browser):
    # fresh context per test = empty localStorage / sessionStorage
    context = browser.new_context()
    page = context.new_page()
    yield page
    context.close()


def load_app(page, base_url):
    page.goto(base_url)
    page.wait_for_selector("#textDiv > *")


def highlight_first_line(page):
    """Highlight line 0 with the Next Line button and return its text."""
    page.click("#NextLine")
    first = page.locator("#textDiv > *").first
    expect(first).to_have_class(re.compile(r"\bnav-highlight\b"))
    return first.inner_text().strip()


def is_post_to(path):
    return lambda response: response.url.endswith(path) and response.request.method == "POST"


# ---------------------------------------------------------------------------
# tests
# ---------------------------------------------------------------------------
def test_step_in_calls_stepin_route_and_get_relevant_text(page, base_url, monkeypatch):
    calls = []

    def fake_get_relevant_text(line, fileName):
        calls.append((line, fileName))
        # "no mention" makes the frontend stop after the request (no LLM needed)
        return "No mention of this line in the next file.", None, []

    monkeypatch.setattr(gP, "getRelevantText", fake_get_relevant_text)

    load_app(page, base_url)
    first_line = highlight_first_line(page)
    current_file = page.locator("#file-dropdown option:checked").inner_text()

    with page.expect_response(is_post_to("/stepIn")) as info:
        page.click("#stepIn")
    response = info.value
    sent = response.request.post_data_json

    assert response.status == 200
    assert sent["line"].strip() == first_line
    assert sent["fileName"] in os.listdir(FILES)
    assert sent["fileName"] not in current_file  # stepped into the next file
    assert calls == [(sent["line"], sent["fileName"])]


def test_page_command_adds_current_page_to_chroma(page, base_url, page_collection):
    load_app(page, base_url)
    before = page_collection.count()

    page.click("#openChatBtn")
    page.fill("#chatInput", "[Page]")
    with page.expect_response(is_post_to("/add-page-to-chroma")) as info:
        page.click("#sendBtn")
    response = info.value
    sent = response.request.post_data_json
    result = response.json()

    assert response.status == 200
    assert result["success"] is True
    assert result["chunks"] > 0
    assert page_collection.count() == before + result["chunks"]

    # every stored chunk belongs to this file + page, in order, and holds its text
    stored = page_collection.get(
        where={"$and": [{"source": sent["source"]}, {"page": sent["page"]}]},
        include=["documents", "metadatas"],
    )
    assert len(stored["ids"]) == result["chunks"]
    by_chunk = sorted(zip(stored["metadatas"], stored["documents"]), key=lambda pair: pair[0]["chunk"])
    assert [meta["chunk"] for meta, _ in by_chunk] == list(range(result["chunks"]))
    for _, document in by_chunk:
        assert document.endswith("\nFile: " + sent["source"])
    assert by_chunk[0][1].startswith(sent["text"][:200])

    # sending [Page] again for the same page must not add duplicates
    page.fill("#chatInput", "[Page]")
    with page.expect_response(is_post_to("/add-page-to-chroma")) as info:
        page.click("#sendBtn")
    assert info.value.json().get("alreadyExists") is True
    assert page_collection.count() == before + result["chunks"]


def test_adding_file_calls_upload_pdf(page, base_url, tmp_path):
    name = f"pytest_upload_{uuid.uuid4().hex[:8]}.pdf"
    local_pdf = tmp_path / name
    shutil.copy(FILES / "ConstitutionWords.pdf", local_pdf)  # smallest sample PDF
    saved = FILES / name

    try:
        load_app(page, base_url)
        page.click("#openUploadBtn")
        with page.expect_response(is_post_to("/upload-pdf")) as info:
            page.set_input_files("#fileInput", str(local_pdf))
        response = info.value

        assert response.status == 200
        assert response.json()["success"] is True
        assert saved.read_bytes() == local_pdf.read_bytes()
        expect(page.locator("#file-dropdown")).to_contain_text(name)
    finally:
        saved.unlink(missing_ok=True)


def test_find_context_calls_getwebpage_and_get_prompt(page, base_url, monkeypatch):
    calls = []

    def fake_get_prompt(line):
        calls.append(line)
        return ["https://example.com", "Example text about the line."]

    monkeypatch.setattr(gP, "getPrompt", fake_get_prompt)
    # the UI goes on to fetch the link as a PDF; skip that network call here
    page.route("**/fetch-page", lambda route: route.fulfill(status=500, json={"error": "skipped in test"}))

    load_app(page, base_url)
    first_line = highlight_first_line(page)

    with page.expect_response(is_post_to("/getWebpage")) as info:
        page.click("#urlContext")
    response = info.value

    assert response.status == 200
    assert response.request.post_data_json["url"] == first_line
    assert response.json() == {
        "link": "https://example.com",
        "text": "Example text about the line.",
    }
    assert calls == [first_line]
    expect(page.locator("#fetch-url")).to_have_value("https://example.com")
