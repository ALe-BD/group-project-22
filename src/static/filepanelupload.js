import { fileStates, initFileStates, saveSession } from "./viewState.js";
import { buildCourseWorkspace, clearFolders, genFoldersFromPDF, renderFolders, folders, assignAllFiles } from "./courseFolders.js";
import { saveCurrentTabState } from "./tabs.js";

let draggingItem = null;
export let resetViewCallback = null;
export function registerResetViewCallback(callback) {
    resetViewCallback = callback;
}
export let loadFileCallback = null;
export function registerLoadFileCallback(callback) {
    loadFileCallback = callback;
}
export let currFileIndex = 0; // Initialize currFileIndex to 0
export function setCurrFileIndex(value) {
    currFileIndex = value;
}
const filesPanel = document.getElementById("fileUploadPanel");
const openUploadBtn = document.getElementById("openUploadBtn");
export let fileInput = []; // Initialize fileInput as an empty array

// default files that can't be deleted, subject to change/removal
const systemDefaults = new Set([
    "StanfordPaper1.pdf",
    "ConstitutionWords.pdf",
    "constitution.pdf",
    "holmes.pdf"
]);

async function deleteFile(fileName) {
    if (systemDefaults.has(fileName)) {
        alert(`Cannot delete system default file: ${fileName}`);
        return;
    }
    await fetch("/delete-pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: fileName })
    });
}

async function loadDefaultFiles() {
    const response = await fetch("/list-pdfs");
    const data = await response.json();
    console.log("/list-pdfs response:", data);
    fileInput = data.files.map((fileName) => ({
        id: crypto.randomUUID(),
        type: "default",
        name: fileName,
        file: null
    }));
    console.log("fileInput:", fileInput);
    initFileStates(fileInput);
    showFilesList();
}
loadDefaultFiles();
function openUpload() {
    filesPanel.classList.add("open");
    openUploadBtn.classList.add("hidden");
}

function closeUpload() {
    filesPanel.classList.remove("open");
    openUploadBtn.classList.remove("hidden");
}

export function refreshFolders() {

    if (folders.length === 0) {
        return;
    }

    assignAllFiles(fileInput);

    renderFolders(
        document.getElementById(
            "folderContainer"
        ),
        async file => {
            const index =
                fileInput.findIndex(
                    f => f.id === file.id
                );

            if (index >= 0) {
                await loadFileByIndex(index);
            }
        },
        file => {
            removeFile(file.id);
        },
        file => {
            moveFileUp(file.id);
        },
        file => {
            moveFileDown(file.id);
        }
    );
}

function setupPanelControls() {
    document
        .getElementById("closeUploadBtn")
        .addEventListener("click", closeUpload);
}

function setupFolderControls() {

    const pdfInput =
        document.getElementById(
            "schedulePdfInput"
        );

    let selectedSchedulePdf = null;

    pdfInput.addEventListener("change", e => {

        selectedSchedulePdf =
            e.target.files[0];

        const label =
            document.getElementById(
                "schedulePdfLabel"
            );

        label.textContent =
            selectedSchedulePdf
                ? selectedSchedulePdf.name
                : "None selected";
    });

    const genBtn =
        document.getElementById(
            "generateFoldersBtn"
        );

    genBtn.addEventListener(
        "click",
        async () => {

            const text =
                document.getElementById(
                    "scheduleInput"
                ).value.trim();

            if (!text && !selectedSchedulePdf) {
                alert("Provide schedule text or PDF.");
                return;
            }

            if (text) {
                buildCourseWorkspace(
                    text,
                    fileInput
                );
            }

            if (selectedSchedulePdf) {
                await genFoldersFromPDF(selectedSchedulePdf);
                assignAllFiles(fileInput);
            }

            assignAllFiles(fileInput);
            refreshFolders();
            saveSession();
        }
    );

    const clearBtn =
        document.getElementById(
            "clearFoldersBtn"
        );

    clearBtn.addEventListener(
        "click",
        () => {
            clearFolders();
            document.getElementById("folderContainer").innerHTML = "";
            saveSession();
        }
    );
}

function initToggle() {
    filesPanel.innerHTML = `
    <div class="upload-panel">
        <div class="upload-resize-handle"></div>
        <div class="upload-panel-header">
            <button class="close-upload-btn" id="closeUploadBtn">×</button>
            <div class="upload-panel-title">Upload Files</div>
        </div>
        <div class="upload-droparea" id="dropArea">Drag & Drop files here or click to select</div>
        <input type="file" id="fileInput" multiple style="display: none;">
        <textarea id="scheduleInput" placeholder="Enter courses here (e.g., FA: CS-123)"></textarea>
        <button id="chooseScheduleBtn" class="schedule-upload-btn">
            Choose Schedule PDF
        </button>
        <span id="schedulePdfLabel">
            None selected
        </span>
        <input
            type="file"
            id="schedulePdfInput"
            accept=".pdf"
            style="display:none;">
        <button id="generateFoldersBtn">
            Generate Course Folders
        </button>
        <button id="clearFoldersBtn">
            Remove All Course Folders
        </button>
        <div class="section-title">
            Step-In Navigation Order
        </div>
        <div class="upload-fileslist" id="filesList"></div>
        <div id="folderContainer"></div>
        </div>`;


    document.getElementById("closeUploadBtn").addEventListener("click", closeUpload);
    document.getElementById(
        "chooseScheduleBtn"
    ).addEventListener("click", () => {
        document.getElementById("schedulePdfInput").click();
    });
    setupPanelControls();
    setupFolderControls();
    setupFileUpload();
    setupUploadResize();
    setupZIndex();
    showFilesList();
    setupListEvents();
}

async function uploadToBackend(file) {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("name", file.name);
    const response = await fetch("/upload-pdf", {
        method: "POST",
        body: formData
    });
    return await response.json();
}

export function showFilesList() {
    const list = document.getElementById("filesList");
    list.innerHTML = "";
    fileInput.forEach((file, index) => {
        const item = document.createElement("div");
        item.className = "file-item";
        item.draggable = true;
        item.dataset.id = file.id;
        item.innerHTML = `
        <span class="drag-handle">☰</span>
        <span class="file-order">${index + 1} -</span>
        <span class="file-name" title="${file.name}">
            ${file.name}
        </span>
        <input type="checkbox" class="file-checkbox" data-id="${file.id}" checked>
        <button class="move-up-btn" data-id="${file.id}">▲</button>
        <button class="move-down-btn" data-id="${file.id}">▼</button>
        <button class="remove-btn" data-id="${file.id}">✖</button>`;
        list.appendChild(item);
    });
    highlightSelectedFile();
    updateFileDropdown();
}

function updateFileDropdown() {
    const dropdown = document.getElementById("file-dropdown");
    if (!dropdown) return;
    dropdown.innerHTML = "";
    fileInput.forEach((file, index) => {
        const opt = document.createElement("option");
        opt.value = index;
        opt.textContent = `${index + 1} - ${file.name}`;
        dropdown.appendChild(opt);
    });
    dropdown.value = currFileIndex;
}

document.getElementById("file-dropdown").addEventListener("change", (e) => {
    const index = parseInt(e.target.value, 10);
    loadFileByIndex(index);
});

function setupListEvents() {
    const list = document.getElementById("filesList");

    list.addEventListener("click", (e) => {
        const item = e.target.closest(".file-item");
        if (!item) return;
        const id = item.dataset.id;
        const index = fileInput.findIndex(f => f.id === id);
        if (index === -1) return;
        if (e.target.classList.contains("move-up-btn")) {
            if (index > 0) {
                [fileInput[index - 1], fileInput[index]] = [fileInput[index], fileInput[index - 1]];
                [fileStates[index - 1], fileStates[index]] = [fileStates[index], fileStates[index - 1]];
                setCurrFileIndex(index - 1);
                showFilesList();
                loadFileByIndex(currFileIndex);
            }
            return;
        }
        if (e.target.classList.contains("move-down-btn")) {
            if (index < fileInput.length - 1) {
                [fileInput[index + 1], fileInput[index]] =
                    [fileInput[index], fileInput[index + 1]];

                [fileStates[index + 1], fileStates[index]] =
                    [fileStates[index], fileStates[index + 1]];

                setCurrFileIndex(index + 1);
                showFilesList();
                loadFileByIndex(currFileIndex);
            }
            return;
        }
        if (e.target.classList.contains("remove-btn")) {
            removeFile(id);
            return;
        }
        if (e.target.classList.contains("file-checkbox")) {
            // Not implemented, maybe for enable/disable files that can be step in/out into
            // Might remove if can't think of good use case
            return;
        }
        loadFileByIndex(index);
    });
    list.addEventListener("dragstart", (e) => {
        const item = e.target.closest(".file-item");
        if (!item) return;
        draggingItem = item;
        item.classList.add("dragging");
    });

    list.addEventListener("dragend", (e) => {
        if (!draggingItem) return;
        draggingItem.classList.remove("dragging");

        const activeId = fileInput[currFileIndex]?.id;
        const items = [...list.querySelectorAll(".file-item")];
        const newIndex = items.findIndex(i => i.dataset.id === draggingItem.dataset.id);
        const oldIndex = fileInput.findIndex(f => f.id === draggingItem.dataset.id);
        if (oldIndex === -1 || newIndex === -1 || oldIndex === newIndex) {
            draggingItem = null;
            return;
        }
        const [movedFile] = fileInput.splice(oldIndex, 1);
        fileInput.splice(newIndex, 0, movedFile);
        const [movedState] = fileStates.splice(oldIndex, 1);
        fileStates.splice(newIndex, 0, movedState);
        setCurrFileIndex(fileInput.findIndex(f => f.id === activeId));

        showFilesList();
        loadFileByIndex(currFileIndex);

        draggingItem = null;
    });

    list.addEventListener("dragover", (e) => {
        e.preventDefault();
        const afterElement = getDragAfterElement(list, e.clientY);

        if (!draggingItem) return;

        if (afterElement == null) {
            list.appendChild(draggingItem);
        } else {
            list.insertBefore(draggingItem, afterElement);
        }
    });
}

export function moveFileUp(id) {
    const index = fileInput.findIndex(f => f.id === id);
    console.log("MOVE-UP: index =", index, "id =", id);
    if (index <= 0) {
        return;
    }
    [fileInput[index - 1], fileInput[index]] = [fileInput[index], fileInput[index - 1]];
    [fileStates[index - 1], fileStates[index]] = [fileStates[index], fileStates[index - 1]];
    setCurrFileIndex(index - 1);
    showFilesList();
    refreshFolders();
    saveSession();
    loadFileByIndex(currFileIndex);
}

export function moveFileDown(id) {
    const index = fileInput.findIndex(f => f.id === id);
    if (index === -1 || index >= fileInput.length - 1) {
        return;
    }
    [fileInput[index + 1], fileInput[index]] = [fileInput[index], fileInput[index + 1]];
    [fileStates[index + 1], fileStates[index]] = [fileStates[index], fileStates[index + 1]];
    setCurrFileIndex(index + 1);
    showFilesList();
    refreshFolders();
    saveSession();
    loadFileByIndex(currFileIndex);
}

function getDragAfterElement(container, y) {
    const draggableElements = [...container.querySelectorAll(".file-item:not(.dragging)")];

    return draggableElements.reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;

        if (offset < 0 && offset > closest.offset) {
            return { offset, element: child };
        } else {
            return closest;
        }
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

async function removeFile(id) {
    const index = fileInput.findIndex(f => f.id === id);
    if (index === -1) return;
    const fileName = fileInput[index].name;
    if (systemDefaults.has(fileName)) {
        alert(`Cannot delete system default file: ${fileName}`);
        return;
    }
    await deleteFile(fileName);
    fileInput.splice(index, 1);
    fileStates.splice(index, 1);
    if (fileInput.length === 0) {
        setCurrFileIndex(0);
        showFilesList();
        clearViewer();
        return;
    }
    if (index <= currFileIndex) {
        currFileIndex = Math.max(0, currFileIndex - 1);
    }
    showFilesList();
    refreshFolders();
    loadFileByIndex(currFileIndex);
}

function clearViewer() {
    const canvas = document.getElementById("pdf");
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const textDiv = document.getElementById("textDiv");
    textDiv.innerHTML = "";
    textDiv.innerHTML = `<div class="no-file-loaded">No file loaded. Please select a file from the list or upload a new one.</div>`;
    if (typeof resetViewCallback === "function") {
        resetViewCallback();
    }
}

async function handleFileSelect(event) {
    event.preventDefault();
    const files = event.dataTransfer ? event.dataTransfer.files : event.target.files;
    for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const exists = fileInput.some(f => f.name === file.name);
        if (exists) {
            alert(`"${file.name}" is already in the list.`);
            continue;
        }
        const id = crypto.randomUUID();
        const backendResponse = await uploadToBackend(file);
        if (!backendResponse.success) {
            alert(`Failed to upload "${file.name}" to the backend.`);
            continue;
        }
        fileInput.push({
            id,
            type: "default",
            name: file.name,
            file: null
        });
        fileStates.push({
            id,
            pdf: null,
            text: null,
            page: -1,
            line: -1,
            scroll: 0,
            pdfVisible: true,
            relevance: [],
            originLine: null
        });
    }
    showFilesList();
    refreshFolders();
}

async function setupFileUpload() {
    const dropArea = document.getElementById("dropArea");
    const fileInputElem = document.getElementById("fileInput");
    dropArea.addEventListener("click", () => fileInputElem.click());
    dropArea.addEventListener("dragover", (e) => e.preventDefault());
    dropArea.addEventListener("drop", handleFileSelect);
    fileInputElem.addEventListener("change", handleFileSelect);
}

export async function loadFileByIndex(index, options = {}) {
    console.log("LOAD-BY-INDEX: index =", index);
    console.log("LOAD-BY-INDEX: entry =", fileInput[index]);

    const entry = fileInput[index];
    if (!entry) return;
    if (entry.file instanceof File && entry.type !== "uploaded") {
        entry.type = "uploaded";
    }
    currFileIndex = index;
    console.log("LOAD-BY-INDEX: currFileIndex AFTER SET =", currFileIndex);

    if (!fileStates[index]) {
        fileStates[index] = {
            id: entry.id,
            pdf: null,
            text: null,
            page: 1,
            line: -1,
            scroll: 0,
            pdfVisible: true,
            relevance: [],
            originLine: null
        };
    }

    if (fileStates[index].page == null || fileStates[index].page < 1) {
        fileStates[index].page = 1;
    }
    if (typeof resetViewCallback === "function") {
        resetViewCallback(); // Reset the view state when a new file is selected
    }
    await loadFileCallback(entry, options);
    highlightSelectedFile();
    saveCurrentTabState();
    saveSession();
    console.log(`Loading file: ${entry.name}`);

}

export function highlightSelectedFile() {
    const activeId = fileInput[currFileIndex]?.id;
    const items = document.querySelectorAll(".file-item");
    items.forEach(item => {
        if (item.dataset.id === activeId) {
            item.classList.add("selected");
        } else {
            item.classList.remove("selected");
        }
    });
    const dropdown = document.getElementById("file-dropdown");
    if (dropdown) dropdown.value = currFileIndex;
}

function setupUploadResize() {
    const sidebar = document.getElementById("fileUploadPanel");
    const resizeHandle = sidebar.querySelector(".upload-resize-handle");
    let isResizing = false;

    resizeHandle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        isResizing = true;
        document.body.style.cursor = "ew-resize";
        document.body.style.userSelect = "none";
    });

    document.addEventListener("mousemove", (e) => {
        if (!isResizing) return;

        e.preventDefault();
        const minWidth = 250;
        const maxWidth = window.innerWidth * 0.8;
        let newWidth = e.clientX;
        if (newWidth < minWidth) newWidth = minWidth;
        if (newWidth > maxWidth) newWidth = maxWidth;
        sidebar.style.width = newWidth + "px";
    });

    document.addEventListener("mouseup", () => {
        if (!isResizing) return;
        isResizing = false;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
    });
}

function setupZIndex() {
    const leftSidebar = document.getElementById("fileUploadPanel");
    const rightSidebar = document.querySelector(".sidebar-right");
    if (!leftSidebar || !rightSidebar) return;
    leftSidebar.addEventListener("mousedown", () => {
        leftSidebar.style.zIndex = "1000";
        rightSidebar.style.zIndex = "900";
    });
    rightSidebar.addEventListener("mousedown", () => {
        rightSidebar.style.zIndex = "1000";
        leftSidebar.style.zIndex = "900";
    });
}

initToggle();
openUploadBtn.addEventListener("click", openUpload);
