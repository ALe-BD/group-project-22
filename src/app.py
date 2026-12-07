import os

from flask import (
    Flask,
    json,
    jsonify,
    request,
    render_template,
    Response,
    stream_with_context,
    send_file,
    send_from_directory,
)
from flask_cors import CORS
import chromadb
import uuid

# import json
import getPython as gP
import io

app = Flask(__name__)
chromaClient = None
chromaCollection = None
page_collection = None
# allow requests from multiple origins.
CORS(app)


@app.route("/files/<path:filename>")
def serve_file(filename):
    return send_from_directory("files", filename)


@app.route("/")
def initial():
    global chromaClient
    global chromaCollection
    global page_collection
    if chromaClient is None:
        chromaClient = chromadb.PersistentClient(path="./")
        chromaCollection = chromaClient.get_or_create_collection(name="collection")
        page_collection = chromaClient.get_or_create_collection(name="page_collection")
    return render_template("app.html")


# get the get request/get text from the response.
# create a get request for a webpage, and then generate the pdf.
@app.route("/getWebpage", methods=["POST"])
def getW():
    data = request.get_json()
    response = data.get("url", "")
    list = gP.getPrompt(response)
    # jsonObj = {"link": list[0], "text": list[1]}
    # add this webpages text for future requests.
    """chromaCollection.add (
        ids={json.dumps(response)},
        documents={json.dumps(jsonObj)},
    )"""

    jsonResult = jsonify({"link": list[0], "text": list[1]})
    return jsonResult


@app.route("/stepIn", methods=["POST"])
# store the step in that the user did.
def stepIn():
    data = request.get_json()
    print("BACKEND STEP-IN: raw data =", data, flush=True)

    if not data:
        return jsonify({"error": "No data provided"}), 400
    line = data.get("line")
    fileName = data.get("fileName")
    print("BACKEND STEP-IN: fileName =", fileName, flush=True)
    print("BACKEND STEP-IN: line =", line, flush=True)
    if line is None or fileName is None:
        return jsonify({"error": "Missing 'line' or 'fileName' in request"}), 400
    # res = gP.getRelevantText(line, fileName)
    try:
        print(
            "BACKEND STEP-IN: calling getRelevantText on file =", fileName, flush=True
        )
        relevant_text, pageNum, page_lines = gP.getRelevantText(line, fileName)
        print(
            "BACKEND STEP-IN: relevant_text snippet =", relevant_text[:200], flush=True
        )
        print("BACKEND STEP-IN: pageNum =", pageNum, flush=True)
        print(
            "BACKEND STEP-IN: first page_lines snippet =",
            "\n".join(page_lines[:10]),
            flush=True,
        )

    except Exception as e:
        print(f"Error in getRelevantText: {e}", flush=True)
        return jsonify({"error": str(e)}), 500
    backend_page_text = "\n".join(page_lines)
    # obj = {"text": res[0], "pageNum": res[1]}
    # print(json.dumps(obj))
    return jsonify(
        {"text": relevant_text, "pageText": backend_page_text, "pageNum": pageNum}
    )


@app.route("/fetch-page", methods=["POST"])
def fetch_page():
    data = request.get_json()
    url = data.get("url", "").strip()
    if not url or not url.startswith("http"):
        return jsonify({"error": "Invalid URL"}), 400
    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as p:
            browser = p.chromium.launch()
            context = browser.new_context(
                user_agent=(
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                    "AppleWebKit/537.36 (KHTML, like Gecko) "
                    "Chrome/120.0.0.0 Safari/537.36"
                ),
                viewport={"width": 1280, "height": 800},
            )
            page = context.new_page()
            page.goto(url, wait_until="domcontentloaded", timeout=60000)
            page.wait_for_timeout(2000)
            pdf_bytes = page.pdf(
                format="A4",
                print_background=True,
                margin={"top": "0", "bottom": "0", "left": "0", "right": "0"},
                scale=0.8,
            )
            browser.close()

        return send_file(
            io.BytesIO(pdf_bytes),
            mimetype="application/pdf",
            as_attachment=True,
            download_name="fetched-page.pdf",
        )
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/chatMessage", methods=["POST"])
def chat_message():

    data = request.get_json()
    try:
        chat_history = data.get("chatHistory", [])
        model = data.get("model")
        debug_chunks = []
        sources = []
        # Get latest user message
        user_message = ""
        if chat_history:
            user_message = chat_history[-1].get("content", "")

        # Query Chroma for relevant page context
        page_context = ""

        if page_collection is not None and page_collection.count() > 0:
            results = page_collection.query(
                query_texts=[user_message],
                n_results=min(8, page_collection.count()),
                include=["documents", "distances", "metadatas"],
            )
            # Get the first list of documents, distatnces and metadatas from results
            documents = results.get("documents", [[]])[0]
            distances = results.get("distances", [[]])[0]
            metadatas = results.get("metadatas", [[]])[0]

            ranked_results = []

            for doc, dist, metadata in zip(documents, distances, metadatas):
                # Make sure metadata is always a dictionary
                if metadata is None:
                    metadata = {}

                source_name = metadata.get("source", "Current Page")
                page_number = metadata.get("page", "Unknown Page")

                adjusted_dist = dist

                # Give a boost to documents that match the source name in recent history
                if source_name and source_name.lower() in user_message:
                    adjusted_dist *= 0.75
                    # Give stronger boost if the page number matches
                    textPage = "Page " + str(page_number)
                    if textPage in user_message:
                        adjusted_dist *= 0.6

                ranked_results.append(
                    {
                        "document": doc,
                        "distance": dist,
                        "adjusted_distance": adjusted_dist,
                        "metadata": metadata,
                    }
                )

            # Sort by adjusted distance
            ranked_results.sort(key=lambda x: x["adjusted_distance"])
            relevant_documents = []

            for result in ranked_results[:5]:
                doc = result["document"]
                dist = result["adjusted_distance"]
                adjusted_dist = result["adjusted_distance"]
                metadata = result["metadata"]
                if adjusted_dist < 1.3:
                    relevant_documents.append(doc)
                    debug_chunks.append(
                        {
                            "type": "relevant",
                            "distance": dist,
                            "adjusted_distance": adjusted_dist,
                            "document": doc,
                            "metadata": metadata,
                        }
                    )
                    source = {
                        "name": metadata.get("source", "Current Page"),
                        "page": metadata.get("page"),
                        "url": metadata.get("url"),
                    }

                    # Prevent duplicate sources
                    if source not in sources:
                        sources.append(source)
                else:
                    debug_chunks.append(
                        {
                            "type": "unrelevant",
                            "distance": dist,
                            "adjusted_distance": adjusted_dist,
                            "document": doc,
                            "metadata": metadata,
                        }
                    )

            page_context = "\n\n".join(relevant_documents)

        # Make a copy so we don't modify the original chat history
        messages_for_model = chat_history.copy()

        if page_context:
            context_message = {
                "role": "system",
                "content": (
                    "The following information was retrieved from pages "
                    "the user previously added as context:\n\n" + page_context
                ),
            }

            debug_chunks.append({"type": "context_message", "content": context_message})

            # Put context after your original system message
            if messages_for_model and messages_for_model[0].get("role") == "system":
                messages_for_model.insert(1, context_message)
            else:
                messages_for_model.insert(0, context_message)

            # check if the context message is in the messages_for_model
            debug_chunks.append(
                {"type": "chat_messages_recieved", "content": messages_for_model}
            )

        def generate():
            for chunk in debug_chunks:
                yield "\n__DEBUG__" + json.dumps(chunk) + "\n"

            stream = gP.getChatResponse(messages_for_model, model)

            for text in stream:
                if not text:
                    continue
                yield text

            # If there are sources, yield them at the end
            for source in sources:
                yield ("\n__SOURCE__" + json.dumps(source) + "\n")

        return Response(
            stream_with_context(generate()), content_type="text/plain; charset=utf-8"
        )
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/add-page-to-chroma", methods=["POST"])
def add_page_to_chroma():
    data = request.get_json()
    page_text = data.get("text", "")

    # Get source information sent from JavaScript
    source = data.get("source")
    page = data.get("page")

    # Check if this source/page is already in ChromaDB
    if source and page is not None:
        existing = page_collection.get(
            where={"$and": [{"source": source}, {"page": page}]}
        )

        if existing.get("ids"):
            return jsonify(
                {
                    "success": True,
                    "alreadyExists": True,
                    "message": "Page is already in ChromaDB",
                }
            )

    if not page_text.strip():
        return jsonify({"error": "No page text supplied"}), 400

    chunks = gP.chunk_text(source, page_text)

    ids = []
    documents = []
    metadatas = []

    for index, chunk in enumerate(chunks):
        ids.append(str(uuid.uuid4()))
        documents.append(chunk)

        metadata = {"source": source, "chunk": index}

        # Only add page if it exists
        if page is not None:
            metadata["page"] = page

        metadatas.append(metadata)

    page_collection.add(ids=ids, documents=documents, metadatas=metadatas)

    return jsonify({"success": True, "chunks": len(chunks)})


@app.route("/api/models")
def get_models():
    models = gP.getOllamaModels()

    return jsonify({"models": models})


# tests to see what is in chroma collection page collection
@app.route("/debug/chroma", methods=["GET"])
def debug_chroma():
    results = page_collection.get(include=["documents", "metadatas"])

    data = []

    for i, doc_id in enumerate(results["ids"]):
        data.append(
            {
                "id": doc_id,
                "document": results["documents"][i],
                "metadata": results["metadatas"][i],
            }
        )

    return jsonify({"count": len(data), "items": data})


@app.route("/clear-page-collection", methods=["POST"])
def clear_page_collection():
    print("Page collection cleared", flush=True)
    try:
        results = page_collection.get()

        if results["ids"]:
            page_collection.delete(ids=results["ids"])

        return jsonify({"success": True, "message": "Page collection cleared"})

    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/upload-pdf", methods=["POST"])
def upload_pdf():
    try:
        print("FILES: ", request.files, flush=True)
        print("FORM: ", request.form, flush=True)
        file = request.files.get("file")
        name = request.form.get("name")
        if not file or not name:
            return jsonify({"error": "File or name not provided"}), 400
        save_path = os.path.join("files", name)
        os.makedirs(os.path.join("files"), exist_ok=True)
        file.save(save_path)
        return jsonify({"success": True, "message": f"File saved as {save_path}"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/list-pdfs", methods=["GET"])
def list_pdfs():
    folder_path = os.path.join("files")
    if not os.path.exists(folder_path):
        return jsonify([])
    files = [f for f in os.listdir(folder_path) if f.lower().endswith(".pdf")]
    return jsonify({"files": files})


@app.route("/delete-pdf", methods=["POST"])
def delete_pdf():
    name = request.json.get("name")
    if not name:
        return jsonify({"error": "No file name provided"}), 400
    file_path = os.path.join("files", name)
    if not os.path.exists(file_path):
        return jsonify({"error": "File does not exist"}), 404
    try:
        os.remove(file_path)
        return jsonify({"success": True, "message": f"File {name} deleted"}), 200
    except Exception as e:
        return jsonify({"error": str(e)}), 500


@app.route("/trajectory", methods=["POST"])
def trajectory():
    """Return the page lines to read, in order, for how the user wants to read it."""
    data = request.get_json() or {}
    prompt = (data.get("prompt") or "").strip()
    lines = data.get("lines") or []
    if not prompt:
        return jsonify({"error": "No prompt provided"}), 400
    if not isinstance(lines, list) or not lines:
        return jsonify({"error": "No page lines provided"}), 400
    lines = [str(line) for line in lines]
    try:
        return jsonify({"lines": gP.getTrajectory(prompt, lines)})
    except Exception as e:
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    gP.setup_ollama()
    app.run(debug=True)
