// Trajectory sidebar: saved "reading paths" through the current PDF page.
//
// A trajectory is an ordered list of lines on one page, picked by the model
// from how the user says they want to read the page. Trajectories are saved
// per file + page in sessionStorage, so they last for this browser tab session.
//
// Hooks into existing code (kept to a minimum):
//   - view.js exports highlightLine so a box can highlight its line.
//   - view.js renderPage() dispatches "ld:pageRendered" so we can tell when
//     the page or file changes.
import { highlightLine } from "./view.js";
import { viewState } from "./viewState.js";
import { fileInput, currFileIndex } from "./filepanelupload.js";

const STORAGE_KEY = "LD-Trajectories";
const SNIPPET_WORDS = 6;

const textDiv = document.getElementById("textDiv");

// ---------- state ----------
let activeTrajectory = null;   // trajectory currently shown as boxes
let activeStep = -1;           // index of the selected box
let shownPageKey = null;       // page the sidebar is showing trajectories for
let createController = null;   // AbortController for the running request

// ---------- DOM ----------
const fab = document.createElement("button");
fab.id = "openTrajectoryBtn";
fab.className = "chat-fab trajectory-fab";
fab.textContent = "Trajectory";

const sidebar = document.createElement("div");
sidebar.id = "trajectorySidebar";
sidebar.className = "sidebar-right trajectory-sidebar";
sidebar.innerHTML = `
    <div class="chat-header">
        <button class="close-chat-btn" id="closeTrajectoryBtn" aria-label="Close trajectories">×</button>
        <button class="close-chat-btn hidden" id="trajectoryBackBtn" aria-label="Back to saved trajectories">‹</button>
        <div class="chat-header-title" id="trajectoryTitle">Trajectory</div>
    </div>

    <div class="trajectory-body" id="trajectoryListView">
        <div class="trajectory-page-label" id="trajectoryPageLabel"></div>
        <div class="trajectory-list" id="trajectoryList"></div>
        <div class="trajectory-empty" id="trajectoryEmpty">No trajectories for this page yet.</div>
        <button class="trajectory-add-btn" id="trajectoryAddBtn">+ Add</button>
    </div>

    <div class="trajectory-body hidden" id="trajectoryPathView">
        <div class="trajectory-prompt" id="trajectoryPrompt"></div>
        <div class="trajectory-path" id="trajectoryPath"></div>
    </div>

    <div class="trajectory-footer hidden" id="trajectoryFooter">
        <button class="trajectory-nav-btn" id="trajectoryNextBtn">Next Line</button>
        <button class="trajectory-nav-btn secondary" id="trajectoryPrevBtn">Prev</button>
        <span class="trajectory-counter" id="trajectoryCounter"></span>
    </div>
`;

const modal = document.createElement("div");
modal.id = "trajectoryModal";
modal.className = "trajectory-modal hidden";
modal.innerHTML = `
    <div class="trajectory-dialog" role="dialog" aria-modal="true" aria-labelledby="trajectoryModalTitle">
        <button class="close-chat-btn trajectory-dialog-close" id="trajectoryModalClose" aria-label="Close">×</button>
        <div id="trajectoryForm">
            <h3 id="trajectoryModalTitle">How would you like to read this page?</h3>
            <textarea id="trajectoryInput" rows="3"
                placeholder="e.g. I want to read the main points"></textarea>
            <div class="trajectory-error hidden" id="trajectoryError"></div>
            <div class="trajectory-dialog-actions">
                <button class="trajectory-nav-btn secondary" id="trajectoryCancelBtn">Cancel</button>
                <button class="trajectory-nav-btn" id="trajectorySubmitBtn">Submit</button>
            </div>
        </div>
        <div id="trajectoryCreating" class="hidden">
            <div class="trajectory-spinner"></div>
            <p class="trajectory-creating-text">Creating trajectory…</p>
            <div class="trajectory-dialog-actions">
                <button class="trajectory-nav-btn secondary" id="trajectoryStopBtn">Cancel</button>
            </div>
        </div>
    </div>
`;

document.body.append(fab, sidebar, modal);

const $ = (id) => document.getElementById(id);
const listView = $("trajectoryListView");
const pathView = $("trajectoryPathView");
const footer = $("trajectoryFooter");
const backBtn = $("trajectoryBackBtn");
const titleEl = $("trajectoryTitle");
const input = $("trajectoryInput");
const errorEl = $("trajectoryError");

// ---------- storage (sessionStorage, per file + page) ----------
function loadAll() {
    try {
        return JSON.parse(sessionStorage.getItem(STORAGE_KEY)) || {};
    } catch {
        return {};
    }
}

function saveAll(all) {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

function currentFileName() {
    return fileInput[currFileIndex]?.name ?? null;
}

function currentPageKey() {
    const name = currentFileName();
    if (!name || !viewState.pdf) return null;
    return `${name}::${viewState.currentPage}`;
}

function getTrajectories(pageKey) {
    return pageKey ? loadAll()[pageKey] || [] : [];
}

function addTrajectory(pageKey, trajectory) {
    const all = loadAll();
    all[pageKey] = [...(all[pageKey] || []), trajectory];
    saveAll(all);
}

// ---------- page lines ----------
function getPageLines() {
    return Array.from(textDiv.childNodes).map((node) => node.innerText.trim());
}

function snippet(text) {
    const words = text.split(/\s+/).filter(Boolean);
    const short = words.slice(0, SNIPPET_WORDS).join(" ");
    return words.length > SNIPPET_WORDS ? short + "…" : short;
}

// ---------- sidebar open / close ----------
function openTrajectorySidebar() {
    // only one right sidebar at a time
    const chat = $("chatSidebar");
    if (chat?.classList.contains("open")) $("closeChatBtn").click();
    sidebar.classList.add("open");
    fab.classList.add("hidden");
    $("openChatBtn")?.classList.add("hidden"); // it would cover our footer
    if (!activeTrajectory) showListView();
}

function closeTrajectorySidebar() {
    sidebar.classList.remove("open");
    $("openChatBtn")?.classList.remove("hidden");
    syncFabVisibility();
}

// Hide our button while the chat sidebar is open (it would sit on top of it).
function syncFabVisibility() {
    const chatOpen = $("chatSidebar")?.classList.contains("open");
    fab.classList.toggle("hidden", sidebar.classList.contains("open") || !!chatOpen);
}

// ---------- list view (saved trajectories for this page) ----------
function showListView() {
    activeTrajectory = null;
    activeStep = -1;
    shownPageKey = currentPageKey();

    listView.classList.remove("hidden");
    pathView.classList.add("hidden");
    footer.classList.add("hidden");
    backBtn.classList.add("hidden");
    titleEl.textContent = "Trajectory";

    const name = currentFileName();
    $("trajectoryPageLabel").textContent = shownPageKey
        ? `${name} · page ${viewState.currentPage}`
        : "Open a PDF to make a trajectory.";
    $("trajectoryAddBtn").disabled = !shownPageKey;

    const list = $("trajectoryList");
    list.innerHTML = "";
    const saved = getTrajectories(shownPageKey);
    $("trajectoryEmpty").classList.toggle("hidden", saved.length > 0 || !shownPageKey);
    list.classList.toggle("has-items", saved.length > 0);

    saved.forEach((trajectory, i) => {
        const card = document.createElement("button");
        card.className = "trajectory-card";
        const title = document.createElement("div");
        title.className = "trajectory-card-title";
        title.textContent = `T${i + 1}: ${trajectory.prompt}`;
        const meta = document.createElement("div");
        meta.className = "trajectory-card-meta";
        meta.textContent = `${trajectory.lines.length} line${trajectory.lines.length === 1 ? "" : "s"}`;
        card.append(title, meta);
        card.addEventListener("click", () => showPathView(trajectory, i));
        list.appendChild(card);
    });
}

// ---------- path view (boxes and arrows) ----------
function showPathView(trajectory, number) {
    activeTrajectory = trajectory;
    activeStep = -1;
    shownPageKey = currentPageKey();

    listView.classList.add("hidden");
    pathView.classList.remove("hidden");
    footer.classList.remove("hidden");
    backBtn.classList.remove("hidden");
    titleEl.textContent = `Trajectory T${number + 1}`;
    $("trajectoryPrompt").textContent = `“${trajectory.prompt}”`;

    const path = $("trajectoryPath");
    path.innerHTML = "";
    if (trajectory.lines.length === 0) {
        path.innerHTML = `<div class="trajectory-empty">No matching lines were found on this page.</div>`;
    }
    trajectory.lines.forEach((line, step) => {
        if (step > 0) {
            const arrow = document.createElement("div");
            arrow.className = "trajectory-arrow";
            arrow.setAttribute("aria-hidden", "true");
            path.appendChild(arrow);
        }
        const box = document.createElement("button");
        box.className = "trajectory-node";
        box.title = line.text;
        const label = document.createElement("span");
        label.className = "trajectory-node-line";
        label.textContent = `Line ${line.index + 1}:`;
        const text = document.createElement("span");
        text.textContent = " " + snippet(line.text);
        box.append(label, text);
        box.addEventListener("click", () => goToStep(step));
        path.appendChild(box);
    });
    updateFooter();
}

function goToStep(step) {
    if (!activeTrajectory || step < 0 || step >= activeTrajectory.lines.length) return;
    activeStep = step;
    highlightLine(activeTrajectory.lines[step].index);

    const nodes = $("trajectoryPath").querySelectorAll(".trajectory-node");
    nodes.forEach((node, i) => {
        node.classList.toggle("active", i === step);
        node.classList.toggle("visited", i < step);
    });
    nodes[step]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    updateFooter();
}

function updateFooter() {
    const total = activeTrajectory?.lines.length ?? 0;
    $("trajectoryNextBtn").disabled = activeStep >= total - 1;
    $("trajectoryPrevBtn").disabled = activeStep <= 0;
    $("trajectoryCounter").textContent = total ? `${Math.max(activeStep + 1, 0)} / ${total}` : "";
}

// ---------- popup: create a trajectory ----------
function openModal() {
    if (!currentPageKey()) return;
    input.value = "";
    errorEl.classList.add("hidden");
    $("trajectoryForm").classList.remove("hidden");
    $("trajectoryCreating").classList.add("hidden");
    modal.classList.remove("hidden");
    input.focus();
}

function closeModal() {
    if (createController) {
        createController.abort();
        createController = null;
    }
    modal.classList.add("hidden");
}

function showError(message) {
    $("trajectoryForm").classList.remove("hidden");
    $("trajectoryCreating").classList.add("hidden");
    errorEl.textContent = message;
    errorEl.classList.remove("hidden");
}

async function submitTrajectory() {
    const prompt = input.value.trim();
    if (!prompt) {
        showError("Please describe how you'd like to read this page.");
        return;
    }
    const pageKey = currentPageKey();
    const lines = getPageLines();
    if (!pageKey || lines.length === 0) {
        showError("This page has no text to read.");
        return;
    }

    $("trajectoryForm").classList.add("hidden");
    $("trajectoryCreating").classList.remove("hidden");
    const controller = new AbortController();
    createController = controller;

    try {
        const response = await fetch("/trajectory", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ prompt, lines }),
            signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not create trajectory.");

        // the page may have changed while we waited
        if (currentPageKey() !== pageKey) {
            closeModal();
            return;
        }
        const trajectory = { prompt, lines: data.lines, createdAt: Date.now() };
        addTrajectory(pageKey, trajectory);
        createController = null;
        modal.classList.add("hidden");
        openTrajectorySidebar();
        showPathView(trajectory, getTrajectories(pageKey).length - 1);
    } catch (error) {
        if (error.name === "AbortError") return;
        console.error("Trajectory error:", error);
        showError(error.message || "Could not create trajectory.");
    } finally {
        if (createController === controller) createController = null;
    }
}

// ---------- page / file changes ----------
function onPageRendered() {
    const key = currentPageKey();
    if (key === shownPageKey) return;
    // a new page: drop the open trajectory and any request for the old page
    if (!modal.classList.contains("hidden")) closeModal();
    showListView();
}

// ---------- wiring ----------
fab.addEventListener("click", openTrajectorySidebar);
$("closeTrajectoryBtn").addEventListener("click", closeTrajectorySidebar);
backBtn.addEventListener("click", showListView);
$("trajectoryAddBtn").addEventListener("click", openModal);
$("trajectoryNextBtn").addEventListener("click", () => goToStep(activeStep + 1));
$("trajectoryPrevBtn").addEventListener("click", () => goToStep(activeStep - 1));
$("trajectorySubmitBtn").addEventListener("click", submitTrajectory);
$("trajectoryCancelBtn").addEventListener("click", closeModal);
$("trajectoryStopBtn").addEventListener("click", closeModal);
$("trajectoryModalClose").addEventListener("click", closeModal);
modal.addEventListener("click", (e) => {
    if (e.target === modal) closeModal();
});
input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submitTrajectory();
    }
});
document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !modal.classList.contains("hidden")) closeModal();
});
document.addEventListener("ld:pageRendered", onPageRendered);

const chatSidebar = $("chatSidebar");
if (chatSidebar) {
    new MutationObserver(() => {
        // chat opened over us: close the trajectory sidebar
        if (chatSidebar.classList.contains("open")) sidebar.classList.remove("open");
        syncFabVisibility();
    }).observe(chatSidebar, {
        attributes: true,
        attributeFilter: ["class"],
    });
}

export { openTrajectorySidebar, closeTrajectorySidebar };
