from ollama import chat
from ollama import ChatResponse
from pypdf import PdfReader
from pathlib import Path
import chromadb
import subprocess
import time
import httpx
import json
import re

OLLAMA_URL = "http://127.0.0.1:11434"
REQUIRED_MODELS = ["qwen3:1.7b", "llama3.2:1b", "tinyllama:latest"]

# stepIn by default uses "gemma4:31b-cloud" for cloud model, otherwise try "llama3.1:8b"/other if doesnt work
stepin_model = "gemma4:31b-cloud"


# this is for webpage for information
def getPrompt(line):
    print("Sending Prompt")
    # specify the string from the file.
    # Sends the chat reponse (from the Ollama github)
    response: ChatResponse = chat(
        model="qwen3:1.7b",
        messages=[
            {
                "role": "user",
                "content": "From the training data, can you give a website with more info and relevant text from it, "
                "(PLEASE FOLLOW FORMAT EXACTLY) please structure the response with sections link: and text: "
                + "The user is confused about "
                + line,
            },
        ],
    )

    # response.message.content has the response from the model.
    promptResponse = response.message.content
    print(promptResponse)
    # store the length of the starting strings
    linkLen = len("link: ")
    textLen = len("text: ")
    # Used to detect error.

    linkInd = promptResponse.find("link: ")
    textInd = promptResponse.find("text: ")
    # this stores the index after the space, so it is where the data start. For example,
    # "link: " starts at 0 0+6 = 6, this is the index after the space where the url is.
    linkEnd = linkInd + linkLen
    textEnd = textInd + textLen

    # this gets the substrings, the link goes from the linkEnd to that the start  of text excluding.
    linkStr = promptResponse[linkEnd:textInd]
    textStr = promptResponse[textEnd:]
    results = []
    # Checks for errors.
    if linkInd == -1 and textInd != -1:
        results.append("No link")
        results.append(textStr)
        return results
    if textInd == -1:
        results.append("No text")
        results.append("No link")
        return results
    results.append(linkStr)
    results.append(textStr)
    return results


# chat side bar functionality
def getChatResponse(chatHistory, model):

    stream = chat(
        model=model,
        messages=chatHistory,
        options={"temperature": 0.7},
        stream=True,
    )

    for chunk in stream:
        msg = getattr(chunk, "message", None)
        if not msg:
            continue

        # Prefer content tokens
        if getattr(msg, "content", None):
            yield msg.content
            continue

        # If content is empty, use thinking tokens
        thinking = getattr(msg, "thinking", None)
        if thinking:
            yield thinking


def getOllamaModels():

    try:
        response = httpx.get(f"{OLLAMA_URL}/api/tags", timeout=5)

        response.raise_for_status()

        data = response.json()

        return [model["name"] for model in data.get("models", [])]

    except httpx.HTTPError as e:
        print(f"Could not get Ollama models: {e}")
        return []


def ensure_ollama_running():
    try:
        httpx.get(f"{OLLAMA_URL}/api/tags", timeout=2)
        return
    except httpx.RequestError:
        print("Ollama is not running. Starting it...")

    subprocess.Popen(
        ["ollama", "serve"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )

    # Give Ollama a few seconds to start
    for _ in range(10):
        try:
            response = httpx.get(f"{OLLAMA_URL}/api/tags", timeout=2)
            if response.status_code == 200:
                print("Ollama started successfully.")
                return
        except httpx.RequestError:
            pass

        time.sleep(1)

    raise RuntimeError("Ollama could not be started.")


def ensure_required_models():
    installed_models = getOllamaModels()

    for model in REQUIRED_MODELS:
        if model not in installed_models:
            print(f"Downloading Ollama model: {model}")

            subprocess.run(
                ["ollama", "pull", model],
                check=True,
            )

            print(f"{model} downloaded successfully.")
        else:
            print(f"{model} is already installed.")


def setup_ollama():
    ensure_ollama_running()
    ensure_required_models()


def chunk_text(file_name, text, chunk_size=1000, overlap=200):
    chunks = []

    start = 0

    # Add the file name to the beginning of the text to provide context for each chunk
    while start < len(text):
        end = start + chunk_size

        chunk = text[start:end]

        if chunk.strip():
            chunk = chunk + "\nFile: " + file_name
            chunks.append(chunk)

        start += chunk_size - overlap

    return chunks


# Use this method to reset data in the step in collection
"""def deleteStepIns():
    client = chromadb.PersistentClient("./")
    client.delete_collection(name="prevStepIns")"""


def getRelevantText(line, fileName):
    # read the chromadb database we stored in the current directory
    client = chromadb.PersistentClient("./")
    prevStepInColl = client.get_or_create_collection(name="prevStepIns")
    alreadyIndb = False
    prevLinesString = ""
    # Get the relevant previous step ins.
    if prevStepInColl.count() != 0:
        prevLinesDocs = prevStepInColl.query(query_texts=[line], include=["documents"])
        # going from [[]] -> []
        prevLineList = prevLinesDocs["documents"][0]
        for s in prevLineList:
            if line in prevLineList:
                alreadyIndb = True
            prevLinesString += s + "\n"
    # add the new line to chromadb for future step ins.
    newId = ["id" + str(prevStepInColl.count() + 1)]
    if not alreadyIndb:
        prevStepInColl.add(ids=newId, documents=line)
    print(prevStepInColl.get(include=["documents"]))
    print("Sending step In prompt")

    base_path = Path(__file__).resolve().parent
    file_path = base_path / "files" / fileName

    document = PdfReader(file_path)
    length = len(document.pages)
    if len(document.pages) > 20:
        length = 20
    text = ""
    for i in range(length):
        page_text = document.pages[i].extract_text()
        if page_text:
            text += page_text + "\n"
    # textarr = text.split("\n")
    if not text.strip():
        print("Debug: No extractable text in pdf")
        return "No extractable text in Pdf.", None, []
    response: ChatResponse = chat(
        model=stepin_model,
        messages=[
            {
                "role": "user",
                "content": "From the following text: (MUST ANSWER WITH A SECTION FROM THIS TEXT ONLY, NO PARAPHRASING) "
                + text
                + "Give me ONLY the most relevant text (ANSWER WITH JUST THIS TEXT VERBATIM) related to the following."
                + str(line),
            },
        ],
    )
    promptRes = response.message.content

    print(promptRes)
    snippet_lines = [line.strip() for line in promptRes.split("\n") if line.strip()]
    for sl in snippet_lines:
        print(f"SNIPPET: [{sl}]")

    for i in range(len(document.pages)):
        page_text = document.pages[i].extract_text()
        if not page_text:
            continue
        page_lines = [line.strip() for line in page_text.split("\n") if line.strip()]
        print(f"\n--- PAGE {i} ---")
        for pl in page_lines:
            print(f"PAGE LINE: [{pl}]")
        for snippet_line in snippet_lines:
            if len(snippet_line) < 20:
                continue
            print(f"COMPARE snippet=[{snippet_line}] WITH PAGE LINE(S)")
            if snippet_line in page_lines:
                print("\n*** MATCH FOUND ***")
                print(f"Matched snippet line: [{snippet_line}]")
                print(f"On page: {i}")
                return promptRes, i, page_lines
    print("\n*** NO PAGE MATCH FOUND ***")
    return promptRes, None, []


# ---------------------------------------------------------------------------
# Trajectory: pick the lines of a page the user should read, in reading order.
# ---------------------------------------------------------------------------
trajectory_model = "qwen3:1.7b"
TRAJECTORY_MAX_LINES = 100


def getTrajectory(prompt, lines, model=trajectory_model):
    """Ask the model which page lines match how the user wants to read the page.

    lines: list of page lines (index in the list == line index on the page).
    Returns a list of {"index": int, "text": str} in reading order (max 100).
    """
    numbered = "\n".join(f"[{i}] {text}" for i, text in enumerate(lines))
    response: ChatResponse = chat(
        model=model,
        messages=[
            {
                "role": "system",
                "content": "You help a student read a page. You are given the page's "
                "lines, each starting with its line number in brackets. Choose the "
                "lines that best match how the student wants to read the page, in "
                "the order they should read them. Answer ONLY with JSON like "
                '{"lines": [3, 7, 12]} using the line numbers. '
                f"Use at most {TRAJECTORY_MAX_LINES} line numbers.",
            },
            {
                "role": "user",
                "content": "Page lines:\n" + numbered + "\n\nHow I want to read this "
                "page: " + prompt,
            },
        ],
        format={
            "type": "object",
            "properties": {
                "lines": {"type": "array", "items": {"type": "integer"}},
            },
            "required": ["lines"],
        },
        think=False,
        options={"temperature": 0},
    )
    return parseTrajectory(response.message.content, lines)


def parseTrajectory(content, lines):
    """Turn the model's answer into valid, de-duplicated line entries."""
    try:
        indexes = json.loads(content).get("lines", [])
    except (ValueError, AttributeError):
        # fall back to any numbers in the reply
        indexes = [int(n) for n in re.findall(r"\d+", content or "")]

    result = []
    seen = set()
    for index in indexes:
        if not isinstance(index, int) or isinstance(index, bool):
            continue
        if index < 0 or index >= len(lines) or index in seen:
            continue
        seen.add(index)
        result.append({"index": index, "text": lines[index]})
        if len(result) >= TRAJECTORY_MAX_LINES:
            break
    return result
