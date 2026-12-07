import * as pdfjsLib from 'https://mozilla.github.io/pdf.js/build/pdf.mjs';
console.log(
    "PDF.js Version:",
    pdfjsLib.version
);
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://mozilla.github.io/pdf.js/build/pdf.worker.mjs';
import { fileInput, currFileIndex, registerLoadFileCallback, highlightSelectedFile, setCurrFileIndex, registerResetViewCallback } from "./filepanelupload.js";
import { viewState, updateViewState, resetViewState as resetGlobalViewState, updateButtons, fileStates, saveSession, restoreSession } from "./viewState.js";
import { tabs, createTab, renderTabs, saveCurrentTabState } from "./tabs.js";

import { webPageInput, fetchUrlInput } from './chatsb.js'
let zoomLevel = 1;
const canvas = document.getElementById("pdf");
const context = canvas.getContext("2d");
const pdfContainer = document.querySelector(".viewer-left");
let nextLineBtn = document.getElementById("NextLine");
let nextPageBtn = document.getElementById("nextPage");
var textDiv = document.getElementById("textDiv");
let activeController = null;

document.getElementById("stepIn").addEventListener("click", stepIn);
document.getElementById("stepOut").addEventListener("click", stepOut);
/* 
Step in workflow: 
Saves current nav state + selected line, 
Move to next file in line, 
Asks backend for relevant text to selected line,
Nav to page with the text in destination file,
Highlight/mark relevant lines on page,
Preserves state for stepOut to return back to original location
*/
export async function stepIn() {
    const start = performance.now();
    // disable until line is highlighted
    const cancelBtn = document.getElementById("cancelStepIn");
    cancelBtn.classList.remove("hidden");
    const stepInBtn = document.getElementById("stepIn");
    stepInBtn.disabled = true;
    showLoadingOverlay("Stepping in");
    document.querySelector(".stepin-text").style.opacity = "0";
    document.querySelector(".stepin-spinner").classList.remove("hidden");
    activeController = new AbortController();
    const signal = activeController.signal;
    try {
        // saves currently highlighted line to go back to later
        fileStates[currFileIndex].originLine = viewState.numTimes;
        const prevLine = viewState.numTimes;
        // if line doesnt exist
        if (
            prevLine == null ||
            prevLine < 0 ||
            prevLine >= textDiv.childNodes.length
        ) {
            alert("Cannot step in: the selected line does not exist in this file.");
            return;
        }
        // taking selected line for query, moving to next file
        var stepInLine = textDiv.childNodes[prevLine].innerText
        if (currFileIndex < fileInput.length - 1) {
            const nextIndex = currFileIndex + 1;
            setCurrFileIndex(nextIndex);
            saveSession();
            const nextFile = fileInput[nextIndex];
            if (!nextFile) {
                console.error("No file at index", nextIndex);
                return;
            }

            await loadFile(nextFile);
            highlightSelectedFile();
            let resultObj = null
            if (webPageInput.value == "") {
                const response = await fetch("/stepIn", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        line: stepInLine,
                        fileName: fileInput[currFileIndex].name
                    }),
                    signal
                });
                resultObj = await response.json();
                console.log("pageNum:", resultObj.pageNum);
                console.log("pageText:", resultObj.pageText);
                console.log("relevantText:", resultObj.text);
            }
            else {
                //setting up the result obj for webpage step in.
                // all the other code should work the same as aaron's.
                pageNumber = findPageByText(webPage.value);
                if (pageNumber == -1) {
                    alert("No page match found for this webpage pdf");
                    return;
                }
                pageStuff = await getPageData(pdf, pageNumber);
                resultObj = {
                    pageText: pageStuff.text,
                    pageNum: pageNumber,
                    text: webPage.value
                };
            }

            if (!resultObj || typeof resultObj.text !== "string") {
                alert("Invalid response from server.");
                return;
            }

            if (resultObj.text.toLowerCase().includes("no mention")) {
                alert(resultObj.text);
                return;
            }

            const backendPageText = resultObj.pageText;
            const correctPage = await findPageByText(backendPageText);

            if (correctPage === -1) {
                alert("Relevant text found, but page could not be matched");
                return;
            }
            const relevantLines = resultObj.text
                .split("\n")
                .map(l => l.trim())
                .filter(l => l.length > 0);
            fileStates[currFileIndex].line = 0;
            fileStates[currFileIndex].scroll = 0;
            // navigates to page with the relevant text, marks them in gray + scrolls
            await navToPage(correctPage, {
                restoreHighlight: false,
                resetLine: true
            });
            alert(
                "Stepped in with:\n" + stepInLine +
                "\n\nRelevant text from " + fileInput[currFileIndex].name + ":\n\n" +
                resultObj.text
            );
            markRelevantLines(relevantLines);
            const pageLines = Array.from(textDiv.childNodes).map(n => n.innerText.trim());
            let matchIndex = -1;
            const normalizedRel = relevantLines.map(normalize);
            const normalizedPageLines = pageLines.map(normalize);
            for (let i = 0; i < normalizedPageLines.length; i++) {
                for (let j = 0; j < normalizedRel.length; j++) {
                    if (normalizedPageLines[i].includes(normalizedRel[j]) ||
                        normalizedRel[j].includes(normalizedPageLines[i])) {
                        matchIndex = i;
                        break;
                    }
                }

                if (matchIndex >= 0) break;
            }
            if (matchIndex >= 0) {
                textDiv.childNodes[matchIndex].scrollIntoView({ behavior: "smooth", block: "center" })
            }
            else {
                console.log(" no match found in frontend");
            }
        }
        updateButtons();
    } catch (error) {
        if (error.name === 'AbortError') {
            console.log("Step-in operation was aborted.");
        } else {
            console.error("Error during step-in:", error);
            alert("An error occurred during step-in. Please check the console for details.");
        }
    }
    finally {
        activeController = null;
        stepInBtn.disabled = true;
        document.querySelector(".stepin-text").style.opacity = "1";
        document.querySelector(".stepin-spinner").classList.add("hidden");
        cancelBtn.classList.add("hidden");
        hideLoadingOverlay();
    }
    const end = performance.now();
    console.log(`Step-in Operation: ${(end - start).toFixed(2)} ms`);
}

document.getElementById("cancelStepIn").addEventListener("click", cancelStepIn);
function cancelStepIn() {
    if (!activeController) return;

    if (activeController) {
        activeController.abort();
        activeController = null;
        document.getElementById("stepIn").disabled = false;
        document.querySelector(".stepin-text").style.opacity = "1";
        document.querySelector(".stepin-spinner").classList.add("hidden");
        document.getElementById("cancelStepIn").classList.add("hidden");
    }
}

export function canStepOut() {
    if (currFileIndex <= 0) {
        return false;
    }
    const prevState = fileStates[currFileIndex - 1];
    return (prevState && prevState.originLine !== undefined && prevState.originLine !== null);
}

export async function stepOut() {
    if (!canStepOut()) {
        return;
    }
    clearRelevantLines();
    if (currFileIndex > 0) {
        const prevIndex = currFileIndex - 1;
        fileStates[prevIndex].line = fileStates[prevIndex].originLine;
        fileStates[prevIndex].scroll = viewerRight.scrollTop;
        setCurrFileIndex(prevIndex);
        saveSession();
        const prevFile = fileInput[prevIndex];
        await loadFile(prevFile, { restoreHighlight: true });
        await new Promise(resolve => setTimeout(resolve, 100));
        highlightSelectedFile();
    }
    updateButtons();
}

const zoomInBtn = document.getElementById("zoomIn");
const zoomOutBtn = document.getElementById("zoomOut");
const zoomDisplay = document.getElementById("zoomDisplay");

zoomInBtn.addEventListener("click", async () => {
    zoomLevel += 0.1;
    zoomDisplay.textContent =
        `${Math.round(zoomLevel * 100)}%`;

    await renderPage(viewState.currentPage, true);
});

zoomOutBtn.addEventListener("click", async () => {
    zoomLevel = Math.max(0.5, zoomLevel - 0.1);

    zoomDisplay.textContent =
        `${Math.round(zoomLevel * 100)}%`;

    await renderPage(viewState.currentPage, true);
});

async function findPageByText(backendPageText) {
    const normalizedBackend = normalize(backendPageText);
    const pdf = viewState.pdf;
    const total = pdf.numPages;
    for (let i = 1; i <= total; i++) {
        const { text } = await getPageData(pdf, i);
        const pageText = text.items
            .filter(item => item?.str)
            .map(item => item.str.trim())
            .join(" ");
        const normalizedPage = normalize(pageText);
        if (normalizedPage.includes(normalizedBackend) ||
            normalizedBackend.includes(normalizedPage)) {
            return i;
        }
    }
    return -1;
}

function showLoadingOverlay(message = "Loading") {
    document.getElementById("interaction-blocker").classList.remove("hidden");

    const indicator = document.getElementById("loading-indicator");
    const text = document.getElementById("loading-text");
    text.textContent = message;

    indicator.classList.remove("hidden");
}

function hideLoadingOverlay() {
    document.getElementById("interaction-blocker").classList.add("hidden");
    document.getElementById("loading-indicator").classList.add("hidden");
}

async function getPageData(pdf, pageNum) {
    const page = await pdf.getPage(pageNum);
    const text = await page.getTextContent();
    return { page, text };
}

function markRelevantLines(lines) {
    const normalized = lines.map(normalize);

    const textNodes = textDiv.childNodes;

    for (let i = 0; i < textNodes.length; i++) {
        const nodeText = normalize(textNodes[i].innerText);

        for (let j = 0; j < normalized.length; j++) {
            if (
                nodeText.includes(normalized[j]) ||
                normalized[j].includes(nodeText)
            ) {
                textNodes[i].classList.add("relevant-line");
                break;
            }
        }
    }
}

function clearRelevantLines() {
    const textNodes = textDiv.childNodes;
    for (let node of textNodes) {
        node.classList.remove("relevant-line");
        node.classList.remove("highlight-overlap");
    }
}

function normalize(str) {
    return str
        .replace(/\s+/g, " ")
        .replace(/[^\x00-\x7F]/g, "")
        .trim()
        .toLowerCase();
}

export async function loadFile(input, { restoreHighlight = false } = {}) {
    console.log("Blocker active at loadFile:",
        !document.getElementById("interaction-blocker").classList.contains("hidden")
    );

    if (!input) return;
    let params = {};

    if (input.type === "default") {
        params.url = `/files/${input.name}`;
    }
    else if (input.type === "uploaded" && input.file instanceof File) {
        params.url = URL.createObjectURL(input.file);
    } else {
        console.error("Unknown entry type or missing file:", input);
        return;
    }

    // loading document
    const loadingDoc = pdfjsLib.getDocument(params);
    const loadedPdf = await loadingDoc.promise;
    const state = fileStates[currFileIndex];
    if (state.page == null || state.page < 1) {
        state.page = 1;
    }
    if (!restoreHighlight && state.pdf && state.pdf !== loadedPdf) {
        state.line = 0;
        state.scroll = 0;
    }
    state.pdf = loadedPdf;
    updateViewState({
        pdf: loadedPdf,
        totalPages: loadedPdf.numPages,
        mode: "viewing"
    });

    if (state.text) {
        addText(state.text);
    }
    if (state.page < 1) {
        state.page = 1;
    }

    if (state.page > loadedPdf.numPages) {
        console.warn(
            `Page ${state.page} exceeds max ${loadedPdf.numPages} for ${input.name}`
        );
        state.page = 1;
    }
    await navToPage(state.page, { restoreHighlight })

    pdfContainer.style.display = state.pdfVisible ? "block" : "none";
}

function updatePageDisplay() {
    const display = document.getElementById("pageDisplay");
    display.textContent = `${viewState.currentPage} of ${viewState.totalPages}`;
}

export async function renderPage(pageNum, restoreHighlight = false) {
    const start = performance.now();
    const pdf = viewState.pdf;
    const { page, text: extractedText } = await getPageData(pdf, pageNum);
    updateViewState({
        page: page,
        text: extractedText,
        currentPage: pageNum
    });
    const state = fileStates[currFileIndex];
    state.page = pageNum;
    state.text = extractedText;
    updatePageDisplay();
    console.log(
        "DPR:",
        window.devicePixelRatio
    );
    addText(extractedText);

    const baseViewport = page.getViewport({ scale: 1 });
    const fitScale = pdfContainer.clientWidth / baseViewport.width;
    const viewport = page.getViewport({ scale: fitScale * zoomLevel });
    const dpr = window.devicePixelRatio || 1;

    canvas.width = viewport.width * dpr;
    canvas.height = viewport.height * dpr;

    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;

    context.setTransform(
        dpr,
        0,
        0,
        dpr,
        0,
        0
    );

    await page.render({
        canvasContext: context,
        viewport
    }).promise;

    if (state.line >= 0 && restoreHighlight) {
        console.log(
            "restore line:",
            state.line,
            "numTimes before:",
            viewState.numTimes
        );
        const lines = textDiv.childNodes;
        if (state.line < lines.length) {
            highlightLine(state.line);
        } else {
            state.line = -1;
            updateViewState({ numTimes: -1 });
        }
    }
    const end = performance.now();
    console.log(`PDF Render: ${(end - start).toFixed(2)} ms`);
    updateButtons();
    document.dispatchEvent(new CustomEvent("ld:pageRendered"));
}

function highlightLine(lineIndex, silent = false) {
    const lines = textDiv.childNodes;
    if (!lines || lines.length === 0) {
        console.warn("No lines available to highlight.");
        return;
    }
    if (lineIndex < 0 || lineIndex >= lines.length) {
        console.warn("Line index out of bounds:", lineIndex);
        return;
    }
    if (viewState.numTimes >= 0 && viewState.numTimes < lines.length && viewState.numTimes !== lineIndex) {
        lines[viewState.numTimes].classList.remove("nav-highlight", "highlight-overlap");
    }
    const targetLine = lines[lineIndex];
    if (!targetLine) {
        console.warn("No line found at index:", lineIndex);
        return;
    }
    targetLine.classList.add("nav-highlight");
    if (targetLine.classList.contains("relevant-line")) {
        targetLine.classList.add("highlight-overlap");
    }
    updateViewState({ numTimes: lineIndex });
    fileStates[currFileIndex].line = lineIndex;
    if (!silent) {
        targetLine.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
    saveCurrentTabState();
    saveSession();
}

const viewerRight = document.querySelector(".viewer-right");
viewerRight.addEventListener("scroll", () => {
    fileStates[currFileIndex].scroll = viewerRight.scrollTop;
    console.log("Saved scroll:", viewerRight.scrollTop);
});
window.addEventListener("beforeunload", () => {
    fileStates[currFileIndex].scroll = viewerRight.scrollTop;
    saveSession();
});

nextLineBtn.addEventListener("click", () => {
    const lines = textDiv.childNodes;
    if (viewState.numTimes < lines.length - 1) {
        const newIndex = viewState.numTimes + 1;
        highlightLine(newIndex);
        fileStates[currFileIndex].line = newIndex;
        updateButtons();
    }
});

let prevLineBtn = document.getElementById("prevLine");
prevLineBtn.addEventListener("click", () => {
    if (viewState.numTimes > 0) {
        const newIndex = viewState.numTimes - 1;
        highlightLine(newIndex);
        fileStates[currFileIndex].line = newIndex;
        updateButtons();
    }
});

let prevPageBtn = document.getElementById("prevPage");
prevPageBtn.addEventListener("click", function () {
    getPrevPage();
});

nextPageBtn.addEventListener("click", function () {
    getNextPage();
});

async function getPrevPage() {
    if (viewState.currentPage > 1) {
        navToPage(viewState.currentPage - 1, { restoreHighlight: false });
    }
}

async function getNextPage() {
    if (viewState.currentPage < viewState.totalPages) {
        navToPage(viewState.currentPage + 1, { restoreHighlight: false });
    }
}

nextLineBtn.title = "Next Line (Ctrl+↓)";
prevLineBtn.title = "Previous Line (Ctrl+↑)";
nextPageBtn.title = "Next Page (Ctrl+→)";
prevPageBtn.title = "Previous Page (Ctrl+←)";

document.addEventListener("keydown", (e) => {

    if (e.ctrlKey && e.shiftKey) {

        switch (e.key) {
            case "ArrowUp":
                e.preventDefault();
                prevRelevant();
                return;

            case "ArrowDown":
                e.preventDefault();
                nextRelevant();
                return;
        }
    }

    if (!e.ctrlKey) return;

    switch (e.key) {
        case "ArrowUp":
            e.preventDefault();
            prevLineBtn.click();
            break;

        case "ArrowDown":
            e.preventDefault();
            nextLineBtn.click();
            break;

        case "ArrowLeft":
            e.preventDefault();
            prevPageBtn.click();
            break;

        case "ArrowRight":
            e.preventDefault();
            nextPageBtn.click();
            break;
    }
});

export function getCurrentPageText() {
    if (!viewState.text || !viewState.text.items) return "";

    return viewState.text.items
        .map(item => item.str?.trim() || "")
        .filter(str => str.length > 0)
        .join("\n");
}

export function resetView() {
    resetGlobalViewState();
    textDiv.innerHTML = "";
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    updateButtons();
}

document.getElementById("urlContext").addEventListener("click", getWebPage);

async function getWebPage() {
    const btn = document.getElementById("urlContext");
    const spinner = btn.querySelector(".spinner");
    const text = btn.querySelector(".btn-text");
    const cancelBtn = document.getElementById("cancelStepIn");
    cancelBtn.classList.remove("hidden");
    activeController = new AbortController();
    const signal = activeController.signal;
    btn.disabled = true;
    showLoadingOverlay("Fetching webpage");
    spinner.classList.remove("hidden");
    text.style.opacity = "0.4";
    try {
        const index = viewState.numTimes;
        const line = textDiv.childNodes[index];
        if (!line) {
            alert("No highlighted line.");
            return;
        }
        const lineTrimmed = line.innerText.trim();

        // add a branch to check if there are no stepins.
        const response = await fetch("/getWebpage", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ url: lineTrimmed }),
            signal
        });
        const resultObj = await response.json();
        // generate the pdf and load the file.
        alert("link:" + resultObj.link + "text: " + resultObj.text)
        fetchUrlInput.value = resultObj.link
        webPageInput.value = resultObj.text
        webPageInput.click()
    } catch (error) {
        if (error.name === 'AbortError') {
            console.log("Get webpage operation was aborted.");
            return;
        }
        console.error("Error during getWebPage:", error);
    }
    finally {
        activeController = null;
        cancelBtn.classList.add("hidden");
        btn.disabled = false;
        spinner.classList.add("hidden");
        text.style.opacity = "1";
        hideLoadingOverlay();
    }
}
function addText(text) {
    console.log("addText received:", text);

    // clears the text div
    textDiv.innerHTML = "";

    if (!text) {
        console.warn("No text passed to addText");
        return;
    }

    if (typeof text === "string") {
        const lines = text.split("\n");

        for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.length === 0) continue;

            const p = document.createElement("p");
            p.textContent = trimmed;
            textDiv.appendChild(p);
        }
        return;
    }

    console.log("text.items:", text.items);

    for (let item of text.items) {
        console.log("item:", item);

        if (!item?.str) {
            console.warn("Missing item.str", item);
            continue;
        }

        const str = item.str.trim();

        if (str.length == 0) {
            continue;
        }

        const p = document.createElement("p");
        p.textContent = str;
        textDiv.appendChild(p);
    }
}

export async function navToPage(pageNum, { restoreHighlight = false, resetLine = false } = {}) {
    const state = fileStates[currFileIndex];
    if (resetLine) {
        state.line = 0;
        state.scroll = 0;
    }
    if (!restoreHighlight) {
        state.line = -1;
        updateViewState({ numTimes: -1 });
    }
    updateViewState({ currentPage: pageNum });
    state.page = pageNum;
    await renderPage(pageNum, restoreHighlight);
    if (restoreHighlight) {
        requestAnimationFrame(() => {
            viewerRight.scrollTop = state.scroll;
        });
    }
    saveCurrentTabState();
    saveSession();
}

document.getElementById("jumpBtn").addEventListener("click", function () {
    let target = parseInt(document.getElementById("jumpInput").value);
    if (isNaN(target)) return;
    if (target < 1) target = 1;
    if (target > viewState.totalPages) target = viewState.totalPages;
    navToPage(target, { restoreHighlight: false });
});

jumpInput.addEventListener("input", () => {
    let value = parseInt(jumpInput.value);
    if (isNaN(value)) return;
    if (value < 1) value = 1;
    if (value > viewState.totalPages) value = viewState.totalPages;
    jumpInput.value = value;
});

jumpInput.addEventListener("keydown", (e) => {
    const allowed = [
        "Backspace", "Delete", "ArrowLeft", "ArrowRight", "Tab"
    ];
    if (allowed.includes(e.key)) return;
    if (!/^\d$/.test(e.key)) {
        e.preventDefault();
    }
});

document.addEventListener("DOMContentLoaded", () => {
    const savedTheme = localStorage.getItem("theme");
    if (savedTheme) {
        applyTheme(
            savedTheme === "dark"
        );
    }
    registerLoadFileCallback(loadFile);
    registerResetViewCallback(resetView);
    const toggleBtn =
        document.getElementById(
            "togglePdf"
        );
    const pdfContainer =
        document.querySelector(
            ".viewer-left"
        );
    const viewer =
        document.querySelector(
            ".viewer-container"
        );
    toggleBtn.addEventListener(
        "click",
        function () {
            const hidden =
                pdfContainer.style.display === "none";
            pdfContainer.style.display =
                hidden ? "block" : "none";
            viewer.classList.toggle(
                "single-column",
                !hidden
            );
        }
    );
    const waitForPdf = setInterval(async () => {
        if (fileInput && fileInput.length > 0) {
            clearInterval(waitForPdf);
            await restoreSession();
            const tabBar = document.getElementById("tabBar");
            if (tabBar) {
                renderTabs(tabBar);
                document.getElementById("newTabBtn")
                    ?.addEventListener("click", () => {
                        createTab(`Tab ${tabs.length + 1}`);
                        saveSession();
                        renderTabs(tabBar);
                    }
                    );
            }
        }
    }, 50);
});

function applyTheme(dark) {
    const body = document.body;
    const sun = document.querySelector(".sun");
    const moon = document.querySelector(".moon");
    body.classList.toggle("dark", dark);
    sun.classList.toggle("hidden", dark);
    moon.classList.toggle("hidden", !dark);
    localStorage.setItem(
        "theme",
        dark ? "dark" : "light"
    );
}

const FONT_STACKS = {
    sans: '"Inter", "Segoe UI", Arial, sans-serif',
    serif: 'Georgia, "Times New Roman", serif',
    mono: '"Courier New", Menlo, monospace',
    rounded: '"Trebuchet MS", "Segoe UI", sans-serif',
    readable: 'Verdana, Tahoma, sans-serif'
};

const fontSelect = document.getElementById("fontSelect");

function applyTextFont(key) {
    const stack = FONT_STACKS[key] || FONT_STACKS.sans;
    document.documentElement.style.setProperty("--text-font", stack);
}

try {
    const saved = localStorage.getItem("textFont");
    if (saved && FONT_STACKS[saved]) fontSelect.value = saved;
} catch (e) {}
applyTextFont(fontSelect.value);

fontSelect.addEventListener("change", () => {
    applyTextFont(fontSelect.value);
    try { localStorage.setItem("textFont", fontSelect.value); } catch (e) {}
});



document.getElementById("themeToggle").addEventListener("click", () => {
    const dark = !document.body.classList.contains("dark");
    applyTheme(dark);
});

const contextMenu = document.getElementById("contextMenu");
let contextLineIndex = -1;
textDiv.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const line = e.target.closest("p");
    if (!line) return;
    contextLineIndex = Array.from(textDiv.childNodes).indexOf(line);
    contextMenu.style.left = `${e.clientX}px`;
    contextMenu.style.top = `${e.clientY}px`;
    contextMenu.classList.remove("hidden");
});

document.addEventListener("click", () => {
    contextMenu.classList.add("hidden");
});

document.getElementById("menu-stepin")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        stepIn();
    });

document.getElementById("menu-stepout")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        stepOut();
    });

document.getElementById("menu-setline")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        if (contextLineIndex < 0) return;

        if (viewState.numTimes === contextLineIndex) {
            const lines = textDiv.childNodes;
            if (
                viewState.numTimes >= 0 &&
                viewState.numTimes < lines.length
            ) {
                lines[viewState.numTimes]
                    .classList.remove(
                        "nav-highlight",
                        "highlight-overlap"
                    );
            }
            updateViewState({ numTimes: -1 });
            fileStates[currFileIndex].line = -1;
            saveCurrentTabState();
            saveSession();
            return;
        }
        highlightLine(contextLineIndex);
        updateButtons();
    });

document.getElementById("menu-nextline")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        nextLineBtn.click();
    });

document.getElementById("menu-prevline")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        prevLineBtn.click();
    });

document.getElementById("menu-nextpage")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        nextPageBtn.click();
    });

document.getElementById("menu-prevpage")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        prevPageBtn.click();
    });

document.getElementById("menu-btn-text")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        getWebPage();
    });

let currRelevantIndex = 0;
function nextRelevant() {
    const relevant = document.querySelectorAll(".relevant-line");
    if (!relevant.length) return;
    currRelevantIndex = (currRelevantIndex + 1) % relevant.length;
    relevant[currRelevantIndex].scrollIntoView({
        behavior: "smooth",
        block: "center"
    });
    highlightLine(Array.from(textDiv.childNodes).indexOf(relevant[currRelevantIndex]));
}
function prevRelevant() {
    const relevant = document.querySelectorAll(".relevant-line");
    if (!relevant.length) return;
    currRelevantIndex = (currRelevantIndex - 1 + relevant.length) % relevant.length;
    relevant[currRelevantIndex].scrollIntoView({
        behavior: "smooth",
        block: "center"
    });
    highlightLine(Array.from(textDiv.childNodes).indexOf(relevant[currRelevantIndex]));
}

document.getElementById("menu-nextrelevant")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        nextRelevant();
    });

document.getElementById("menu-prevrelevant")
    .addEventListener("click", () => {
        contextMenu.classList.add("hidden");
        prevRelevant();
    });

export async function jumpTo(file, pageNum, lineNum) {
    const index = fileInput.findIndex(f => f.name === file);
    if (index === -1) {
        console.error("No file found:", file);
        return;
    }
    setCurrFileIndex(index);
    await loadFile(fileInput[index]);
    await navToPage(pageNum, { restoreHighlight: false });
    if (lineNum >= 0) {
        highlightLine(lineNum);
    }
}

export { highlightLine };
